// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import type { PeerSessionCallbacks } from '../src/net/peerSession.ts';
import type { HostSnapshotPacket, RealtimeMessage, ReliableMessage } from '../src/net/protocol.ts';
import type { PlayerState, SimState, Vec2 } from '../src/sim/types.ts';
import type { PlayerInputFrame } from '../src/ingame/input/types.ts';

interface SimClock {
  now(): number;
  advance(ms: number): number;
}

interface QueuedMessage {
  at: number;
  deliver: () => void;
}

interface NetBridge {
  latencyMs: number;
  loss: number;
  cut: boolean;
  dice: number;
  connected: boolean;
  queue: QueuedMessage[];
  peers: Partial<Record<'host' | 'client', PeerSessionCallbacks>>;
  snapshots: HostSnapshotPacket[];
}

interface XrBridge {
  frame: ((now: number) => void) | null;
  mazeBuilds: number;
  rig: unknown[];
}

interface HarnessBinding {
  clock: SimClock;
  net: NetBridge;
  xr: XrBridge;
}

/**
 * Vrais `MobileApp` et `InGameApp` reliés par un réseau simulé (latence, pertes, coupures).
 * Seuls WebGL et WebRTC sont remplacés.
 *
 * Chaque session créée par `createSession()` possède sa propre horloge injectée, sa propre
 * file réseau et son propre état XR : le pointeur hissé ne sert qu'au câblage des constructeurs.
 */
const harnessRegistry = vi.hoisted(() => ({
  current: null as HarnessBinding | null,
}));

function requireBinding(): HarnessBinding {
  const binding = harnessRegistry.current;
  if (!binding) {
    throw new Error('Aucune session d’intégration active pour instancier le mock.');
  }
  return binding;
}

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class {
    private readonly role: 'host' | 'client';
    private readonly binding: HarnessBinding;
    constructor(role: 'host' | 'client', _code: string, callbacks: PeerSessionCallbacks) {
      this.role = role;
      this.binding = requireBinding();
      this.binding.net.peers[role] = callbacks;
    }
    connect(): void {}
    leave(): void {}
    getDiagnostics() {
      return {
        status: 'connected',
        detail: '',
        realtimeMode: 'unreliable-dc',
        rttMs: 1,
        relayOpenCount: 1,
        relayTotalCount: 1,
      };
    }
    private post(deliver: (peer: PeerSessionCallbacks) => void): void {
      const other = this.role === 'host' ? 'client' : 'host';
      const { clock, net } = this.binding;
      net.queue.push({
        at: clock.now() + net.latencyMs,
        deliver: () => {
          const peer = net.peers[other];
          if (peer) deliver(peer);
        },
      });
    }
    sendRealtime(msg: RealtimeMessage): void {
      const { net } = this.binding;
      net.dice = (net.dice * 16807 + 11) % 2147483647;
      if (!net.connected || net.cut || net.dice / 2147483647 < net.loss) return;
      const copy = structuredClone(msg);
      if (copy.t === 's') net.snapshots.push(copy);
      this.post((peer) => peer.onRealtimeMessage?.(copy));
    }
    sendReliable(msg: ReliableMessage): void {
      const { net } = this.binding;
      if (!net.connected) return;
      const copy = structuredClone(msg);
      this.post((peer) => peer.onReliableMessage?.(copy));
    }
  },
}));

vi.mock('../src/ingame/InGameScene.ts', () => ({
  InGameScene: class {
    private readonly binding: HarnessBinding;
    renderer: {
      domElement: HTMLCanvasElement;
      setAnimationLoop: (cb: (now: number) => void) => void;
    };
    camera = { position: { set: () => {} } };
    constructor() {
      this.binding = requireBinding();
      this.renderer = {
        domElement: document.createElement('canvas'),
        setAnimationLoop: (cb: (now: number) => void) => {
          this.binding.xr.frame = cb;
        },
      };
    }
    buildMaze(): void {
      this.binding.xr.mazeBuilds += 1;
    }
    applySyncedState(): void {}
    refreshXrCamera(): void {}
    updateCameraPose(...args: unknown[]): void {
      this.binding.xr.rig = args.slice(6, 9);
    }
    updateComfortVignette(): void {}
    updateStatusTint(): void {}
    updateXrHud(): void {}
    updateXrHudPose(): void {}
    updateXrPrompt(): void {}
    updateLaser(): void {}
    showLightning(): void {}
    setXrHudVisible(): void {}
    render(): void {}
    dispose(): void {}
  },
}));

import { MobileApp } from '../src/mobile/MobileApp.ts';
import { isGadgetCell } from '../src/sim/gadgetLayout.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { findShortestPath } from '../src/sim/pathfinding.ts';
import { getForwardVector } from '../src/sim/vision.ts';
import { InGameApp } from '../src/ingame/InGameApp.ts';
import { computeCameraRay } from '../src/ingame/aim.ts';
import { keypadKeyAt } from '../src/ingame/gadgetInteraction.ts';

interface Internals {
  simState: SimState;
  player: PlayerState;
  input: { sample: () => PlayerInputFrame };
  calibratedHeight: number | null;
}

const STEP_MS = 1000 / 60;
const DEFAULT_SEED = 1001;
const CRANK_FOCUS_RANGE = 2.2;
const CRANK_FOCUS_MIN_DOT = 0.6;

function createSimClock(initialNowMs = 0): SimClock {
  let currentMs = initialNowMs;
  return {
    now: () => currentMs,
    advance: (ms: number) => {
      currentMs += ms;
      vi.advanceTimersByTime(ms);
      return currentMs;
    },
  };
}

interface SessionOptions {
  seed?: number;
  clock?: SimClock;
}

interface IntegrationSession {
  readonly host: MobileApp;
  readonly client: InGameApp;
  readonly clock: SimClock;
  readonly net: NetBridge;
  readonly xr: XrBridge;
  readonly input: PlayerInputFrame;
  waypoints: Vec2[];
  triggerNext: boolean;
  itemNext: boolean;
  fireNext: boolean;
  sim(): SimState;
  player(): PlayerState;
  gap(): number;
  advance(seconds: number): void;
  walkToExit(): void;
  start(): void;
  destroy(): void;
}

/** Crée une session hôte + client entièrement isolée (horloge, graine, file réseau, DOM). */
function createSession(options: SessionOptions = {}): IntegrationSession {
  const clock = options.clock ?? createSimClock(0);
  const net: NetBridge = {
    latencyMs: 40,
    loss: 0,
    cut: false,
    dice: 12345,
    connected: false,
    queue: [],
    peers: {},
    snapshots: [],
  };
  const xr: XrBridge = {
    frame: null,
    mazeBuilds: 0,
    rig: [],
  };
  const binding: HarnessBinding = { clock, net, xr };
  harnessRegistry.current = binding;

  let nextSeed = (options.seed ?? DEFAULT_SEED) >>> 0;
  let hostFrame: FrameRequestCallback | null = null;
  let destroyed = false;

  window.sessionStorage.clear();
  window.localStorage.clear();

  const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock.now());
  const cryptoSpy = vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    if (array instanceof Uint32Array && array.length > 0) {
      array[0] = nextSeed;
      nextSeed = (nextSeed + 1) >>> 0;
    }
    return array;
  });
  const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    hostFrame = cb;
    return 1;
  });
  const canvasSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => createCanvas2DStub() as unknown as RenderingContext,
  );

  const hostRoot = document.createElement('div');
  const clientRoot = document.createElement('div');
  document.body.append(hostRoot, clientRoot);

  const host = new MobileApp(hostRoot);
  const client = new InGameApp(clientRoot, 'ABCD');
  // Le code saisi doit être celui de l'hôte (vérifié à la poignée de main).
  const code = (host as unknown as { roomCode: string }).roomCode;
  (client as unknown as { connectedCode: string }).connectedCode = code;

  const input: PlayerInputFrame = {
    moveForward: 0,
    moveRight: 0,
    yaw: 0,
    pitch: 0,
    headHeight: 1.65,
    headLocalYaw: 0,
    camLocalX: 0,
    camLocalZ: 0,
    hasValidXrPose: false,
    headsetResting: false,
    recenterPressed: false,
    confirmPressed: false,
    firePressed: false,
    actionPressed: false,
    actionHeld: false,
    aim: null,
    calibratePressed: false,
    comfortCyclePressed: false,
    snapTurnDelta: 0,
    xrActive: false,
  };
  (client as unknown as Internals).input.sample = () => input;

  const session: IntegrationSession = {
    host,
    client,
    clock,
    net,
    xr,
    input,
    waypoints: [],
    triggerNext: false,
    itemNext: false,
    fireNext: false,

    sim: (): SimState => (host as unknown as Internals).simState,
    player: (): PlayerState => (client as unknown as Internals).player,
    gap: (): number =>
      Math.hypot(session.sim().player.x - session.player().x, session.sim().player.z - session.player().z),

    advance(seconds: number): void {
      const steps = Math.round((seconds * 1000) / STEP_MS);
      for (let i = 0; i < steps; i += 1) {
        const now = clock.advance(STEP_MS);
        const due = net.queue.filter((m) => m.at <= now);
        net.queue = net.queue.filter((m) => m.at > now);
        for (const m of due) m.deliver();

        // Dirige le joueur vers le prochain point de passage.
        input.confirmPressed = session.triggerNext;
        session.triggerNext = false;
        input.actionPressed = session.itemNext;
        session.itemNext = false;
        input.firePressed = session.fireNext;
        session.fireNext = false;
        const target = session.waypoints[0];
        input.moveForward = 0;
        if (target) {
          const dx = target.x - session.player().x;
          const dz = target.z - session.player().z;
          if (Math.hypot(dx, dz) < 0.25) {
            session.waypoints.shift();
          } else {
            input.yaw = Math.atan2(-dx, -dz);
            input.moveForward = 1;
          }
        }

        const cb = hostFrame;
        cb?.(now);
        xr.frame?.(now);
      }
    },

    walkToExit(): void {
      const { maze } = session.sim();
      session.waypoints = findShortestPath(maze, maze.playerSpawn, maze.exitCell).map((c) =>
        gridToWorld(c.col, c.row, maze.cellSize),
      );
    },

    start(): void {
      net.connected = true;
      net.peers.host?.onPeerConnected?.('vr');
      net.peers.client?.onPeerConnected?.('host');
      session.advance(0.5);
      session.triggerNext = true;
      session.advance(0.5);
      expect(session.sim().status).toBe('playing');
      // Fantômes neutralisés par défaut : seul le réseau est testé.
      for (const g of session.sim().ghosts) g.stunRemaining = 1e9;
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      host.destroy();
      client.destroy();
      hostRoot.remove();
      clientRoot.remove();
      hostFrame = null;
      xr.frame = null;
      net.queue = [];
      net.peers = {};
      window.sessionStorage.clear();
      window.localStorage.clear();
      perfSpy.mockRestore();
      cryptoSpy.mockRestore();
      rafSpy.mockRestore();
      canvasSpy.mockRestore();
      if (harnessRegistry.current === binding) {
        harnessRegistry.current = null;
      }
    },
  };

  return session;
}

/** Choisit une cellule couloir d'où le téléporteur traverse un mur fixe vers le nord sans mécanisme parasite. */
function findTeleporterSpot(state: SimState): Vec2 | null {
  const { maze } = state;
  const crank = maze.gadgets?.crank ?? null;
  for (let row = maze.rows - 2; row > 2; row -= 1) {
    for (let col = 1; col < maze.cols - 1; col += 1) {
      if (
        maze.cells[row * maze.cols + col] !== 0 ||
        maze.cells[(row - 1) * maze.cols + col] !== 1 ||
        maze.cells[(row - 2) * maze.cols + col] !== 0
      ) {
        continue;
      }
      // Exclut les salles/portes dynamiques (vault/gate/sliders) en départ, mur et arrivée.
      if (
        isGadgetCell(maze, { col, row }) ||
        isGadgetCell(maze, { col, row: row - 1 }) ||
        isGadgetCell(maze, { col, row: row - 2 })
      ) {
        continue;
      }
      const spot = gridToWorld(col, row, maze.cellSize);
      // Exclut les emplacements d'où la touche E activerait la manivelle au lieu du téléporteur.
      if (crank) {
        const dx = crank.x - spot.x;
        const dz = crank.z - spot.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= CRANK_FOCUS_RANGE && -dz / Math.max(0.01, dist) >= CRANK_FOCUS_MIN_DOT) {
          continue;
        }
      }
      return spot;
    }
  }
  return null;
}

/** Choisit une direction cardinale dont la ligne de visée n'est pas interceptée par le digicode. */
function pickClearAimYaw(state: SimState, origin: Vec2, headHeight: number): number {
  const front = state.maze.gadgets?.vault?.front ?? null;
  const candidates = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
  if (!front || state.gadgets.vaultOpen) return 0;
  for (const yaw of candidates) {
    const ray = computeCameraRay(origin.x, headHeight, origin.z, yaw, 0);
    if (keypadKeyAt(ray, front) === null) return yaw;
  }
  return 0;
}

describe('Intégration hôte mobile ↔ client VR', () => {
  let session: IntegrationSession;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['performance', 'setTimeout', 'setInterval', 'clearInterval', 'clearTimeout', 'Date'],
    });
    session = createSession();
  });

  afterEach(() => {
    session.destroy();
    document.body.innerHTML = '';
    harnessRegistry.current = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reste synchronisé avec 100 ms de latence et 10 % de pertes, sans correction', () => {
    session.net.latencyMs = 100;
    session.net.loss = 0.1;
    session.start();
    session.walkToExit();
    session.advance(8);
    session.waypoints = [];
    session.advance(1);
    expect(session.gap()).toBeLessThan(0.02);
    expect(session.sim().poseEpoch).toBe(0);
    expect(session.sim().pellets.some((p) => p.collected)).toBe(true);
  });

  it.each([0.5, 1, 2])('se resynchronise après une coupure de %s s en pleine marche', (seconds) => {
    session.start();
    session.walkToExit();
    session.advance(1);
    session.net.cut = true;
    session.advance(seconds);
    session.net.cut = false;
    session.advance(1.5);
    session.waypoints = [];
    session.advance(1);
    expect(session.gap()).toBeLessThan(0.02);
  });

  it('survit au doigt posé sur le joueur puis à la marche qui suit', () => {
    session.start();
    session.walkToExit();
    session.sim().finger = {
      ...session.sim().finger,
      phase: 'active',
      x: session.player().x + 0.2,
      z: session.player().z,
    };
    session.advance(1);
    session.sim().finger.phase = 'idle';
    session.advance(2);
    session.waypoints = [];
    session.advance(1);
    expect(session.gap()).toBeLessThan(0.02);
  });

  it('survit au recul d’un contact fantôme avec 100 ms de latence', () => {
    session.net.latencyMs = 100;
    session.start();
    session.walkToExit();
    session.advance(1);
    const ghost = session.sim().ghosts[0];
    if (!ghost) throw new Error('fantôme absent');
    ghost.stunRemaining = 0;
    ghost.x = session.sim().player.x + 0.3;
    ghost.z = session.sim().player.z + 0.3;
    session.advance(0.1);
    expect(session.sim().player.lives).toBe(2);
    ghost.stunRemaining = 1e9;
    session.advance(2);
    session.waypoints = [];
    session.advance(1);
    expect(session.gap()).toBeLessThan(0.02);
  });

  it('ramène le client à la position hôte en cas de divergence impossible à rattraper', () => {
    session.start();
    const { maze } = session.sim();
    const exit = gridToWorld(maze.exitCell.col, maze.exitCell.row, maze.cellSize);
    session.player().x = exit.x;
    session.player().z = exit.z;
    session.advance(1.5);
    expect(session.sim().poseEpoch).toBe(1);
    expect(session.gap()).toBeLessThan(0.02);
    expect(Math.hypot(session.player().x - exit.x, session.player().z - exit.z)).toBeGreaterThan(5);
  });

  it('en casque : un pas réel déplace le joueur sans bouger le rig, et le recentrage aligne la vue', () => {
    session.start();
    Object.assign(session.input, { xrActive: true, hasValidXrPose: true, headLocalYaw: 0.7 });
    session.input.recenterPressed = true;
    session.advance(1 / 60);
    session.input.recenterPressed = false;
    session.advance(0.2);
    // Après recentrage, « devant » pointe vers le couloir de départ, donc sans mur.
    const yaw = session.player().yaw;
    const [rigYaw, rigX, rigZ] = session.xr.rig as [number, number, number];
    expect(yaw).toBeCloseTo(0.7 + rigYaw, 5);
    const before = { x: session.player().x, z: session.player().z };
    for (let i = 0; i < 50; i += 1) {
      // 1 m devant soi, exprimé dans le repère de la pièce.
      session.input.camLocalX -= Math.sin(0.7) * 0.02;
      session.input.camLocalZ -= Math.cos(0.7) * 0.02;
      session.advance(1 / 60);
    }
    expect(session.player().x - before.x).toBeCloseTo(-Math.sin(yaw), 2);
    expect(session.player().z - before.z).toBeCloseTo(-Math.cos(yaw), 2);
    expect(session.xr.rig[1] as number).toBeCloseTo(rigX, 2);
    expect(session.xr.rig[2] as number).toBeCloseTo(rigZ, 2);
    session.advance(0.3);
    expect(session.gap()).toBeLessThan(0.02);
    expect(session.sim().poseEpoch).toBe(0);
  });

  it('conserve le calibrage au démarrage et d’une manche à l’autre', () => {
    (session.client as unknown as { setStandingHeight(h: number): void }).setStandingHeight(1.2);
    session.start();
    expect(session.player().standingHeight).toBe(1.2);
    session.advance(0.5);
    expect(session.sim().player.standingHeight).toBe(1.2);
    document.querySelector<HTMLButtonElement>('#btn-restart')?.click();
    session.advance(0.5);
    expect(session.sim().roundId).toBe(2);
    expect(session.player().standingHeight).toBe(1.2);
  });

  it('ne construit le labyrinthe qu’une fois par manche et fige le joueur hors connexion', () => {
    session.start();
    expect(session.xr.mazeBuilds).toBe(1);
    session.walkToExit();
    session.advance(0.5);
    session.net.peers.client?.onPeerDisconnected?.('host');
    session.net.peers.host?.onPeerDisconnected?.('vr');
    session.net.connected = false;
    const at = { x: session.player().x, z: session.player().z };
    session.advance(1);
    expect({ x: session.player().x, z: session.player().z }).toEqual(at);
  });

  it('utilise un objet tenu de bout en bout (téléporteur) sans désynchroniser', () => {
    session.start();
    const spot = findTeleporterSpot(session.sim());
    if (!spot) throw new Error('aucune cellule de téléportation disponible');
    for (const p of [session.sim().player, session.player()]) Object.assign(p, spot);
    session.input.yaw = 0;
    session.advance(0.3);
    const before = session.player().z;
    session.sim().extras.heldItem = 'teleporter';
    session.advance(0.2);
    session.itemNext = true;
    session.advance(0.5);
    expect(before - session.player().z).toBeCloseTo(4, 1);
    expect(session.gap()).toBeLessThan(0.02);
    expect(session.sim().extras.heldItem).toBeNull();
  });

  it('tire au laser de bout en bout : munition consommée et fantôme immobilisé', () => {
    session.start();
    const target = session.sim().ghosts[0];
    if (!target) throw new Error('fantôme introuvable');
    const aimYaw = pickClearAimYaw(session.sim(), session.player(), session.input.headHeight);
    const forward = getForwardVector(aimYaw);
    const targetSpot = {
      x: session.player().x + forward.x * 0.9,
      z: session.player().z + forward.z * 0.9,
    };
    session.input.yaw = aimYaw;
    target.stunRemaining = 0;
    Object.assign(target, targetSpot);
    session.sim().player.invincibleRemaining = 1e9;

    // Sans munition, rien ne part.
    session.fireNext = true;
    session.advance(0.2);
    expect(target.stunRemaining).toBe(0);

    Object.assign(target, targetSpot);
    session.sim().extras.ammo = 2;
    session.input.yaw = aimYaw;
    session.advance(0.1);
    session.fireNext = true;
    session.advance(0.2);
    session.fireNext = true;
    session.advance(0.2);
    expect(session.sim().extras.ammo).toBe(0);
    expect(target.stunRemaining).toBeGreaterThan(5.4);
  });

  it('isole complètement deux sessions successives (aucune fuite de munitions, objet, file ou drapeaux)', () => {
    session.start();
    session.sim().extras.ammo = 5;
    session.sim().extras.heldItem = 'teleporter';
    session.net.latencyMs = 5000;
    session.advance(0.05);
    expect(session.net.queue.length).toBeGreaterThan(0);
    session.triggerNext = true;
    session.itemNext = true;
    session.fireNext = true;
    window.sessionStorage.setItem('fuite-session', '1');
    window.localStorage.setItem('fuite-local', '1');
    session.destroy();

    const second = createSession();
    session = second;
    expect(second.sim().extras.ammo).toBe(0);
    expect(second.sim().extras.heldItem).toBeNull();
    expect(second.net.queue).toHaveLength(0);
    expect(second.triggerNext).toBe(false);
    expect(second.itemNext).toBe(false);
    expect(second.fireNext).toBe(false);
    expect(second.xr.mazeBuilds).toBe(0);
    expect(second.clock.now()).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.localStorage.length).toBe(0);

    second.start();
    expect(second.gap()).toBeLessThan(0.02);
    expect(second.sim().extras.ammo).toBe(0);
    expect(second.sim().extras.heldItem).toBeNull();
  });

  it('n’utilise que l’horloge simulée injectée (jamais performance.now réel)', () => {
    const INJECTED_EPOCH_MS = 10_000_000;
    session.destroy();
    const clock = createSimClock(INJECTED_EPOCH_MS);
    const nowSpy = vi.spyOn(clock, 'now');
    session = createSession({ clock });

    expect(performance.now()).toBe(INJECTED_EPOCH_MS);
    expect(nowSpy).toHaveBeenCalled();

    session.net.latencyMs = 100;
    session.net.connected = true;
    session.net.peers.host?.onPeerConnected?.('vr');
    session.net.peers.client?.onPeerConnected?.('host');

    expect(session.net.queue.length).toBeGreaterThan(0);
    for (const msg of session.net.queue) {
      expect(msg.at).toBe(INJECTED_EPOCH_MS + 100);
    }

    // Avant l'échéance simulée (50 ms < 100 ms), la poignée de main n'est pas encore livrée.
    session.advance(0.05);
    expect(session.clock.now()).toBeCloseTo(INJECTED_EPOCH_MS + 50, 1);
    expect(session.xr.mazeBuilds).toBe(0);

    // Une fois l'échéance simulée franchie, les paquets sont livrés et horodatés sur l'horloge injectée.
    session.advance(0.06);
    expect(session.xr.mazeBuilds).toBe(1);
    session.triggerNext = true;
    session.advance(0.3);
    expect(session.net.snapshots.length).toBeGreaterThan(0);
    for (const snap of session.net.snapshots) {
      expect(snap.hostTimeMs).toBeGreaterThanOrEqual(INJECTED_EPOCH_MS);
    }
  });

  it('résiste aux graines pièges historiques (digicode au nord du spawn et salle fermée)', () => {
    // Graine 181 : digicode placé directement au nord du spawn joueur (échec laser historique).
    session.destroy();
    session = createSession({ seed: 181 });
    session.start();
    const target = session.sim().ghosts[0];
    if (!target) throw new Error('fantôme introuvable');
    const aimYaw = pickClearAimYaw(session.sim(), session.player(), session.input.headHeight);
    const forward = getForwardVector(aimYaw);
    const spot = { x: session.player().x + forward.x * 0.9, z: session.player().z + forward.z * 0.9 };
    session.input.yaw = aimYaw;
    target.stunRemaining = 0;
    Object.assign(target, spot);
    session.sim().player.invincibleRemaining = 1e9;
    session.sim().extras.ammo = 2;
    session.advance(0.1);
    session.fireNext = true;
    session.advance(0.2);
    session.fireNext = true;
    session.advance(0.2);
    expect(session.sim().extras.ammo).toBe(0);
    expect(target.stunRemaining).toBeGreaterThan(5.4);

    // Graines 22 et 38 : vault.room en départ (22) ou en arrivée (38) de la boucle naïve du téléporteur.
    for (const seed of [22, 38]) {
      session.destroy();
      session = createSession({ seed });
      session.start();
      const tpSpot = findTeleporterSpot(session.sim());
      if (!tpSpot) throw new Error(`aucune cellule de téléportation pour la graine ${seed}`);
      for (const p of [session.sim().player, session.player()]) Object.assign(p, tpSpot);
      session.input.yaw = 0;
      session.advance(0.3);
      const before = session.player().z;
      session.sim().extras.heldItem = 'teleporter';
      session.advance(0.2);
      session.itemNext = true;
      session.advance(0.5);
      expect(before - session.player().z).toBeCloseTo(4, 1);
      expect(session.gap()).toBeLessThan(0.02);
      expect(session.sim().extras.heldItem).toBeNull();
    }
  });
});
