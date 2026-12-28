import type { LevelPlan } from './levelPlan.ts';
import { cellIndex, computeDistanceMap, gridToWorld, isWallAtCell, type MazeGrid } from './maze.ts';
import { createRng } from './rng.ts';
import type {
  CellValue,
  DoorLayout,
  GadgetLayout,
  GadgetsPublicState,
  GridCell,
  MazeData,
  SliderLayout,
  WallMount,
} from './types.ts';

const DIRS: readonly GridCell[] = [
  { col: 0, row: -1 },
  { col: 1, row: 0 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
];

export function sameCell(a: GridCell, b: GridCell): boolean {
  return a.col === b.col && a.row === b.row;
}

function includesCell(list: readonly GridCell[], cell: GridCell): boolean {
  return list.some((c) => sameCell(c, cell));
}

/** Cellules dont l'état (mur ou sol) peut changer en cours de partie. */
export function getDynamicCells(layout: GadgetLayout | undefined): GridCell[] {
  if (!layout) return [];
  const cells = layout.sliders.flatMap((s) => [s.from, s.to]);
  if (layout.vault) cells.push(layout.vault.door);
  if (layout.gate) cells.push(layout.gate.door);
  return cells;
}

/** Cellules où rien ne doit apparaître : cellules mobiles et intérieur des salles fermées. */
export function isGadgetCell(maze: MazeData, cell: GridCell): boolean {
  const layout = maze.gadgets;
  if (!layout) return false;
  const rooms = [layout.vault?.room, layout.gate?.room].filter((c) => c !== undefined);
  return includesCell(getDynamicCells(layout), cell) || includesCell(rooms, cell);
}

/** Reporte l'état des portes et murs coulissants dans la grille de collision. */
export function applyGadgetCells(
  maze: MazeData,
  state: Pick<GadgetsPublicState, 'vaultOpen' | 'gateOpen' | 'sliders'>,
): void {
  const layout = maze.gadgets;
  if (!layout) return;
  const set = (cell: GridCell, value: CellValue): void => {
    maze.cells[cellIndex(cell.col, cell.row, maze.cols)] = value;
  };
  if (layout.vault) set(layout.vault.door, state.vaultOpen ? 0 : 1);
  if (layout.gate) set(layout.gate.door, state.gateOpen ? 0 : 1);
  layout.sliders.forEach((slider, i) => {
    const moved = state.sliders[i] === true;
    set(slider.from, moved ? 0 : 1);
    set(slider.to, moved ? 1 : 0);
  });
}

export function openNeighbors(maze: MazeGrid, cell: GridCell): GridCell[] {
  return DIRS.map((d) => ({ col: cell.col + d.col, row: cell.row + d.row })).filter(
    (c) => !isWallAtCell(maze, c.col, c.row),
  );
}

export function mountOn(maze: Pick<MazeData, 'cellSize'>, cell: GridCell, dir: GridCell): WallMount {
  const center = gridToWorld(cell.col, cell.row, maze.cellSize);
  const reach = maze.cellSize * 0.5;
  return {
    x: center.x + dir.col * reach,
    z: center.z + dir.row * reach,
    nx: -dir.col,
    nz: -dir.row,
    cell,
  };
}

/** Une pastille ne peut pas se trouver sous une porte : elle passe dans la salle, ou à côté. */
export function movePelletsOffDoors(maze: MazeData): void {
  const layout = maze.gadgets;
  for (const door of [layout?.vault, layout?.gate]) {
    const index = door ? maze.pelletCells.findIndex((c) => sameCell(c, door.door)) : -1;
    if (!door || index < 0) continue;
    const taken = [...maze.pelletCells, ...getDynamicCells(layout), maze.exitCell, maze.playerSpawn];
    const free = (c: GridCell): boolean => !includesCell(taken, c);
    let target = free(door.room) ? door.room : null;
    for (let row = 1; row < maze.rows - 1 && !target; row += 1) {
      for (let col = 1; col < maze.cols - 1 && !target; col += 1) {
        if (!isWallAtCell(maze, col, row) && free({ col, row })) target = { col, row };
      }
    }
    if (target) maze.pelletCells[index] = target;
  }
}

/**
 * Place les mécanismes de façon déterministe (même graine, même résultat des deux côtés) :
 * - portes devant des impasses, qui n'isolent donc jamais que leur propre salle ;
 * - murs coulissants dont toutes les combinaisons laissent le labyrinthe connexe ;
 * - manivelle, disjoncteurs et levier sur des murs fixes.
 */
export function computeGadgetLayout(
  maze: MazeData,
  plan: Pick<LevelPlan, 'sliderCount' | 'hasGate'>,
): GadgetLayout {
  const rng = createRng((maze.seed ^ 0x5bd1e995) >>> 0);
  const { cols, rows } = maze;
  const reserved = [
    maze.playerSpawn,
    maze.exitCell,
    maze.ghostSpawns.stalker,
    maze.ghostSpawns.shy,
  ];
  const floors: GridCell[] = [];
  for (let row = 1; row < rows - 1; row += 1) {
    for (let col = 1; col < cols - 1; col += 1) {
      if (!isWallAtCell(maze, col, row)) floors.push({ col, row });
    }
  }

  // Impasses : la porte occupe la seule cellule d'accès.
  const doors: DoorLayout[] = [];
  for (const room of floors) {
    if (includesCell(reserved, room)) continue;
    const [door, ...others] = openNeighbors(maze, room);
    if (!door || others.length > 0) continue;
    if (includesCell(reserved, door)) continue;
    if (openNeighbors(maze, door).length !== 2) continue;
    const dir = { col: room.col - door.col, row: room.row - door.row };
    const outside = { col: door.col - dir.col, row: door.row - dir.row };
    if (isWallAtCell(maze, outside.col, outside.row)) continue;
    doors.push({ door, room, front: mountOn(maze, outside, dir) });
  }
  rng.shuffle(doors);
  const vault = doors[0] ?? null;
  const gateDoor = !plan.hasGate ? null : doors.find((d) => d !== vault && vault && !sameCell(d.front.cell, vault.front.cell)) ?? null;
  const closed = [vault, gateDoor].filter((d) => d !== null);
  const closedCells = closed.flatMap((d) => [d.door, d.room]);

  // Murs coulissants : le bloc glisse de `from` à `to` en passant derrière un pilier.
  const candidates: SliderLayout[] = [];
  for (let row = 1; row < rows - 1; row += 1) {
    for (let col = 1; col < cols - 1; col += 1) {
      if (!isWallAtCell(maze, col, row) || (col % 2 === 0) === (row % 2 === 0)) continue;
      const from = { col, row };
      if (openNeighbors(maze, from).some((c) => includesCell(closedCells, c))) continue;
      const axis = col % 2 === 0 ? { col: 0, row: 2 } : { col: 2, row: 0 };
      for (const sign of [1, -1]) {
        const to = { col: col + axis.col * sign, row: row + axis.row * sign };
        if (isWallAtCell(maze, to.col, to.row)) continue;
        if ([...reserved, ...closedCells, ...maze.pelletCells].some((c) => sameCell(c, to))) continue;
        candidates.push({ from, to });
      }
    }
  }
  rng.shuffle(candidates);

  const isConnected = (chosen: readonly SliderLayout[]): boolean => {
    for (let mask = 0; mask < 1 << chosen.length; mask += 1) {
      const cells = [...maze.cells];
      for (const { col, row } of closedCells) cells[cellIndex(col, row, cols)] = 1;
      chosen.forEach((s, i) => {
        if ((mask & (1 << i)) === 0) return;
        cells[cellIndex(s.from.col, s.from.row, cols)] = 0;
        cells[cellIndex(s.to.col, s.to.row, cols)] = 1;
      });
      const dist = computeDistanceMap(cells, cols, rows, maze.playerSpawn);
      if (cells.some((v, i) => v === 0 && dist[i] === -1)) return false;
    }
    return true;
  };
  const sliders: SliderLayout[] = [];
  for (const candidate of candidates) {
    if (sliders.length >= plan.sliderCount) break;
    const tooClose = sliders.some((s) =>
      [s.from, s.to].some((a) =>
        [candidate.from, candidate.to].some(
          (b) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row) < 4,
        ),
      ),
    );
    if (!tooClose && isConnected([...sliders, candidate])) sliders.push(candidate);
  }

  // Mécanismes muraux.
  const moving = [...sliders.flatMap((s) => [s.from, s.to]), ...closed.map((d) => d.door)];
  const usedCells: GridCell[] = [];
  const findMount = (cell: GridCell): WallMount | null => {
    if ([...moving, ...closedCells, ...usedCells, maze.exitCell].some((c) => sameCell(c, cell))) {
      return null;
    }
    const dir = DIRS.find((d) => {
      const wall = { col: cell.col + d.col, row: cell.row + d.row };
      return isWallAtCell(maze, wall.col, wall.row) && !includesCell(moving, wall);
    });
    return dir ? mountOn(maze, cell, dir) : null;
  };
  const takeMount = (order: readonly GridCell[]): WallMount | null => {
    for (const cell of order) {
      const mount = findMount(cell);
      if (!mount) continue;
      usedCells.push(cell);
      return mount;
    }
    return null;
  };
  const byDistanceTo = (target: GridCell): GridCell[] => {
    const dist = computeDistanceMap(maze.cells, cols, rows, target);
    const at = (c: GridCell): number => dist[cellIndex(c.col, c.row, cols)] ?? 0;
    return [...floors].sort((a, b) => at(a) - at(b));
  };

  let gate: GadgetLayout['gate'] = null;
  if (gateDoor) {
    const near = byDistanceTo(gateDoor.front.cell);
    const lever = takeMount(near);
    const slab = near
      .slice(Math.floor(near.length * 0.6))
      .find((c) => !includesCell([...moving, ...closedCells, ...reserved], c));
    if (lever && slab) gate = { ...gateDoor, lever, slab };
  }

  const crank = takeMount(rng.shuffle([...floors]));
  const breakers: WallMount[] = [];
  for (let i = 0; i < 3; i += 1) {
    // Chaque boîtier le plus loin possible des mécanismes déjà posés.
    const spread = (c: GridCell): number =>
      Math.min(...usedCells.map((u) => Math.abs(u.col - c.col) + Math.abs(u.row - c.row)));
    const mount = takeMount([...floors].sort((a, b) => spread(b) - spread(a)));
    if (mount) breakers.push(mount);
  }

  return { crank, breakers, vault, gate, sliders };
}
