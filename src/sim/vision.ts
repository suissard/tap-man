import { VISION_FOV_RAD, VISION_RANGE } from './constants.ts';
import { isWallAtWorld } from './maze.ts';
import type { MazeData, Vec2 } from './types.ts';

/** Ramène un angle en radians dans [-PI, PI], en temps constant (0 si non fini). */
export function normalizeAngle(rad: number): number {
  if (rad >= -Math.PI && rad <= Math.PI) return rad;
  if (!Number.isFinite(rad)) return 0;
  const turn = Math.PI * 2;
  const a = rad % turn;
  if (a > Math.PI) return a - turn;
  if (a < -Math.PI) return a + turn;
  return a;
}

/**
 * Vecteur avant horizontal pour un angle yaw compatible Three.js :
 * yaw = 0 -> (0, -1), yaw = +PI/2 -> (-1, 0).
 */
export function getForwardVector(yaw: number): Vec2 {
  return {
    x: -Math.sin(yaw),
    z: -Math.cos(yaw),
  };
}

/** Vecteur droite horizontal correspondant à `getForwardVector(yaw)`. */
export function getRightVector(yaw: number): Vec2 {
  return {
    x: Math.cos(yaw),
    z: -Math.sin(yaw),
  };
}

/**
 * Vérifie la ligne de vue entre deux points monde (sans traverser de mur).
 * Utilise un échantillonnage fin déterministe adapté aux grilles 2D.
 */
export function hasLineOfSight(maze: MazeData, from: Vec2, to: Vec2): boolean {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-6) return true;

  const stepSize = Math.max(0.05, maze.cellSize * 0.06);
  const steps = Math.ceil(dist / stepSize);
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const x = from.x + dx * t;
    const z = from.z + dz * t;
    if (isWallAtWorld(maze, x, z)) {
      return false;
    }
  }
  return true;
}

/**
 * Détermine si `target` est visible dans le cône de vision de l'observateur
 * (distance <= range, angle relatif <= fovRad/2 et ligne de vue dégagée).
 */
export function isPointInVisionCone(
  maze: MazeData,
  observer: Vec2,
  yaw: number,
  target: Vec2,
  fovRad = VISION_FOV_RAD,
  range = VISION_RANGE,
): boolean {
  const dx = target.x - observer.x;
  const dz = target.z - observer.z;
  const dist = Math.hypot(dx, dz);

  if (dist > range) return false;
  if (dist < 1e-6) return true;

  const forward = getForwardVector(yaw);
  const dot = (dx * forward.x + dz * forward.z) / dist;
  const clampedDot = Math.max(-1, Math.min(1, dot));
  const angle = Math.acos(clampedDot);

  if (angle > fovRad * 0.5) return false;
  return hasLineOfSight(maze, observer, target);
}

/** Lance un rayon 2D et retourne le premier point d'impact mural ou la portée max. */
function castRay2D(maze: MazeData, origin: Vec2, dir: Vec2, maxRange: number): Vec2 {
  const stepSize = Math.max(0.06, maze.cellSize * 0.05);
  const steps = Math.ceil(maxRange / stepSize);

  for (let i = 1; i <= steps; i += 1) {
    const d = Math.min(i * stepSize, maxRange);
    const x = origin.x + dir.x * d;
    const z = origin.z + dir.z * d;
    if (isWallAtWorld(maze, x, z)) {
      return { x, z };
    }
  }

  return {
    x: origin.x + dir.x * maxRange,
    z: origin.z + dir.z * maxRange,
  };
}

/**
 * Calcule le polygone monde du cône de vision (origine + points de rayon).
 * Utilisé par la vue Canvas 2D mobile pour afficher exactement le même cône que l'IA du Timide.
 */
export function computeVisionConePolygon(
  maze: MazeData,
  observer: Vec2,
  yaw: number,
  fovRad = VISION_FOV_RAD,
  range = VISION_RANGE,
  rays = 48,
): Vec2[] {
  const count = Math.max(4, rays);
  const halfFov = fovRad * 0.5;
  const points: Vec2[] = [{ x: observer.x, z: observer.z }];

  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const rayYaw = yaw - halfFov + t * fovRad;
    const dir = getForwardVector(rayYaw);
    points.push(castRay2D(maze, observer, dir, range));
  }

  return points;
}
