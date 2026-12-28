import { MAX_LEVEL } from './constants.ts';
import { planOfContent } from './level.ts';
import { UNNAMED_LEVEL, resolveLevel, type LevelFile } from './levelFormat.ts';
import { planLevel, type LevelPlan } from './levelPlan.ts';
import { ESTIMATE_WEIGHTS, SEED_CATALOG } from './seedCatalog.ts';

/** Difficulté d'une graine, de 0 (aucune vie perdue) à 100 (rien ramassé). */
export interface SeedRating {
  difficulty: number;
  /** Palier de 1 à `MAX_LEVEL`. */
  level: number;
  /** Vrai si l'IA a joué cette graine ; faux si la note est déduite de sa composition. */
  measured: boolean;
}

/** Difficulté à partir de laquelle commencent les niveaux 2, 3, 4 et 5. */
const LEVEL_BOUNDS = [8, 18, 30, 45] as const;

/** Murs coulissants ou double interrupteur : des mécanismes à découvrir après le niveau 1. */
export function hasComplexGadgets(plan: LevelPlan): boolean {
  return plan.sliderCount > 0 || plan.hasGate;
}

/** Palier d'une carte : sa difficulté, et jamais le niveau 1 si elle a des mécanismes complexes. */
export function getLevel(difficulty: number, plan: LevelPlan): number {
  const level = 1 + LEVEL_BOUNDS.filter((bound) => difficulty >= bound).length;
  return hasComplexGadgets(plan) ? Math.max(2, level) : level;
}

const measuredRatings = new Map(
  SEED_CATALOG.map(([seed, difficulty]): [number, SeedRating] => [
    seed,
    { difficulty, level: getLevel(difficulty, planLevel(seed)), measured: true },
  ]),
);

/** Caractéristiques d'un niveau qui expliquent sa difficulté, pour l'estimation. */
export function getPlanFeatures(plan: LevelPlan): Record<string, number> {
  const features: Record<string, number> = {
    base: 1,
    area: (plan.cols * plan.rows) / 100,
    openness: plan.openness,
    pellets: plan.pelletCount / 10,
    sliders: plan.sliderCount,
    gate: plan.hasGate ? 1 : 0,
  };
  for (const kind of new Set(plan.ghosts)) features[kind] = 1;
  for (const kind of plan.incidents) features[kind] = 1;
  return features;
}

function estimateDifficulty(plan: LevelPlan): number {
  const total = Object.entries(getPlanFeatures(plan)).reduce(
    (sum, [name, value]) => sum + value * (ESTIMATE_WEIGHTS[name] ?? 0),
    0,
  );
  return Math.max(0, Math.min(100, Math.round(total)));
}

/** Difficulté d'une graine : mesurée si elle est au catalogue, estimée sinon. */
export function rateSeed(seed: number): SeedRating {
  return measuredRatings.get(seed >>> 0) ?? ratePlan(planLevel(seed));
}

/** Un niveau personnalisé n'a jamais été joué par l'IA : sa difficulté est toujours estimée. */
export function rateLevel(level: LevelFile): SeedRating {
  return ratePlan(planOfContent(resolveLevel(level)));
}

function ratePlan(plan: LevelPlan): SeedRating {
  const difficulty = estimateDifficulty(plan);
  return { difficulty, level: getLevel(difficulty, plan), measured: false };
}

export function getSeedLevel(seed: number): number {
  return rateSeed(seed).level;
}

/** Graines mesurées d'un niveau, celui-ci étant ramené entre 1 et `MAX_LEVEL`. */
export function listSeeds(level: number): number[] {
  const wanted = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level)));
  return [...measuredRatings].filter(([, { level: rated }]) => rated === wanted).map(([seed]) => seed);
}

/**
 * Choisit une carte du catalogue pour ce niveau. `random` est un entier tiré par l'appelant
 * (la simulation ne tire rien au hasard) ; `avoid` est la carte qu'on vient de jouer.
 */
export function pickSeed(level: number, random: number, avoid?: number): number {
  const seeds = listSeeds(level).filter((seed) => seed !== avoid);
  return seeds[random % seeds.length] ?? random;
}

/**
 * Carte de la manche suivante : le niveau d'après pour une victoire, sinon le même niveau.
 * Une carte choisie (`pinned`) est rejouée telle quelle jusqu'à la victoire.
 */
export function nextMap(
  current: { seed: number; level: number },
  won: boolean,
  pinned: boolean,
  random: number,
): { seed: number; pinned: boolean } {
  if (won && current.level < MAX_LEVEL) {
    return { seed: pickSeed(current.level + 1, random), pinned: false };
  }
  if (pinned) return { seed: current.seed, pinned: true };
  return { seed: pickSeed(current.level, random, current.seed), pinned: false };
}

/** Nom d'une carte, identique sur les deux interfaces. */
export function describeMap(seed: number, custom?: LevelFile | null): string {
  if (!custom) return describeSeed(seed);
  return `${custom.name || UNNAMED_LEVEL} · niveau ${rateLevel(custom).level} (estimé)`;
}

export function describeSeed(seed: number): string {
  const { level, measured } = rateSeed(seed);
  return `Carte ${seed} · niveau ${level}${measured ? '' : ' (estimé)'}`;
}
