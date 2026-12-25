import { FINGER_TELEGRAPH_SECONDS } from '../sim/constants.ts';
import { DEFAULT_TUNING } from '../sim/tuning.ts';
import type { FingerState, Vec2 } from '../sim/types.ts';
import { getForwardVector, getRightVector } from '../sim/vision.ts';
import type { VrHudView } from './hudState.ts';

/** Distance nominale du panneau HUD devant le joueur (en mètres). */
export const HUD_DEFAULT_DISTANCE_M = 1.6;
/** Demi-angle maximal du cône de confort autour du regard (en degrés). */
export const HUD_CONE_MAX_DEG = 12;
/** Inclinaison verticale sous l'horizon (en degrés, négatif = vers le bas). */
export const HUD_PITCH_DEG = -7.8;
/** Demi-angle horizontal couvert par le panneau (0,56 m de large à 1,6 m). */
export const HUD_HORIZONTAL_HALF_ANGLE_DEG = 9.93;
/** Demi-angle vertical couvert par le panneau (0,22 m de haut à 1,6 m ; bord bas à -11,73°). */
export const HUD_VERTICAL_HALF_ANGLE_DEG = 3.93;
/** Angle visuel minimal recommandé pour une lecture confortable en casque VR. */
export const HUD_MIN_VISUAL_ANGLE_DEG = 1.0;

/** Résolution de la texture Canvas du panneau HUD (ratio ≈ 0,56 / 0,22). */
export const HUD_CANVAS_WIDTH = 800;
export const HUD_CANVAS_HEIGHT = 314;
/** Ratio hauteur de capitale / taille de police CSS en Canvas 2D. */
export const HUD_CAP_HEIGHT_RATIO = 0.72;
/** Police prioritaire (vies, pastilles) : 3,23 cm de hauteur de glyphe à 1,6 m (1,16°). */
export const HUD_PRIMARY_FONT_PX = 64;
/** Police secondaire (statut, réseau, confort) : 2,82 cm de hauteur de glyphe à 1,6 m (1,01°). */
export const HUD_SECONDARY_FONT_PX = 56;

/** Seuil angulaire au-delà duquel le doigt actif est considéré hors champ (en degrés). */
export const FINGER_OFFSCREEN_THRESHOLD_DEG = 35;
/** Pas de quantification angulaire pour éviter de redessiner le canvas à 90 Hz. */
export const FINGER_ANGLE_QUANTIZATION_DEG = 15;

/** Facteur exponentiel de suivi angulaire du HUD (1/s) pour éviter l'effet « collé à la figure ». */
export const HUD_FOLLOW_RATE = 7.5;
/** Plafond du facteur de lissage par frame. */
export const HUD_MAX_FOLLOW_ALPHA = 0.25;

export interface HudPanelMetrics {
  distanceMeters: number;
  widthMeters: number;
  heightMeters: number;
  pitchDeg: number;
  pitchRad: number;
  offsetY: number;
  offsetZ: number;
  tiltXRad: number;
  horizontalHalfAngleDeg: number;
  verticalHalfAngleDeg: number;
  topEdgeDeg: number;
  bottomEdgeDeg: number;
  withinCone: boolean;
  minGlyphHeightMeters: number;
  primaryGlyphHeightMeters: number;
  primaryVisualAngleDeg: number;
  secondaryGlyphHeightMeters: number;
  secondaryVisualAngleDeg: number;
  canvasWidth: number;
  canvasHeight: number;
}

export type FingerAlertSide = 'left' | 'right' | 'behind';
export type FingerAlertUrgencyBucket = 'telegraph_early' | 'telegraph_imminent' | 'active';

export interface FingerAlertIndicator {
  visible: true;
  phase: 'telegraph' | 'active';
  urgency: number;
  urgencyBucket: FingerAlertUrgencyBucket;
  angleRad: number;
  angleDeg: number;
  quantizedAngleDeg: number;
  side: FingerAlertSide;
  edgeX: number;
  edgeY: number;
  distanceMeters: number;
}

export type XrHudStatusTone = 'ok' | 'warn' | 'err';

export interface XrHudRenderData {
  lives: number | null;
  maxLives: number;
  pelletsCollected: number;
  pelletsTotal: number;
  exitUnlocked: boolean;
  statusLabel: string;
  statusTone: XrHudStatusTone;
  crouching: boolean;
  fingerAlert: FingerAlertIndicator | null;
  networkLabel: string;
  comfortLevelLabel: string;
}

/** Sous-ensemble structurel minimal compatible `CanvasRenderingContext2D` (testable sans DOM). */
export interface XrHudCanvasContext {
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  font: string;
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end';
  textBaseline: 'top' | 'middle' | 'bottom' | 'alphabetic' | 'hanging' | 'ideographic';
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Calcule la géométrie et les angles visuels du panneau HUD pour une distance donnée.
 * Garantit la vérification de l'angle visuel minimal (≥ 1°) et de l'enveloppe angulaire (±12°).
 */
export function computeHudPanelMetrics(
  distanceMeters = HUD_DEFAULT_DISTANCE_M,
): HudPanelMetrics {
  const safeDistance = Number.isFinite(distanceMeters) ? Math.max(0.4, distanceMeters) : HUD_DEFAULT_DISTANCE_M;
  const widthMeters = 2 * safeDistance * Math.tan(HUD_HORIZONTAL_HALF_ANGLE_DEG * DEG_TO_RAD);
  const heightMeters = 2 * safeDistance * Math.tan(HUD_VERTICAL_HALF_ANGLE_DEG * DEG_TO_RAD);

  const pitchRad = HUD_PITCH_DEG * DEG_TO_RAD;
  const offsetY = safeDistance * Math.sin(pitchRad);
  const offsetZ = -safeDistance * Math.cos(pitchRad);
  const tiltXRad = -pitchRad;

  const topEdgeDeg = HUD_PITCH_DEG + HUD_VERTICAL_HALF_ANGLE_DEG;
  const bottomEdgeDeg = HUD_PITCH_DEG - HUD_VERTICAL_HALF_ANGLE_DEG;
  const withinCone =
    Math.abs(HUD_HORIZONTAL_HALF_ANGLE_DEG) <= HUD_CONE_MAX_DEG &&
    Math.abs(topEdgeDeg) <= HUD_CONE_MAX_DEG &&
    Math.abs(bottomEdgeDeg) <= HUD_CONE_MAX_DEG;

  const minGlyphHeightMeters = 2 * safeDistance * Math.tan((HUD_MIN_VISUAL_ANGLE_DEG * 0.5) * DEG_TO_RAD);
  const metersPerPx = heightMeters / HUD_CANVAS_HEIGHT;

  const primaryGlyphHeightMeters = HUD_PRIMARY_FONT_PX * HUD_CAP_HEIGHT_RATIO * metersPerPx;
  const primaryVisualAngleDeg = 2 * Math.atan(primaryGlyphHeightMeters / (2 * safeDistance)) * RAD_TO_DEG;

  const secondaryGlyphHeightMeters = HUD_SECONDARY_FONT_PX * HUD_CAP_HEIGHT_RATIO * metersPerPx;
  const secondaryVisualAngleDeg = 2 * Math.atan(secondaryGlyphHeightMeters / (2 * safeDistance)) * RAD_TO_DEG;

  return {
    distanceMeters: safeDistance,
    widthMeters,
    heightMeters,
    pitchDeg: HUD_PITCH_DEG,
    pitchRad,
    offsetY,
    offsetZ,
    tiltXRad,
    horizontalHalfAngleDeg: HUD_HORIZONTAL_HALF_ANGLE_DEG,
    verticalHalfAngleDeg: HUD_VERTICAL_HALF_ANGLE_DEG,
    topEdgeDeg,
    bottomEdgeDeg,
    withinCone,
    minGlyphHeightMeters,
    primaryGlyphHeightMeters,
    primaryVisualAngleDeg,
    secondaryGlyphHeightMeters,
    secondaryVisualAngleDeg,
    canvasWidth: HUD_CANVAS_WIDTH,
    canvasHeight: HUD_CANVAS_HEIGHT,
  };
}

/**
 * Calcule le facteur de lissage `slerp` du suivi tête pour un pas de temps `dt`.
 * Limité par `maxStepAlpha` pour ne jamais coller brutalement le HUD au regard.
 */
export function computeFollowAlpha(
  dt: number,
  followRate = HUD_FOLLOW_RATE,
  maxStepAlpha = HUD_MAX_FOLLOW_ALPHA,
): number {
  if (!Number.isFinite(dt) || dt <= 0) return 0;
  const safeRate = Number.isFinite(followRate) ? Math.max(0, followRate) : HUD_FOLLOW_RATE;
  const safeMax = Number.isFinite(maxStepAlpha) ? Math.max(0, Math.min(1, maxStepAlpha)) : HUD_MAX_FOLLOW_ALPHA;
  return Math.min(safeMax, 1 - Math.exp(-safeRate * dt));
}

/**
 * Calcule l'indicateur directionnel « doigt hors champ » à partir de la pose du joueur
 * et de l'état `finger` synchronisé.
 * - Retourne `null` si le doigt est inactif (`idle` / `overheated`) ou dans le champ (±35°).
 * - Quantifie l'angle par pas de 15° pour limiter les redessins de texture en VR.
 */
export function computeFingerAlert(
  playerPos: Vec2,
  playerYaw: number,
  finger: FingerState,
  telegraphSeconds = FINGER_TELEGRAPH_SECONDS,
): FingerAlertIndicator | null {
  if (finger.phase !== 'telegraph' && finger.phase !== 'active') {
    return null;
  }

  const dx = finger.x - playerPos.x;
  const dz = finger.z - playerPos.z;
  const distanceMeters = Math.hypot(dx, dz);
  if (distanceMeters < 1e-4) {
    return null;
  }

  const forward = getForwardVector(playerYaw);
  const right = getRightVector(playerYaw);
  const forwardProj = dx * forward.x + dz * forward.z;
  const rightProj = dx * right.x + dz * right.z;

  const angleRad = Math.atan2(rightProj, forwardProj);
  const angleDeg = angleRad * RAD_TO_DEG;
  if (Math.abs(angleDeg) <= FINGER_OFFSCREEN_THRESHOLD_DEG + 1e-9) {
    return null;
  }

  const quantizedAngleDeg =
    Math.round(angleDeg / FINGER_ANGLE_QUANTIZATION_DEG) * FINGER_ANGLE_QUANTIZATION_DEG;
  const side: FingerAlertSide =
    Math.abs(angleDeg) >= 135 ? 'behind' : angleDeg >= 0 ? 'right' : 'left';

  const dirX = Math.sin(angleRad);
  const dirY = Math.cos(angleRad);
  const maxComp = Math.max(Math.abs(dirX), Math.abs(dirY));
  const edgeX = maxComp > 1e-6 ? dirX / maxComp : 0;
  const edgeY = maxComp > 1e-6 ? dirY / maxComp : -1;

  const safeTelegraph =
    Number.isFinite(telegraphSeconds) && telegraphSeconds > 0
      ? telegraphSeconds
      : FINGER_TELEGRAPH_SECONDS;
  const urgency =
    finger.phase === 'active'
      ? 1
      : Math.max(0, Math.min(1, finger.telegraphElapsed / safeTelegraph));
  const urgencyBucket: FingerAlertUrgencyBucket =
    finger.phase === 'active'
      ? 'active'
      : urgency >= 0.5
        ? 'telegraph_imminent'
        : 'telegraph_early';

  return {
    visible: true,
    phase: finger.phase,
    urgency,
    urgencyBucket,
    angleRad,
    angleDeg,
    quantizedAngleDeg,
    side,
    edgeX,
    edgeY,
    distanceMeters,
  };
}

/** Formate le compteur chiffré des vies (ex. « 2 / 3 » ou « — / 3 »). */
export function formatLivesReadout(lives: number | null, maxLives: number): string {
  const safeMax = Math.max(1, Math.round(maxLives));
  if (lives === null || !Number.isFinite(lives)) {
    return `— / ${safeMax}`;
  }
  const clamped = Math.max(0, Math.min(safeMax, Math.round(lives)));
  return `${clamped} / ${safeMax}`;
}

export interface DeriveXrHudOptions {
  hostPaused: boolean;
  crouching: boolean;
  networkLabel: string;
  comfortLevelLabel: string;
  fingerAlert: FingerAlertIndicator | null;
  maxLives?: number;
}

/** Projette l'état logique `VrHudView` vers les données de rendu du HUD 3D. */
export function deriveXrHudRenderData(
  view: VrHudView,
  opts: DeriveXrHudOptions,
): XrHudRenderData {
  let statusTone: XrHudStatusTone = 'warn';
  if (view.status === 'playing' && !opts.hostPaused) {
    statusTone = 'ok';
  } else if (view.gameOverOverlay === 'defeat') {
    statusTone = 'err';
  } else if (view.gameOverOverlay === 'victory') {
    statusTone = 'ok';
  }

  return {
    lives: view.lives,
    maxLives: opts.maxLives ?? view.maxLives ?? DEFAULT_TUNING.lives,
    pelletsCollected: view.pelletsCollected,
    pelletsTotal: view.pelletsTotal,
    exitUnlocked: view.exitUnlocked,
    statusLabel: view.statusLabel,
    statusTone,
    crouching: opts.crouching,
    fingerAlert: opts.fingerAlert,
    networkLabel: opts.networkLabel,
    comfortLevelLabel: opts.comfortLevelLabel,
  };
}

/**
 * Signature déterministe du contenu HUD.
 * Tant qu'elle ne change pas, le canvas n'est **jamais** redessiné.
 */
export function computeXrHudSignature(data: XrHudRenderData): string {
  const alertPart = data.fingerAlert
    ? `${data.fingerAlert.phase}:${data.fingerAlert.urgencyBucket}:${data.fingerAlert.side}:${data.fingerAlert.quantizedAngleDeg}`
    : 'none';
  return [
    data.lives === null ? 'null' : String(data.lives),
    String(data.maxLives),
    String(data.pelletsCollected),
    String(data.pelletsTotal),
    data.exitUnlocked ? '1' : '0',
    data.statusLabel,
    data.statusTone,
    data.crouching ? '1' : '0',
    alertPart,
    data.networkLabel,
    data.comfortLevelLabel,
  ].join('|');
}

function traceRoundedRect(
  ctx: XrHudCanvasContext,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawLifeGlyph(
  ctx: XrHudCanvasContext,
  cx: number,
  cy: number,
  size: number,
  filled: boolean,
): void {
  const topY = cy - size * 0.48;
  const bottomY = cy + size * 0.48;
  ctx.beginPath();
  ctx.moveTo(cx, topY);
  ctx.lineTo(cx + size * 0.46, cy);
  ctx.lineTo(cx, bottomY);
  ctx.lineTo(cx - size * 0.46, cy);
  ctx.closePath();
  ctx.fillStyle = filled ? '#f43f5e' : '#334155';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = filled ? '#fda4af' : '#64748b';
  ctx.stroke();
}

function getStatusColors(tone: XrHudStatusTone): { bg: string; border: string; text: string } {
  switch (tone) {
    case 'ok':
      return { bg: 'rgba(22, 163, 74, 0.28)', border: '#22c55e', text: '#86efac' };
    case 'err':
      return { bg: 'rgba(225, 29, 72, 0.28)', border: '#f43f5e', text: '#fda4af' };
    case 'warn':
      return { bg: 'rgba(217, 119, 6, 0.28)', border: '#f59e0b', text: '#fde68a' };
  }
}

function drawDirectionalArrow(
  ctx: XrHudCanvasContext,
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number,
  fill: string,
  stroke: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angleDeg * DEG_TO_RAD);
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.lineTo(radius * 0.78, radius * 0.72);
  ctx.lineTo(0, radius * 0.34);
  ctx.lineTo(-radius * 0.78, radius * 0.72);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.restore();
}

function drawFingerAlertBadge(
  ctx: XrHudCanvasContext,
  alert: FingerAlertIndicator,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const isActive = alert.phase === 'active';
  const isImminent = alert.urgencyBucket === 'telegraph_imminent';
  const bg = isActive
    ? 'rgba(220, 38, 38, 0.34)'
    : isImminent
      ? 'rgba(245, 158, 11, 0.38)'
      : 'rgba(217, 119, 6, 0.24)';
  const border = isActive ? '#ef4444' : '#f59e0b';
  const textColor = isActive ? '#fca5a5' : '#fde68a';
  const arrowColor = isActive ? '#f87171' : '#fbbf24';
  const label = isActive ? 'DOIGT ACTIF' : 'DOIGT IMMINENT';

  traceRoundedRect(ctx, x, y, w, h, 18);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = isActive ? 5 : 3;
  ctx.strokeStyle = border;
  ctx.stroke();

  const cy = y + h * 0.5;
  const arrowCx = alert.side === 'right' ? x + w - 40 : x + 40;
  drawDirectionalArrow(ctx, arrowCx, cy, 20, alert.quantizedAngleDeg, arrowColor, '#0f172a');

  ctx.font = `700 ${HUD_SECONDARY_FONT_PX}px system-ui, -apple-system, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;
  if (alert.side === 'right') {
    ctx.textAlign = 'left';
    ctx.fillText(label, x + 20, cy + 2, w - 82);
  } else {
    ctx.textAlign = 'right';
    ctx.fillText(label, x + w - 20, cy + 2, w - 82);
  }
}

/**
 * Dessine l'intégralité du panneau HUD 3D dans un contexte Canvas 2D.
 * Ordre de priorité visuelle :
 * 1. Vies (glyphes vectoriels + « X / 3 »)
 * 2. Pastilles collectées / total (ou sortie ouverte)
 * 3. Statut (En attente, En cours, En pause, Défaite, Victoire) + posture
 * 4. Alerte doigt hors champ (Étape 3)
 * 5. Réseau / ping et réglage de confort (plus discrets)
 */
export function drawXrHudCanvas(ctx: XrHudCanvasContext, data: XrHudRenderData): void {
  const w = HUD_CANVAS_WIDTH;
  const h = HUD_CANVAS_HEIGHT;
  ctx.clearRect(0, 0, w, h);

  // Fond principal sombre arrondi semi-transparent.
  traceRoundedRect(ctx, 8, 8, w - 16, h - 16, 28);
  ctx.fillStyle = 'rgba(9, 15, 32, 0.86)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.stroke();

  // --- Ligne 1 : Vies (gauche) & Pastilles (droite) — priorité 1 & 2 ---
  const row1Y = 66;
  const safeLives = data.lives === null ? 0 : Math.max(0, Math.min(data.maxLives, data.lives));
  const compactLives = data.maxLives > 3;
  const glyphSize = compactLives ? 36 : 44;
  const glyphSpacing = compactLives ? 38 : 48;
  const glyphStartX = compactLives ? 48 : 56;
  for (let i = 0; i < data.maxLives; i += 1) {
    drawLifeGlyph(ctx, glyphStartX + i * glyphSpacing, row1Y, glyphSize, data.lives !== null && i < safeLives);
  }

  ctx.font = `700 ${HUD_PRIMARY_FONT_PX}px system-ui, -apple-system, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#f8fafc';
  const livesLabelX = glyphStartX + data.maxLives * glyphSpacing + (compactLives ? 10 : 12);
  ctx.fillText(formatLivesReadout(data.lives, data.maxLives), livesLabelX, row1Y + 2);

  // Icône pastille dorée + compteur à droite.
  const pelletsText = data.exitUnlocked
    ? `SORTIE (${data.pelletsCollected}/${data.pelletsTotal})`
    : data.pelletsTotal > 0
      ? `${data.pelletsCollected} / ${data.pelletsTotal}`
      : '— / —';
  ctx.textAlign = 'right';
  ctx.fillStyle = data.exitUnlocked ? '#4ade80' : '#fde047';
  ctx.fillText(pelletsText, w - 36, row1Y + 2, 340);

  const pelletIconX = data.exitUnlocked ? w - 392 : w - 250;
  ctx.beginPath();
  ctx.arc(pelletIconX, row1Y, 18, 0, Math.PI * 2);
  ctx.fillStyle = data.exitUnlocked ? '#22c55e' : '#facc15';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = data.exitUnlocked ? '#86efac' : '#fef08a';
  ctx.stroke();

  // Séparateur discret.
  ctx.fillStyle = 'rgba(148, 163, 184, 0.28)';
  ctx.fillRect(32, 114, w - 64, 2);

  // --- Ligne 2 : Statut (gauche) & Posture / Alerte doigt (droite) — priorité 3 & 4 ---
  const row2Y = 166;
  const statusColors = getStatusColors(data.statusTone);
  if (data.fingerAlert) {
    // Alerte directionnelle prioritaire : ancrée selon le côté (gauche / droite / bas).
    const statusX = data.fingerAlert.side === 'left' ? 444 : 32;
    const statusW = 324;
    traceRoundedRect(ctx, statusX, row2Y - 36, statusW, 72, 18);
    ctx.fillStyle = statusColors.bg;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = statusColors.border;
    ctx.stroke();

    ctx.font = `700 ${HUD_SECONDARY_FONT_PX}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = statusColors.text;
    ctx.fillText(data.statusLabel, statusX + statusW * 0.5, row2Y + 2, statusW - 24);

    if (data.fingerAlert.side === 'left') {
      drawFingerAlertBadge(ctx, data.fingerAlert, 32, row2Y - 36, 396, 72);
    } else if (data.fingerAlert.side === 'right') {
      drawFingerAlertBadge(ctx, data.fingerAlert, 372, row2Y - 36, 396, 72);
    } else {
      // Doigt derrière : indicateur centré sur la zone inférieure du panneau.
      drawFingerAlertBadge(ctx, data.fingerAlert, 372, row2Y - 36, 396, 72);
    }
  } else {
    traceRoundedRect(ctx, 32, row2Y - 36, 360, 72, 18);
    ctx.fillStyle = statusColors.bg;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = statusColors.border;
    ctx.stroke();

    ctx.font = `700 ${HUD_SECONDARY_FONT_PX}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = statusColors.text;
    ctx.fillText(data.statusLabel, 212, row2Y + 2, 336);

    if (data.crouching) {
      traceRoundedRect(ctx, 412, row2Y - 36, 356, 72, 18);
      ctx.fillStyle = 'rgba(14, 165, 233, 0.26)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#bae6fd';
      ctx.fillText('ACCROUPI', 590, row2Y + 2, 332);
    }
  }

  // --- Ligne 3 : Réseau / ping & Réglage de confort — priorité 5 (discret) ---
  const row3Y = 258;
  ctx.font = `500 ${HUD_SECONDARY_FONT_PX}px system-ui, -apple-system, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#94a3b8';

  ctx.textAlign = 'left';
  ctx.fillText(data.networkLabel, 36, row3Y, 370);

  if (data.fingerAlert?.side === 'behind') {
    const isActive = data.fingerAlert.phase === 'active';
    drawDirectionalArrow(
      ctx,
      w * 0.5,
      row3Y + 8,
      14,
      data.fingerAlert.quantizedAngleDeg,
      isActive ? '#f87171' : '#fbbf24',
      '#0f172a',
    );
  }

  ctx.textAlign = 'right';
  ctx.fillText(data.comfortLevelLabel, w - 36, row3Y, 350);
}
