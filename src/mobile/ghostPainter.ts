import type { GhostKind, GhostState } from '../sim/types.ts';

/**
 * Fantôme kawaii dessiné en vectoriel sur le canvas, dans le repère 120 × 120 du SVG d'origine
 * (voir `ghostSvg.ts` pour sa version DOM). Tout est animé par des fonctions pures du temps.
 */

export type GhostExpression = 'angry' | 'furious' | 'scared' | 'shy' | 'dizzy';
export type GhostAccessory = 'none' | 'sparks' | 'blindfold' | 'mask' | 'bow';

export interface GhostSkin {
  top: string;
  mid: string;
  bottom: string;
  accessory: GhostAccessory;
}

export interface GhostPose {
  skin: GhostSkin;
  expression: GhostExpression;
  /** Direction du regard, de -1 à 1 sur chaque axe. */
  lookX: number;
  lookY: number;
  /** Inclinaison du corps (radians). */
  lean: number;
  /** Étirement vertical : 1 au repos, moins de 1 quand il est écrasé. */
  stretch: number;
  /** Ouverture des yeux : 1 ouverts, 0 fermés. */
  eyeOpen: number;
  /** Temps d'animation (s), décalé pour chaque fantôme. */
  time: number;
}

const INK = '#1e1b4b';

const SKINS: Readonly<Record<GhostKind, GhostSkin>> = {
  // Le Traqueur porte les couleurs du dessin d'origine.
  stalker: { top: '#c084fc', mid: '#818cf8', bottom: '#4338ca', accessory: 'none' },
  shy: { top: '#ffffff', mid: '#dbeafe', bottom: '#93c5fd', accessory: 'none' },
  crawler: { top: '#bbf7d0', mid: '#4ade80', bottom: '#15803d', accessory: 'none' },
  electric: { top: '#fef9c3', mid: '#facc15', bottom: '#ca8a04', accessory: 'sparks' },
  specter: { top: '#f5d0fe', mid: '#d8b4fe', bottom: '#7e22ce', accessory: 'none' },
  balloon: { top: '#fecdd3', mid: '#fb7185', bottom: '#be123c', accessory: 'none' },
  blind: { top: '#e2e8f0', mid: '#94a3b8', bottom: '#475569', accessory: 'blindfold' },
  mimic: { top: '#fed7aa', mid: '#fb923c', bottom: '#c2410c', accessory: 'none' },
  thief: { top: '#99f6e4', mid: '#2dd4bf', bottom: '#0f766e', accessory: 'mask' },
  twin: { top: '#fbcfe8', mid: '#f472b6', bottom: '#be185d', accessory: 'bow' },
};
const POWERED_SKIN = { top: '#bfdbfe', mid: '#3b82f6', bottom: '#1e3a8a' } as const;

const BLINK_PERIOD_SECONDS = 3.4;
const BLINK_SECONDS = 0.16;

export function getGhostSkin(kind: GhostKind, powered: boolean): GhostSkin {
  const skin = SKINS[kind];
  return powered ? { ...skin, ...POWERED_SKIN } : skin;
}

export function isGhostStunned(ghost: GhostState): boolean {
  return ghost.mood !== 'gone' && (ghost.stunRemaining ?? 0) > 0;
}

/**
 * Vrai si la carte a le droit de montrer ce fantôme : le Spectre n'y figure jamais,
 * le Mime seulement une fois démasqué. Aucun effet visuel ne doit les trahir non plus.
 */
export function isGhostRevealed(ghost: GhostState): boolean {
  if (ghost.kind === 'specter' || ghost.mood === 'gone') return false;
  return ghost.kind !== 'mimic' || ghost.mood === 'alert' || isGhostStunned(ghost);
}

export function getGhostExpression(ghost: GhostState, powered: boolean): GhostExpression {
  if (isGhostStunned(ghost)) return 'dizzy';
  if (powered || ghost.pinned || ghost.mood === 'inflated') return 'scared';
  if (ghost.kind === 'shy') return ghost.frozen ? 'shy' : 'angry';
  return ghost.mood === 'alert' || ghost.rusher ? 'furious' : 'angry';
}

/** Clignement bref et périodique : 1 yeux ouverts, 0 fermés. */
export function getBlink(timeSeconds: number): number {
  const t = ((timeSeconds % BLINK_PERIOD_SECONDS) + BLINK_PERIOD_SECONDS) % BLINK_PERIOD_SECONDS;
  return t >= BLINK_SECONDS ? 1 : Math.abs(1 - (2 * t) / BLINK_SECONDS);
}

function traceBody(ctx: CanvasRenderingContext2D, time: number): void {
  // Une onde parcourt le bas du drap.
  const wave = (i: number): number => 3.2 * Math.sin(time * 8 + i * 1.6);
  ctx.beginPath();
  ctx.moveTo(60, 15);
  ctx.bezierCurveTo(79, 15, 90, 30, 90, 52);
  ctx.bezierCurveTo(90, 70, 88, 90, 82, 101 + wave(0));
  ctx.quadraticCurveTo(76, 95 + wave(0.5), 70, 103 + wave(1));
  ctx.quadraticCurveTo(60, 96 + wave(1.5), 50, 103 + wave(2));
  ctx.quadraticCurveTo(44, 95 + wave(2.5), 38, 101 + wave(3));
  ctx.bezierCurveTo(32, 90, 30, 70, 30, 52);
  ctx.bezierCurveTo(30, 30, 41, 15, 60, 15);
  ctx.closePath();
}

function fillEllipse(
  ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, color: string,
): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function strokeSegment(
  ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawEyes(ctx: CanvasRenderingContext2D, pose: GhostPose): void {
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4;
  if (pose.skin.accessory === 'blindfold') {
    ctx.fillStyle = INK;
    ctx.fillRect(28, 44, 64, 13);
    return;
  }
  if (pose.skin.accessory === 'mask') {
    fillEllipse(ctx, 47, 51, 14, 11, '#042f2e');
    fillEllipse(ctx, 73, 51, 14, 11, '#042f2e');
  }
  const masked = pose.skin.accessory === 'mask';
  for (const x of [48, 72]) {
    if (pose.expression === 'dizzy') {
      if (masked) ctx.strokeStyle = '#ffffff';
      strokeSegment(ctx, x - 5, 46, x + 5, 56);
      strokeSegment(ctx, x + 5, 46, x - 5, 56);
      continue;
    }
    const big = pose.expression === 'scared' ? 1.18 : 1;
    const open = Math.max(0.1, pose.eyeOpen) * big;
    if (masked) fillEllipse(ctx, x, 51, 9 * big, 9 * open, '#ffffff');
    fillEllipse(ctx, x, 51, 6.5 * big, 7.8 * open, INK);
    if (pose.eyeOpen < 0.5) continue;
    fillEllipse(ctx, x + 2, 48.5, 2.8, 2.8, '#ffffff');
    fillEllipse(ctx, x - 1.8, 53.8, 1.2, 1.2, '#e0f2fe');
  }
}

function drawBrowsAndMouth(ctx: CanvasRenderingContext2D, pose: GhostPose): void {
  const { expression } = pose;
  ctx.strokeStyle = INK;
  ctx.lineCap = 'round';
  if (expression !== 'dizzy') {
    ctx.lineWidth = 3.2;
    // Écart entre l'extrémité extérieure et l'intérieure : positif = colère, négatif = inquiétude.
    const tilt = expression === 'furious' ? 8 : expression === 'angry' ? 5 : -5;
    const y = expression === 'furious' ? 39.5 : expression === 'angry' ? 42 : 41;
    strokeSegment(ctx, 41, y, 54, y + tilt);
    strokeSegment(ctx, 79, y, 66, y + tilt);
  }
  ctx.lineWidth = 2.6;
  if (expression === 'scared' || expression === 'dizzy') {
    const gape = 4 + Math.sin(pose.time * 14);
    fillEllipse(ctx, 60, 67, 4.5, gape, INK);
    return;
  }
  ctx.beginPath();
  if (expression === 'shy') {
    ctx.moveTo(55, 63);
    ctx.quadraticCurveTo(60, 67, 65, 63);
  } else {
    ctx.moveTo(54, 65);
    ctx.quadraticCurveTo(60, 59.5, 66, 65);
  }
  ctx.stroke();
}

function drawAccessory(ctx: CanvasRenderingContext2D, pose: GhostPose): void {
  if (pose.skin.accessory === 'sparks') {
    // Éclairs intermittents, d'un côté puis de l'autre.
    const frame = Math.floor(pose.time * 9);
    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 4;
    for (const side of [-1, 1]) {
      if ((frame + (side > 0 ? 1 : 0)) % 3 === 0) continue;
      const y = 34 + ((frame * 17 + side * 11) % 40);
      ctx.beginPath();
      ctx.moveTo(60 + side * 34, y);
      ctx.lineTo(60 + side * 42, y + 7);
      ctx.lineTo(60 + side * 38, y + 10);
      ctx.lineTo(60 + side * 48, y + 19);
      ctx.stroke();
    }
  } else if (pose.skin.accessory === 'bow') {
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(60, 17);
    ctx.lineTo(43, 7);
    ctx.lineTo(43, 27);
    ctx.lineTo(60, 17);
    ctx.lineTo(77, 7);
    ctx.lineTo(77, 27);
    ctx.closePath();
    ctx.fill();
    fillEllipse(ctx, 60, 17, 5, 5, '#f59e0b');
  }
}

/** Dessine le fantôme centré sur (sx, sy) ; `size` est le côté en pixels du repère 120 × 120. */
export function drawGhost(
  ctx: CanvasRenderingContext2D, sx: number, sy: number, size: number, pose: GhostPose,
): void {
  const { skin } = pose;
  const k = size / 120;
  const squashX = 1 / Math.sqrt(Math.max(0.2, pose.stretch));
  ctx.save();
  ctx.translate(sx, sy);

  // Ombre au sol : elle rétrécit quand le fantôme monte.
  const bob = Math.sin(pose.time * 3.2);
  ctx.globalAlpha = 0.32;
  fillEllipse(ctx, 0, size * 0.42, size * (0.23 - bob * 0.025), size * 0.06, '#000000');
  ctx.globalAlpha = 1;

  ctx.translate(0, pose.expression === 'dizzy' ? size * 0.04 : -bob * size * 0.035);
  ctx.rotate(pose.lean);
  ctx.scale(k * squashX, k * pose.stretch);
  // L'écrasement se fait vers le sol, pas vers le centre.
  ctx.translate(-60, -60 + ((1 - pose.stretch) * 42) / pose.stretch);

  const gradient = ctx.createLinearGradient(0, 15, 0, 103);
  gradient.addColorStop(0, skin.top);
  gradient.addColorStop(0.6, skin.mid);
  gradient.addColorStop(1, skin.bottom);
  traceBody(ctx, pose.time);
  // Liseré sombre : la silhouette reste lisible sur les murs et les pastilles.
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(5, 6, 20, 0.75)';
  ctx.stroke();
  ctx.fillStyle = gradient;
  ctx.fill();

  // Reflet intérieur.
  ctx.beginPath();
  ctx.moveTo(56, 22);
  ctx.bezierCurveTo(64, 24, 72, 30, 75, 40);
  ctx.bezierCurveTo(70, 36, 63, 32, 54, 33);
  ctx.bezierCurveTo(47, 34, 42, 39, 39, 45);
  ctx.bezierCurveTo(41, 34, 47, 25, 56, 22);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.fill();

  // Le visage glisse vers la direction du regard.
  ctx.save();
  ctx.translate(pose.lookX * 6, pose.lookY * 4);
  const blush = pose.expression === 'shy' ? 1.35 : 1;
  ctx.globalAlpha = pose.expression === 'shy' ? 0.85 : 0.55;
  fillEllipse(ctx, 42, 59, 5.5 * blush, 3.2 * blush, '#f472b6');
  fillEllipse(ctx, 78, 59, 5.5 * blush, 3.2 * blush, '#f472b6');
  ctx.globalAlpha = 1;
  ctx.lineCap = 'round';
  drawEyes(ctx, pose);
  drawBrowsAndMouth(ctx, pose);
  ctx.restore();

  drawAccessory(ctx, pose);
  ctx.restore();

  if (pose.expression === 'dizzy') drawDizzyStars(ctx, sx, sy - size * 0.36, size, pose.time);
}

function drawDizzyStars(
  ctx: CanvasRenderingContext2D, sx: number, sy: number, size: number, time: number,
): void {
  for (let i = 0; i < 3; i += 1) {
    const angle = time * 5 + (i * Math.PI * 2) / 3;
    drawStar(ctx, sx + Math.cos(angle) * size * 0.28, sy + Math.sin(angle) * size * 0.08, size * 0.08, '#fde047');
  }
}

export function drawStar(
  ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string, rotation = 0,
): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const angle = rotation - Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? radius : radius * 0.45;
    const px = x + Math.cos(angle) * r;
    const py = y + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}
