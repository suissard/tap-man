import { SLIDER_COUNT } from './constants.ts';
import { createRng } from './rng.ts';
import type { GhostKind, IncidentKind } from './types.ts';

/** Composition d'un niveau : tout ce que la graine décide avant de tracer les murs. */
export interface LevelPlan {
  /** Dimensions en cellules, toujours impaires. */
  cols: number;
  rows: number;
  /** Part des murs internes ouverts : peu d'ouvertures, donc plus de culs-de-sac. */
  openness: number;
  pelletCount: number;
  ghosts: readonly GhostKind[];
  /** Pannes possibles en cours de partie. */
  incidents: readonly IncidentKind[];
  sliderCount: number;
  /** Porte à double interrupteur. */
  hasGate: boolean;
}

const SIZES = [13, 15, 17] as const;
const PELLET_COUNTS = [24, 30, 36, 42, 48] as const;
const MIN_GHOSTS = 2;
const MAX_GHOSTS = 7;

/** Fantômes visibles dès le départ sur la carte : chaque niveau en compte au moins un. */
const OPEN_KINDS: readonly GhostKind[] = ['stalker', 'shy', 'crawler', 'electric', 'balloon', 'blind'];
const SPECIAL_KINDS: readonly GhostKind[] = ['specter', 'mimic', 'thief', 'twin'];

/**
 * Déduit d'une graine la composition complète d'un niveau. Fonction pure : l'hôte et le coureur
 * obtiennent le même niveau à partir du seul nombre échangé.
 *
 * Toute modification ici, dans `maze.ts` ou dans `gadgetLayout.ts` change les cartes de toutes les
 * graines : incrémenter `PROTOCOL_VERSION` et refaire le catalogue (`npm run maps:catalog`).
 */
export function planLevel(seed: number): LevelPlan {
  const rng = createRng((seed ^ 0x2c1b3c6d) >>> 0);
  const pick = <T>(items: readonly T[]): T => items[rng.nextInt(items.length)] as T;
  // Une intensité commune rend certaines graines franchement douces et d'autres franchement rudes.
  const intensity = rng.next();

  const cols = pick(SIZES);
  const rows = pick(SIZES);
  const openness = 0.08 + 0.26 * rng.next();
  const pelletCount = pick(PELLET_COUNTS);

  const slots = Math.min(
    MAX_GHOSTS,
    MIN_GHOSTS + Math.round((MAX_GHOSTS - MIN_GHOSTS) * (0.75 * intensity + 0.25 * rng.next())),
  );
  const ghosts: GhostKind[] = [pick(OPEN_KINDS)];
  const pool = rng.shuffle([...OPEN_KINDS, ...SPECIAL_KINDS].filter((kind) => kind !== ghosts[0]));
  for (const kind of pool) {
    // Les Jumeaux vont toujours par deux.
    const size = kind === 'twin' ? 2 : 1;
    if (ghosts.length + size > slots) continue;
    for (let i = 0; i < size; i += 1) ghosts.push(kind);
  }

  const incidents: IncidentKind[] = ['blackout'];
  if (rng.next() < 0.35 + 0.5 * intensity) incidents.push('lock');
  if (rng.next() < 0.2 + 0.5 * intensity) incidents.push('dark');

  return {
    cols,
    rows,
    openness,
    pelletCount,
    ghosts,
    incidents,
    sliderCount: rng.nextInt(SLIDER_COUNT + 1),
    hasGate: rng.next() < 0.6,
  };
}
