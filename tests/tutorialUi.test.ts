// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import type { PlayerInputFrame } from '../src/ingame/input/types.ts';
import type { SimState } from '../src/sim/types.ts';

const view = vi.hoisted(() => ({ frame: null as ((now: number) => void) | null }));

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class {
    connect(): void {}
    leave(): void {}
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

import { InGameApp } from '../src/ingame/InGameApp.ts';
import { createInitialVrHudState, deriveVrHudView } from '../src/ingame/hudState.ts';
import { deriveLessonPrompt, deriveXrPrompt, wrapText } from '../src/ingame/xrPrompt.ts';
import { MobileApp } from '../src/mobile/MobileApp.ts';
import { buildModeUrl, parseTutorialFlag } from '../src/sessionPolicy.ts';
import { LESSONS, TUTORIAL_NAME, TUTORIAL_SEED } from '../src/sim/tutorial.ts';

const FRAME_MS = 1000 / 60;
const LAST = LESSONS.length - 1;
let nowMs = 0;
let hostFrame: ((now: number) => void) | null = null;
let app: { destroy(): void } | null = null;

beforeEach(() => {
  nowMs = 1000;
  hostFrame = null;
  view.frame = null;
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
  app?.destroy();
  app = null;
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

function get(root: HTMLElement, selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`${selector} introuvable`);
  return el;
}

const isHidden = (root: HTMLElement, id: string): boolean =>
  get(root, id).classList.contains('hidden');

describe('Tutoriel sur la carte', () => {
  const stateOf = (): SimState => (app as unknown as { simState: SimState }).simState;

  it('montre la consigne de chacun et passe les étapes une à une', () => {
    const root = mount();
    app = new MobileApp(root, false, 1, undefined, { ai: 'normal', tutorial: true });
    expect(stateOf().seed).toBe(TUTORIAL_SEED);
    advance(0.1);
    expect(isHidden(root, '#tutorial-card')).toBe(true);
    get(root, '#btn-ai-start').click();
    advance(0.2);

    const card = get(root, '#tutorial-card');
    for (const [i, lesson] of LESSONS.entries()) {
      expect(stateOf().tutorial?.step).toBe(i);
      expect(card.querySelector('.tuto-step')?.textContent).toBe(`${i + 1}/${LESSONS.length}`);
      expect(card.querySelector('.tuto-mine')?.textContent).toBe(lesson.hand);
      expect(card.querySelector('.tuto-theirs')?.textContent).toContain(lesson.runner);
      const skip = card.querySelector<HTMLElement>('.tuto-skip');
      // La dernière étape se joue : il faut sortir ensemble.
      expect(skip === null).toBe(i === LAST);
      skip?.click();
      advance(0.1);
    }

    stateOf().status = 'victory';
    advance(0.1);
    expect(isHidden(root, '#tutorial-card')).toBe(true);
    expect(root.textContent).toContain('Tutoriel terminé !');
    get(root, '#btn-restart-modal').click();
    expect(stateOf()).toMatchObject({ level: 1 });
    expect(stateOf().tutorial).toBeUndefined();
    expect(new URLSearchParams(window.location.search).has('tuto')).toBe(false);
  });

  it('reprend un tutoriel interrompu, mais recommence un tutoriel terminé', () => {
    const open = (): MobileApp =>
      new MobileApp(mount(), false, 1, undefined, { ai: 'normal', tutorial: true });
    app = open();
    get(document.body, '#btn-ai-start').click();
    advance(0.2);
    get(document.body, '.tuto-skip').click();
    advance(1.5);
    const reopen = (): void => {
      // Un rechargement garde la sauvegarde, que `destroy` efface.
      const saved = Object.entries({ ...window.sessionStorage });
      app?.destroy();
      for (const [key, value] of saved) window.sessionStorage.setItem(key, value);
      document.body.innerHTML = '';
      app = open();
    };
    reopen();
    expect(stateOf().tutorial?.step).toBe(1);

    stateOf().status = 'victory';
    advance(1.5);
    reopen();
    expect(stateOf()).toMatchObject({ status: 'waiting', tutorial: { step: 0 } });
  });

  it('se choisit et s’annule depuis le salon', () => {
    const root = mount();
    app = new MobileApp(root, false, 1);
    advance(0.1);
    expect(stateOf().tutorial).toBeUndefined();
    get(root, '#btn-tutorial').click();
    advance(0.1);
    expect(stateOf()).toMatchObject({ seed: TUTORIAL_SEED, status: 'waiting' });
    expect(isHidden(root, '#map-fields')).toBe(true);
    expect(new URLSearchParams(window.location.search).get('tuto')).toBe('1');
    get(root, '#btn-tutorial').click();
    advance(0.1);
    expect(stateOf().tutorial).toBeUndefined();
    expect(stateOf().level).toBe(1);
    expect(isHidden(root, '#map-fields')).toBe(false);
  });
});

describe('Tutoriel côté coureur', () => {
  it('affiche sa consigne avec la commande, et permet de passer avec une IA', () => {
    const root = mount();
    const runner = new InGameApp(root, '', true, { skill: 'normal', level: 1, seed: null, tutorial: true });
    app = runner;
    const still: PlayerInputFrame = {
      moveForward: 0, moveRight: 0, yaw: 0, pitch: 0, headHeight: 1.65, headLocalYaw: 0,
      camLocalX: 0, camLocalZ: 0, hasValidXrPose: false, headsetResting: false,
      recenterPressed: false, confirmPressed: false, firePressed: false, actionPressed: false,
      actionHeld: false, aim: null, calibratePressed: false, comfortCyclePressed: false,
      snapTurnDelta: 0, xrActive: false,
    };
    (runner as unknown as { input: { sample: () => PlayerInputFrame } }).input.sample = () => still;
    advance(0.3);
    expect(root.textContent).toContain('Tutoriel à deux — en attente');
    expect(isHidden(root, '#vr-tutorial')).toBe(true);
    get(root, '#btn-ready-screen').click();
    advance(0.3);

    const card = get(root, '#vr-tutorial');
    const first = LESSONS[0];
    if (!first) throw new Error('Aucune étape');
    expect(card.classList.contains('hidden')).toBe(false);
    expect(card.querySelector('.tuto-mine')?.textContent).toContain(first.runner);
    expect(card.querySelector('.tuto-theirs')?.textContent).toContain(first.hand);
    get(card, '.tuto-skip').click();
    advance(0.2);
    expect(card.querySelector('.tuto-step')?.textContent).toBe(`2/${LESSONS.length}`);
  });
});

describe('Consigne dans le casque', () => {
  it('s’affiche au début, s’efface, puis revient brièvement', () => {
    const at = (seconds: number) => deriveLessonPrompt(0, false, seconds, 'stick gauche');
    expect(at(1)?.body).toContain('(stick gauche)');
    expect(at(15)).toBeNull();
    expect(at(32)).not.toBeNull();
    expect(at(45)).toBeNull();
    expect(deriveLessonPrompt(0, true, 15, '')?.title).toBe('Réussi à deux !');
    expect(deriveLessonPrompt(LESSONS.length, false, 0, '')).toBeNull();
  });

  it('annonce le tutoriel avant le départ et à la fin', () => {
    const base = deriveVrHudView(createInitialVrHudState());
    const title = (patch: Partial<typeof base>): string | undefined =>
      deriveXrPrompt({
        view: { ...base, hasAuthoritativeState: true, level: 0, ...patch },
        connected: true, hostPaused: false, hostStale: false, calibrationRemaining: null,
        seated: false, mapLabel: null, toast: null, tutorial: true,
      })?.title;
    expect(title({ showReadyOverlay: true })).toBe(TUTORIAL_NAME);
    expect(title({ gameOverOverlay: 'victory' })).toBe('Tutoriel terminé !');
  });

  it('tient toujours sur trois lignes', () => {
    for (const [i] of LESSONS.entries()) {
      const body = deriveLessonPrompt(i, false, 0, 'clic droit maintenu')?.body ?? '';
      const lines = wrapText(body, 46);
      expect(lines.join(' ')).toBe(body);
      expect(lines.length, body).toBeLessThanOrEqual(3);
    }
  });
});

describe('Adresse du tutoriel', () => {
  it('porte le tutoriel dans le lien, et seulement quand il est demandé', () => {
    const flag = (url: string): boolean =>
      parseTutorialFlag(new URL(url, 'http://localhost').searchParams);
    expect(flag(buildModeUrl('mobile', { tutorial: true }))).toBe(true);
    expect(flag(buildModeUrl('mobile'))).toBe(false);
  });
});
