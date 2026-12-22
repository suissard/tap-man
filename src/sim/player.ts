import {
  CROUCH_HEIGHT_RATIO,
  CROUCH_SPEED_MULTIPLIER,
  PLAYER_RADIUS,
  PLAYER_WALK_SPEED,
} from './constants.ts';
import { getFingerRadius } from './finger.ts';
import { resolveCircleWallCollision } from './maze.ts';
import { getForwardVector, getRightVector, normalizeAngle } from './vision.ts';
import type { FingerState, MazeData, PlayerMoveInput, PlayerState, Vec2 } from './types.ts';

/** Retourne vrai si la hauteur de tête passe sous 70 % de la taille debout calibrée. */
export function computeCrouchState(headHeight: number, standingHeight: number): boolean {
  const safeStanding = Math.max(0.5, standingHeight);
  return headHeight <= safeStanding * CROUCH_HEIGHT_RATIO;
}

/**
 * Repousse un cercle hors du doigt actif.
 * Retourne aussi un booléen indiquant si un blocage a eu lieu.
 */
export function resolveCircleFingerCollision(
  x: number,
  z: number,
  radius: number,
  finger: FingerState,
): { x: number; z: number; blocked: boolean } {
  if (finger.phase !== 'active') {
    return { x, z, blocked: false };
  }

  const dx = x - finger.x;
  const dz = z - finger.z;
  const minDist = getFingerRadius(finger) + radius;
  const distSq = dx * dx + dz * dz;

  if (distSq >= minDist * minDist) {
    return { x, z, blocked: false };
  }

  if (distSq > 1e-10) {
    const dist = Math.sqrt(distSq);
    const push = minDist - dist;
    return {
      x: x + (dx / dist) * push,
      z: z + (dz / dist) * push,
      blocked: true,
    };
  }

  return {
    x: finger.x + minDist,
    z: finger.z,
    blocked: true,
  };
}

/** Marge évitant de considérer « sous le doigt » un joueur simplement au contact du bord. */
const UNDER_FINGER_MARGIN = 0.02;

/** Vrai si le doigt actif s'est posé sur le joueur (et non : le joueur s'est avancé vers lui). */
export function isPlayerUnderFinger(player: Vec2, finger: FingerState): boolean {
  if (finger.phase !== 'active') return false;
  const dist = Math.hypot(player.x - finger.x, player.z - finger.z);
  return dist < getFingerRadius(finger) + PLAYER_RADIUS - UNDER_FINGER_MARGIN;
}

/**
 * Fait avancer le recul post-impact et la minuterie d'invincibilité du joueur.
 * Source unique partagée entre `stepPlayerMovement` et l'avancement hôte sans `localInput`.
 */
export function stepPlayerKnockback(
  player: PlayerState,
  maze: MazeData,
  dt: number,
): void {
  const safeDt = Math.max(0, dt);
  player.invincibleRemaining = Math.max(0, player.invincibleRemaining - safeDt);
  if (player.knockbackRemaining <= 0) return;

  const kbDt = Math.min(safeDt, player.knockbackRemaining);
  const nextX = player.x + player.knockbackVx * kbDt;
  const nextZ = player.z + player.knockbackVz * kbDt;
  const safe = resolveCircleWallCollision(nextX, nextZ, PLAYER_RADIUS, maze);
  player.x = safe.x;
  player.z = safe.z;
  player.knockbackRemaining = Math.max(0, player.knockbackRemaining - safeDt);
  if (player.knockbackRemaining === 0) {
    player.knockbackVx = 0;
    player.knockbackVz = 0;
  }
}

/**
 * Physique joueur UNIQUE utilisée côté WebXR, simulateur bureau (?mode=sim) et tests Vitest.
 * - Calcule l'accroupissement (seuil 70 %).
 * - Réduit la vitesse de 40 % en posture accroupie.
 * - Empêche la traversée des murs.
 * - Bloque le joueur DEBOUT face au doigt actif, laisse le joueur ACCROUPI passer dessous.
 * - Doigt posé directement sur un joueur debout : ralenti comme accroupi, jamais éjecté
 *   (un déplacement imposé de la caméra rend malade en VR).
 * - Le déplacement physique dans la pièce s'ajoute au joystick, avec les mêmes collisions.
 */
export function stepPlayerMovement(
  player: PlayerState,
  input: PlayerMoveInput,
  maze: MazeData,
  finger: FingerState,
  dt: number,
): PlayerState {
  const safeDt = Math.max(0, dt);
  const yaw = normalizeAngle(input.yaw);
  const crouching = computeCrouchState(input.headHeight, player.standingHeight);

  const underFinger = isPlayerUnderFinger(player, finger);
  const physicalDx = Number.isFinite(input.physicalDx) ? (input.physicalDx ?? 0) : 0;
  const physicalDz = Number.isFinite(input.physicalDz) ? (input.physicalDz ?? 0) : 0;

  let resolved: Vec2;
  let invincibleRemaining = Math.max(0, player.invincibleRemaining - safeDt);
  let knockbackRemaining = player.knockbackRemaining;
  let knockbackVx = player.knockbackVx;
  let knockbackVz = player.knockbackVz;

  if (knockbackRemaining > 0) {
    const temp: PlayerState = { ...player, x: player.x + physicalDx, z: player.z + physicalDz };
    stepPlayerKnockback(temp, maze, safeDt);
    resolved = { x: temp.x, z: temp.z };
    invincibleRemaining = temp.invincibleRemaining;
    knockbackRemaining = temp.knockbackRemaining;
    knockbackVx = temp.knockbackVx;
    knockbackVz = temp.knockbackVz;
  } else {
    let forwardAmt = Math.max(-1, Math.min(1, input.moveForward));
    let rightAmt = Math.max(-1, Math.min(1, input.moveRight));
    const mag = Math.hypot(forwardAmt, rightAmt);
    if (mag > 1) {
      forwardAmt /= mag;
      rightAmt /= mag;
    }

    const speed = PLAYER_WALK_SPEED * (crouching || underFinger ? CROUCH_SPEED_MULTIPLIER : 1);
    const forward = getForwardVector(yaw);
    const right = getRightVector(yaw);
    const nextX =
      player.x + physicalDx + (forward.x * forwardAmt + right.x * rightAmt) * speed * safeDt;
    const nextZ =
      player.z + physicalDz + (forward.z * forwardAmt + right.z * rightAmt) * speed * safeDt;
    resolved = resolveCircleWallCollision(nextX, nextZ, PLAYER_RADIUS, maze);
  }

  // Un joueur accroupi passe sous le doigt géant ; un joueur debout est bloqué.
  if (!crouching && !underFinger && finger.phase === 'active') {
    const fingerRes = resolveCircleFingerCollision(resolved.x, resolved.z, PLAYER_RADIUS, finger);
    if (fingerRes.blocked) {
      resolved = resolveCircleWallCollision(fingerRes.x, fingerRes.z, PLAYER_RADIUS, maze);
      if (isPlayerUnderFinger(resolved, finger)) {
        // Coincé entre un mur et le doigt : le barrage tient, on reste sur place.
        resolved = { x: player.x, z: player.z };
      }
    }
  }

  return {
    ...player,
    x: resolved.x,
    z: resolved.z,
    y: input.headHeight,
    yaw,
    crouching,
    invincibleRemaining,
    knockbackRemaining,
    knockbackVx,
    knockbackVz,
  };
}
