import type { SimState } from './types.ts';

/**
 * Bruit entendu par les Aveugles situés à moins de `range` mètres.
 * Avec `hold`, il retient leur attention : les bruits ordinaires sont ignorés pendant ce temps.
 */
export function emitNoise(state: SimState, x: number, z: number, range: number, hold = 0): void {
  for (const ghost of state.ghosts) {
    if (ghost.kind !== 'blind' || Math.hypot(ghost.x - x, ghost.z - z) > range) continue;
    if (hold <= 0 && (ghost.heardHold ?? 0) > 0) continue;
    ghost.heardX = x;
    ghost.heardZ = z;
    ghost.heardHold = hold;
    ghost.moodTimer = undefined;
  }
}
