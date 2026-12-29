import {
  BONUS_LIFETIME_SECONDS,
  LASER_SHOT_VISIBLE_SECONDS,
  LIGHT_SECONDS,
  MAX_ENERGY,
  VISION_FOV_RAD,
  VISION_RANGE,
} from '../sim/constants.ts';
import { getFingerRadius } from '../sim/finger.ts';
import { getSimTuning } from '../sim/tuning.ts';
import { getDynamicCells, sameCell } from '../sim/gadgetLayout.ts';
import { getMazeKey, gridToWorld, isWallAtCell } from '../sim/maze.ts';
import { drawGadgets, drawTwinRope, type MapPainter } from './gadgetPainter.ts';
import {
  drawGhost,
  getBlink,
  getGhostExpression,
  getGhostSkin,
  isGhostRevealed,
  isGhostStunned,
} from './ghostPainter.ts';
import { drawElectrocution, drawLightning } from './lightningPainter.ts';
import { MapEffects } from './MapEffects.ts';
import { drawTutorialMarks } from './tutorialPainter.ts';
import { isFingerBlockedByPlayer } from '../sim/player.ts';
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
/** Côté du dessin d'un fantôme, en cellules (le corps en occupe environ les trois quarts). */
const GHOST_SPRITE_CELLS = 1.6;
const PLAYER_RADIUS_CELLS = 0.33;
/** Au-delà de ce saut (m) en une image, le fantôme a été téléporté : aucune inclinaison. */
const TELEPORT_JUMP_METERS = 1;
/** Rayon (px) de l'anneau d'énergie : il doit dépasser du pouce posé sur l'écran. */
const FINGER_HALO_MIN_PX = 44;

interface GhostMotion extends Vec2 {
  /** Vitesse lissée (m/s) : regard et inclinaison. */
  vx: number;
  vz: number;
  /** Écrasement lissé : 1 au repos. */
  stretch: number;
}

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
  private readonly motions = new Map<string, GhostMotion>();
  /** Fantômes touchés par le fusil VR et encore paralysés. */
  private readonly electrocuted = new Set<string>();
  private lastRenderMs: number | null = null;
  readonly effects: MapEffects;
  /** Le coureur parle : des ondes sonores partent de lui. */
  runnerTalking = false;
  /** Pixels dessinés par pixel CSS, au plus : un très grand canvas de fond le réduit. */
  maxPixelRatio = 2.5;

  constructor(canvas: HTMLCanvasElement, reducedMotion = false) {
    this.canvas = canvas;
    this.effects = new MapEffects(reducedMotion);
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
    const dpr = Math.min(this.maxPixelRatio, window.devicePixelRatio || 1);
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

  private drawBackground(state: SimState): void {
    const { maze, gadgets } = state;
    const { scale, offsetX, offsetY, cssWidth, cssHeight } = this.metrics;
    const { width, height } = this.canvas;
    const slidersActive = gadgets.sliders.length > 0;
    const key = [getMazeKey(maze), width, height, scale, offsetX, offsetY].join('|');
    if (key !== this.backgroundKey) {
      const ctx = this.background.getContext('2d');
      if (!ctx) return;
      this.backgroundKey = key;
      this.background.width = width;
      this.background.height = height;
      ctx.setTransform(width / cssWidth, 0, 0, height / cssHeight, 0, 0);

      const cs = maze.cellSize * scale;
      const boardW = maze.cols * cs;
      const boardH = maze.rows * cs;

      // Sol : lueur violette au centre, plus sombre vers les bords.
      const floor = ctx.createRadialGradient(
        offsetX + boardW / 2, offsetY + boardH / 2, cs,
        offsetX + boardW / 2, offsetY + boardH / 2, boardW * 0.75,
      );
      floor.addColorStop(0, '#1d1846');
      floor.addColorStop(1, '#0d0b26');
      ctx.fillStyle = floor;
      ctx.fillRect(offsetX, offsetY, boardW, boardH);

      // Portes et murs mobiles sont dessinés à part, sauf les murs coulissants pas encore actifs.
      const inactive = slidersActive ? [] : (maze.gadgets?.sliders ?? []).map((s) => s.from);
      const dynamic = getDynamicCells(maze.gadgets).filter(
        (cell) => !inactive.some((other) => sameCell(other, cell)),
      );
      const isWall = (col: number, row: number): boolean =>
        col >= 0 && row >= 0 && col < maze.cols && row < maze.rows
        && isWallAtCell(maze, col, row)
        && !dynamic.some((d) => sameCell(d, { col, row }));

      const wallFill = ctx.createLinearGradient(0, offsetY, 0, offsetY + boardH);
      wallFill.addColorStop(0, '#37308f');
      wallFill.addColorStop(1, '#272070');
      ctx.fillStyle = wallFill;
      for (let r = 0; r < maze.rows; r += 1) {
        for (let c = 0; c < maze.cols; c += 1) {
          if (isWall(c, r)) ctx.fillRect(offsetX + c * cs, offsetY + r * cs, cs + 0.5, cs + 0.5);
        }
      }

      // Contour néon : uniquement entre un mur et un couloir, pour des blocs d'un seul tenant.
      ctx.beginPath();
      for (let r = 0; r < maze.rows; r += 1) {
        for (let c = 0; c < maze.cols; c += 1) {
          if (!isWall(c, r)) continue;
          const x = offsetX + c * cs;
          const y = offsetY + r * cs;
          const edges = [
            [0, -1, x, y, x + cs, y],
            [0, 1, x, y + cs, x + cs, y + cs],
            [-1, 0, x, y, x, y + cs],
            [1, 0, x + cs, y, x + cs, y + cs],
          ] as const;
          for (const [dc, dr, x1, y1, x2, y2] of edges) {
            if (isWall(c + dc, r + dr)) continue;
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
          }
        }
      }
      ctx.lineCap = 'round';
      ctx.shadowColor = '#7c6cff';
      ctx.shadowBlur = 10;
      ctx.strokeStyle = '#8b7dff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.shadowBlur = 0;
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
    const { bonus, decoy } = state.extras;
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.008);
    const cellPx = state.maze.cellSize * this.metrics.scale;
    if (bonus) {
      const pt = this.worldToScreen(bonus.x, bonus.z);
      const icon = BONUS_ICONS[bonus.kind];
      this.drawGlow(pt.sx, pt.sy, cellPx * (1 + pulse * 0.25), icon.color, 0.6);
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, cellPx * (0.4 + pulse * 0.05), 0, Math.PI * 2);
      ctx.fillStyle = icon.color;
      ctx.fill();
      // L'anneau se vide avec le temps restant.
      ctx.beginPath();
      ctx.arc(
        pt.sx, pt.sy, cellPx * 0.58, -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * Math.min(1, bonus.remaining / BONUS_LIFETIME_SECONDS),
      );
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = `800 ${Math.max(9, Math.floor(cellPx * 0.5))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(icon.letter, pt.sx, pt.sy);
    }
    if (decoy) {
      const pt = this.worldToScreen(decoy.x, decoy.z);
      this.drawGlow(pt.sx, pt.sy, cellPx * 0.9, '#f472b6', 0.6);
      // Deux ondes décalées, comme un sonar.
      for (const phase of [0, 0.5]) {
        const t = (nowMs / 1100 + phase) % 1;
        ctx.globalAlpha = 1 - t;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, cellPx * (0.2 + t * 1.3), 0, Math.PI * 2);
        ctx.strokeStyle = '#f472b6';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }

  /** Cases éclairées par le doigt : le chemin tracé, qui s'estompe de la plus ancienne à la dernière. */
  private drawLights(state: SimState, nowMs: number): void {
    const { ctx } = this;
    const { lights } = state.extras;
    const cell = state.maze.cellSize;
    const cellPx = cell * this.metrics.scale;
    lights.forEach((light, i) => {
      const age = Math.max(0, light.remaining / LIGHT_SECONDS);
      const { sx, sy } = this.worldToScreen(light.x, light.z);
      this.drawGlow(sx, sy, cellPx * 1.15, '#7dd3fc', age);
      const half = cellPx * (0.36 + 0.04 * Math.sin(nowMs * 0.006 - i * 0.7));
      ctx.globalAlpha = age;
      ctx.fillStyle = 'rgba(186, 230, 253, 0.8)';
      ctx.fillRect(sx - half, sy - half, half * 2, half * 2);
      const before = lights[i - 1];
      if (before && Math.hypot(before.x - light.x, before.z - light.z) < cell * 1.1) {
        const from = this.worldToScreen(before.x, before.z);
        ctx.beginPath();
        ctx.moveTo(from.sx, from.sy);
        ctx.lineTo(sx, sy);
        ctx.strokeStyle = '#e0f2fe';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    });
    ctx.globalAlpha = 1;
  }

  private drawGlow(sx: number, sy: number, radius: number, color: string, alpha: number): void {
    const { ctx } = this;
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, radius);
    glow.addColorStop(0, color);
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Une pastille, ou un Mime déguisé : le dessin doit rester strictement identique. */
  private drawPellet(x: number, z: number, nowMs: number): void {
    const { ctx } = this;
    const { sx, sy } = this.worldToScreen(x, z);
    // La pulsation traverse la carte en diagonale : elle ne dépend que de la position.
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.005 - (x + z) * 0.35);
    const r = Math.max(2.4, this.metrics.scale * 0.24) * (0.9 + pulse * 0.25);
    ctx.fillStyle = `rgba(253, 224, 71, ${0.14 + pulse * 0.14})`;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawExit(state: SimState, csPx: number, nowMs: number): void {
    const { ctx } = this;
    const { maze, exitUnlocked } = state;
    const world = gridToWorld(maze.exitCell.col, maze.exitCell.row, maze.cellSize);
    const { sx, sy } = this.worldToScreen(world.x, world.z);
    const r = csPx * 0.42;
    if (exitUnlocked) {
      const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.006);
      this.drawGlow(sx, sy, csPx * (1.5 + pulse * 0.5), '#4ade80', 0.75);
      ctx.lineWidth = 3;
      for (let i = 0; i < 3; i += 1) {
        const start = nowMs * 0.004 + (i * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.arc(sx, sy, r * 1.35, start, start + 1.3);
        ctx.strokeStyle = '#bbf7d0';
        ctx.stroke();
      }
    }
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = exitUnlocked ? '#16a34a' : 'rgba(148, 163, 184, 0.18)';
    ctx.fill();
    ctx.strokeStyle = exitUnlocked ? '#86efac' : '#64748b';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = exitUnlocked ? '#ffffff' : '#94a3b8';
    ctx.font = `800 ${Math.max(8, Math.floor(csPx * 0.34))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FIN', sx, sy);
  }

  private trackMotion(ghost: GhostState, squashed: boolean, dt: number): GhostMotion {
    const last = this.motions.get(ghost.id);
    const motion = last ?? { x: ghost.x, z: ghost.z, vx: 0, vz: 0, stretch: 1 };
    this.motions.set(ghost.id, motion);
    if (dt > 0) {
      const dx = ghost.x - motion.x;
      const dz = ghost.z - motion.z;
      const jumped = Math.hypot(dx, dz) > TELEPORT_JUMP_METERS;
      const ease = 1 - Math.exp(-8 * dt);
      motion.vx += ((jumped ? 0 : dx / dt) - motion.vx) * ease;
      motion.vz += ((jumped ? 0 : dz / dt) - motion.vz) * ease;
      motion.stretch += ((squashed ? 0.8 : 1) - motion.stretch) * (1 - Math.exp(-16 * dt));
    }
    motion.x = ghost.x;
    motion.z = ghost.z;
    return motion;
  }

  private drawRevealedGhost(
    ghost: GhostState, index: number, state: SimState, nowMs: number, dt: number,
  ): void {
    const { ctx } = this;
    const { maze, player, extras } = state;
    const stunned = isGhostStunned(ghost);
    const powered = extras.power > 0;
    const motion = this.trackMotion(ghost, stunned || ghost.pinned, dt);
    const electrocuted = this.electrocuted.has(ghost.id);
    const at = this.worldToScreen(ghost.x, ghost.z);
    const sx = at.sx + (electrocuted ? Math.sin(nowMs * 0.09) * 1.5 : 0);
    const { sy } = at;
    const cell = maze.cellSize * this.metrics.scale;
    const time = nowMs / 1000 + index * 1.37;

    const swell = ghost.mood === 'inflated' ? 1.3 + 0.08 * Math.sin(nowMs * 0.02) : 1;
    const size = cell * GHOST_SPRITE_CELLS * swell;
    const speed = Math.hypot(motion.vx, motion.vz);
    // En marche il regarde devant lui ; à l'arrêt, il fixe le coureur.
    const gazeX = speed > 0.4 ? motion.vx : player.x - ghost.x;
    const gazeZ = speed > 0.4 ? motion.vz : player.z - ghost.z;
    const gaze = Math.hypot(gazeX, gazeZ) || 1;
    // Le Rampant glisse au ras du sol.
    const crawl = ghost.kind === 'crawler' ? 0.76 : 1;
    const breathe = 1 + 0.045 * Math.sin(time * 6.4);
    const skin = getGhostSkin(ghost.kind, powered);

    if (ghost.mood === 'alert' || ghost.mood === 'carry') {
      this.drawGlow(sx, sy, size * 0.75, ghost.mood === 'carry' ? '#fde047' : '#f43f5e', 0.55);
    }
    drawGhost(ctx, sx, sy, size, {
      skin,
      expression: getGhostExpression(ghost, powered),
      lookX: gazeX / gaze,
      lookY: gazeZ / gaze,
      lean: Math.max(-0.22, Math.min(0.22, motion.vx * 0.06)),
      stretch: motion.stretch * crawl * breathe,
      eyeOpen: getBlink(time),
      time,
    });

    if (electrocuted) drawElectrocution(ctx, sx, sy, size * 0.42, nowMs);

    const status = stunned
      ? String(Math.ceil(ghost.stunRemaining ?? 0))
      : ghost.frozen ? '❄' : ghost.pinned ? '!' : '';
    if (status) {
      ctx.font = `900 ${Math.max(10, Math.floor(cell * 0.5))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#07061a';
      ctx.strokeText(status, sx + cell * 0.55, sy - cell * 0.45);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(status, sx + cell * 0.55, sy - cell * 0.45);
    }
  }

  private drawPlayer(state: SimState, csPx: number, nowMs: number): void {
    const { ctx } = this;
    const { player } = state;
    const { sx, sy } = this.worldToScreen(player.x, player.z);
    const r = csPx * PLAYER_RADIUS_CELLS;
    const fwd = getForwardVector(player.yaw);

    this.drawGlow(sx, sy, r * 2.6, '#38bdf8', 0.55);
    ctx.save();
    if (player.invincibleRemaining > 0) ctx.globalAlpha = 0.6 + 0.3 * Math.sin(nowMs * 0.012);
    if (player.crouching) {
      ctx.beginPath();
      ctx.arc(sx, sy, r * 1.55, 0, Math.PI * 2);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.translate(sx, sy);
    ctx.rotate(Math.atan2(fwd.z, fwd.x));
    // Pointe de direction, puis casque et visière tournés vers l'avant.
    ctx.beginPath();
    ctx.moveTo(r * 1.75, 0);
    ctx.lineTo(r * 0.8, -r * 0.62);
    ctx.lineTo(r * 0.8, r * 0.62);
    ctx.closePath();
    ctx.fillStyle = '#fde047';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#f0f9ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(r * 0.42, 0, r * 0.3, r * 0.62, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#082f49';
    ctx.fill();
    ctx.restore();
  }

  private drawVoiceWaves(state: SimState, csPx: number, nowMs: number): void {
    const { ctx } = this;
    const { sx, sy } = this.worldToScreen(state.player.x, state.player.z);
    ctx.lineWidth = 3;
    for (const offset of [0, 0.5]) {
      const progress = (nowMs / 900 + offset) % 1;
      ctx.beginPath();
      ctx.arc(sx, sy, csPx * (0.45 + progress * 0.75), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(134, 239, 172, ${(0.85 * (1 - progress)).toFixed(3)})`;
      ctx.stroke();
    }
  }

  private drawFinger(state: SimState): void {
    const { finger } = state;
    if (finger.phase !== 'telegraph' && finger.phase !== 'active') return;
    const { ctx } = this;
    const { sx, sy } = this.worldToScreen(finger.x, finger.z);
    const r = getFingerRadius(finger) * this.metrics.scale;
    const cell = state.maze.cellSize * this.metrics.scale;
    const halo = Math.max(r * 1.5, Math.min(FINGER_HALO_MIN_PX, cell * 2.6));
    const active = finger.phase === 'active';
    const progress = active
      ? 1
      : Math.min(1, finger.telegraphElapsed / getSimTuning(state).fingerTelegraphSeconds);

    // Zone réellement écrasée.
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? 'rgba(251, 146, 60, 0.75)' : `rgba(251, 146, 60, ${0.15 + progress * 0.3})`;
    ctx.fill();
    ctx.strokeStyle = active ? '#ffedd5' : '#fb923c';
    ctx.lineWidth = 2;
    ctx.stroke();

    if (!active) {
      // L'anneau se referme sur la cible pendant le préavis.
      ctx.beginPath();
      ctx.arc(sx, sy, halo + (r - halo) * progress, 0, Math.PI * 2);
      // Rouge et complet : le coureur est dessous, le doigt attend au-dessus de lui.
      const waiting = isFingerBlockedByPlayer(state.player, finger, getFingerRadius(finger));
      ctx.strokeStyle = waiting ? '#f43f5e' : '#fdba74';
      ctx.lineWidth = waiting ? 5 : 3;
      ctx.stroke();
      return;
    }

    // Empreinte digitale.
    ctx.strokeStyle = 'rgba(124, 45, 18, 0.55)';
    ctx.lineWidth = Math.max(1, r * 0.09);
    for (const k of [0.25, 0.5, 0.75]) {
      ctx.beginPath();
      ctx.ellipse(sx, sy + r * 0.12, r * k * 0.8, r * k, 0, Math.PI * 0.85, Math.PI * 2.15);
      ctx.stroke();
    }

    // Énergie restante autour du pouce.
    const ratio = Math.max(0, Math.min(1, finger.energy / MAX_ENERGY));
    ctx.lineCap = 'round';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(sx, sy, halo, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(7, 6, 26, 0.6)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(sx, sy, halo, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
    ctx.strokeStyle = ratio < 0.25 ? '#f43f5e' : ratio < 0.5 ? '#fb923c' : '#a3e635';
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  render(state: SimState, nowMs: number): void {
    const { maze, player, ghosts, pellets } = state;
    this.updateCanvasSize(maze);
    const ctx = this.ctx;
    const { scale, cssWidth, cssHeight } = this.metrics;
    const dt = this.lastRenderMs === null ? 0 : Math.min(0.1, Math.max(0, (nowMs - this.lastRenderMs) / 1000));
    this.lastRenderMs = nowMs;
    const csPx = maze.cellSize * scale;

    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const shake = this.effects.step(nowMs);
    ctx.save();
    ctx.translate(shake.dx, shake.dy);

    this.drawBackground(state);
    drawGadgets(this.painter(nowMs), state);
    this.drawExit(state, csPx, nowMs);

    // Cône de vision dynamique du joueur VR (raycast 2D identique à l'IA du Timide).
    const cone = computeVisionConePolygon(maze, player, player.yaw, VISION_FOV_RAD, VISION_RANGE, 48);
    if (cone.length >= 3) {
      ctx.beginPath();
      cone.forEach((point, i) => {
        const { sx, sy } = this.worldToScreen(point.x, point.z);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      const { sx, sy } = this.worldToScreen(player.x, player.z);
      const light = ctx.createRadialGradient(sx, sy, 0, sx, sy, VISION_RANGE * scale);
      light.addColorStop(0, 'rgba(254, 240, 138, 0.5)');
      light.addColorStop(1, 'rgba(254, 240, 138, 0.08)');
      ctx.fillStyle = light;
      ctx.fill();
      ctx.strokeStyle = 'rgba(254, 240, 138, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    for (const p of pellets) {
      if (!p.collected) this.drawPellet(p.x, p.z, nowMs);
    }
    for (const ghost of ghosts) {
      // Déguisé, le Mime est identique à une pastille ; en chemin, il est introuvable.
      if (ghost.kind === 'mimic' && ghost.mood === 'disguised' && !isGhostStunned(ghost)) {
        this.drawPellet(ghost.x, ghost.z, nowMs);
      }
    }

    this.drawLights(state, nowMs);
    this.drawExtras(state, nowMs);
    drawTwinRope(this.painter(nowMs), state);
    if (this.runnerTalking) this.drawVoiceWaves(state, csPx, nowMs);
    this.drawPlayer(state, csPx, nowMs);

    const hitId = state.extras.laserShot?.ghostId;
    if (hitId) this.electrocuted.add(hitId);
    ghosts.forEach((ghost, index) => {
      if (!isGhostStunned(ghost) || ghost.mood === 'gone') this.electrocuted.delete(ghost.id);
      if (ghost.kind === 'specter') {
        if (ghost.mood !== 'gone') this.drawSpecterStatic(ghost, maze, nowMs);
      }
      else if (isGhostRevealed(ghost)) this.drawRevealedGhost(ghost, index, state, nowMs, dt);
      else this.motions.delete(ghost.id);
    });

    // Éclair tiré par le joueur VR.
    const shot = state.extras.laserShot;
    if (shot) {
      const muzzle = this.worldToScreen(shot.x, shot.z);
      const target = this.worldToScreen(shot.toX, shot.toZ);
      const strength = shot.remaining / LASER_SHOT_VISIBLE_SECONDS;
      this.drawGlow(target.sx, target.sy, csPx * 0.9, '#22d3ee', 0.7 * strength);
      drawLightning(ctx, muzzle, target, strength, nowMs);
    }

    drawTutorialMarks(this.painter(nowMs), state);
    this.drawFinger(state);
    this.effects.draw(this.painter(nowMs));
    ctx.restore();
  }
}
