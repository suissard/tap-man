import { GHOST_RADIUS, PLAYER_RADIUS } from '../sim/constants.ts';
import { getFingerRadius } from '../sim/finger.ts';
import { cellIndex, computeDistanceMap, gridToWorld, isWallAtCell, worldToGrid } from '../sim/maze.ts';
import type { FingerState, GridCell, MazeData, Vec2 } from '../sim/types.ts';

export const DIRS: readonly GridCell[] = [
  { col: 0, row: -1 },
  { col: 1, row: 0 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
];

/** Danger connu : d'où part un fantôme, à quelle vitesse, et dans combien de temps. */
export interface Threat extends Vec2 {
  speed: number;
  /** Délai avant qu'il ne bouge (étourdi, écrasé). */
  delay: number;
  throughWalls: boolean;
}

export function cellAt(maze: MazeData, point: Vec2): number {
  const { col, row } = worldToGrid(point.x, point.z, maze.cellSize);
  return cellIndex(col, row, maze.cols);
}

export function cellCenter(maze: MazeData, index: number): Vec2 {
  return gridToWorld(index % maze.cols, Math.floor(index / maze.cols), maze.cellSize);
}

export function distanceMapFrom(maze: MazeData, point: Vec2): Int32Array {
  return computeDistanceMap(
    maze.cells,
    maze.cols,
    maze.rows,
    worldToGrid(point.x, point.z, maze.cellSize),
  );
}

/** Pour chaque cellule, délai (s) avant qu'un fantôme puisse y toucher le joueur. */
export function computeArrivalTimes(maze: MazeData, threats: readonly Threat[]): Float64Array {
  const times = new Float64Array(maze.cells.length).fill(Number.POSITIVE_INFINITY);
  const contact = GHOST_RADIUS + PLAYER_RADIUS;
  for (const threat of threats) {
    const steps = threat.throughWalls ? null : distanceMapFrom(maze, threat);
    for (let i = 0; i < times.length; i += 1) {
      if (maze.cells[i] !== 0) continue;
      const center = cellCenter(maze, i);
      const straight = Math.hypot(center.x - threat.x, center.z - threat.z);
      const walk = steps?.[i] ?? 0;
      if (walk < 0) continue;
      const meters = steps ? Math.max(straight, (walk - 0.5) * maze.cellSize) : straight;
      const time = threat.delay + Math.max(0, meters - contact) / Math.max(0.1, threat.speed);
      if (time < (times[i] ?? 0)) times[i] = time;
    }
  }
  return times;
}

/** Cellules barrées par le doigt géant posé ou sur le point de l'être. */
export function fingerCells(maze: MazeData, finger: FingerState): Set<number> {
  const blocked = new Set<number>();
  if (finger.phase !== 'active' && finger.phase !== 'telegraph') return blocked;
  const reach = getFingerRadius(finger) + PLAYER_RADIUS;
  const span = Math.ceil(reach / maze.cellSize);
  const at = worldToGrid(finger.x, finger.z, maze.cellSize);
  for (let row = at.row - span; row <= at.row + span; row += 1) {
    for (let col = at.col - span; col <= at.col + span; col += 1) {
      if (isWallAtCell(maze, col, row)) continue;
      const center = gridToWorld(col, row, maze.cellSize);
      if (Math.hypot(center.x - finger.x, center.z - finger.z) < reach) {
        blocked.add(cellIndex(col, row, maze.cols));
      }
    }
  }
  return blocked;
}

export interface Exploration {
  start: number;
  /** Nombre de cellules depuis le départ, -1 si inaccessible sans danger. */
  steps: Int32Array;
  parent: Int32Array;
}

/**
 * Parcours en largeur limité aux cellules que le joueur atteint au moins `margin` secondes
 * avant tout fantôme.
 */
export function exploreSafely(
  maze: MazeData,
  start: number,
  arrival: Float64Array,
  secondsPerCell: number,
  margin: number,
  blocked: ReadonlySet<number>,
): Exploration {
  const steps = new Int32Array(maze.cells.length).fill(-1);
  const parent = new Int32Array(maze.cells.length).fill(-1);
  const queue = [start];
  steps[start] = 0;
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head] as number;
    const next = (steps[current] ?? 0) + 1;
    const col = current % maze.cols;
    const row = Math.floor(current / maze.cols);
    for (const dir of DIRS) {
      if (isWallAtCell(maze, col + dir.col, row + dir.row)) continue;
      const index = cellIndex(col + dir.col, row + dir.row, maze.cols);
      if (steps[index] !== -1 || blocked.has(index)) continue;
      if ((arrival[index] ?? 0) <= next * secondsPerCell + margin) continue;
      steps[index] = next;
      parent[index] = current;
      queue.push(index);
    }
  }
  return { start, steps, parent };
}

/** Cellules de `start` (exclu) à `goal` (inclus), ou `[]` si `goal` n'est pas atteint. */
export function pathTo(exploration: Exploration, goal: number): number[] {
  const path: number[] = [];
  if ((exploration.steps[goal] ?? -1) < 0) return path;
  for (let at = goal; at !== exploration.start && at >= 0; at = exploration.parent[at] ?? -1) {
    path.push(at);
  }
  return path.reverse();
}

/** Vrai pour chaque cellule d'une impasse : on ne peut en sortir que par où l'on est entré. */
export function findDeadEnds(maze: MazeData): Uint8Array {
  const dead = new Uint8Array(maze.cells.length);
  const exits = (index: number): number[] => {
    const col = index % maze.cols;
    const row = Math.floor(index / maze.cols);
    return DIRS.filter((d) => !isWallAtCell(maze, col + d.col, row + d.row))
      .map((d) => cellIndex(col + d.col, row + d.row, maze.cols))
      .filter((i) => dead[i] === 0);
  };
  const queue: number[] = [];
  maze.cells.forEach((value, i) => {
    if (value === 0) queue.push(i);
  });
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head] as number;
    if (dead[index] === 1) continue;
    const open = exits(index);
    if (open.length > 1) continue;
    dead[index] = 1;
    queue.push(...open);
  }
  return dead;
}
