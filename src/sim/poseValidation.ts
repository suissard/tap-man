import { PLAYER_RADIUS } from './constants.ts';
import { computeCrouchState } from './crouch.ts';
import { clampToPlayableArea, isWallAtWorld, resolveCircleWallCollision, worldToGrid } from './maze.ts';
import { findShortestPath } from './pathfinding.ts';
import { DEFAULT_TUNING } from './tuning.ts';
import { normalizeAngle } from './vision.ts';
import type { MazeData, PlayerState, RemotePlayerPose } from './types.ts';

export { clampToPlayableArea };

/** Tolérance multiplicative sur la vitesse max pour absorber la gigue réseau. */
export const REMOTE_POSE_SPEED_TOLERANCE = 1.5;

export const MIN_HEAD_HEIGHT = 0.2;
export const MAX_HEAD_HEIGHT = 2.6;
export const MIN_STANDING_HEIGHT = 0.8;
export const MAX_STANDING_HEIGHT = 2.4;

export type PreviousPlayerPose = Pick<
  PlayerState,
  'x' | 'z' | 'y' | 'yaw' | 'standingHeight' | 'crouching'
>;

export interface AcceptedPoseResult {
  accepted: boolean;
  x: number;
  z: number;
  y: number;
  yaw: number;
  standingHeight: number;
  crouching: boolean;
}

/**
 * Échantillonne le segment `(fromX, fromZ) -> (toX, toZ)` à un pas strictement inférieur
 * à `PLAYER_RADIUS` et retourne vrai si un point intermédiaire ou final touche un mur.
 */
export function segmentCrossesWall(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  maze: MazeData,
): boolean {
  if (
    !Number.isFinite(fromX) ||
    !Number.isFinite(fromZ) ||
    !Number.isFinite(toX) ||
    !Number.isFinite(toZ)
  ) {
    return true;
  }

  const stepSize = PLAYER_RADIUS * 0.5;
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const dist = Math.hypot(dx, dz);
  const steps = Math.max(1, Math.ceil(dist / stepSize));

  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const sx = fromX + dx * t;
    const sz = fromZ + dz * t;
    if (isWallAtWorld(maze, sx, sz)) {
      return true;
    }
  }

  return false;
}

/**
 * Longueur minimale du trajet praticable entre deux points séparés par un mur,
 * ou `Infinity` si la destination est inaccessible.
 */
function minimumWalkDistance(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  maze: MazeData,
): number {
  const path = findShortestPath(
    maze,
    worldToGrid(fromX, fromZ, maze.cellSize),
    worldToGrid(toX, toZ, maze.cellSize),
  );
  if (path.length === 0) return Number.POSITIVE_INFINITY;
  return Math.max(Math.hypot(toX - fromX, toZ - fromZ), (path.length - 2) * maze.cellSize);
}

/**
 * Valide côté hôte une pose transmise par le client VR :
 * 1. Rejette toute valeur non finie ou `dtSeconds < 0`.
 * 2. Clamp la position dans la zone jouable (`clampToPlayableArea`).
 * 3. Applique le plafond de vitesse `PLAYER_WALK_SPEED * 1.5 * dt`.
 * 4. Vérifie que le segment ne traverse aucun mur puis résout les contacts locaux.
 *    Avec `maxDistance` (voir `RemotePoseGate`), un détour praticable assez court est accepté :
 *    après une coupure réseau, le joueur a pu légitimement tourner un coin.
 * 5. Recalcule `crouching` avec `computeCrouchState` au lieu de faire confiance au booléen reçu.
 */
export function acceptRemotePose(
  previous: PreviousPlayerPose,
  pose: RemotePlayerPose,
  dtSeconds: number,
  maze: MazeData,
  maxDistance?: number,
  walkSpeed = DEFAULT_TUNING.playerWalkSpeed,
): AcceptedPoseResult {
  const reject = (): AcceptedPoseResult => ({
    accepted: false,
    x: previous.x,
    z: previous.z,
    y: previous.y,
    yaw: previous.yaw,
    standingHeight: previous.standingHeight,
    crouching: previous.crouching,
  });

  if (
    !Number.isFinite(pose.x) ||
    !Number.isFinite(pose.z) ||
    !Number.isFinite(pose.y) ||
    !Number.isFinite(pose.yaw) ||
    !Number.isFinite(pose.standingHeight) ||
    !Number.isFinite(dtSeconds) ||
    dtSeconds < 0
  ) {
    return reject();
  }

  const clamped = clampToPlayableArea(pose.x, pose.z, PLAYER_RADIUS, maze);
  const maxDist = maxDistance ?? walkSpeed * REMOTE_POSE_SPEED_TOLERANCE * dtSeconds;
  const dist = Math.hypot(clamped.x - previous.x, clamped.z - previous.z);
  if (dist > maxDist + 1e-6) {
    return reject();
  }

  if (segmentCrossesWall(previous.x, previous.z, clamped.x, clamped.z, maze)) {
    if (
      maxDistance === undefined ||
      minimumWalkDistance(previous.x, previous.z, clamped.x, clamped.z, maze) > maxDistance
    ) {
      return reject();
    }
  }

  const resolved = resolveCircleWallCollision(clamped.x, clamped.z, PLAYER_RADIUS, maze);
  const clampedY = Math.max(MIN_HEAD_HEIGHT, Math.min(MAX_HEAD_HEIGHT, pose.y));
  const clampedStandingHeight = Math.max(
    MIN_STANDING_HEIGHT,
    Math.min(MAX_STANDING_HEIGHT, pose.standingHeight),
  );
  const crouching = computeCrouchState(clampedY, clampedStandingHeight).crouching;
  const yaw = normalizeAngle(pose.yaw);

  return {
    accepted: true,
    x: resolved.x,
    z: resolved.z,
    y: clampedY,
    yaw,
    standingHeight: clampedStandingHeight,
    crouching,
  };
}
