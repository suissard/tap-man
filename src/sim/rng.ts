import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from './constants.ts';
import type { Rng } from './types.ts';

/**
 * Générateur pseudo-aléatoire déterministe Mulberry32.
 * Remplace totalement Math.random dans la simulation.
 */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (max: number): number => {
    if (max <= 0) return 0;
    return Math.floor(next() * max);
  };

  const shuffle = <T>(items: T[]): T[] => {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = nextInt(i + 1);
      const tmp = items[i] as T;
      items[i] = items[j] as T;
      items[j] = tmp;
    }
    return items;
  };

  return { next, nextInt, shuffle };
}

/** Génère un code de salle de 4 caractères de façon déterministe à partir d'une graine. */
export function generateRoomCodeFromSeed(seed: number): string {
  const rng = createRng(seed);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    code += ROOM_CODE_ALPHABET.charAt(rng.nextInt(ROOM_CODE_ALPHABET.length));
  }
  return code;
}

/** Normalise un code de salle saisi par l'utilisateur. */
export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}
