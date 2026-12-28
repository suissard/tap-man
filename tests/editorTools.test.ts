import { describe, expect, it } from 'vitest';
import {
  EditorHistory,
  applyTool,
  getPaintValue,
  isInterior,
  listChangedCells,
  type EditorState,
  type EditorTool,
} from '../src/editor/editorTools.ts';
import { contentFromSeed, createBlankContent, hasCell, type LevelContent } from '../src/sim/level.ts';
import { checkLevel } from '../src/sim/levelCheck.ts';
import { packFull, packOverlay, parseLevelText, resolveLevel, stringifyLevel } from '../src/sim/levelFormat.ts';
import { isWallAtCell } from '../src/sim/maze.ts';
import { createRng } from '../src/sim/rng.ts';
import type { GhostKind, GridCell } from '../src/sim/types.ts';

const TOOLS: EditorTool[] = [
  'wall', 'pellet', 'spawn', 'exit', 'ghost', 'slider', 'crank', 'breaker', 'vault', 'gate', 'lever', 'slab', 'restore',
];
const SEEDS = Array.from({ length: 40 }, (_, i) => Math.imul(i + 1, 0x9e3779b1) >>> 0);

function use(
  content: LevelContent,
  tool: EditorTool,
  cell: GridCell,
  base: LevelContent | null = null,
  ghostKind: GhostKind = 'stalker',
): LevelContent | string | null {
  return applyTool(content, cell, { tool, paint: getPaintValue(content, cell, tool), ghostKind, base });
}

/** Applique l'outil et exige un nouveau contenu. */
function edit(...args: Parameters<typeof use>): LevelContent {
  const result = use(...args);
  if (result === null || typeof result === 'string') throw new Error(`Refusé : ${result}`);
  return result;
}

const listCells = (content: LevelContent): GridCell[] =>
  content.cells
    .map((_, i) => ({ col: i % content.cols, row: Math.floor(i / content.cols) }))
    .filter((cell) => isInterior(content, cell));
const errorsOf = (content: LevelContent): string[] =>
  checkLevel(content).filter((issue) => issue.severity === 'error').map((issue) => issue.message);

describe('Outils de l’éditeur', () => {
  it('ne modifient jamais le contenu reçu, et tout résultat survit au JSON', () => {
    for (const seed of SEEDS) {
      const rng = createRng(seed);
      const base = contentFromSeed(seed);
      const untouched = JSON.stringify(base);
      const cells = listCells(base);
      let content = base;
      for (let i = 0; i < 60; i += 1) {
        const tool = TOOLS[Math.floor(rng.next() * TOOLS.length)] ?? 'wall';
        const cell = cells[Math.floor(rng.next() * cells.length)] ?? base.spawn;
        const before = JSON.stringify(content);
        const result = use(content, tool, cell, base);
        expect(JSON.stringify(content)).toBe(before);
        if (result !== null && typeof result !== 'string') content = result;
      }
      expect(JSON.stringify(base)).toBe(untouched);
      const overlay = resolveLevel(parseLevelText(stringifyLevel(packOverlay('', base, content))));
      const full = resolveLevel(parseLevelText(stringifyLevel(packFull('', content))));
      expect(listChangedCells(content, overlay), `calque, graine ${seed}`).toEqual([]);
      expect(listChangedCells(content, full), `complet, graine ${seed}`).toEqual([]);
    }
  });

  it('la gomme passée partout rend la carte d’origine', () => {
    for (const seed of SEEDS.slice(0, 10)) {
      const rng = createRng(seed);
      const base = contentFromSeed(seed);
      const cells = listCells(base);
      let content = base;
      for (let i = 0; i < 40; i += 1) {
        const result = use(
          content, TOOLS[Math.floor(rng.next() * 12)] ?? 'wall', cells[Math.floor(rng.next() * cells.length)] ?? base.spawn, base,
        );
        if (result !== null && typeof result !== 'string') content = result;
      }
      for (const cell of cells) {
        const result = use(content, 'restore', cell, base);
        if (result !== null && typeof result !== 'string') content = result;
      }
      expect(listChangedCells(base, content), `graine ${seed}`).toEqual([]);
    }
  });

  it('un mur coulissant ou une porte posés gardent la carte jouable', () => {
    const placed = { slider: 0, vault: 0, gate: 0 };
    for (const seed of SEEDS) {
      const base = { ...contentFromSeed(seed), sliders: [], vault: null, gate: null, ghosts: [] };
      for (const tool of ['slider', 'vault', 'gate'] as const) {
        for (const cell of listCells(base)) {
          const result = use(base, tool, cell);
          if (result === null || typeof result === 'string') continue;
          placed[tool] += 1;
          expect(errorsOf(result), `${tool} en ${cell.col},${cell.row}, graine ${seed}`).toEqual([]);
        }
      }
    }
    for (const count of Object.values(placed)) expect(count).toBeGreaterThan(20);
  });

  it('un second appui retire la porte ou le fantôme, et la manivelle fait le tour des murs', () => {
    const base = { ...contentFromSeed(7), vault: null, gate: null, crank: null, breakers: [], ghosts: [] };
    const room = listCells(base).find((cell) => typeof use(base, 'vault', cell) === 'object');
    if (!room) throw new Error('Aucune impasse');
    expect(edit(edit(base, 'vault', room), 'vault', room).vault).toBeNull();

    const free = base.pellets[0] ?? base.exit;
    const haunted = edit(base, 'ghost', free, null, 'blind');
    expect(haunted.ghosts).toEqual([{ kind: 'blind', cell: free }]);
    expect(edit(haunted, 'ghost', free).ghosts).toEqual([]);

    let content = edit(base, 'crank', free);
    const sides = new Set<string>();
    while (content.crank) {
      sides.add(content.crank.side);
      content = edit(content, 'crank', free);
    }
    expect(sides.size).toBeGreaterThan(0);
  });

  it('refuse avec une raison : départ muré, trop de fantômes, levier sans porte', () => {
    const content = { ...createBlankContent(13, 13, 1), ghosts: [] };
    expect(use(content, 'wall', content.spawn)).toMatch(/départ/);
    expect(use(content, 'lever', { col: 1, row: 1 })).toMatch(/porte à double interrupteur/);
    let crowded: LevelContent = content;
    const floor = listCells(content).filter(
      (cell) => !isWallAtCell(content, cell.col, cell.row) && !hasCell([content.spawn], cell),
    );
    for (const cell of floor.slice(0, 10)) crowded = edit(crowded, 'ghost', cell);
    expect(use(crowded, 'ghost', floor[10] ?? content.exit)).toMatch(/10 fantômes au maximum/);
    expect(use(content, 'wall', { col: 0, row: 3 })).toBeNull();
  });
});

describe('Annuler et rétablir', () => {
  it('parcourt les états, et une nouvelle modification efface l’avenir', () => {
    const [a, b, c] = [1, 2, 3].map((seed): EditorState => ({ base: null, content: contentFromSeed(seed) }));
    if (!a || !b || !c) throw new Error('États manquants');
    const history = new EditorHistory();
    expect(history.undo(a)).toBe(a);
    history.push(a);
    expect(history.undo(b)).toBe(a);
    expect(history.redo(a)).toBe(b);
    expect(history.undo(b)).toBe(a);
    history.push(a);
    expect(history.canRedo).toBe(false);
    expect(history.undo(c)).toBe(a);
  });
});
