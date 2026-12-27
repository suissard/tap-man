/**
 * Mesure la difficulté de graines en faisant jouer l'IA, puis écrit `src/sim/seedCatalog.ts`.
 * À relancer après tout changement du générateur, des fantômes ou des IA : npm run maps:catalog
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fingerprintSeeds, summarize } from '../src/ai/mapStats.ts';
import { MAX_LEVEL } from '../src/sim/constants.ts';
import { getLevel, getPlanFeatures, hasComplexGadgets } from '../src/sim/difficulty.ts';
import { planLevel } from '../src/sim/levelPlan.ts';
import { runJobs } from './match-pool.mjs';

const OUTPUT = new URL('../src/sim/seedCatalog.ts', import.meta.url);
/** Un débutant et un joueur moyen : l'un sépare les cartes faciles, l'autre les difficiles. */
const SKILLS = ['novice', 'normal'];
const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '800' },
    // Peu de graines n'ont aucun mécanisme complexe : on les cherche plus loin, pour le niveau 1.
    'simple-until': { type: 'string', default: '3000' },
    'per-level': { type: 'string', default: '38' },
    'sort-runs': { type: 'string', default: '6' },
    runs: { type: 'string', default: '20' },
  },
});
const [seedCount, simpleUntil, perLevel, sortRuns, runs] = ['seeds', 'simple-until', 'per-level', 'sort-runs', 'runs'].map((name) => {
  const n = Number(values[name]);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`--${name} attend un entier positif.`);
    process.exit(1);
  }
  return n;
});

const startedAt = performance.now();
const seeds = Array.from({ length: Math.max(seedCount, simpleUntil) }, (_, i) => i + 1).filter(
  (seed) => seed <= seedCount || !hasComplexGadgets(planLevel(seed)),
);

// 1. Tri rapide de toutes les graines ; il sert aussi à régler l'estimation des graines non mesurées.
const sorted = await measure(seeds, 0, sortRuns);
const samples = sorted.map(({ seed, difficulty }) => {
  const plan = planLevel(seed);
  return { plan, features: getPlanFeatures(plan), difficulty };
});
const weights = fitWeights(samples);
console.log(
  `${sorted.length} graines triées, par niveau : ` +
    Array.from({ length: MAX_LEVEL }, (_, i) => `${i + 1} → ${sorted.filter((m) => levelOf(m) === i + 1).length}`).join(', ') +
    ` ; parties non terminées : ${sorted.reduce((sum, m) => sum + m.timeouts, 0)}`,
);
reportEstimate(samples);

// 2. Mesure précise des graines retenues, avec des parties neuves : reprendre celles du tri
//    donnerait des notes biaisées par la sélection.
const candidates = Array.from({ length: MAX_LEVEL }, (_, i) =>
  sorted.filter((m) => m.timeouts === 0 && levelOf(m) === i + 1).slice(0, perLevel),
).flat();
const measured = (await measure(candidates.map((m) => m.seed), sortRuns, runs)).filter((m) => m.timeouts === 0);
measured.sort((a, b) => a.difficulty - b.difficulty || a.seed - b.seed);

writeFileSync(OUTPUT, render(measured, weights));
report(measured);
console.log(`\n${measured.length} graines écrites en ${Math.round((performance.now() - startedAt) / 1000)} s.`);

/** Fait jouer chaque graine par chaque niveau d'IA ; la note est la moyenne des deux. */
async function measure(list, firstAttempt, count) {
  const bySkill = [];
  for (const skill of SKILLS) {
    const jobs = list.map((seed) => Array.from({ length: count }, (_, i) => ({ seed, attempt: firstAttempt + i })));
    const results = await runJobs(jobs, { shared: { runner: skill, hand: skill } });
    bySkill.push(new Map(jobs.map(([{ seed }]) => [seed, summarize(results.filter((r) => r.seed === seed))])));
  }
  return list.map((seed) => {
    const stats = bySkill.map((map) => map.get(seed));
    return {
      seed,
      difficulty: Math.round(average(stats.map((s) => s.difficulty))),
      winRates: stats.map((s) => s.winRate),
      timeouts: stats.reduce((sum, s) => sum + s.timeouts, 0),
    };
  });
}

function levelOf({ seed, difficulty }) {
  return getLevel(difficulty, planLevel(seed));
}

function average(values) {
  return values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
}

/** Régression linéaire régularisée : poids de chaque caractéristique dans la difficulté. */
function fitWeights(items) {
  const names = [...new Set(items.flatMap((s) => Object.keys(s.features)))];
  const rows = items.map((s) => names.map((name) => s.features[name] ?? 0));
  const matrix = names.map((name, i) => [
    ...names.map((_, j) => rows.reduce((sum, r) => sum + r[i] * r[j], 0) + (i === j && name !== 'base' ? 1 : 0)),
    rows.reduce((sum, r, k) => sum + r[i] * items[k].difficulty, 0),
  ]);
  // Élimination de Gauss-Jordan avec pivot partiel.
  for (let i = 0; i < names.length; i += 1) {
    const pivot = matrix.reduce((best, row, k) => (k >= i && Math.abs(row[i]) > Math.abs(matrix[best][i]) ? k : best), i);
    [matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]];
    for (let k = 0; k < names.length; k += 1) {
      const factor = matrix[k][i] / matrix[i][i];
      if (k === i || !Number.isFinite(factor)) continue;
      matrix[k] = matrix[k].map((v, j) => v - factor * matrix[i][j]);
    }
  }
  return Object.fromEntries(
    names.map((name, i) => [name, matrix[i][i] ? Math.round((matrix[i].at(-1) / matrix[i][i]) * 100) / 100 : 0]),
  );
}

/** Justesse de l'estimation sur des graines qui n'ont pas servi à la régler. */
function reportEstimate(items) {
  const folds = 10;
  if (items.length < folds * 5) return;
  let error = 0;
  let near = 0;
  let exact = 0;
  items.forEach((item, i) => { item.fold = i % folds; });
  for (let fold = 0; fold < folds; fold += 1) {
    const w = fitWeights(items.filter((s) => s.fold !== fold));
    for (const { plan, features, difficulty } of items.filter((s) => s.fold === fold)) {
      const guess = Object.entries(features).reduce((sum, [name, v]) => sum + v * (w[name] ?? 0), 0);
      const gap = Math.abs(getLevel(guess, plan) - getLevel(difficulty, plan));
      error += Math.abs(guess - difficulty);
      exact += gap === 0 ? 1 : 0;
      near += gap <= 1 ? 1 : 0;
    }
  }
  const pct = (n) => `${Math.round((100 * n) / items.length)} %`;
  console.log(
    `Estimation sans jouer : ${(error / items.length).toFixed(1)} points d'écart en moyenne, ` +
      `bon niveau ${pct(exact)}, à un niveau près ${pct(near)}`,
  );
}

function report(entries) {
  console.log(`\nNiveau  Graines  Difficulté  Victoires (${SKILLS.join(' / ')})`);
  for (let level = 1; level <= MAX_LEVEL; level += 1) {
    const group = entries.filter((m) => levelOf(m) === level);
    if (group.length === 0) {
      console.log(`  ${level}     aucune`);
      continue;
    }
    const wins = SKILLS.map((_, i) => `${Math.round(100 * average(group.map((m) => m.winRates[i])))} %`).join(' / ');
    console.log(`  ${level}     ${String(group.length).padEnd(7)}  ${`${group[0].difficulty}–${group.at(-1).difficulty}`.padEnd(10)}  ${wins}`);
  }
}

function render(entries, w) {
  return `/**
 * Graines classées par difficulté mesurée. Fichier généré par \`npm run maps:catalog\` :
 * ne pas le modifier à la main.
 */

/** Empreinte des cartes au moment de la mesure : elle change si le générateur change. */
export const CATALOG_FINGERPRINT = ${fingerprintSeeds(entries.map((m) => m.seed))};

/** Poids de chaque caractéristique dans la difficulté estimée des autres graines. */
export const ESTIMATE_WEIGHTS: Readonly<Record<string, number>> = {
${Object.entries(w).map(([name, value]) => `  ${name}: ${value},`).join('\n')}
};

/** Graine et difficulté de 0 à 100, de la plus facile à la plus difficile. */
export const SEED_CATALOG: readonly (readonly [seed: number, difficulty: number])[] = [
${entries.map((m) => `  [${m.seed}, ${m.difficulty}],`).join('\n')}
];
`;
}
