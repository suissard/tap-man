import { describe, expect, it } from 'vitest';
import { fingerprintSeeds } from '../src/ai/mapStats.ts';
import { FIXED_DT, MAX_LEVEL } from '../src/sim/constants.ts';
import {
  describeSeed,
  getLevel,
  hasComplexGadgets,
  listSeeds,
  nextMap,
  pickSeed,
  rateSeed,
} from '../src/sim/difficulty.ts';
import { createSimState, stepSimulation } from '../src/sim/engine.ts';
import { planLevel } from '../src/sim/levelPlan.ts';
import { generateMaze, isMazeConnected, isWallAtWorld } from '../src/sim/maze.ts';
import { CATALOG_FINGERPRINT, SEED_CATALOG } from '../src/sim/seedCatalog.ts';

const SEEDS = Array.from({ length: 300 }, (_, i) => Math.imul(i, 0x9e3779b1) >>> 0);

describe('Une graine, un niveau', () => {
  it('donne toujours la même composition, différente d’une graine à l’autre', () => {
    for (const seed of SEEDS) expect(planLevel(seed)).toEqual(planLevel(seed));
    const distinct = (read: (seed: number) => unknown) => new Set(SEEDS.map((s) => JSON.stringify(read(s)))).size;
    expect(distinct((s) => [planLevel(s).cols, planLevel(s).rows])).toBe(9);
    expect(distinct((s) => planLevel(s).ghosts)).toBeGreaterThan(150);
    expect(distinct((s) => generateMaze(s).cells)).toBe(SEEDS.length);
  });

  it('laisse au moins 3 s avant le premier contact, Spectre compris', () => {
    // Avant correction, le Spectre de ces graines touchait un joueur immobile en moins de 3 s.
    for (const seed of [33, 425, 774, 1084, 1149, 1234, 1359, ...SEEDS.slice(0, 60)]) {
      const state = createSimState(seed);
      state.status = 'playing';
      const { lives } = state.player;
      for (let step = 0; step < 180; step += 1) stepSimulation(state, FIXED_DT);
      expect(state.player.lives, `graine ${seed}`).toBe(lives);
    }
  });

  it('reste jouable quelle que soit la graine', () => {
    const met = new Set<string>();
    for (const seed of SEEDS) {
      const plan = planLevel(seed);
      const state = createSimState(seed);
      const { maze, ghosts } = state;
      expect(isMazeConnected(generateMaze(seed))).toBe(true);
      expect(maze).toMatchObject({ cols: plan.cols, rows: plan.rows });
      expect(state.pellets).toHaveLength(plan.pelletCount);
      expect(new Set(maze.pelletCells.map((c) => `${c.col}:${c.row}`)).size).toBe(plan.pelletCount);
      expect(maze.gadgets?.sliders.length).toBeLessThanOrEqual(plan.sliderCount);
      if (!plan.hasGate) expect(maze.gadgets?.gate).toBeNull();

      expect(ghosts.length).toBeGreaterThanOrEqual(2);
      expect(ghosts.length).toBeLessThanOrEqual(7);
      expect(new Set(ghosts.map((g) => g.id)).size).toBe(ghosts.length);
      expect(new Set(ghosts.map((g) => `${g.x}:${g.z}`)).size).toBe(ghosts.length);
      expect(ghosts.some((g) => isWallAtWorld(maze, g.x, g.z))).toBe(false);
      expect([0, 2]).toContain(ghosts.filter((g) => g.kind === 'twin').length);
      expect(ghosts.some((g) => !['specter', 'mimic', 'thief', 'twin'].includes(g.kind))).toBe(true);
      for (const { kind } of ghosts) met.add(kind);
    }
    expect(met.size).toBe(10);
  });
});

describe('Catalogue des graines', () => {
  it('correspond au générateur actuel (sinon : npm run maps:catalog)', () => {
    expect(fingerprintSeeds(SEED_CATALOG.map(([seed]) => seed))).toBe(CATALOG_FINGERPRINT);
  });

  it('propose assez de cartes mesurées à chaque niveau', () => {
    for (let level = 1; level <= MAX_LEVEL; level += 1) {
      const seeds = listSeeds(level);
      expect(seeds.length).toBeGreaterThanOrEqual(10);
      for (const seed of seeds) {
        expect(rateSeed(seed)).toMatchObject({ level, measured: true });
        expect(createSimState(seed).level).toBe(level);
      }
    }
    expect(new Set(SEED_CATALOG.map(([seed]) => seed)).size).toBe(SEED_CATALOG.length);
  });

  it('réserve murs coulissants et double interrupteur aux niveaux 2 et plus', () => {
    for (const seed of [...listSeeds(1), ...SEEDS.filter((s) => rateSeed(s).level === 1)]) {
      const { gadgets } = createSimState(seed).maze;
      expect(gadgets).toMatchObject({ sliders: [], gate: null });
    }
    expect(listSeeds(2).some((seed) => hasComplexGadgets(planLevel(seed)))).toBe(true);
    const plan = planLevel(listSeeds(1)[0] ?? 0);
    expect(getLevel(0, plan)).toBe(1);
    expect(getLevel(0, { ...plan, hasGate: true })).toBe(2);
    expect(getLevel(0, { ...plan, sliderCount: 1 })).toBe(2);
    expect(getLevel(100, { ...plan, hasGate: true })).toBe(MAX_LEVEL);
  });

  it('tire une carte du niveau demandé, sans reprendre la précédente', () => {
    const seeds = listSeeds(3);
    const drawn = new Set(Array.from({ length: 200 }, (_, i) => pickSeed(3, i)));
    expect(drawn).toEqual(new Set(seeds));
    const last = seeds[0] ?? 0;
    for (let i = 0; i < 200; i += 1) expect(pickSeed(3, i, last)).not.toBe(last);
    expect(listSeeds(99)).toEqual(listSeeds(MAX_LEVEL));
    expect(listSeeds(0)).toEqual(listSeeds(1));
  });

  it('passe au niveau suivant en cas de victoire et rejoue une carte choisie sinon', () => {
    const current = { seed: 123, level: 2 };
    expect(listSeeds(3)).toContain(nextMap(current, true, true, 5).seed);
    expect(nextMap(current, true, true, 5).pinned).toBe(false);
    expect(nextMap(current, false, true, 5)).toEqual({ seed: 123, pinned: true });
    expect(listSeeds(2)).toContain(nextMap(current, false, false, 5).seed);
    const last = { seed: 123, level: MAX_LEVEL };
    expect(nextMap(last, true, true, 5)).toEqual({ seed: 123, pinned: true });
    expect(listSeeds(MAX_LEVEL)).toContain(nextMap(last, true, false, 5).seed);
  });

  it('estime les autres graines et le dit', () => {
    const known = new Set(SEED_CATALOG.map(([seed]) => seed));
    for (const seed of SEEDS.filter((s) => !known.has(s))) {
      const { difficulty, level, measured } = rateSeed(seed);
      expect(measured).toBe(false);
      expect(difficulty).toBeGreaterThanOrEqual(0);
      expect(difficulty).toBeLessThanOrEqual(100);
      expect(level).toBe(getLevel(difficulty, planLevel(seed)));
    }
    expect(describeSeed(0xffff_ffff)).toMatch(/^Carte 4294967295 · niveau [1-5] \(estimé\)$/);
    expect(describeSeed(listSeeds(2)[0] ?? 0)).toMatch(/· niveau 2$/);
  });
});
