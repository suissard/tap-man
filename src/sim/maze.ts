import {
  CELL_SIZE,
  MIN_GHOST_SPAWN_BFS_DISTANCE,
  MIN_GHOST_SPAWN_STRAIGHT_DISTANCE,
} from './constants.ts';
import { computeGadgetLayout, movePelletsOffDoors } from './gadgetLayout.ts';
import { planLevel, type LevelPlan } from './levelPlan.ts';
import { createRng } from './rng.ts';
import type { CellValue, GridCell, MazeData, Vec2 } from './types.ts';

const CARDINAL_DIRS: readonly GridCell[] = [
  { col: 0, row: -1 },
  { col: 1, row: 0 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
];

export function cellIndex(col: number, row: number, cols: number): number {
  return row * cols + col;
}

export function isInsideGrid(col: number, row: number, cols: number, rows: number): boolean {
  return col >= 0 && row >= 0 && col < cols && row < rows;
}

/** Ce qu'il faut d'un labyrinthe pour savoir où sont ses murs. */
export type MazeGrid = Pick<MazeData, 'cols' | 'rows' | 'cells'>;

/** Deux cartes de même graine peuvent différer : un niveau personnalisé porte sa propre clé. */
export function getMazeKey(maze: MazeData): string {
  return maze.key ?? String(maze.seed);
}

export function getCellValue(maze: MazeGrid, col: number, row: number): CellValue {
  if (!isInsideGrid(col, row, maze.cols, maze.rows)) {
    return 1;
  }
  return maze.cells[cellIndex(col, row, maze.cols)] ?? 1;
}

export function isWallAtCell(maze: MazeGrid, col: number, row: number): boolean {
  return getCellValue(maze, col, row) === 1;
}

/** Conversion cellule (col, row) -> centre monde (x, z). */
export function gridToWorld(col: number, row: number, cellSize = CELL_SIZE): Vec2 {
  return {
    x: (col + 0.5) * cellSize,
    z: (row + 0.5) * cellSize,
  };
}

/** Conversion position monde (x, z) -> cellule (col, row). */
export function worldToGrid(x: number, z: number, cellSize = CELL_SIZE): GridCell {
  return {
    col: Math.floor(x / cellSize),
    row: Math.floor(z / cellSize),
  };
}

export function isWallAtWorld(maze: MazeData, x: number, z: number): boolean {
  const cell = worldToGrid(x, z, maze.cellSize);
  return isWallAtCell(maze, cell.col, cell.row);
}

/** Calcule les distances BFS depuis une cellule sol. */
export function computeDistanceMap(
  cells: readonly CellValue[],
  cols: number,
  rows: number,
  start: GridCell,
): Int32Array {
  const dist = new Int32Array(cols * rows).fill(-1);
  if (!isInsideGrid(start.col, start.row, cols, rows)) return dist;
  if (cells[cellIndex(start.col, start.row, cols)] !== 0) return dist;

  const queue: GridCell[] = [start];
  dist[cellIndex(start.col, start.row, cols)] = 0;

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head] as GridCell;
    head += 1;
    const curDist = dist[cellIndex(cur.col, cur.row, cols)] ?? 0;

    for (const dir of CARDINAL_DIRS) {
      const nc = cur.col + dir.col;
      const nr = cur.row + dir.row;
      if (!isInsideGrid(nc, nr, cols, rows)) continue;
      const idx = cellIndex(nc, nr, cols);
      if (cells[idx] === 0 && dist[idx] === -1) {
        dist[idx] = curDist + 1;
        queue.push({ col: nc, row: nr });
      }
    }
  }

  return dist;
}

/** Vérifie que 100 % des cellules sol sont atteignables depuis le point de départ joueur. */
export function isMazeConnected(maze: MazeData): boolean {
  const dist = computeDistanceMap(maze.cells, maze.cols, maze.rows, maze.playerSpawn);
  for (let i = 0; i < maze.cells.length; i += 1) {
    if (maze.cells[i] === 0 && dist[i] === -1) {
      return false;
    }
  }
  return true;
}

/**
 * Génère un labyrinthe connexe déterministe (DFS itératif + ouvertures de boucles façon Pac-Man).
 * Garantit des bordures fermées et une connectivité totale de toutes les cellules sol.
 * Taille, ouverture, pastilles et mécanismes suivent la composition tirée de la même graine.
 */
export function generateMaze(seed: number, plan: LevelPlan = planLevel(seed)): MazeData {
  const { cols: safeCols, rows: safeRows } = plan;
  const rng = createRng(seed);

  const cells: CellValue[] = new Array<CellValue>(safeCols * safeRows).fill(1);
  const visited = new Uint8Array(safeCols * safeRows);

  const carve = (c: number, r: number): void => {
    cells[cellIndex(c, r, safeCols)] = 0;
  };

  // DFS itératif (recursive backtracker) sur les cellules impaires.
  const startCell: GridCell = { col: 1, row: 1 };
  const stack: GridCell[] = [startCell];
  visited[cellIndex(startCell.col, startCell.row, safeCols)] = 1;
  carve(startCell.col, startCell.row);

  while (stack.length > 0) {
    const current = stack[stack.length - 1] as GridCell;
    const neighbors: Array<{ next: GridCell; wall: GridCell }> = [];

    for (const dir of CARDINAL_DIRS) {
      const nc = current.col + dir.col * 2;
      const nr = current.row + dir.row * 2;
      if (nc <= 0 || nr <= 0 || nc >= safeCols - 1 || nr >= safeRows - 1) continue;
      if (visited[cellIndex(nc, nr, safeCols)] === 0) {
        neighbors.push({
          next: { col: nc, row: nr },
          wall: { col: current.col + dir.col, row: current.row + dir.row },
        });
      }
    }

    if (neighbors.length === 0) {
      stack.pop();
      continue;
    }

    const pick = neighbors[rng.nextInt(neighbors.length)] as { next: GridCell; wall: GridCell };
    visited[cellIndex(pick.next.col, pick.next.row, safeCols)] = 1;
    carve(pick.wall.col, pick.wall.row);
    carve(pick.next.col, pick.next.row);
    stack.push(pick.next);
  }

  // Ouvre une partie des murs internes séparant deux couloirs pour créer des boucles tactiques.
  const removableWalls: GridCell[] = [];
  for (let r = 1; r < safeRows - 1; r += 1) {
    for (let c = 1; c < safeCols - 1; c += 1) {
      if (cells[cellIndex(c, r, safeCols)] !== 1) continue;
      const horizOpen =
        cells[cellIndex(c - 1, r, safeCols)] === 0 && cells[cellIndex(c + 1, r, safeCols)] === 0;
      const vertOpen =
        cells[cellIndex(c, r - 1, safeCols)] === 0 && cells[cellIndex(c, r + 1, safeCols)] === 0;
      if (horizOpen !== vertOpen) {
        removableWalls.push({ col: c, row: r });
      }
    }
  }
  rng.shuffle(removableWalls);
  const braidCount = Math.floor(removableWalls.length * plan.openness);
  for (let i = 0; i < braidCount; i += 1) {
    const w = removableWalls[i] as GridCell;
    carve(w.col, w.row);
  }

  // Spawn joueur : cellule sol la plus proche du centre-sud.
  const targetCol = Math.floor(safeCols / 2);
  const targetRow = safeRows - 2;
  let playerSpawn: GridCell = { col: 1, row: safeRows - 2 };
  let bestSpawnScore = Number.POSITIVE_INFINITY;
  for (let r = Math.floor(safeRows / 2); r < safeRows - 1; r += 1) {
    for (let c = 1; c < safeCols - 1; c += 1) {
      if (cells[cellIndex(c, r, safeCols)] !== 0) continue;
      const score = Math.abs(c - targetCol) + Math.abs(r - targetRow);
      if (score < bestSpawnScore) {
        bestSpawnScore = score;
        playerSpawn = { col: c, row: r };
      }
    }
  }

  // Distances BFS depuis le joueur pour placer la sortie et les fantômes loin du spawn.
  const distFromPlayer = computeDistanceMap(cells, safeCols, safeRows, playerSpawn);
  const walkableCells: Array<{ cell: GridCell; dist: number }> = [];
  for (let r = 1; r < safeRows - 1; r += 1) {
    for (let c = 1; c < safeCols - 1; c += 1) {
      if (cells[cellIndex(c, r, safeCols)] !== 0) continue;
      walkableCells.push({ cell: { col: c, row: r }, dist: distFromPlayer[cellIndex(c, r, safeCols)] ?? 0 });
    }
  }

  // Trie de façon déterministe par distance décroissante puis coordonnées.
  walkableCells.sort((a, b) => b.dist - a.dist || a.cell.row - b.cell.row || a.cell.col - b.cell.col);

  const exitCell = (walkableCells[0]?.cell ?? playerSpawn) as GridCell;

  // Contrainte dure de sécurité : les fantômes apparaissent à une distance BFS minimale du joueur.
  const maxDist = walkableCells[0]?.dist ?? 0;
  const effectiveMinDist = Math.min(MIN_GHOST_SPAWN_BFS_DISTANCE, maxDist);
  const farCandidates = walkableCells.filter((entry) => entry.dist >= effectiveMinDist);
  const stalkerPool = farCandidates.length > 0 ? farCandidates : walkableCells;

  // Traqueur : cellule éloignée distincte de la sortie (distance BFS >= MIN_GHOST_SPAWN_BFS_DISTANCE).
  let stalkerSpawn: GridCell =
    stalkerPool.find(
      (entry) => !(entry.cell.col === exitCell.col && entry.cell.row === exitCell.row),
    )?.cell ?? exitCell;
  for (const candidate of stalkerPool) {
    if (candidate.cell.col === exitCell.col && candidate.cell.row === exitCell.row) continue;
    const manhattan = Math.abs(candidate.cell.col - exitCell.col) + Math.abs(candidate.cell.row - exitCell.row);
    if (manhattan >= 4) {
      stalkerSpawn = candidate.cell;
      break;
    }
  }

  // Timide : autre cellule éloignée du joueur et distincte du Traqueur et de la sortie.
  const shyPool = farCandidates.length > 0 ? farCandidates : walkableCells;
  let shySpawn: GridCell =
    shyPool.find(
      (entry) =>
        !(entry.cell.col === exitCell.col && entry.cell.row === exitCell.row) &&
        !(entry.cell.col === stalkerSpawn.col && entry.cell.row === stalkerSpawn.row),
    )?.cell ?? stalkerSpawn;
  for (const candidate of shyPool) {
    const isExit = candidate.cell.col === exitCell.col && candidate.cell.row === exitCell.row;
    const isStalker =
      candidate.cell.col === stalkerSpawn.col && candidate.cell.row === stalkerSpawn.row;
    if (isExit || isStalker) continue;
    const distToStalker =
      Math.abs(candidate.cell.col - stalkerSpawn.col) + Math.abs(candidate.cell.row - stalkerSpawn.row);
    if (distToStalker >= 4) {
      shySpawn = candidate.cell;
      break;
    }
  }

  // Placement déterministe des pastilles : une partie représentative des cellules sol.
  const candidatePellets: GridCell[] = [];
  for (const entry of walkableCells) {
    const { col, row } = entry.cell;
    const isSpawn = col === playerSpawn.col && row === playerSpawn.row;
    const isExit = col === exitCell.col && row === exitCell.row;
    if (!isSpawn && !isExit) {
      candidatePellets.push({ col, row });
    }
  }
  rng.shuffle(candidatePellets);
  const pelletCount = Math.min(plan.pelletCount, candidatePellets.length);
  const pelletCells = candidatePellets
    .slice(0, pelletCount)
    .sort((a, b) => a.row - b.row || a.col - b.col);

  const maze: MazeData = {
    seed: seed >>> 0,
    cols: safeCols,
    rows: safeRows,
    cellSize: CELL_SIZE,
    cells,
    playerSpawn,
    exitCell,
    ghostSpawns: {
      stalker: stalkerSpawn,
      shy: shySpawn,
    },
    pelletCells,
  };
  maze.gadgets = computeGadgetLayout(maze, plan);
  movePelletsOffDoors(maze);
  return maze;
}

/**
 * Choisit de façon déterministe `count` cellules de départ pour les fantômes autres que le
 * Traqueur et le Timide : loin du joueur (par les couloirs et à vol d'oiseau), puis les plus éloignées possible des autres fantômes.
 */
export function pickExtraGhostSpawns(
  maze: MazeData,
  count: number,
  isAllowed: (cell: GridCell) => boolean = () => true,
): GridCell[] {
  const dist = computeDistanceMap(maze.cells, maze.cols, maze.rows, maze.playerSpawn);
  const taken: GridCell[] = [maze.ghostSpawns.stalker, maze.ghostSpawns.shy, maze.exitCell];
  const far: GridCell[] = [];
  const any: GridCell[] = [];
  for (let row = 1; row < maze.rows - 1; row += 1) {
    for (let col = 1; col < maze.cols - 1; col += 1) {
      const d = dist[cellIndex(col, row, maze.cols)] ?? -1;
      if (d <= 0 || !isAllowed({ col, row })) continue;
      any.push({ col, row });
      const straight = Math.hypot(col - maze.playerSpawn.col, row - maze.playerSpawn.row);
      if (d >= MIN_GHOST_SPAWN_BFS_DISTANCE && straight >= MIN_GHOST_SPAWN_STRAIGHT_DISTANCE) {
        far.push({ col, row });
      }
    }
  }
  const pool = far.length > 0 ? far : any;
  const picked: GridCell[] = [];
  for (let i = 0; i < count; i += 1) {
    let best = pool[0] ?? maze.ghostSpawns.stalker;
    let bestScore = -1;
    for (const cell of pool) {
      const score = Math.min(
        ...taken.map((t) => Math.abs(t.col - cell.col) + Math.abs(t.row - cell.row)),
      );
      if (score > bestScore) {
        bestScore = score;
        best = cell;
      }
    }
    picked.push(best);
    taken.push(best);
  }
  return picked;
}

/**
 * Borne une position monde dans la zone jouable intérieure du labyrinthe.
 * Si le labyrinthe est plus étroit que `2 * radius` (ou si les coordonnées sont non finies),
 * retourne le centre de la cellule de départ.
 * Autorise l'accès à la cellule de sortie lorsqu'elle est praticable et située sur une bordure.
 */
export function clampToPlayableArea(
  x: number,
  z: number,
  radius: number,
  maze: MazeData,
): Vec2 {
  const safeR = Math.max(0, radius);
  const cs = maze.cellSize;
  let minX = cs + safeR;
  let maxX = (maze.cols - 1) * cs - safeR;
  let minZ = cs + safeR;
  let maxZ = (maze.rows - 1) * cs - safeR;

  if (minX > maxX || minZ > maxZ || !Number.isFinite(x) || !Number.isFinite(z)) {
    return gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, cs);
  }

  const exit = maze.exitCell;
  if (!isWallAtCell(maze, exit.col, exit.row)) {
    const exitLeft = exit.col * cs;
    const exitRight = (exit.col + 1) * cs;
    const exitTop = exit.row * cs;
    const exitBottom = (exit.row + 1) * cs;

    if (exit.col === 0 && z >= exitTop && z <= exitBottom) {
      minX = Math.min(minX, safeR);
    }
    if (exit.col === maze.cols - 1 && z >= exitTop && z <= exitBottom) {
      maxX = Math.max(maxX, maze.cols * cs - safeR);
    }
    if (exit.row === 0 && x >= exitLeft && x <= exitRight) {
      minZ = Math.min(minZ, safeR);
    }
    if (exit.row === maze.rows - 1 && x >= exitLeft && x <= exitRight) {
      maxZ = Math.max(maxZ, maze.rows * cs - safeR);
    }
  }

  return {
    x: Math.max(minX, Math.min(maxX, x)),
    z: Math.max(minZ, Math.min(maxZ, z)),
  };
}

/**
 * Résout les collisions cercle / murs (AABB de chaque cellule mur voisine).
 * Encadre l'entrée et la sortie par `clampToPlayableArea` afin de ramener
 * toute position hors carte dans la zone jouable et d'empêcher toute traversée.
 */
export function resolveCircleWallCollision(
  x: number,
  z: number,
  radius: number,
  maze: MazeData,
): Vec2 {
  const initial = clampToPlayableArea(x, z, radius, maze);
  let rx = initial.x;
  let rz = initial.z;
  const cs = maze.cellSize;

  // Deux passes garantissent un coin propre même en mouvement diagonal.
  for (let pass = 0; pass < 2; pass += 1) {
    const minCol = Math.floor((rx - radius) / cs);
    const maxCol = Math.floor((rx + radius) / cs);
    const minRow = Math.floor((rz - radius) / cs);
    const maxRow = Math.floor((rz + radius) / cs);

    for (let r = minRow; r <= maxRow; r += 1) {
      for (let c = minCol; c <= maxCol; c += 1) {
        if (!isWallAtCell(maze, c, r)) continue;
        const left = c * cs;
        const right = left + cs;
        const top = r * cs;
        const bottom = top + cs;

        const closestX = Math.max(left, Math.min(rx, right));
        const closestZ = Math.max(top, Math.min(rz, bottom));
        const dx = rx - closestX;
        const dz = rz - closestZ;
        const distSq = dx * dx + dz * dz;

        if (distSq < radius * radius) {
          if (distSq > 1e-10) {
            const dist = Math.sqrt(distSq);
            const push = radius - dist;
            rx += (dx / dist) * push;
            rz += (dz / dist) * push;
          } else {
            // Centre à l'intérieur d'un mur : expulse par la face la plus proche.
            const penLeft = Math.abs(rx - left);
            const penRight = Math.abs(right - rx);
            const penTop = Math.abs(rz - top);
            const penBottom = Math.abs(bottom - rz);
            const minPen = Math.min(penLeft, penRight, penTop, penBottom);
            if (minPen === penLeft) rx = left - radius;
            else if (minPen === penRight) rx = right + radius;
            else if (minPen === penTop) rz = top - radius;
            else rz = bottom + radius;
          }
        }
      }
    }
  }

  return clampToPlayableArea(rx, rz, radius, maze);
}
