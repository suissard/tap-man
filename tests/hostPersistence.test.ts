import { beforeEach, describe, expect, it } from 'vitest';
import {
  SAVED_GAME_KEY,
  SAVED_GAME_MAX_AGE_MS,
  loadSavedGame,
  saveGame,
} from '../src/mobile/hostPersistence.ts';
import { buildIceConfig } from '../src/net/peerSession.ts';
import { createSimState, stepSimulation } from '../src/sim/engine.ts';

class MemoryStorage {
  readonly data = new Map<string, string>();
  getItem = (key: string): string | null => this.data.get(key) ?? null;
  setItem = (key: string, value: string): void => void this.data.set(key, value);
  removeItem = (key: string): void => void this.data.delete(key);
}

describe('Reprise de la partie après rechargement du mobile', () => {
  let storage: MemoryStorage;
  beforeEach(() => {
    storage = new MemoryStorage();
  });

  it('restaure salle, progression et fantômes, en pause', () => {
    const state = createSimState(77, 4);
    state.status = 'playing';
    for (let i = 0; i < 120; i += 1) stepSimulation(state, 1 / 60);
    state.player.lives = 2;
    state.finger.phase = 'active';
    (state.pellets[3] as { collected: boolean }).collected = true;
    saveGame('F8K2', state, storage, 1000);
    expect(storage.data.get(SAVED_GAME_KEY)).not.toContain('"maze"');

    const loaded = loadSavedGame(storage, 2000);
    expect(loaded?.roomCode).toBe('F8K2');
    expect(loaded?.state).toMatchObject({ roundId: 4, level: state.level, status: 'waiting', poseEpoch: 1 });
    expect(loaded?.state.tick).toBe(state.tick);
    expect(loaded?.state.player.lives).toBe(2);
    expect(loaded?.state.finger.phase).toBe('idle');
    expect(loaded?.state.maze.cells).toEqual(state.maze.cells);
    expect(loaded?.state.pellets).toEqual(state.pellets);
    expect(loaded?.state.ghosts).toEqual(state.ghosts);
  });

  it('ignore une sauvegarde absente, périmée ou corrompue', () => {
    expect(loadSavedGame(storage, 0)).toBeNull();
    saveGame('F8K2', createSimState(1), storage, 0);
    expect(loadSavedGame(storage, SAVED_GAME_MAX_AGE_MS + 1)).toBeNull();
    for (const raw of ['{', '{}', '{"savedAtMs":0,"roomCode":"<b>","state":{}}']) {
      storage.setItem(SAVED_GAME_KEY, raw);
      expect(loadSavedGame(storage, 1)).toBeNull();
    }
  });
});

describe('Configuration ICE', () => {
  it('n’ajoute un TURN que s’il est configuré', () => {
    expect(buildIceConfig({}).iceServers).toHaveLength(2);
    const turn = buildIceConfig({
      VITE_TURN_URL: 'turn:a.example:3478, turns:a.example:5349',
      VITE_TURN_USERNAME: 'u',
      VITE_TURN_CREDENTIAL: 'p',
    }).iceServers?.[2];
    expect(turn).toEqual({
      urls: ['turn:a.example:3478', 'turns:a.example:5349'],
      username: 'u',
      credential: 'p',
    });
  });
});
