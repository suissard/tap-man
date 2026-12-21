import { isWallAtCell, worldToGrid } from '../sim/maze.ts';
import type { MazeData, Vec2 } from '../sim/types.ts';

export const VIEW_PADDING_PX = 16;

export interface ViewTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Calcule la transformation linéaire uniforme entre coordonnées monde et pixels CSS
 * (centrée avec marges / letterbox). Module pur sans DOM ni Canvas.
 */
export function computeViewTransform(
  cssWidth: number,
  cssHeight: number,
  maze: MazeData,
  padding = VIEW_PADDING_PX,
): ViewTransform {
  const worldW = maze.cols * maze.cellSize;
  const worldH = maze.rows * maze.cellSize;

  if (
    !Number.isFinite(cssWidth) ||
    !Number.isFinite(cssHeight) ||
    cssWidth <= 0 ||
    cssHeight <= 0 ||
    worldW <= 0 ||
    worldH <= 0
  ) {
    return { scale: 0, offsetX: 0, offsetY: 0 };
  }

  const availW = cssWidth - padding * 2;
  const availH = cssHeight - padding * 2;
  if (availW <= 0 || availH <= 0) {
    return { scale: 0, offsetX: 0, offsetY: 0 };
  }

  const scale = Math.min(availW / worldW, availH / worldH);
  const offsetX = (cssWidth - worldW * scale) * 0.5;
  const offsetY = (cssHeight - worldH * scale) * 0.5;
  return { scale, offsetX, offsetY };
}

/** Convertit une position monde (x, z) en coordonnées écran CSS (sx, sy). */
export function worldToScreen(
  x: number,
  z: number,
  transform: ViewTransform,
): { sx: number; sy: number } {
  return {
    sx: transform.offsetX + x * transform.scale,
    sy: transform.offsetY + z * transform.scale,
  };
}

/**
 * Convertit une position écran CSS locale (lx, ly) en coordonnées monde bornées au plateau.
 * Pour les interactions du doigt géant, préférer `screenToWalkableWorld`.
 */
export function screenToWorld(
  lx: number,
  ly: number,
  transform: ViewTransform,
  maze: MazeData,
): Vec2 {
  if (
    !Number.isFinite(transform.scale) ||
    transform.scale <= 0 ||
    !Number.isFinite(lx) ||
    !Number.isFinite(ly)
  ) {
    return { x: 0, z: 0 };
  }

  const worldW = maze.cols * maze.cellSize;
  const worldH = maze.rows * maze.cellSize;
  const x = (lx - transform.offsetX) / transform.scale;
  const z = (ly - transform.offsetY) / transform.scale;
  return {
    x: Math.max(0, Math.min(worldW, x)),
    z: Math.max(0, Math.min(worldH, z)),
  };
}

/**
 * Convertit une position écran CSS locale (lx, ly) en coordonnées monde praticables.
 * Retourne `null` si le point tombe hors du plateau (zone letterbox), sur un canvas dégénéré
 * ou sur une cellule mur (`isWallAtCell`).
 */
export function screenToWalkableWorld(
  lx: number,
  ly: number,
  transform: ViewTransform,
  maze: MazeData,
): Vec2 | null {
  if (
    !Number.isFinite(transform.scale) ||
    transform.scale <= 0 ||
    !Number.isFinite(lx) ||
    !Number.isFinite(ly)
  ) {
    return null;
  }

  const worldW = maze.cols * maze.cellSize;
  const worldH = maze.rows * maze.cellSize;
  const x = (lx - transform.offsetX) / transform.scale;
  const z = (ly - transform.offsetY) / transform.scale;

  if (x < 0 || x >= worldW || z < 0 || z >= worldH) {
    return null;
  }

  const cell = worldToGrid(x, z, maze.cellSize);
  if (isWallAtCell(maze, cell.col, cell.row)) {
    return null;
  }

  return { x, z };
}
