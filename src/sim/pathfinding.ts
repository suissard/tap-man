import { cellIndex, gridToWorld, isInsideGrid, isWallAtCell, worldToGrid } from './maze.ts';
import type { GridCell, MazeData, Vec2 } from './types.ts';

const DIRS: readonly GridCell[] = [
  { col: 0, row: -1 },
  { col: 1, row: 0 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
];

/**
 * Plus court chemin déterministe par BFS sur les 4 directions cardinales.
 * Retourne les cellules de `from` à `to` incluses, ou `[]` si inatteignable.
 */
export function findShortestPath(maze: MazeData, from: GridCell, to: GridCell): GridCell[] {
  if (
    !isInsideGrid(from.col, from.row, maze.cols, maze.rows) ||
    !isInsideGrid(to.col, to.row, maze.cols, maze.rows)
  ) {
    return [];
  }
  if (isWallAtCell(maze, from.col, from.row) || isWallAtCell(maze, to.col, to.row)) {
    return [];
  }
  if (from.col === to.col && from.row === to.row) {
    return [{ col: from.col, row: from.row }];
  }

  const total = maze.cols * maze.rows;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);

  const startIdx = cellIndex(from.col, from.row, maze.cols);
  const goalIdx = cellIndex(to.col, to.row, maze.cols);

  const queue: number[] = [startIdx];
  visited[startIdx] = 1;

  let head = 0;
  let found = false;

  while (head < queue.length) {
    const curIdx = queue[head] as number;
    head += 1;

    if (curIdx === goalIdx) {
      found = true;
      break;
    }

    const col = curIdx % maze.cols;
    const row = Math.floor(curIdx / maze.cols);

    for (const dir of DIRS) {
      const nc = col + dir.col;
      const nr = row + dir.row;
      if (isWallAtCell(maze, nc, nr)) continue;
      const nIdx = cellIndex(nc, nr, maze.cols);
      if (visited[nIdx] === 1) continue;
      visited[nIdx] = 1;
      parent[nIdx] = curIdx;
      queue.push(nIdx);
    }
  }

  if (!found) {
    return [];
  }

  const path: GridCell[] = [];
  let cursor = goalIdx;
  while (cursor !== -1) {
    path.push({
      col: cursor % maze.cols,
      row: Math.floor(cursor / maze.cols),
    });
    cursor = parent[cursor] ?? -1;
  }
  path.reverse();
  return path;
}

/** Retourne la cible monde immédiate pour suivre le plus court chemin entre deux points. */
export function getNextWaypointWorld(maze: MazeData, fromWorld: Vec2, toWorld: Vec2): Vec2 {
  const fromCell = worldToGrid(fromWorld.x, fromWorld.z, maze.cellSize);
  const toCell = worldToGrid(toWorld.x, toWorld.z, maze.cellSize);
  const path = findShortestPath(maze, fromCell, toCell);

  if (path.length === 0) {
    return { x: fromWorld.x, z: fromWorld.z };
  }
  if (path.length === 1) {
    return { x: toWorld.x, z: toWorld.z };
  }

  const nextCell = path[1] as GridCell;
  return gridToWorld(nextCell.col, nextCell.row, maze.cellSize);
}
