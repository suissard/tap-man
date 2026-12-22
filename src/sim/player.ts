import {
  CROUCH_HEIGHT_RATIO,
  CROUCH_SPEED_MULTIPLIER,
  FINGER_RADIUS,
  MAX_PHYSICAL_DELTA_PER_FRAME_M,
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

  let resolved: Vec2;
  let invincibleRemaining = Math.max(0, player.invincibleRemaining - safeDt);
  let knockbackRemaining = player.knockbackRemaining;
  let knockbackVx = player.knockbackVx;
  let knockbackVz = player.knockbackVz;

  if (knockbackRemaining > 0) {
    const temp: PlayerState = { ...player };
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

    const speed = PLAYER_WALK_SPEED * (crouching ? CROUCH_SPEED_MULTIPLIER : 1);
    const forward = getForwardVector(yaw);
    const right = getRightVector(yaw);
    let physDx = Number.isFinite(input.physicalDeltaX) ? (input.physicalDeltaX ?? 0) : 0;
    let physDz = Number.isFinite(input.physicalDeltaZ) ? (input.physicalDeltaZ ?? 0) : 0;
    const physMag = Math.hypot(physDx, physDz);
    if (physMag > MAX_PHYSICAL_DELTA_PER_FRAME_M) {
      const scale = MAX_PHYSICAL_DELTA_PER_FRAME_M / physMag;
      physDx *= scale;
      physDz *= scale;
    }
    const nextX =
      player.x + (forward.x * forwardAmt + right.x * rightAmt) * speed * safeDt + physDx;
    const nextZ =
      player.z + (forward.z * forwardAmt + right.z * rightAmt) * speed * safeDt + physDz;
    resolved = resolveCircleWallCollision(nextX, nextZ, PLAYER_RADIUS, maze);
  }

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
    invincibleRemaining,
    knockbackRemaining,
    knockbackVx,
    knockbackVz,
  };
}
