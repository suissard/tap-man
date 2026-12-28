import { drawGadgets, drawMount, drawText, type MapPainter } from '../mobile/gadgetPainter.ts';
import { drawGhost, getGhostSkin } from '../mobile/ghostPainter.ts';
import { computeViewTransform, worldToScreen, type ViewTransform } from '../mobile/viewTransform.ts';
import { createGadgetsState } from '../sim/gadgets.ts';
import { buildLevelMaze, hasCell, type LevelContent } from '../sim/level.ts';
import type { LevelIssue } from '../sim/levelCheck.ts';
import { gridToWorld, isWallAtCell, worldToGrid } from '../sim/maze.ts';
import type { GridCell, MazeData } from '../sim/types.ts';

export interface EditorScene {
  content: LevelContent;
  issues: readonly LevelIssue[];
  /** Cases qui diffèrent de la graine, ou aucune si le calque n'est pas affiché. */
  changed: readonly GridCell[];
}

/**
 * Carte de l'éditeur : mêmes dessins qu'en jeu, mais tout y est visible (Spectre et Mime compris).
 * Redessinée seulement quand le niveau change.
 */
export class EditorPainter {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Contexte Canvas 2D indisponible.');
    this.canvas = canvas;
    this.ctx = ctx;
  }

  private getView(maze: MazeData): { view: ViewTransform; width: number; height: number; left: number; top: number } {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(100, Math.floor(rect.width));
    const height = Math.max(100, Math.floor(rect.height));
    return { view: computeViewTransform(width, height, maze), width, height, left: rect.left, top: rect.top };
  }

  /** Case sous le pointeur, qui peut tomber hors de la carte. */
  cellAt(clientX: number, clientY: number, content: LevelContent): GridCell {
    const maze = buildLevelMaze(content, '');
    const { view, left, top } = this.getView(maze);
    return worldToGrid(
      (clientX - left - view.offsetX) / view.scale,
      (clientY - top - view.offsetY) / view.scale,
      maze.cellSize,
    );
  }

  draw({ content, issues, changed }: EditorScene): void {
    const { ctx, canvas } = this;
    const maze = buildLevelMaze(content, '');
    const { view, width, height } = this.getView(maze);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cell = maze.cellSize * view.scale;
    const painter: MapPainter = {
      ctx,
      scale: view.scale,
      nowMs: 0,
      toScreen: (x, z) => worldToScreen(x, z, view),
    };
    const center = ({ col, row }: GridCell): { sx: number; sy: number } => {
      const { x, z } = gridToWorld(col, row, maze.cellSize);
      return painter.toScreen(x, z);
    };
    const outline = (at: GridCell, color: string, fill: string): void => {
      const { sx, sy } = center(at);
      const half = cell / 2 - 1.5;
      ctx.fillStyle = fill;
      ctx.fillRect(sx - half, sy - half, half * 2, half * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(sx - half, sy - half, half * 2, half * 2);
    };

    // Murs pleins, sol quadrillé : on vise des cases, pas des couloirs.
    for (let row = 0; row < maze.rows; row += 1) {
      for (let col = 0; col < maze.cols; col += 1) {
        const { sx, sy } = center({ col, row });
        const isWall = isWallAtCell(maze, col, row);
        const gap = isWall ? 0 : 0.5;
        ctx.fillStyle = isWall ? '#3b3399' : '#15123a';
        ctx.fillRect(sx - cell / 2 + gap, sy - cell / 2 + gap, cell + 0.5 - gap * 2, cell + 0.5 - gap * 2);
      }
    }
    for (const at of changed) outline(at, 'rgba(34, 211, 238, 0.85)', 'rgba(34, 211, 238, 0.16)');

    for (const pellet of content.pellets) {
      const { sx, sy } = center(pellet);
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(2.4, cell * 0.13), 0, Math.PI * 2);
      ctx.fillStyle = '#fde047';
      ctx.fill();
    }

    // Case où chaque mur coulissant s'arrêtera.
    for (const { to } of content.sliders) {
      const { sx, sy } = center(to);
      const half = cell * 0.36;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#a78bfa';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx - half, sy - half, half * 2, half * 2);
      ctx.setLineDash([]);
    }
    drawGadgets(painter, { maze, gadgets: createGadgetsState(maze) });
    for (const breaker of maze.gadgets?.breakers ?? []) drawMount(painter, breaker, '⚡', '#fca5a5');

    this.drawMarker(center(content.exit), cell, '#16a34a', 'FIN');
    this.drawMarker(center(content.spawn), cell, '#0284c7', 'GO');

    for (const { kind, cell: at } of content.ghosts) {
      const { sx, sy } = center(at);
      drawGhost(ctx, sx, sy, cell * 1.45, {
        skin: getGhostSkin(kind, false), expression: 'angry', lookX: 0, lookY: 0,
        lean: 0, stretch: 1, eyeOpen: 1, time: 0,
      });
    }

    const wrong = issues.filter((issue) => issue.severity === 'error').flatMap((issue) => issue.cells);
    wrong.forEach((at, i) => {
      if (!hasCell(wrong.slice(0, i), at)) outline(at, '#f43f5e', 'rgba(244, 63, 94, 0.3)');
    });
  }

  private drawMarker({ sx, sy }: { sx: number; sy: number }, cell: number, color: string, text: string): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(sx, sy, cell * 0.44, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#f0f9ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    drawText({ ctx } as MapPainter, text, sx, sy, cell * 0.36, '#ffffff');
  }
}
