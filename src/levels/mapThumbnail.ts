import type { LevelContent } from '../sim/level.ts';
import { isWallAtCell } from '../sim/maze.ts';

/** Côté d'une case, en pixels du canvas ; la taille affichée est décidée par le CSS. */
const CELL_PX = 6;

/**
 * Aperçu d'une carte : murs, départ (bleu) et sortie (vert). Les fantômes n'y sont pas : la liste
 * trahirait le Spectre et le Mime, que la carte cache en jeu.
 */
export function createMapThumbnail(content: LevelContent): HTMLCanvasElement {
  const { cols, rows, spawn, exit } = content;
  const canvas = document.createElement('canvas');
  canvas.className = 'map-thumbnail';
  canvas.width = cols * CELL_PX;
  canvas.height = rows * CELL_PX;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.fillStyle = '#15123a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#6d5fe0';
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (isWallAtCell(content, col, row)) ctx.fillRect(col * CELL_PX, row * CELL_PX, CELL_PX, CELL_PX);
    }
  }
  for (const [cell, color] of [[spawn, '#38bdf8'], [exit, '#22c55e']] as const) {
    ctx.fillStyle = color;
    ctx.fillRect(cell.col * CELL_PX, cell.row * CELL_PX, CELL_PX, CELL_PX);
  }
  return canvas;
}
