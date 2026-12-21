import {
  FINGER_RADIUS,
  FINGER_TELEGRAPH_SECONDS,
  GHOST_RADIUS,
  PLAYER_RADIUS,
  VISION_FOV_RAD,
  VISION_RANGE,
} from '../sim/constants.ts';
import { gridToWorld, isWallAtCell } from '../sim/maze.ts';
import { computeVisionConePolygon, getForwardVector } from '../sim/vision.ts';
import type { MazeData, SimState, Vec2 } from '../sim/types.ts';

interface TransformMetrics {
  scale: number;
  offsetX: number;
  offsetY: number;
  cssWidth: number;
  cssHeight: number;
}

/**
 * Rendu Canvas 2D haute densité pour l'hôte mobile (vue de dessus).
 * Convertit aussi avec précision les coordonnées tactiles écran -> monde.
 */
export class MobileRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private metrics: TransformMetrics = { scale: 1, offsetX: 0, offsetY: 0, cssWidth: 1, cssHeight: 1 };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexte Canvas 2D indisponible.');
    }
    this.ctx = ctx;
  }

  private updateCanvasSize(maze: MazeData): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(100, Math.floor(rect.width));
    const cssHeight = Math.max(100, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(cssWidth * dpr);
    const targetH = Math.floor(cssHeight * dpr);

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const worldW = maze.cols * maze.cellSize;
    const worldH = maze.rows * maze.cellSize;
    const pad = 16;
    const scale = Math.min((cssWidth - pad * 2) / worldW, (cssHeight - pad * 2) / worldH);
    const offsetX = (cssWidth - worldW * scale) * 0.5;
    const offsetY = (cssHeight - worldH * scale) * 0.5;

    this.metrics = { scale, offsetX, offsetY, cssWidth, cssHeight };
  }

  private worldToScreen(x: number, z: number): { sx: number; sy: number } {
    return {
      sx: this.metrics.offsetX + x * this.metrics.scale,
      sy: this.metrics.offsetY + z * this.metrics.scale,
    };
  }

  canvasPointToWorld(clientX: number, clientY: number, maze: MazeData): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    const worldW = maze.cols * maze.cellSize;
    const worldH = maze.rows * maze.cellSize;
    const x = (lx - this.metrics.offsetX) / this.metrics.scale;
    const z = (ly - this.metrics.offsetY) / this.metrics.scale;
    return {
      x: Math.max(0, Math.min(worldW, x)),
      z: Math.max(0, Math.min(worldH, z)),
    };
  }

  render(state: SimState, nowMs: number): void {
    const { maze, player, finger, ghosts, pellets, exitUnlocked } = state;
    this.updateCanvasSize(maze);
    const ctx = this.ctx;
    const { scale, offsetX, offsetY, cssWidth, cssHeight } = this.metrics;

    // Fond général.
    ctx.fillStyle = '#070b16';
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    const csPx = maze.cellSize * scale;

    // Sol du labyrinthe.
    ctx.fillStyle = '#111a30';
    ctx.fillRect(offsetX, offsetY, maze.cols * csPx, maze.rows * csPx);

    // Murs et quadrillage léger.
    for (let r = 0; r < maze.rows; r += 1) {
      for (let c = 0; c < maze.cols; c += 1) {
        const px = offsetX + c * csPx;
        const py = offsetY + r * csPx;
        if (isWallAtCell(maze, c, r)) {
          ctx.fillStyle = '#243563';
          ctx.fillRect(px, py, csPx + 0.5, csPx + 0.5);
          ctx.strokeStyle = '#364f91';
          ctx.lineWidth = 1;
          ctx.strokeRect(px + 0.5, py + 0.5, Math.max(0, csPx - 1), Math.max(0, csPx - 1));
        } else {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
          ctx.lineWidth = 1;
          ctx.strokeRect(px, py, csPx, csPx);
        }
      }
    }

    // Portail de sortie.
    const exitWorld = gridToWorld(maze.exitCell.col, maze.exitCell.row, maze.cellSize);
    const exitPt = this.worldToScreen(exitWorld.x, exitWorld.z);
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.006);
    const exitR = csPx * 0.36;
    ctx.beginPath();
    ctx.arc(exitPt.sx, exitPt.sy, exitR, 0, Math.PI * 2);
    if (exitUnlocked) {
      ctx.fillStyle = `rgba(34, 197, 94, ${0.42 + pulse * 0.3})`;
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 2.5;
    } else {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = exitUnlocked ? '#dcfce7' : '#94a3b8';
    ctx.font = `700 ${Math.max(8, Math.floor(csPx * 0.24))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FIN', exitPt.sx, exitPt.sy);

    // Cône de vision dynamique du joueur VR (raycast 2D identique à l'IA du Timide).
    const cone = computeVisionConePolygon(maze, player, player.yaw, VISION_FOV_RAD, VISION_RANGE, 48);
    if (cone.length >= 3) {
      ctx.beginPath();
      const first = this.worldToScreen(cone[0]?.x ?? player.x, cone[0]?.z ?? player.z);
      ctx.moveTo(first.sx, first.sy);
      for (let i = 1; i < cone.length; i += 1) {
        const p = this.worldToScreen(cone[i]?.x ?? player.x, cone[i]?.z ?? player.z);
        ctx.lineTo(p.sx, p.sy);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(250, 204, 21, 0.20)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // Pastilles restantes.
    ctx.fillStyle = '#fde047';
    const pelletR = Math.max(2.5, csPx * 0.13);
    for (const p of pellets) {
      if (p.collected) continue;
      const pt = this.worldToScreen(p.x, p.z);
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, pelletR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fantômes.
    for (const ghost of ghosts) {
      const pt = this.worldToScreen(ghost.x, ghost.z);
      const r = GHOST_RADIUS * scale;

      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, r, 0, Math.PI * 2);
      if (ghost.kind === 'stalker') {
        ctx.fillStyle = ghost.pinned ? '#991b1b' : '#ef4444';
        ctx.strokeStyle = ghost.pinned ? '#fca5a5' : '#fecaca';
      } else {
        ctx.fillStyle = ghost.frozen ? '#93c5fd' : '#f8fafc';
        ctx.strokeStyle = ghost.frozen ? '#38bdf8' : '#cbd5e1';
      }
      ctx.lineWidth = ghost.pinned || ghost.frozen ? 2.8 : 1.5;
      ctx.fill();
      ctx.stroke();

      // Indicateur compact d'état.
      if (ghost.frozen || ghost.pinned) {
        ctx.fillStyle = ghost.frozen ? '#082f49' : '#fef2f2';
        ctx.font = `800 ${Math.max(8, Math.floor(r * 0.95))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ghost.frozen ? '❄' : '!', pt.sx, pt.sy);
      }
    }

    // Joueur VR.
    const playerPt = this.worldToScreen(player.x, player.z);
    const pr = PLAYER_RADIUS * scale;
    const fwd = getForwardVector(player.yaw);

    if (player.invincibleRemaining > 0 && Math.floor(nowMs / 120) % 2 === 0) {
      ctx.globalAlpha = 0.5;
    }

    // Anneau cyan si accroupi.
    if (player.crouching) {
      ctx.beginPath();
      ctx.arc(playerPt.sx, playerPt.sy, pr * 1.45, 0, Math.PI * 2);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(playerPt.sx, playerPt.sy, pr, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Flèche de direction.
    ctx.beginPath();
    ctx.moveTo(playerPt.sx, playerPt.sy);
    ctx.lineTo(playerPt.sx + fwd.x * pr * 2.0, playerPt.sy + fwd.z * pr * 2.0);
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.globalAlpha = 1;

    // Doigt géant (préavis grandissant 0,4 s ou appui actif).
    if (finger.phase === 'telegraph' || finger.phase === 'active') {
      const fPt = this.worldToScreen(finger.x, finger.z);
      const maxR = FINGER_RADIUS * scale;

      if (finger.phase === 'telegraph') {
        const progress = Math.min(1, finger.telegraphElapsed / FINGER_TELEGRAPH_SECONDS);
        ctx.beginPath();
        ctx.arc(fPt.sx, fPt.sy, maxR, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(251, 146, 60, 0.7)';
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(fPt.sx, fPt.sy, Math.max(2, maxR * progress), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(251, 146, 60, 0.35)';
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(fPt.sx, fPt.sy, maxR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(249, 115, 22, 0.45)';
        ctx.fill();
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.fillStyle = '#fff7ed';
        ctx.font = `700 ${Math.max(9, Math.floor(maxR * 0.42))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('DOIGT', fPt.sx, fPt.sy);
      }
    }
  }
}
