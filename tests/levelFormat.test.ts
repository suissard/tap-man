import { describe, expect, it } from 'vitest';
import { describeMap, rateLevel } from '../src/sim/difficulty.ts';
import { FIXED_DT } from '../src/sim/constants.ts';
import { createLevelSimState, createSimState, stepSimulation } from '../src/sim/engine.ts';
import { buildLevelMaze, contentFromSeed, createBlankContent, sortCells } from '../src/sim/level.ts';
import { checkLevel, isPlayable } from '../src/sim/levelCheck.ts';
import {
  applyChanges,
  diffContent,
  getLevelKey,
  isBaseOutdated,
  packFull,
  packOverlay,
  parseLevel,
  parseLevelText,
  resolveLevel,
  stringifyLevel,
  tryParseLevel,
  type LevelFile,
} from '../src/sim/levelFormat.ts';
import { generateMaze, getMazeKey } from '../src/sim/maze.ts';

const SEEDS = Array.from({ length: 300 }, (_, i) => Math.imul(i, 0x9e3779b1) >>> 0);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Carte 7 : un mur ouvert, une pastille ôtée et la sortie déplacée. */
function editedSeed(seed = 7): { base: ReturnType<typeof contentFromSeed>; level: LevelFile } {
  const base = contentFromSeed(seed);
  const content = { ...base, pellets: base.pellets.slice(1), incidents: [] };
  return { base, level: packOverlay('Essai', base, content) };
}

describe('Niveau posé case par case', () => {
  it('redonne exactement le labyrinthe et les fantômes de chaque graine', () => {
    for (const seed of SEEDS) {
      const state = createSimState(seed);
      const { pelletCells, cells, gadgets, playerSpawn, exitCell } = generateMaze(seed);
      const content = contentFromSeed(seed);
      expect(buildLevelMaze(content, '')).toMatchObject({ cells, gadgets, playerSpawn, exitCell });
      expect(content.pellets).toEqual(sortCells(pelletCells));
      const custom = createLevelSimState(packOverlay('', content, content));
      expect(custom.ghosts).toEqual(state.ghosts);
      expect(custom.maze.cells).toEqual(state.maze.cells);
    }
  });

  it('juge jouables tous les niveaux du générateur', () => {
    for (const seed of SEEDS) {
      const errors = checkLevel(contentFromSeed(seed)).filter((issue) => issue.severity === 'error');
      expect(errors, `graine ${seed}`).toEqual([]);
    }
  });
});

describe('Calque sur une graine', () => {
  it('ne contient que les différences', () => {
    const base = contentFromSeed(7);
    expect(diffContent(base, base)).toEqual({});
    const { level } = editedSeed();
    const removed = base.pellets[0];
    expect(level).toMatchObject({
      seed: 7,
      changes: { pelletsRemoved: [[removed?.col, removed?.row]], incidents: [] },
    });
    expect(Object.keys((level as { changes: object }).changes)).toHaveLength(2);
    expect(JSON.stringify(level).length).toBeLessThan(200);
  });

  it('se repose à l’identique, sans toucher à la carte d’origine', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const base = contentFromSeed(seed);
      const before = clone(base);
      const other = contentFromSeed(seed);
      other.cells[other.cells.indexOf(1, other.cols + 1)] = 0;
      other.spawn = base.exit;
      other.exit = base.spawn;
      other.ghosts = other.ghosts.slice(1);
      other.crank = null;
      other.vault = null;
      other.sliders = [];
      expect(applyChanges(base, diffContent(base, other))).toEqual(other);
      expect(base).toEqual(before);
    }
  });

  it('retire une pastille murée, qui rendrait la partie impossible', () => {
    const base = contentFromSeed(7);
    const { col, row } = base.pellets[0] ?? { col: 1, row: 1 };
    const content = applyChanges(base, { walls: [[col, row]] });
    expect(content.pellets).toEqual(base.pellets.slice(1));
  });

  it('signale une carte d’origine qui a changé', () => {
    const { level } = editedSeed();
    expect(isBaseOutdated(level)).toBe(false);
    expect(isBaseOutdated({ ...level, base: 'deadbeef' } as LevelFile)).toBe(true);
    expect(isBaseOutdated(packFull('', contentFromSeed(7)))).toBe(false);
  });
});

describe('Fichier JSON', () => {
  it('relit ce qu’il écrit, calque ou niveau complet', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const content = contentFromSeed(seed);
      const full = packFull('Complet', content);
      expect(parseLevelText(stringifyLevel(full))).toEqual(full);
      expect(resolveLevel(full)).toEqual(content);
    }
    const { level } = editedSeed();
    expect(parseLevelText(stringifyLevel(level))).toEqual(level);
  });

  it('garde une case par ligne', () => {
    const text = stringifyLevel(packFull('[ 1, 2 ]', contentFromSeed(7)));
    expect(text).toMatch(/^ {6}\["\w+", \d+, \d+\],?$/m);
    expect(text).toContain('"name": "[ 1, 2 ]"');
  });

  it('refuse ce qui n’est pas un niveau, avec une raison lisible', () => {
    const { level } = editedSeed();
    const full = packFull('x', contentFromSeed(7));
    expect(() => parseLevelText('{')).toThrow('JSON');
    expect(() => parseLevel({})).toThrow('pas un niveau');
    expect(() => parseLevel({ ...level, version: 2 })).toThrow('version');
    const bad: unknown[] = [
      null, [], 'x',
      { ...level, seed: -1 },
      { ...level, seed: 1.5 },
      { ...level, changes: null },
      { ...level, changes: { walls: [[0, 1]] } },
      { ...level, changes: { floors: [[1, 999]] } },
      { ...level, changes: { floors: 'x' } },
      { ...level, changes: { ghosts: [['dragon', 1, 1]] } },
      { ...level, changes: { ghosts: Array.from({ length: 11 }, () => ['shy', 1, 1]) } },
      { ...level, changes: { crank: [1, 1, 'x'] } },
      { ...level, changes: { vault: { door: [1, 1], room: [5, 5] } } },
      { ...level, changes: { gate: 3 } },
      { ...level, changes: { sliders: [null] } },
      { ...level, changes: { incidents: ['flood'] } },
      { ...full, map: full.map.slice(1) },
      { ...full, map: full.map.map((line) => line.replace('S', ' ')) },
      { ...full, map: full.map.map((line, i) => (i === 3 ? ` ${line.slice(1)}` : line)) },
      { ...full, map: [1, 2, 3] },
    ];
    for (const raw of bad) expect(tryParseLevel(raw), JSON.stringify(raw)).toBeNull();
  });

  it('ne garde que les champs connus et un nom court', () => {
    const { level } = editedSeed();
    const parsed = parseLevel({ ...level, name: ` a\n${'b'.repeat(99)}`, evil: 1 });
    expect(parsed).not.toHaveProperty('evil');
    expect(parsed.name).toMatch(/^a b+$/);
    expect(parsed.name).toHaveLength(40);
  });
});

describe('Contrôle d’un niveau', () => {
  const blank = () => {
    const content = createBlankContent(9, 9, 1);
    content.pellets = [{ col: 1, row: 1 }];
    return content;
  };
  const errors = (content: ReturnType<typeof blank>): string =>
    checkLevel(content).filter((i) => i.severity === 'error').map((i) => i.message).join('\n');

  it('accepte une salle vierge avec une pastille', () => {
    expect(isPlayable(createBlankContent(9, 9, 1))).toBe(false);
    expect(isPlayable(blank())).toBe(true);
  });

  it('refuse une case isolée et la montre', () => {
    const content = blank();
    content.cells[1 * 9 + 2] = 1;
    content.cells[2 * 9 + 1] = 1;
    expect(checkLevel(content).find((i) => i.severity === 'error')?.cells).toEqual([{ col: 1, row: 1 }]);
  });

  it('refuse un Jumeau seul, une porte hors impasse et une manivelle sans mur', () => {
    const content = blank();
    content.ghosts = [{ kind: 'twin', cell: { col: 7, row: 1 } }];
    expect(errors(content)).toContain('Jumeaux');
    content.ghosts = [];
    content.vault = { door: { col: 2, row: 1 }, room: { col: 1, row: 1 } };
    expect(errors(content)).toContain('impasse');
    content.vault = null;
    content.crank = { col: 3, row: 3, side: 'n' };
    expect(errors(content)).toContain('mécanisme mural');
  });
});

describe('Partie sur un niveau personnalisé', () => {
  it('se joue avec ses propres pannes, fantômes et nom', () => {
    const base = contentFromSeed(7);
    const free = base.pellets.slice(-2);
    const ghosts = free.map((cell) => ({ kind: 'stalker' as const, cell }));
    const level = packOverlay('Mon niveau', base, { ...base, ghosts, incidents: ['dark'] });
    const state = createLevelSimState(level, 3);
    expect(state.ghosts.map((g) => g.id)).toEqual(['stalker', 'stalker-2']);
    expect(state).toMatchObject({ seed: 7, roundId: 3, custom: level, incidents: ['dark'] });
    expect(getMazeKey(state.maze)).toBe(getLevelKey(level));
    expect(describeMap(7, level)).toBe(`Mon niveau · niveau ${rateLevel(level).level} (estimé)`);

    state.status = 'playing';
    state.gadgets.incidentCooldown = 0;
    stepSimulation(state, FIXED_DT);
    expect(state.gadgets.incident).toBe('dark');
  });

  it('n’a pas de panne si le niveau n’en prévoit pas', () => {
    const base = contentFromSeed(7);
    const state = createLevelSimState(packOverlay('', base, { ...base, incidents: [] }));
    state.status = 'playing';
    state.gadgets.incidentCooldown = 0;
    stepSimulation(state, FIXED_DT);
    expect(state.gadgets.incident).toBeNull();
  });
});
