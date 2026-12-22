import {
  CROUCH_SPEED_MULTIPLIER,
  FINGER_RADIUS,
  MAX_PHYSICAL_DELTA_PER_FRAME_M,
  PLAYER_RADIUS,
  PLAYER_WALK_SPEED,
} from './constants.ts';
import {
  canPassUnderFinger,
  computeCrouchState,
  type CrouchState,
} from './crouch.ts';
import { resolveCircleWallCollision } from './maze.ts';
import { getForwardVector, getRightVector, normalizeAngle } from './vision.ts';
import type { FingerState, MazeData, PlayerMoveInput, PlayerState, Vec2 } from './types.ts';

export { computeCrouchState };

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
 * - Calcule l'accroupissement avec hystérésis (±3 cm) et confirmation temporelle (80 ms).
 * - Réduit la vitesse de 40 % en posture accroupie.
 * - Empêche la traversée des murs.
 * - Bloque le passage sous le doigt actif selon la hauteur réelle (`canPassUnderFinger`),
 *   et non d'après le simple booléen `crouching`.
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
  const prevCrouch: CrouchState = {
    crouching: player.crouching,
    pendingCrouching: player.crouchPendingTarget ?? null,
    pendingElapsedMs: player.crouchPendingElapsedMs ?? 0,
    threshold: 0,
    headsetResting: false,
  };
  const crouchRes = computeCrouchState(input.headHeight, player.standingHeight, prevCrouch, {
    dtMs: safeDt * 1000,
    seated: input.seated,
    seatedHeight: input.seatedHeight,
  });
  const crouching = crouchRes.crouching;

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

  // Décision basée sur la hauteur réelle de la tête face à FINGER_CLEARANCE_Y (avec marge).
  if (finger.phase === 'active' && !canPassUnderFinger(input.headHeight)) {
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
    crouchPendingTarget: crouchRes.pendingCrouching,
    crouchPendingElapsedMs: crouchRes.pendingElapsedMs,
    invincibleRemaining,
    knockbackRemaining,
    knockbackVx,
    knockbackVz,
  };
}
