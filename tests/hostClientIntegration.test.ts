// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerSessionCallbacks } from '../src/net/peerSession.ts';
import type { RealtimeMessage, ReliableMessage } from '../src/net/protocol.ts';
import type { PlayerState, SimState, Vec2 } from '../src/sim/types.ts';
import type { VrInputFrame } from '../src/vr/input.ts';

/**
 * Vrais `MobileApp` et `VrApp` reliés par un réseau simulé (latence, pertes, coupures).
 * Seuls WebGL et WebRTC sont remplacés.
 */
const net = vi.hoisted(() => ({
  latencyMs: 0,
  loss: 0,
  cut: false,
  dice: 0,
  connected: false,
  queue: [] as { at: number; deliver: () => void }[],
  peers: {} as Partial<Record<'host' | 'client', PeerSessionCallbacks>>,
}));
const xr = vi.hoisted(() => ({ frame: null as ((now: number) => void) | null, mazeBuilds: 0, rig: [] as unknown[] }));

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class {
    private readonly role: 'host' | 'client';
    constructor(role: 'host' | 'client', _code: string, callbacks: PeerSessionCallbacks) {
      this.role = role;
      net.peers[role] = callbacks;
    }
    connect(): void {}
    leave(): void {}
    getDiagnostics() {
      return {
        status: 'connected', detail: '', realtimeMode: 'unreliable-dc',
        rttMs: 1, relayOpenCount: 1, relayTotalCount: 1,
      };
    }
    private post(deliver: (peer: PeerSessionCallbacks) => void): void {
      const other = this.role === 'host' ? 'client' : 'host';
      net.queue.push({
        at: performance.now() + net.latencyMs,
        deliver: () => {
          const peer = net.peers[other];
          if (peer) deliver(peer);
        },
      });
    }
    sendRealtime(msg: RealtimeMessage): void {
      net.dice = (net.dice * 16807 + 11) % 2147483647;
      if (!net.connected || net.cut || net.dice / 2147483647 < net.loss) return;
      const copy = structuredClone(msg);
      this.post((peer) => peer.onRealtimeMessage?.(copy));
    }
    sendReliable(msg: ReliableMessage): void {
      if (!net.connected) return;
      const copy = structuredClone(msg);
      this.post((peer) => peer.onReliableMessage?.(copy));
    }
  },
}));

vi.mock('../src/vr/VrScene.ts', () => ({
  VrScene: class {
    renderer = {
      domElement: document.createElement('canvas'),
      setAnimationLoop: (cb: (now: number) => void) => {
        xr.frame = cb;
      },
    };
    camera = { position: { set: () => {} } };
    buildMaze(): void {
      xr.mazeBuilds += 1;
    }
    applySyncedState(): void {}
    refreshXrCamera(): void {}
    updateCameraPose(...args: unknown[]): void {
      xr.rig = args.slice(6, 9);
    }
    updateComfortVignette(): void {}
    updateStatusTint(): void {}
    updateXrHud(): void {}
    updateXrHudPose(): void {}
    updateXrPrompt(): void {}
    updateLaser(): void {}
    showLaserBeam(): void {}
    setXrHudVisible(): void {}
    render(): void {}
    dispose(): void {}
  },
}));

import { MobileApp } from '../src/mobile/MobileApp.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { findShortestPath } from '../src/sim/pathfinding.ts';
import { VrApp } from '../src/vr/VrApp.ts';

interface Internals {
  simState: SimState;
  player: PlayerState;
  input: { sample: () => VrInputFrame };
  calibratedHeight: number | null;
}

const STEP_MS = 1000 / 60;

describe('Intégration hôte mobile ↔ client VR', () => {
  let host: MobileApp;
  let client: VrApp;
  let hostFrame: FrameRequestCallback | null = null;
  let waypoints: Vec2[] = [];
  let input: VrInputFrame;
  let triggerNext = false;
  let itemNext = false;
  let fireNext = false;

  const sim = (): SimState => (host as unknown as Internals).simState;
  const player = (): PlayerState => (client as unknown as Internals).player;
  const gap = (): number =>
    Math.hypot(sim().player.x - player().x, sim().player.z - player().z);

  /** Dirige le joueur vers le prochain point de passage. */
  function steer(): void {
    input.triggerPressed = triggerNext;
    triggerNext = false;
    input.useItemPressed = itemNext;
    itemNext = false;
    input.firePressed = fireNext;
    fireNext = false;
    const target = waypoints[0];
    input.moveForward = 0;
    if (!target) return;
    const dx = target.x - player().x;
    const dz = target.z - player().z;
    if (Math.hypot(dx, dz) < 0.25) {
      waypoints.shift();
      return;
    }
    input.yaw = Math.atan2(-dx, -dz);
    input.moveForward = 1;
  }

  function advance(seconds: number): void {
    for (let i = 0; i < Math.round((seconds * 1000) / STEP_MS); i += 1) {
      vi.advanceTimersByTime(STEP_MS);
      const now = performance.now();
      const due = net.queue.filter((m) => m.at <= now);
      net.queue = net.queue.filter((m) => m.at > now);
      for (const m of due) m.deliver();
      steer();
      const cb = hostFrame;
      cb?.(now);
      xr.frame?.(now);
    }
  }

  function walkToExit(): void {
    const { maze } = sim();
    waypoints = findShortestPath(maze, maze.playerSpawn, maze.exitCell).map((c) =>
      gridToWorld(c.col, c.row, maze.cellSize),
    );
  }

  function start(): void {
    net.connected = true;
    net.peers.host?.onPeerConnected?.('vr');
    net.peers.client?.onPeerConnected?.('host');
    advance(0.5);
    triggerNext = true;
    advance(0.5);
    expect(sim().status).toBe('playing');
    // Fantômes neutralisés par défaut : seul le réseau est testé.
    for (const g of sim().ghosts) g.stunRemaining = 1e9;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'setInterval', 'clearInterval', 'clearTimeout', 'Date'] });
    Object.assign(net, { latencyMs: 40, loss: 0, cut: false, dice: 12345, connected: false, queue: [], peers: {} });
    xr.mazeBuilds = 0;
    waypoints = [];
    window.sessionStorage.clear();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      hostFrame = cb;
      return 1;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => new Proxy({}, { get: () => () => {}, set: () => true }) as unknown as RenderingContext,
    );
    const hostRoot = document.createElement('div');
    const clientRoot = document.createElement('div');
    document.body.append(hostRoot, clientRoot);
    host = new MobileApp(hostRoot);
    client = new VrApp(clientRoot, 'sim', 'ABCD');
    // Le code saisi doit être celui de l'hôte (vérifié à la poignée de main).
    const code = (host as unknown as { roomCode: string }).roomCode;
    (client as unknown as { connectedCode: string }).connectedCode = code;
    input = {
      moveForward: 0, moveRight: 0, yaw: 0, pitch: 0, headHeight: 1.65,
      headLocalYaw: 0, camLocalX: 0, camLocalZ: 0, hasValidXrPose: false,
      headsetResting: false, recenterPressed: false,
      triggerPressed: false, firePressed: false, useItemPressed: false, aim: null, calibratePressed: false, comfortCyclePressed: false,
      snapTurnDelta: 0, xrActive: false,
    };
    (client as unknown as Internals).input.sample = () => input;
  });

  afterEach(() => {
    host.destroy();
    client.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reste synchronisé avec 100 ms de latence et 10 % de pertes, sans correction', () => {
    net.latencyMs = 100;
    net.loss = 0.1;
    start();
    walkToExit();
    advance(8);
    waypoints = [];
    advance(1);
    expect(gap()).toBeLessThan(0.02);
    expect(sim().poseEpoch).toBe(0);
    expect(sim().pellets.some((p) => p.collected)).toBe(true);
  });

  it.each([0.5, 1, 2])('se resynchronise après une coupure de %s s en pleine marche', (seconds) => {
    start();
    walkToExit();
    advance(1);
    net.cut = true;
    advance(seconds);
    net.cut = false;
    advance(1.5);
    waypoints = [];
    advance(1);
    expect(gap()).toBeLessThan(0.02);
  });

  it('survit au doigt posé sur le joueur puis à la marche qui suit', () => {
    start();
    walkToExit();
    sim().finger = { ...sim().finger, phase: 'active', x: player().x + 0.2, z: player().z };
    advance(1);
    sim().finger.phase = 'idle';
    advance(2);
    waypoints = [];
    advance(1);
    expect(gap()).toBeLessThan(0.02);
  });

  it('survit au recul d’un contact fantôme avec 100 ms de latence', () => {
    net.latencyMs = 100;
    start();
    walkToExit();
    advance(1);
    const ghost = sim().ghosts[0];
    if (!ghost) throw new Error('fantôme absent');
    ghost.stunRemaining = 0;
    ghost.x = sim().player.x + 0.3;
    ghost.z = sim().player.z + 0.3;
    advance(0.1);
    expect(sim().player.lives).toBe(2);
    ghost.stunRemaining = 1e9;
    advance(2);
    waypoints = [];
    advance(1);
    expect(gap()).toBeLessThan(0.02);
  });

  it('ramène le client à la position hôte en cas de divergence impossible à rattraper', () => {
    start();
    const { maze } = sim();
    const exit = gridToWorld(maze.exitCell.col, maze.exitCell.row, maze.cellSize);
    player().x = exit.x;
    player().z = exit.z;
    advance(1.5);
    expect(sim().poseEpoch).toBe(1);
    expect(gap()).toBeLessThan(0.02);
    expect(Math.hypot(player().x - exit.x, player().z - exit.z)).toBeGreaterThan(5);
  });

  it('en casque : un pas réel déplace le joueur sans bouger le rig, et le recentrage aligne la vue', () => {
    start();
    Object.assign(input, { xrActive: true, hasValidXrPose: true, headLocalYaw: 0.7 });
    input.recenterPressed = true;
    advance(1 / 60);
    input.recenterPressed = false;
    advance(0.2);
    // Après recentrage, « devant » pointe vers le couloir de départ, donc sans mur.
    const yaw = player().yaw;
    const [rigYaw, rigX, rigZ] = xr.rig as [number, number, number];
    expect(yaw).toBeCloseTo(0.7 + rigYaw, 5);
    const before = { x: player().x, z: player().z };
    for (let i = 0; i < 50; i += 1) {
      // 1 m devant soi, exprimé dans le repère de la pièce.
      input.camLocalX -= Math.sin(0.7) * 0.02;
      input.camLocalZ -= Math.cos(0.7) * 0.02;
      advance(1 / 60);
    }
    expect(player().x - before.x).toBeCloseTo(-Math.sin(yaw), 2);
    expect(player().z - before.z).toBeCloseTo(-Math.cos(yaw), 2);
    expect(xr.rig[1] as number).toBeCloseTo(rigX, 2);
    expect(xr.rig[2] as number).toBeCloseTo(rigZ, 2);
    advance(0.3);
    expect(gap()).toBeLessThan(0.02);
    expect(sim().poseEpoch).toBe(0);
  });

  it('conserve le calibrage au démarrage et d’une manche à l’autre', () => {
    (client as unknown as { setStandingHeight(h: number): void }).setStandingHeight(1.2);
    start();
    expect(player().standingHeight).toBe(1.2);
    advance(0.5);
    expect(sim().player.standingHeight).toBe(1.2);
    document.querySelector<HTMLButtonElement>('#btn-restart')?.click();
    advance(0.5);
    expect(sim().roundId).toBe(2);
    expect(player().standingHeight).toBe(1.2);
  });

  it('ne construit le labyrinthe qu’une fois par manche et fige le joueur hors connexion', () => {
    start();
    expect(xr.mazeBuilds).toBe(1);
    walkToExit();
    advance(0.5);
    net.peers.client?.onPeerDisconnected?.('host');
    net.peers.host?.onPeerDisconnected?.('vr');
    net.connected = false;
    const at = { x: player().x, z: player().z };
    advance(1);
    expect({ x: player().x, z: player().z }).toEqual(at);
  });

  it('utilise un objet tenu de bout en bout (téléporteur) sans désynchroniser', () => {
    start();
    const { maze } = sim();
    // Cherche une cellule d'où le téléporteur peut traverser un mur vers le nord.
    for (let row = maze.rows - 2; row > 2; row -= 1) {
      const col = [...Array(maze.cols).keys()].find(
        (c) =>
          maze.cells[row * maze.cols + c] === 0 &&
          maze.cells[(row - 1) * maze.cols + c] === 1 &&
          maze.cells[(row - 2) * maze.cols + c] === 0,
      );
      if (col === undefined) continue;
      const spot = gridToWorld(col, row, maze.cellSize);
      for (const p of [sim().player, player()]) Object.assign(p, spot);
      break;
    }
    input.yaw = 0;
    advance(0.3);
    const before = player().z;
    sim().extras.heldItem = 'teleporter';
    advance(0.2);
    itemNext = true;
    advance(0.5);
    expect(before - player().z).toBeCloseTo(4, 1);
    expect(gap()).toBeLessThan(0.02);
    expect(sim().extras.heldItem).toBeNull();
  });

  it('tire au laser de bout en bout : munition consommée et fantôme immobilisé', () => {
    start();
    const target = sim().ghosts[0];
    if (!target) throw new Error('fantôme introuvable');
    target.stunRemaining = 0;
    Object.assign(target, { x: player().x, z: player().z - 0.9 });
    sim().player.invincibleRemaining = 1e9;

    // Sans munition, rien ne part.
    fireNext = true;
    advance(0.2);
    expect(target.stunRemaining).toBe(0);

    Object.assign(target, { x: player().x, z: player().z - 0.9 });
    sim().extras.ammo = 2;
    input.yaw = 0;
    advance(0.1);
    fireNext = true;
    advance(0.2);
    fireNext = true;
    advance(0.2);
    expect(sim().extras.ammo).toBe(0);
    expect(target.stunRemaining).toBeGreaterThan(5.4);
  });
});
