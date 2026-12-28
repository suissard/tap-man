import { CELL_SIZE } from './constants.ts';
import { isGadgetCell, mountOn, sameCell } from './gadgetLayout.ts';
import { planLevel, type LevelPlan } from './levelPlan.ts';
import { generateMaze, pickExtraGhostSpawns } from './maze.ts';
import type {
  CellValue,
  GadgetLayout,
  GhostKind,
  GridCell,
  IncidentKind,
  MazeData,
  SliderLayout,
  WallMount,
} from './types.ts';

/** Mur d'une cellule de couloir portant un mécanisme : nord, est, sud ou ouest. */
export type Side = 'n' | 'e' | 's' | 'w';

export const SIDE_DIRS: Readonly<Record<Side, GridCell>> = {
  n: { col: 0, row: -1 },
  e: { col: 1, row: 0 },
  s: { col: 0, row: 1 },
  w: { col: -1, row: 0 },
};
export const SIDES = Object.keys(SIDE_DIRS) as Side[];

export interface MountSpec extends GridCell {
  side: Side;
}

export interface GhostPlacement {
  kind: GhostKind;
  cell: GridCell;
}

/** Salle fermée : la porte occupe la seule cellule d'accès d'une impasse. */
export interface RoomSpec {
  door: GridCell;
  room: GridCell;
}

export interface GateSpec extends RoomSpec {
  lever: MountSpec;
  slab: GridCell;
}

/**
 * Niveau entièrement posé, case par case : ce que l'éditeur modifie, et ce dont on déduit le
 * labyrinthe. Dans `cells`, portes ouvertes et murs coulissants à leur place de départ.
 */
export interface LevelContent {
  /** Décide de ce qui n'est pas posé : codes, ordre des pannes, bonus. */
  seed: number;
  cols: number;
  rows: number;
  cells: CellValue[];
  spawn: GridCell;
  exit: GridCell;
  pellets: GridCell[];
  ghosts: GhostPlacement[];
  crank: MountSpec | null;
  breakers: MountSpec[];
  vault: RoomSpec | null;
  gate: GateSpec | null;
  sliders: SliderLayout[];
  incidents: IncidentKind[];
}

/** Cases de départ des fantômes d'un labyrinthe tiré d'une graine. */
export function placeGhosts(maze: MazeData, kinds: LevelPlan['ghosts']): GhostPlacement[] {
  const extraCells = pickExtraGhostSpawns(
    maze,
    kinds.filter((kind) => kind !== 'stalker' && kind !== 'shy').length,
    (cell) => !isGadgetCell(maze, cell),
  );
  return kinds.map((kind) => ({
    kind,
    cell:
      kind === 'stalker' || kind === 'shy'
        ? maze.ghostSpawns[kind]
        : (extraCells.shift() ?? maze.ghostSpawns.stalker),
  }));
}

export function sortCells(cells: readonly GridCell[]): GridCell[] {
  return cells
    .map(({ col, row }) => ({ col, row }))
    .sort((a, b) => a.row - b.row || a.col - b.col);
}

function toSpec({ cell, nx, nz }: WallMount): MountSpec {
  const side = SIDES.find((s) => SIDE_DIRS[s].col === -nx && SIDE_DIRS[s].row === -nz) ?? 'n';
  return { col: cell.col, row: cell.row, side };
}

/** Contenu du niveau que la graine produit seule : le fond sur lequel se pose un calque. */
export function contentFromSeed(seed: number): LevelContent {
  const plan = planLevel(seed);
  const maze = generateMaze(seed, plan);
  const { crank, breakers, vault, gate, sliders } = maze.gadgets as GadgetLayout;
  return {
    seed: maze.seed,
    cols: maze.cols,
    rows: maze.rows,
    cells: maze.cells,
    spawn: maze.playerSpawn,
    exit: maze.exitCell,
    pellets: sortCells(maze.pelletCells),
    ghosts: placeGhosts(maze, plan.ghosts),
    crank: crank && toSpec(crank),
    breakers: breakers.map(toSpec),
    vault: vault && { door: vault.door, room: vault.room },
    gate: gate && { door: gate.door, room: gate.room, lever: toSpec(gate.lever), slab: gate.slab },
    sliders,
    incidents: [...plan.incidents],
  };
}

/** Niveau vierge : une salle ouverte semée de piliers, jouable dès qu'on y pose des pastilles. */
export function createBlankContent(cols: number, rows: number, seed: number): LevelContent {
  const cells = Array.from({ length: cols * rows }, (_, i): CellValue => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const isBorder = col === 0 || row === 0 || col === cols - 1 || row === rows - 1;
    return isBorder || (col % 2 === 0 && row % 2 === 0) ? 1 : 0;
  });
  const middle = Math.floor(cols / 2);
  return {
    seed: seed >>> 0,
    cols,
    rows,
    cells,
    spawn: { col: middle, row: rows - 2 },
    exit: { col: middle, row: 1 },
    pellets: [],
    ghosts: [],
    crank: null,
    breakers: [],
    vault: null,
    gate: null,
    sliders: [],
    incidents: [],
  };
}

/** Labyrinthe jouable. `key` le distingue des autres cartes de la même graine. */
export function buildLevelMaze(content: LevelContent, key: string): MazeData {
  const maze: MazeData = {
    seed: content.seed,
    key,
    cols: content.cols,
    rows: content.rows,
    cellSize: CELL_SIZE,
    cells: [...content.cells],
    playerSpawn: content.spawn,
    exitCell: content.exit,
    ghostSpawns: {
      stalker: content.ghosts.find((g) => g.kind === 'stalker')?.cell ?? content.exit,
      shy: content.ghosts.find((g) => g.kind === 'shy')?.cell ?? content.exit,
    },
    pelletCells: content.pellets,
  };
  const mount = ({ col, row, side }: MountSpec): WallMount =>
    mountOn(maze, { col, row }, SIDE_DIRS[side]);
  const close = <T extends RoomSpec>(spec: T): T & { front: WallMount } => {
    const dir = { col: spec.room.col - spec.door.col, row: spec.room.row - spec.door.row };
    const outside = { col: spec.door.col - dir.col, row: spec.door.row - dir.row };
    return { ...spec, front: mountOn(maze, outside, dir) };
  };
  maze.gadgets = {
    crank: content.crank && mount(content.crank),
    breakers: content.breakers.map(mount),
    vault: content.vault && close(content.vault),
    gate: content.gate && { ...close(content.gate), lever: mount(content.gate.lever) },
    sliders: content.sliders,
  };
  return maze;
}

/** Composition équivalente, pour estimer la difficulté comme celle d'une graine. */
export function planOfContent(content: LevelContent): LevelPlan {
  const { cols, rows } = content;
  // Labyrinthe sans boucle de même taille : `rooms - 1` passages ouverts parmi `links`.
  const [across, down] = [(cols - 1) / 2, (rows - 1) / 2];
  const rooms = across * down;
  const links = 2 * rooms - across - down;
  const floors = content.cells.filter((cell) => cell === 0).length;
  const openness = (floors - (2 * rooms - 1)) / Math.max(1, links - (rooms - 1));
  return {
    cols,
    rows,
    openness: Math.max(0, Math.min(1, openness)),
    pelletCount: content.pellets.length,
    ghosts: content.ghosts.map((ghost) => ghost.kind),
    incidents: content.incidents,
    sliderCount: content.sliders.length,
    hasGate: content.gate !== null,
  };
}

export function hasCell(list: readonly GridCell[], cell: GridCell): boolean {
  return list.some((other) => sameCell(other, cell));
}
