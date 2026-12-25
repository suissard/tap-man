import {
  GHOST_RADIUS,
  PLAYER_RADIUS,
  VISION_FOV_RAD,
  VISION_RANGE,
} from '../sim/constants.ts';
import { getFingerRadius } from '../sim/finger.ts';
import { getSimTuning } from '../sim/tuning.ts';
import { getDynamicCells, sameCell } from '../sim/gadgetLayout.ts';
import { gridToWorld, isWallAtCell } from '../sim/maze.ts';
import { drawGadgets, drawTwinRope, type MapPainter } from './gadgetPainter.ts';
import { computeVisionConePolygon, getForwardVector } from '../sim/vision.ts';
import type { BonusKind, GhostState, MazeData, SimState, Vec2 } from '../sim/types.ts';
import {
  computeViewTransform,
  screenToWalkableWorld,
  worldToScreen as projectWorldToScreen,
  type ViewTransform,
} from './viewTransform.ts';

const BONUS_ICONS: Readonly<Record<BonusKind, { color: string; letter: string }>> = {
  power: { color: '#3b82f6', letter: 'S' },
  titan: { color: '#fb923c', letter: 'D' },
  xray: { color: '#22d3ee', letter: 'X' },
  decoy: { color: '#f472b6', letter: 'L' },
  teleporter: { color: '#a3e635', letter: 'T' },
};

/** Côté (en cellules) de la zone floue trahissant la présence du Spectre. */
const SPECTER_ZONE_CELLS = 3;

interface TransformMetrics extends ViewTransform {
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

  /** Murs et sol pré-dessinés : ne changent qu'avec le labyrinthe ou la taille d'écran. */
  private readonly background = document.createElement('canvas');
  private backgroundKey = '';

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

    const transform = computeViewTransform(cssWidth, cssHeight, maze);
    this.metrics = { ...transform, cssWidth, cssHeight };
  }

  private worldToScreen(x: number, z: number): { sx: number; sy: number } {
    return projectWorldToScreen(x, z, this.metrics);
  }

  canvasPointToWorld(clientX: number, clientY: number, maze: MazeData): Vec2 | null {
    const rect = this.canvas.getBoundingClientRect();
    const rawW = Math.floor(rect.width);
    const rawH = Math.floor(rect.height);
    if (rawW <= 0 || rawH <= 0) {
      return null;
    }
    const cssWidth = Math.max(100, rawW);
    const cssHeight = Math.max(100, rawH);
    const transform = computeViewTransform(cssWidth, cssHeight, maze);
    return screenToWalkableWorld(clientX - rect.left, clientY - rect.top, transform, maze);
  }

  /** Position monde sous le pointeur, murs compris (`null` hors du plateau). */
  canvasPointToPlane(clientX: number, clientY: number, maze?: MazeData): Vec2 | null {
    const rect = this.canvas.getBoundingClientRect();
    const rawW = Math.floor(rect.width);
    const rawH = Math.floor(rect.height);
    if (rawW <= 0 || rawH <= 0) return null;
    const transform = maze
      ? computeViewTransform(Math.max(100, rawW), Math.max(100, rawH), maze)
      : this.metrics;
    const { scale, offsetX, offsetY } = transform;
    if (scale <= 0) return null;
    return {
      x: (clientX - rect.left - offsetX) / scale,
      z: (clientY - rect.top - offsetY) / scale,
    };
  }

  private painter(nowMs: number): MapPainter {
    return {
      ctx: this.ctx,
      scale: this.metrics.scale,
      nowMs,
      toScreen: (x, z) => this.worldToScreen(x, z),
    };
  }

  private drawBackground(maze: MazeData): void {
    const { scale, offsetX, offsetY, cssWidth, cssHeight } = this.metrics;
    const { width, height } = this.canvas;
    const key = [maze.seed, width, height, scale, offsetX, offsetY].join('|');
    if (key !== this.backgroundKey) {
      const ctx = this.background.getContext('2d');
      if (!ctx) return;
      this.backgroundKey = key;
      this.background.width = width;
      this.background.height = height;
      ctx.setTransform(width / cssWidth, 0, 0, height / cssHeight, 0, 0);

      // Fond général.
      ctx.fillStyle = '#070b16';
      ctx.fillRect(0, 0, cssWidth, cssHeight);

      const csPx = maze.cellSize * scale;

      // Sol du labyrinthe.
      ctx.fillStyle = '#111a30';
      ctx.fillRect(offsetX, offsetY, maze.cols * csPx, maze.rows * csPx);

      // Murs et quadrillage léger ; portes et murs mobiles sont dessinés à part.
      const dynamic = getDynamicCells(maze.gadgets);
      for (let r = 0; r < maze.rows; r += 1) {
        for (let c = 0; c < maze.cols; c += 1) {
          const px = offsetX + c * csPx;
          const py = offsetY + r * csPx;
          if (isWallAtCell(maze, c, r) && !dynamic.some((d) => sameCell(d, { col: c, row: r }))) {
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
    }
    this.ctx.drawImage(this.background, 0, 0, cssWidth, cssHeight);
  }

  /** Le Spectre n'est jamais montré : seul un grésillement couvre approximativement sa zone. */
  private drawSpecterStatic(ghost: GhostState, maze: MazeData, nowMs: number): void {
    const zone = maze.cellSize * SPECTER_ZONE_CELLS;
    const origin = this.worldToScreen(
      Math.floor(ghost.x / zone) * zone,
      Math.floor(ghost.z / zone) * zone,
    );
    const size = zone * this.metrics.scale;
    const frame = Math.floor(nowMs / 90);
    this.ctx.fillStyle = 'rgba(216, 180, 254, 0.3)';
    for (let i = 0; i < 26; i += 1) {
      const u = Math.abs(Math.sin((frame + 1) * 12.9898 + i * 78.233) * 43758.5453) % 1;
      const v = Math.abs(Math.sin((frame + 1) * 39.3461 + i * 11.135) * 24634.6345) % 1;
      this.ctx.fillRect(origin.sx + u * size, origin.sy + v * size, 3, 1.5);
    }
  }

  private drawExtras(state: SimState, nowMs: number): void {
    const { beacon, bonus, decoy } = state.extras;
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.008);
    const cellPx = state.maze.cellSize * this.metrics.scale;
    if (bonus) {
      const pt = this.worldToScreen(bonus.x, bonus.z);
      const icon = BONUS_ICONS[bonus.kind];
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, cellPx * (0.3 + pulse * 0.06), 0, Math.PI * 2);
      ctx.fillStyle = icon.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = `800 ${Math.max(9, Math.floor(cellPx * 0.36))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(icon.letter, pt.sx, pt.sy);
    }
    for (const [marker, color] of [[decoy, '#f472b6'], [beacon, '#38bdf8']] as const) {
      if (!marker) continue;
      const pt = this.worldToScreen(marker.x, marker.z);
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, cellPx * (0.2 + pulse * 0.35), 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  private ghostColors(ghost: GhostState, powered: boolean): { fill: string; stroke: string } {
    if (powered) return { fill: '#2563eb', stroke: '#bfdbfe' };
    switch (ghost.kind) {
      case 'stalker':
        return ghost.pinned
          ? { fill: '#991b1b', stroke: '#fca5a5' }
          : { fill: '#ef4444', stroke: '#fecaca' };
      case 'shy':
        return ghost.frozen
          ? { fill: '#93c5fd', stroke: '#38bdf8' }
          : { fill: '#f8fafc', stroke: '#cbd5e1' };
      case 'crawler':
        return { fill: '#22c55e', stroke: '#bbf7d0' };
      case 'electric':
        return { fill: '#facc15', stroke: '#fef9c3' };
      case 'specter':
        return { fill: '#a855f7', stroke: '#e9d5ff' };
      case 'balloon':
        return { fill: '#fb7185', stroke: '#ffe4e6' };
      case 'blind':
        return ghost.mood === 'alert'
          ? { fill: '#94a3b8', stroke: '#f43f5e' }
          : { fill: '#64748b', stroke: '#cbd5e1' };
      case 'mimic':
        return { fill: '#f97316', stroke: '#fed7aa' };
      case 'thief':
        return { fill: '#0f766e', stroke: ghost.mood === 'carry' ? '#fde047' : '#99f6e4' };
      case 'twin':
        return { fill: '#ec4899', stroke: '#fbcfe8' };
    }
  }

  render(state: SimState, nowMs: number): void {
    const { maze, player, finger, ghosts, pellets, exitUnlocked } = state;
    this.updateCanvasSize(maze);
    const ctx = this.ctx;
    const { scale } = this.metrics;

    this.drawBackground(maze);
    drawGadgets(this.painter(nowMs), state);
    const csPx = maze.cellSize * scale;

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

    this.drawExtras(state, nowMs);
    drawTwinRope(this.painter(nowMs), state);

    // Fantômes.
    for (const ghost of ghosts) {
      if (ghost.kind === 'specter') {
        this.drawSpecterStatic(ghost, maze, nowMs);
        continue;
      }
      if (ghost.mood === 'gone') continue;
      const stunned = (ghost.stunRemaining ?? 0) > 0;
      const pt = this.worldToScreen(ghost.x, ghost.z);
      if (ghost.kind === 'mimic' && !stunned && ghost.mood !== 'alert') {
        // Déguisé, le Mime est identique à une pastille ; en chemin, il est introuvable.
        if (ghost.mood === 'disguised') {
          ctx.fillStyle = '#fde047';
          ctx.beginPath();
          ctx.arc(pt.sx, pt.sy, pelletR, 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      const swell = ghost.mood === 'inflated' ? 1.5 + 0.15 * Math.sin(nowMs * 0.02) : 1;
      const r = GHOST_RADIUS * scale * swell;

      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, r, 0, Math.PI * 2);
      const colors = this.ghostColors(ghost, state.extras.power > 0);
      ctx.fillStyle = colors.fill;
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = ghost.pinned || ghost.frozen || stunned ? 2.8 : 1.5;
      ctx.fill();
      ctx.stroke();

      // Indicateur compact d'état.
      if (ghost.frozen || ghost.pinned || stunned) {
        ctx.fillStyle = ghost.kind === 'stalker' ? '#fef2f2' : '#082f49';
        ctx.font = `800 ${Math.max(8, Math.floor(r * 0.95))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(stunned ? String(Math.ceil(ghost.stunRemaining ?? 0)) : ghost.frozen ? '❄' : '!', pt.sx, pt.sy);
      }
    }

    // Tir laser.
    const shot = state.extras.laserShot;
    if (shot) {
      const from = this.worldToScreen(shot.x, shot.z);
      const to = this.worldToScreen(shot.toX, shot.toZ);
      ctx.beginPath();
      ctx.moveTo(from.sx, from.sy);
      ctx.lineTo(to.sx, to.sy);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3;
      ctx.stroke();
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

    // Doigt géant (préavis grandissant configurable ou appui actif).
    if (finger.phase === 'telegraph' || finger.phase === 'active') {
      const fPt = this.worldToScreen(finger.x, finger.z);
      const maxR = getFingerRadius(finger) * scale;
      const telegraphSeconds = getSimTuning(state).fingerTelegraphSeconds;

      if (finger.phase === 'telegraph') {
        const progress = Math.min(1, finger.telegraphElapsed / telegraphSeconds);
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
