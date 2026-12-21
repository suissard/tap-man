import {
  CROUCH_HEIGHT_RATIO,
  CROUCH_SPEED_MULTIPLIER,
  FINGER_RADIUS,
  PLAYER_RADIUS,
  PLAYER_WALK_SPEED,
} from './constants.ts';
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
  const minDist = FINGER_RADIUS + radius;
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

/**
 * Physique joueur UNIQUE utilisée côté WebXR, simulateur bureau (?mode=sim) et tests Vitest.
 * - Calcule l'accroupissement (seuil 70 %).
 * - Réduit la vitesse de 40 % en posture accroupie.
 * - Empêche la traversée des murs.
 * - Bloque le joueur DEBOUT face au doigt actif, laisse le joueur ACCROUPI passer dessous.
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

  let nextX = player.x;
  let nextZ = player.z;
  let knockbackRemaining = player.knockbackRemaining;
  let knockbackVx = player.knockbackVx;
  let knockbackVz = player.knockbackVz;

  if (knockbackRemaining > 0) {
    const kbDt = Math.min(safeDt, knockbackRemaining);
    nextX += knockbackVx * kbDt;
    nextZ += knockbackVz * kbDt;
    knockbackRemaining = Math.max(0, knockbackRemaining - safeDt);
    if (knockbackRemaining === 0) {
      knockbackVx = 0;
      knockbackVz = 0;
    }
  } else {
    let forwardAmt = Math.max(-1, Math.min(1, input.moveForward));
    let rightAmt = Math.max(-1, Math.min(1, input.moveRight));
    const mag = Math.hypot(forwardAmt, rightAmt);
    if (mag > 1) {
      forwardAmt /= mag;
      rightAmt /= mag;
    }

    const speed = PLAYER_WALK_SPEED * (crouching ? CROUCH_SPEED_MULTIPLIER : 1);
    const forward = getForwardVector(yaw);
    const right = getRightVector(yaw);
    nextX += (forward.x * forwardAmt + right.x * rightAmt) * speed * safeDt;
    nextZ += (forward.z * forwardAmt + right.z * rightAmt) * speed * safeDt;
  }

  let resolved: Vec2 = resolveCircleWallCollision(nextX, nextZ, PLAYER_RADIUS, maze);

  // Un joueur accroupi passe sous le doigt géant ; un joueur debout est bloqué.
  if (!crouching && finger.phase === 'active') {
    const fingerRes = resolveCircleFingerCollision(resolved.x, resolved.z, PLAYER_RADIUS, finger);
    if (fingerRes.blocked) {
      resolved = resolveCircleWallCollision(fingerRes.x, fingerRes.z, PLAYER_RADIUS, maze);
    }
  }

  return {
    ...player,
    x: resolved.x,
    z: resolved.z,
    y: input.headHeight,
    yaw,
    crouching,
    invincibleRemaining: Math.max(0, player.invincibleRemaining - safeDt),
    knockbackRemaining,
    knockbackVx,
    knockbackVz,
  };
}
