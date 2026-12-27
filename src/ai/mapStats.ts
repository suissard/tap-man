import { createSimState } from '../sim/engine.ts';
import { planLevel } from '../sim/levelPlan.ts';
import type { GhostKind } from '../sim/types.ts';
import type { MatchResult } from './match.ts';

/** Bilan d'un groupe de parties : une carte, ou un niveau entier. */
export interface MatchStats {
  matches: number;
  /** De 0 (toutes les parties gagnées sans perdre de vie) à 100 (perdues sans rien ramasser). */
  difficulty: number;
  winRate: number;
  timeouts: number;
  /** Durée médiane des victoires (s), ou `null` sans victoire. */
  medianWinSeconds: number | null;
  /** Vies restantes, en moyenne, sur toutes les parties. */
  averageLives: number;
  /** Part des pastilles ramassées, en moyenne. */
  averagePellets: number;
  /** Vies perdues par partie, par type de fantôme, du plus au moins dangereux. */
  hitsPerMatch: [GhostKind, number][];
}

export interface MapStats extends MatchStats {
  seed: number;
  level: number;
}

/**
 * Note d'une partie, de 0 à 1. Plus fine qu'un simple « gagné / perdu » : elle départage deux
 * cartes avec peu d'essais.
 */
export function scoreMatch(result: MatchResult): number {
  if (result.outcome === 'victory') {
    return 0.5 + 0.5 * (result.lives / Math.max(1, result.maxLives));
  }
  return 0.5 * (result.pellets / Math.max(1, result.pelletsTotal));
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return average([sorted[Math.ceil(middle) - 1] ?? 0, sorted[Math.floor(middle)] ?? 0]);
}

export function summarize(results: readonly MatchResult[]): MatchStats {
  const wins = results.filter((r) => r.outcome === 'victory');
  const hits = new Map<GhostKind, number>();
  for (const { hitsBy } of results) {
    for (const [kind, count] of Object.entries(hitsBy) as [GhostKind, number][]) {
      hits.set(kind, (hits.get(kind) ?? 0) + count);
    }
  }
  const matches = results.length;
  return {
    matches,
    difficulty: matches === 0 ? 0 : 100 * (1 - average(results.map(scoreMatch))),
    winRate: wins.length / Math.max(1, matches),
    timeouts: results.filter((r) => r.outcome === 'timeout').length,
    medianWinSeconds: median(wins.map((r) => r.seconds)),
    averageLives: average(results.map((r) => r.lives)),
    averagePellets: average(results.map((r) => r.pellets / Math.max(1, r.pelletsTotal))),
    hitsPerMatch: [...hits]
      .map(([kind, count]): [GhostKind, number] => [kind, count / matches])
      .sort((a, b) => b[1] - a[1]),
  };
}

/** Bilan par graine, de la plus difficile à la plus facile. */
export function summarizeMaps(results: readonly MatchResult[]): MapStats[] {
  const groups = new Map<number, MatchResult[]>();
  for (const result of results) {
    const group = groups.get(result.seed);
    if (group) group.push(result);
    else groups.set(result.seed, [result]);
  }
  return [...groups.values()]
    .map((group) => {
      const { seed, level } = group[0] as MatchResult;
      return { seed, level, ...summarize(group) };
    })
    .sort((a, b) => b.difficulty - a.difficulty || a.seed - b.seed);
}

/**
 * Empreinte (FNV-1a) des niveaux produits par ces graines : si elle change, le générateur a changé
 * et les difficultés mesurées auparavant ne valent plus rien.
 */
export function fingerprintSeeds(seeds: readonly number[]): number {
  let hash = 0x811c9dc5;
  for (const seed of seeds) {
    const { maze, ghosts } = createSimState(seed);
    const text = JSON.stringify([planLevel(seed), maze, ghosts]);
    for (let i = 0; i < text.length; i += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }
  }
  return hash;
}
