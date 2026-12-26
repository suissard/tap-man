import {
  CROUCH_SPEED_MULTIPLIER,
  MAX_PHYSICAL_DELTA_PER_FRAME_M,
  PLAYER_RADIUS,
} from './constants.ts';
import { computeCrouchState } from './crouch.ts';
import { getFingerRadius } from './finger.ts';
import { resolveCircleWallCollision } from './maze.ts';
import { DEFAULT_TUNING } from './tuning.ts';
import { getForwardVector, getRightVector, normalizeAngle } from './vision.ts';
import type { FingerState, MazeData, PlayerMoveInput, PlayerState, Vec2 } from './types.ts';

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

/** Vrai si la place du doigt en `at` est occupée par le joueur : il ne peut ni s'y poser ni y glisser. */
export function isFingerBlockedByPlayer(player: Vec2, at: Vec2, fingerRadius: number): boolean {
  return Math.hypot(player.x - at.x, player.z - at.z) < fingerRadius + PLAYER_RADIUS;
}

/**
 * Vrai si le joueur chevauche le doigt actif. L'hôte ne pose jamais le doigt sur lui :
 * cela n'arrive que par décalage réseau, quand le joueur a avancé entre-temps.
 */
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

/** Déplacement (m) demandé au joystick pendant `dt`, avant collisions. */
export function computeJoystickStep(
  input: Pick<PlayerMoveInput, 'moveForward' | 'moveRight' | 'yaw'>,
  slowed: boolean,
  dt: number,
  walkSpeed = DEFAULT_TUNING.playerWalkSpeed,
): Vec2 {
  let forwardAmt = Math.max(-1, Math.min(1, input.moveForward));
  let rightAmt = Math.max(-1, Math.min(1, input.moveRight));
  const mag = Math.hypot(forwardAmt, rightAmt);
  if (mag > 1) {
    forwardAmt /= mag;
    rightAmt /= mag;
  }
  const dist = walkSpeed * (slowed ? CROUCH_SPEED_MULTIPLIER : 1) * Math.max(0, dt);
  const forward = getForwardVector(input.yaw);
  const right = getRightVector(input.yaw);
  return {
    x: (forward.x * forwardAmt + right.x * rightAmt) * dist,
    z: (forward.z * forwardAmt + right.z * rightAmt) * dist,
  };
}

/** Borne un pas physique sous le rayon du joueur, pour ne jamais sauter un mur. */
function clampPhysicalStep(x: number | undefined, z: number | undefined): Vec2 {
  const dx = Number.isFinite(x) ? (x ?? 0) : 0;
  const dz = Number.isFinite(z) ? (z ?? 0) : 0;
  const mag = Math.hypot(dx, dz);
  const scale = mag > MAX_PHYSICAL_DELTA_PER_FRAME_M ? MAX_PHYSICAL_DELTA_PER_FRAME_M / mag : 1;
  return { x: dx * scale, z: dz * scale };
}

/**
 * Physique joueur UNIQUE utilisée par la vue en jeu (casque, clavier, tactile) et tests Vitest.
 * - Calcule l'accroupissement avec hystérésis (±3 cm) et confirmation temporelle (80 ms).
 * - Réduit la vitesse de 40 % en posture accroupie.
 * - Empêche la traversée des murs.
 * - Le doigt actif touche le sol et barre le passage, debout comme accroupi.
 * - Joueur chevauchant le doigt (décalage réseau) : ralenti, libre de s'écarter mais pas de
 *   traverser, jamais éjecté (un déplacement imposé de la caméra rend malade en VR).
 * - Le déplacement physique dans la pièce s'ajoute au joystick, avec les mêmes collisions.
 */
export function stepPlayerMovement(
  player: PlayerState,
  input: PlayerMoveInput,
  maze: MazeData,
  finger: FingerState,
  dt: number,
  walkSpeed = DEFAULT_TUNING.playerWalkSpeed,
): PlayerState {
  const safeDt = Math.max(0, dt);
  const yaw = normalizeAngle(input.yaw);
  const crouch = computeCrouchState(
    input.headHeight,
    player.standingHeight,
    {
      crouching: player.crouching,
      pendingCrouching: player.crouchPendingTarget ?? null,
      pendingElapsedMs: player.crouchPendingElapsedMs ?? 0,
      threshold: 0,
      headsetResting: false,
    },
    { dtMs: safeDt * 1000, seated: input.seated, seatedHeight: input.seatedHeight },
  );
  const crouching = crouch.crouching;

  const underFinger = isPlayerUnderFinger(player, finger);
  const physical = clampPhysicalStep(input.physicalDeltaX, input.physicalDeltaZ);

  let resolved: Vec2;
  let invincibleRemaining = Math.max(0, player.invincibleRemaining - safeDt);
  let knockbackRemaining = player.knockbackRemaining;
  let knockbackVx = player.knockbackVx;
  let knockbackVz = player.knockbackVz;

  if (knockbackRemaining > 0) {
    const temp: PlayerState = { ...player, x: player.x + physical.x, z: player.z + physical.z };
    stepPlayerKnockback(temp, maze, safeDt);
    resolved = { x: temp.x, z: temp.z };
    invincibleRemaining = temp.invincibleRemaining;
    knockbackRemaining = temp.knockbackRemaining;
    knockbackVx = temp.knockbackVx;
    knockbackVz = temp.knockbackVz;
  } else {
    const step = computeJoystickStep({ ...input, yaw }, crouching || underFinger, safeDt, walkSpeed);
    const nextX = player.x + physical.x + step.x;
    const nextZ = player.z + physical.z + step.z;
    resolved = resolveCircleWallCollision(nextX, nextZ, PLAYER_RADIUS, maze);
  }

  if (underFinger) {
    const before = Math.hypot(player.x - finger.x, player.z - finger.z);
    if (Math.hypot(resolved.x - finger.x, resolved.z - finger.z) < before) {
      resolved = { x: player.x, z: player.z };
    }
  } else if (finger.phase === 'active') {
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
    crouchPendingTarget: crouch.pendingCrouching,
    crouchPendingElapsedMs: crouch.pendingElapsedMs,
    invincibleRemaining,
    knockbackRemaining,
    knockbackVx,
    knockbackVz,
  };
}
