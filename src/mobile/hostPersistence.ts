import type { KeyValueStorage } from '../ingame/comfort.ts';
import { ROOM_CODE_LENGTH } from '../sim/constants.ts';
import { applyGadgetCells } from '../sim/gadgetLayout.ts';
import { createLevelSimState, createSimState, createTutorialSimState } from '../sim/engine.ts';
import { parseLevel } from '../sim/levelFormat.ts';
import { normalizeRoomCode } from '../sim/rng.ts';
import { sanitizeTuning } from '../sim/tuning.ts';
import type { SimState, Vec2 } from '../sim/types.ts';

/** Version à incrémenter quand le générateur change : la carte est recréée depuis sa graine. */
export const SAVED_GAME_KEY = 'tapman.host.v4';
export const SAVED_GAME_MAX_AGE_MS = 30 * 60 * 1000;

type SavedState = Omit<SimState, 'maze' | 'pellets'> & {
  collected: boolean[];
  /** Positions courantes : le Voleur déplace des pastilles. */
  pelletPositions: Vec2[];
};

interface SavedGame {
  savedAtMs: number;
  roomCode: string;
  state: SavedState;
}

type SessionStore = KeyValueStorage & { removeItem?(key: string): void };

function getSessionStorage(): SessionStore | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** Sauvegarde la partie dans l'onglet (le labyrinthe est régénéré depuis la graine). */
export function saveGame(
  roomCode: string,
  state: SimState,
  storage: SessionStore | null = getSessionStorage(),
  nowMs = Date.now(),
): void {
  const { pellets, ...rest } = state;
  const saved: SavedGame = {
    savedAtMs: nowMs,
    roomCode,
    // `undefined` : la clé disparaît du JSON.
    state: {
      ...rest,
      maze: undefined,
      collected: pellets.map((p) => p.collected),
      pelletPositions: pellets.map(({ x, z }) => ({ x, z })),
    } as unknown as SavedState,
  };
  try {
    storage?.setItem(SAVED_GAME_KEY, JSON.stringify(saved));
  } catch {
    // Stockage plein ou interdit : la partie continue, sans reprise après rechargement.
  }
}

/**
 * Restaure la partie de cet onglet, ou `null` si absente, trop ancienne ou incompatible.
 * Une partie en cours revient en pause : elle reprend quand le joueur VR confirme.
 */
export function loadSavedGame(
  storage: SessionStore | null = getSessionStorage(),
  nowMs = Date.now(),
): { roomCode: string; state: SimState } | null {
  try {
    const raw = storage?.getItem(SAVED_GAME_KEY);
    if (!raw) return null;
    const { savedAtMs, roomCode: rawCode, state: saved } = JSON.parse(raw) as SavedGame;
    const age = nowMs - savedAtMs;
    if (!(age >= 0 && age <= SAVED_GAME_MAX_AGE_MS)) return null;
    const roomCode = normalizeRoomCode(rawCode);
    if (roomCode.length !== ROOM_CODE_LENGTH) return null;

    const { collected, pelletPositions, ...rest } = saved;
    const savedTuning = saved.tuning ? sanitizeTuning(saved.tuning) : undefined;
    const fresh = saved.tutorial
      ? createTutorialSimState(saved.roundId)
      : saved.custom
        ? createLevelSimState(parseLevel(saved.custom), saved.roundId, savedTuning)
        : createSimState(saved.seed, saved.roundId, savedTuning);
    if (collected.length !== fresh.pellets.length || saved.ghosts.length !== fresh.ghosts.length) {
      return null;
    }
    const state: SimState = {
      ...fresh,
      ...rest,
      level: fresh.level,
      tuning: fresh.tuning,
      player: { ...fresh.player, ...saved.player },
      finger: { ...fresh.finger, ...saved.finger, phase: 'idle', telegraphElapsed: 0 },
      extras: { ...fresh.extras, ...saved.extras },
      gadgets: { ...fresh.gadgets, ...saved.gadgets },
      pellets: fresh.pellets.map((p, i) => ({
        ...p,
        ...pelletPositions[i],
        collected: collected[i] === true,
      })),
      poseEpoch: saved.poseEpoch + 1,
    };
    applyGadgetCells(state.maze, state.gadgets);
    if (saved.finger.phase === 'overheated') state.finger.phase = 'overheated';
    if (state.status === 'playing' || state.status === 'ready') state.status = 'waiting';
    return { roomCode, state };
  } catch {
    return null;
  }
}

export function clearSavedGame(storage: SessionStore | null = getSessionStorage()): void {
  try {
    storage?.removeItem?.(SAVED_GAME_KEY);
  } catch {
    // Rien à nettoyer.
  }
}
