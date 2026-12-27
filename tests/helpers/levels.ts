import type { LevelPlan } from '../../src/sim/levelPlan.ts';
import type { GhostKind } from '../../src/sim/types.ts';

/** Niveau complet et constant : les tests d'un mécanisme ne dépendent pas de ce que tire la graine. */
export const FULL_PLAN: LevelPlan = {
  cols: 15,
  rows: 15,
  openness: 0.18,
  pelletCount: 36,
  ghosts: ['stalker', 'twin', 'twin', 'thief', 'mimic', 'specter', 'crawler'],
  incidents: ['blackout', 'lock', 'dark'],
  sliderCount: 3,
  hasGate: true,
};

const CASTS: readonly LevelPlan['ghosts'][] = [
  ['stalker', 'shy', 'balloon'],
  ['stalker', 'shy', 'crawler', 'electric', 'mimic'],
  ['stalker', 'blind', 'specter', 'thief', 'balloon'],
  ['shy', 'twin', 'twin', 'electric', 'blind'],
  FULL_PLAN.ghosts,
];

/** Niveau constant dont la distribution contient les fantômes demandés. */
export function planWith(kinds: readonly GhostKind[]): LevelPlan {
  const ghosts = CASTS.find((cast) => kinds.every((kind) => cast.includes(kind)));
  if (!ghosts) throw new Error(`Aucune distribution avec ${kinds.join(', ')}`);
  return { ...FULL_PLAN, ghosts };
}
