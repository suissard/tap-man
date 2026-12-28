// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import type { ReliableMessage } from '../src/net/protocol.ts';
import type { MazeData, SimState } from '../src/sim/types.ts';

const seen = vi.hoisted(() => ({
  sent: [] as unknown[],
  mazes: [] as unknown[],
  frame: null as ((now: number) => void) | null,
}));

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class {
    connect(): void {}
    leave(): void {}
    sendReliable(message: unknown): void {
      seen.sent.push(message);
    }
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
      xr: { getSession: () => null },
      setAnimationLoop: (frame: (now: number) => void) => {
        seen.frame = frame;
      },
    };
    buildMaze(maze: unknown): void {
      seen.mazes.push(maze);
    }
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
import { MobileApp, type MobileAppOptions } from '../src/mobile/MobileApp.ts';
import { loadSavedGame, saveGame } from '../src/mobile/hostPersistence.ts';
import {
  buildHostSnapshot,
  createRestartEvent,
  createWelcomeMessage,
  decodeProtocolMessage,
  encodeProtocolMessage,
} from '../src/net/protocol.ts';
import { savePlayerLevel } from '../src/levels/levelStore.ts';
import { buildModeUrl, parseAppMode } from '../src/sessionPolicy.ts';
import { createLevelSimState } from '../src/sim/engine.ts';
import { contentFromSeed } from '../src/sim/level.ts';
import { packFull, packOverlay, type LevelFile } from '../src/sim/levelFormat.ts';
import { DEFAULT_TUNING } from '../src/sim/tuning.ts';

/** Carte 7, avec trois pastilles de moins. */
function makeLevel(name = 'Essai'): LevelFile {
  const base = contentFromSeed(7);
  return packOverlay(name, base, { ...base, pellets: base.pellets.slice(3) });
}
const PELLETS = contentFromSeed(7).pellets.length - 3;

beforeEach(() => {
  seen.sent = [];
  seen.mazes = [];
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/?mode=mobile');
  vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createCanvas2DStub() as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Niveau personnalisé sur le réseau', () => {
  const level = makeLevel();
  const state = createLevelSimState(level);
  const snapshot = buildHostSnapshot(state, 1, false, 10);
  const welcome = { seed: 7, code: 'ABCD', roundId: 1, paused: false, snapshot };

  it('voyage dans l’accueil et la nouvelle manche, calque ou niveau complet', () => {
    for (const custom of [level, packFull('Entier', contentFromSeed(7))]) {
      for (const message of [
        createWelcomeMessage({ ...welcome, custom }),
        createRestartEvent({ seed: 7, roundId: 1, snapshot, custom }),
      ]) {
        expect(decodeProtocolMessage(encodeProtocolMessage(message))).toEqual(message);
      }
    }
  });

  it('est refusé s’il est illisible ou ne correspond pas à la carte annoncée', () => {
    const decode = (message: unknown): unknown =>
      decodeProtocolMessage(encodeProtocolMessage(message as ReliableMessage));
    const message = createWelcomeMessage({ ...welcome, custom: level });
    expect(decode({ ...message, seed: 8 })).toBeNull();
    expect(decode({ ...message, custom: { ...level, changes: { walls: 'tous' } } })).toBeNull();
    expect(decode({ ...message, custom: null })).toBeNull();
  });
});

describe('Partie sur un niveau personnalisé', () => {
  const stateOf = (app: MobileApp): SimState => (app as unknown as { simState: SimState }).simState;
  const mount = (options: MobileAppOptions): { app: MobileApp; root: HTMLElement } => {
    const root = document.createElement('div');
    document.body.append(root);
    return { root, app: new MobileApp(root, false, 1, undefined, options) };
  };

  it('reprend après un rechargement, avec les cases du calque', () => {
    const state = createLevelSimState(makeLevel(), 3);
    saveGame('F8K2', state, sessionStorage, 1000);
    const loaded = loadSavedGame(sessionStorage, 2000)?.state;
    expect(loaded?.pellets).toEqual(state.pellets);
    expect(loaded?.custom).toEqual(state.custom);
    expect(loaded?.maze.key).toBe(state.maze.key);
  });

  it('une partie reprend si le niveau est inchangé, et repart s’il a été retouché', () => {
    const open = (level: LevelFile): number => {
      const { app } = mount({ custom: { id: 'a', level } });
      const { roundId } = stateOf(app);
      app.destroy();
      return roundId;
    };
    saveGame('F8K2', createLevelSimState(makeLevel(), 5));
    expect(open(makeLevel())).toBe(5);
    saveGame('F8K2', createLevelSimState(makeLevel(), 5));
    const base = contentFromSeed(7);
    expect(open(packOverlay('Essai', base, { ...base, pellets: base.pellets.slice(4) }))).not.toBe(5);
  });

  it('la carte rejoue le même niveau, même après une victoire, et l’envoie au coureur', () => {
    const { app, root } = mount({ custom: { id: 'a', level: makeLevel() } });
    const state = stateOf(app);
    expect(state.pellets).toHaveLength(PELLETS);
    state.status = 'victory';
    root.querySelector<HTMLElement>('#btn-restart-modal')?.click();
    expect(stateOf(app).roundId).toBe(state.roundId + 1);
    expect(stateOf(app).custom).toEqual(makeLevel());
    expect(seen.sent.at(-1)).toMatchObject({ t: 'restart_evt', custom: makeLevel() });
    expect(new URL(window.location.href).searchParams.get('custom')).toBe('a');
    app.destroy();
  });

  it('le menu « Mes niveaux » charge un niveau, et y renoncer rend une carte du jeu', () => {
    savePlayerLevel('a', makeLevel('Le mien'));
    const { app, root } = mount({ seed: 12 });
    const select = root.querySelector<HTMLSelectElement>('#map-custom');
    if (!select) throw new Error('Menu absent');
    select.value = 'a';
    select.dispatchEvent(new Event('change'));
    expect(stateOf(app).custom?.name).toBe('Le mien');
    select.value = '';
    select.dispatchEvent(new Event('change'));
    expect(stateOf(app).custom).toBeUndefined();
    expect(new URL(window.location.href).searchParams.has('custom')).toBe(false);
    app.destroy();
  });

  it('l’IA qui tient la carte l’annonce et le rejoue', () => {
    const messages: ReliableMessage[] = [];
    const host = new AiHost(
      { skill: 'normal', level: 1, seed: null, custom: makeLevel(), tuning: DEFAULT_TUNING },
      { onReliableMessage: (message) => messages.push(message) },
    );
    (host as unknown as { state: SimState }).state.status = 'victory';
    host.nextRound();
    expect(messages.at(-1)).toMatchObject({ t: 'restart_evt', roundId: 2, custom: makeLevel() });
  });

  it('le coureur construit la carte modifiée et lit le nom du niveau', async () => {
    let nowMs = performance.now();
    const root = document.createElement('div');
    document.body.append(root);
    const app = new InGameApp(root, '', false, { skill: 'normal', level: 1, seed: null, custom: makeLevel() });
    await vi.waitFor(() => {
      seen.frame?.((nowMs += 20));
      expect(seen.mazes).toHaveLength(1);
      expect(root.textContent).toContain('Essai');
    });
    expect((seen.mazes[0] as MazeData).pelletCells).toHaveLength(PELLETS);
    app.destroy();
  });
});

describe('Adresses', () => {
  it('ouvrent l’éditeur, et le niveau l’emporte sur la carte', () => {
    expect(parseAppMode(new URLSearchParams('mode=edit'))).toBe('edit');
    const url = buildModeUrl('play', { ai: 'normal', seed: 12, custom: 'jeu-01' });
    expect(url).toContain('custom=jeu-01');
    expect(url).not.toContain('seed=');
  });
});
