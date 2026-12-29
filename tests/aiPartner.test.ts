// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import type { PlayerInputFrame } from '../src/ingame/input/types.ts';
import type { ReliableMessage } from '../src/net/protocol.ts';
import type { SimState } from '../src/sim/types.ts';

const net = vi.hoisted(() => ({ connects: 0, leaves: 0 }));
const view = vi.hoisted(() => ({ frame: null as ((now: number) => void) | null }));

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class {
    connect(): void {
      net.connects += 1;
    }
    leave(): void {
      net.leaves += 1;
    }
    sendReliable(): void {}
    sendRealtime(): void {}
    getDiagnostics() {
      return { status: 'waiting_peer', detail: '', realtimeMode: 'pending', rttMs: null };
    }
  },
}));

vi.mock('../src/ingame/InGameScene.ts', () => ({
  InGameScene: class {
    renderer = {
      domElement: document.createElement('canvas'),
      setAnimationLoop: (cb: (now: number) => void) => {
        view.frame = cb;
      },
    };
    buildMaze(): void {}
    applySyncedState(): void {}
    refreshXrCamera(): void {}
    updateCameraPose(): void {}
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

import { AiHost } from '../src/ai/AiHost.ts';
import { InGameApp } from '../src/ingame/InGameApp.ts';
import { deriveXrPrompt } from '../src/ingame/xrPrompt.ts';
import { createInitialVrHudState, deriveVrHudView } from '../src/ingame/hudState.ts';
import { MobileApp, type MobileAppOptions } from '../src/mobile/MobileApp.ts';
import { PROTOCOL_VERSION } from '../src/net/protocol.ts';
import { describeSeed, getSeedLevel, listSeeds } from '../src/sim/difficulty.ts';
import { DEFAULT_TUNING } from '../src/sim/tuning.ts';

const FRAME_MS = 1000 / 60;
let nowMs = 0;
let hostFrame: ((now: number) => void) | null = null;

beforeEach(() => {
  nowMs = 1000;
  hostFrame = null;
  view.frame = null;
  net.connects = 0;
  net.leaves = 0;
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/?mode=mobile');
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    hostFrame = cb;
    return 1;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => createCanvas2DStub() as unknown as RenderingContext,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function advance(seconds: number): void {
  for (let i = 0; i < Math.round(seconds * 60); i += 1) {
    nowMs += FRAME_MS;
    vi.advanceTimersByTime(FRAME_MS);
    hostFrame?.(nowMs);
    view.frame?.(nowMs);
  }
}

function mount(): HTMLElement {
  const root = document.createElement('div');
  document.body.append(root);
  return root;
}

const click = (root: HTMLElement, id: string): void => root.querySelector<HTMLElement>(id)?.click();
const isHidden = (root: HTMLElement, id: string): boolean =>
  root.querySelector(id)?.classList.contains('hidden') ?? true;

describe('Tenir la carte avec un coureur IA', () => {
  let app: MobileApp | null = null;
  const start = (root: HTMLElement, options?: MobileAppOptions, level = 1): SimState => {
    app = new MobileApp(root, false, level, undefined, options);
    return stateOf();
  };
  const stateOf = (): SimState => (app as unknown as { simState: SimState }).simState;

  afterEach(() => {
    app?.destroy();
    app = null;
  });

  it('attend « Commencer », puis court sans réseau ni pause d’inactivité', () => {
    const root = mount();
    const state = start(root, { ai: 'normal', seed: 12 });
    expect(net.connects).toBe(0);
    expect(state).toMatchObject({ seed: 12, level: getSeedLevel(12), status: 'waiting' });
    advance(0.1);
    expect(isHidden(root, '#lobby-invite')).toBe(true);
    expect(root.querySelector('#btn-ai-start')?.textContent).toBe('Commencer');

    click(root, '#btn-ai-start');
    advance(8);
    expect(state.status).toBe('playing');
    expect(state.pellets.some((p) => p.collected)).toBe(true);
    expect(isHidden(root, '#lobby')).toBe(true);
    expect(root.querySelector('#net-badge')?.textContent).toBe('Coureur IA · Normal');
  });

  it('remplace le partenaire absent depuis le salon et s’en souvient dans l’adresse', () => {
    const root = mount();
    const state = start(root);
    expect(net.connects).toBe(1);
    const select = root.querySelector<HTMLSelectElement>('#ai-skill');
    if (!select) throw new Error('Choix du niveau introuvable');
    select.value = 'expert';
    click(root, '#btn-ai-start');
    expect(net.leaves).toBe(1);
    expect(state.status).toBe('playing');
    expect(new URLSearchParams(window.location.search).get('ai')).toBe('expert');
  });

  it('rejoue la carte imposée et repart aussitôt', () => {
    const root = mount();
    start(root, { ai: 'normal', seed: 12 });
    click(root, '#btn-restart');
    expect(stateOf()).toMatchObject({ seed: 12, roundId: 2, status: 'playing' });
  });

  it('choisit la carte dans le salon, par niveau ou par numéro', () => {
    const root = mount();
    start(root);
    advance(0.1);
    const field = <T extends HTMLElement>(id: string): T => {
      const el = root.querySelector<T>(id);
      if (!el) throw new Error(`${id} introuvable`);
      return el;
    };
    const open = (): void => {
      click(root, '#btn-map');
      expect(isHidden(root, '#map-overlay')).toBe(false);
    };
    const typeSeed = (value: string): void => {
      const input = field<HTMLInputElement>('#map-overlay [data-seed-input]');
      input.value = value;
      input.dispatchEvent(new Event('change'));
      advance(0.1);
    };
    expect(field('#map-name').textContent).toBe(describeSeed(stateOf().seed));

    // La fenêtre s'ouvre sur la carte en cours.
    open();
    expect(field('#map-overlay .map-tile[aria-pressed="true"]').dataset.seed).toBe(String(stateOf().seed));
    click(root, '#map-overlay [data-level="4"]');
    click(root, '#map-overlay [data-random]');
    advance(0.1);
    expect(isHidden(root, '#map-overlay')).toBe(true);
    expect(listSeeds(4)).toContain(stateOf().seed);
    expect(stateOf()).toMatchObject({ level: 4, status: 'waiting' });
    expect(new URLSearchParams(window.location.search).has('seed')).toBe(false);
    expect(field('#map-name').textContent).toBe(describeSeed(stateOf().seed));

    const [wanted] = listSeeds(2);
    open();
    click(root, '#map-overlay [data-level="2"]');
    click(root, `#map-overlay [data-seed="${wanted}"]`);
    advance(0.1);
    expect(stateOf()).toMatchObject({ seed: wanted, level: 2, status: 'waiting' });
    expect(new URLSearchParams(window.location.search).get('seed')).toBe(String(wanted));
    expect(field('#map-note').textContent).toMatch(/^Difficulté mesurée : \d+ sur 100$/);

    open();
    typeSeed('4000000000');
    expect(stateOf()).toMatchObject({ seed: 4_000_000_000, status: 'waiting' });
    expect(field('#map-note').textContent).toContain('estimée');
    expect(new URLSearchParams(window.location.search).get('seed')).toBe('4000000000');
    open();
    typeSeed('abc');
    expect(stateOf().seed).toBe(4_000_000_000);
    expect(field<HTMLInputElement>('#map-overlay [data-seed-input]').value).toBe('4000000000');
    click(root, '#btn-map-close');

    // Rejouée jusqu'à la victoire, puis le jeu reprend ses propres cartes.
    click(root, '#btn-restart');
    expect(stateOf().seed).toBe(4_000_000_000);
    const reached = stateOf().level;
    stateOf().status = 'victory';
    advance(0.1);
    expect(root.querySelector('#gameover-map')?.textContent).toContain('4000000000');
    click(root, '#btn-restart-modal');
    if (reached < 5) {
      expect(listSeeds(reached + 1)).toContain(stateOf().seed);
      expect(new URLSearchParams(window.location.search).has('seed')).toBe(false);
    }
  });

  it('ferme le choix de la carte quand la partie commence', () => {
    const root = mount();
    start(root, { ai: 'normal', seed: 12 });
    advance(0.1);
    click(root, '#btn-map');
    click(root, '#btn-ai-start');
    advance(0.1);
    expect(isHidden(root, '#map-overlay')).toBe(true);
  });

  it('affiche ce que dit le coureur par-dessus l’écran verrouillé', () => {
    const root = mount();
    const state = start(root, { ai: 'expert', seed: 12 });
    click(root, '#btn-ai-start');
    advance(0.5);
    expect(isHidden(root, '#ai-speech')).toBe(true);
    state.gadgets.incident = 'lock';
    state.gadgets.incidentRemaining = 30;
    state.gadgets.lock = {
      keys: [1, 2, 3, 4, 5, 6, 7, 8, 9], code: [4, 2, 7], progress: 0, tapKey: -1, tapAge: 0,
    };
    advance(3);
    expect(isHidden(root, '#ai-speech')).toBe(false);
    expect(root.querySelector('#ai-speech')?.textContent).toContain('4 2 7');
  });
});

describe('Courir avec une main IA', () => {
  const solo = { skill: 'normal', level: 1, seed: 12 } as const;

  function hostOf(app: InGameApp): { state: SimState } {
    return (app as unknown as { aiHost: { state: SimState } }).aiHost;
  }

  function still(app: InGameApp): PlayerInputFrame {
    const frame: PlayerInputFrame = {
      moveForward: 0, moveRight: 0, yaw: 0, pitch: 0, headHeight: 1.65, headLocalYaw: 0,
      camLocalX: 0, camLocalZ: 0, hasValidXrPose: false, headsetResting: false,
      recenterPressed: false, confirmPressed: false, firePressed: false, actionPressed: false,
      actionHeld: false, aim: null, calibratePressed: false, comfortCyclePressed: false,
      snapTurnDelta: 0, xrActive: false,
    };
    (app as unknown as { input: { sample: () => PlayerInputFrame } }).input.sample = () => frame;
    return frame;
  }

  it('démarre sans code, suit les pas du joueur et relance la partie elle-même', () => {
    const root = mount();
    const app = new InGameApp(root, '', false, solo);
    const input = still(app);
    advance(0.2);
    expect(net.connects).toBe(0);
    expect(isHidden(root, '#join-overlay')).toBe(true);
    expect(isHidden(root, '#vr-ready-overlay')).toBe(false);
    expect(root.querySelector('#vr-net')?.textContent).toBe('Main IA · Normal');
    expect(root.querySelector('#vr-ready-map')?.textContent).toBe(describeSeed(12));

    click(root, '#btn-ready-screen');
    advance(0.3);
    const { state } = hostOf(app);
    expect(state).toMatchObject({ seed: 12, status: 'playing' });

    const from = { x: state.player.x, z: state.player.z };
    let moved = 0;
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      input.yaw = yaw;
      input.moveForward = 1;
      advance(0.5);
      moved = Math.max(moved, Math.hypot(state.player.x - from.x, state.player.z - from.z));
    }
    expect(moved).toBeGreaterThan(0.5);
    input.moveForward = 0;

    state.player.lives = 1;
    state.player.invincibleRemaining = 0;
    const ghost = state.ghosts[0];
    if (!ghost) throw new Error('Aucun fantôme');
    for (let i = 0; i < 120 && state.status === 'playing'; i += 1) {
      Object.assign(ghost, { x: state.player.x, z: state.player.z, stunRemaining: 0 });
      advance(1 / 60);
    }
    expect(state.status).toBe('defeat');
    advance(0.2);
    expect(isHidden(root, '#vr-gameover-overlay')).toBe(false);
    expect(root.querySelector('#btn-next-round')?.textContent).toBe('Rejouer ce niveau');

    // La gâchette qui tirait encore ne doit pas passer l'écran de fin.
    input.confirmPressed = true;
    advance(1 / 60);
    expect(hostOf(app).state.roundId).toBe(1);
    input.confirmPressed = false;
    advance(2);
    input.confirmPressed = true;
    advance(1 / 60);
    input.confirmPressed = false;
    advance(0.2);
    expect(hostOf(app).state).toMatchObject({ roundId: 2, seed: 12, status: 'ready' });
    expect(isHidden(root, '#vr-gameover-overlay')).toBe(true);
    app.destroy();
  });

  it('se met en pause quand le coureur s’absente, puis reprend au même point', () => {
    const received: string[] = [];
    let ready = false;
    const host = new AiHost(
      { ...solo, tuning: DEFAULT_TUNING },
      {
        onPeerConnected: () => (ready = true),
        onReliableMessage: (msg) => received.push(msg.t),
      },
    );
    const { state } = host as unknown as { state: SimState };
    const send = (msg: ReliableMessage): void => {
      host.sendReliable(msg);
      advance(0.1);
    };
    host.connect();
    expect(ready).toBe(true);
    send({ v: PROTOCOL_VERSION, t: 'hello', role: 'sim', code: '' });
    expect(received).toEqual(['welcome']);
    // Une manche périmée est ignorée.
    send({ v: PROTOCOL_VERSION, t: 'vr_ready', roundId: 9, trigger: 'manual' });
    expect(state.status).toBe('ready');
    send({ v: PROTOCOL_VERSION, t: 'vr_ready', roundId: 1, trigger: 'manual' });
    expect(state.status).toBe('playing');
    send({ v: PROTOCOL_VERSION, t: 'vr_inactive', roundId: 1, reason: 'hidden' });
    const { tick } = state;
    advance(1);
    expect(state).toMatchObject({ status: 'waiting', tick });
    send({ v: PROTOCOL_VERSION, t: 'vr_ready', roundId: 1, trigger: 'manual' });
    expect(state.tick).toBeGreaterThan(tick);
    host.leave();
    const stoppedAt = state.tick;
    advance(1);
    expect(state.tick).toBe(stoppedAt);
  });

  it('en VR, propose de relancer soi-même', () => {
    const base = deriveVrHudView(createInitialVrHudState());
    const body = (isSolo: boolean) =>
      deriveXrPrompt({
        view: { ...base, hasAuthoritativeState: true, gameOverOverlay: 'victory' },
        connected: true, hostPaused: false, hostStale: false, calibrationRemaining: null,
        seated: false, mapLabel: null, toast: null, solo: isSolo,
      })?.body;
    expect(body(true)).toContain('gâchette');
    expect(body(false)).toContain('mobile');
  });
});
