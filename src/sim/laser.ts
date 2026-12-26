import {
  GHOST_RADIUS,
  LASER_AIM_ASSIST,
  LASER_MAX_ORIGIN_OFFSET,
  LASER_RANGE,
  LASER_SHOT_VISIBLE_SECONDS,
  LASER_STUN_SECONDS,
  NOISE_LASER_RANGE,
  WALL_HEIGHT,
} from './constants.ts';
import { hitTwin } from './ghosts.ts';
import { isWallAtWorld } from './maze.ts';
import { emitNoise } from './noise.ts';
import type { GhostKind, GhostMood, GhostState, MazeData, SimState, Vec2 } from './types.ts';
import { hasLineOfSight } from './vision.ts';

/** Rayon de tir en repère monde (la direction n'a pas besoin d'être normalisée). */
export interface LaserRay {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
}

export interface LaserImpact {
  x: number;
  y: number;
  z: number;
  ghostId: string | null;
}

const WALL_STEP = 0.05;
const GHOST_HEIGHT = 1.75;
const CRAWLER_HEIGHT = 0.95;

/** Normalise le rayon, ou `null` s'il est inexploitable (valeur non finie, direction nulle). */
function normalizeRay(ray: LaserRay): LaserRay | null {
  const { x, y, z, dx, dy, dz } = ray;
  const length = Math.hypot(dx, dy, dz);
  if (![x, y, z, length].every(Number.isFinite) || length < 1e-6) return null;
  return { x, y, z, dx: dx / length, dy: dy / length, dz: dz / length };
}

/**
 * Ramène l'origine du tir sur le joueur si elle est trop loin de lui ou derrière un mur :
 * passer la manette à travers une cloison ne permet pas de tirer de l'autre côté.
 */
export function constrainLaserOrigin(maze: MazeData, player: Vec2, ray: LaserRay): LaserRay {
  const reachable =
    Math.hypot(ray.x - player.x, ray.z - player.z) <= LASER_MAX_ORIGIN_OFFSET &&
    !isWallAtWorld(maze, ray.x, ray.z) &&
    hasLineOfSight(maze, player, ray);
  const y = Math.max(0.05, Math.min(2.6, ray.y));
  return reachable ? { ...ray, y } : { ...ray, x: player.x, y, z: player.z };
}

/** Distance parcourue avant un mur, le sol ou la portée maximale. */
function obstacleDistance(maze: MazeData, ray: LaserRay): number {
  const limit = ray.dy < 0 ? Math.min(LASER_RANGE, -ray.y / ray.dy) : LASER_RANGE;
  for (let d = 0; d < limit; d += WALL_STEP) {
    if (
      ray.y + ray.dy * d < WALL_HEIGHT &&
      isWallAtWorld(maze, ray.x + ray.dx * d, ray.z + ray.dz * d)
    ) {
      return d;
    }
  }
  return limit;
}

/** Distance d'entrée du rayon dans le cylindre vertical d'un fantôme, ou `null`. */
function ghostDistance(ray: LaserRay, ghost: Vec2 & { kind: GhostKind }): number | null {
  const radius = GHOST_RADIUS + LASER_AIM_ASSIST;
  const height = ghost.kind === 'crawler' ? CRAWLER_HEIGHT : GHOST_HEIGHT;
  let enter = 0;
  let exit = LASER_RANGE;

  const ox = ray.x - ghost.x;
  const oz = ray.z - ghost.z;
  const a = ray.dx * ray.dx + ray.dz * ray.dz;
  const c = ox * ox + oz * oz - radius * radius;
  if (a < 1e-9) {
    if (c > 0) return null;
  } else {
    const b = ox * ray.dx + oz * ray.dz;
    const disc = b * b - a * c;
    if (disc < 0) return null;
    const root = Math.sqrt(disc);
    enter = Math.max(enter, (-b - root) / a);
    exit = Math.min(exit, (-b + root) / a);
  }

  if (Math.abs(ray.dy) < 1e-9) {
    if (ray.y < 0 || ray.y > height) return null;
  } else {
    const t0 = -ray.y / ray.dy;
    const t1 = (height - ray.y) / ray.dy;
    enter = Math.max(enter, Math.min(t0, t1));
    exit = Math.min(exit, Math.max(t0, t1));
  }
  return enter <= exit ? enter : null;
}

/**
 * Lance le laser : premier fantôme touché, sinon mur, sol ou portée maximale.
 * Utilisé par l'hôte (arbitrage) et par le casque (point de mire et faisceau immédiats).
 */
export function castLaser(
  maze: MazeData,
  player: Vec2,
  rawRay: LaserRay,
  ghosts: readonly (Vec2 & { id: string; kind: GhostKind; mood?: GhostMood })[],
): LaserImpact | null {
  const normalized = normalizeRay(rawRay);
  if (!normalized) return null;
  const ray = constrainLaserOrigin(maze, player, normalized);
  let distance = obstacleDistance(maze, ray);
  let ghostId: string | null = null;
  for (const ghost of ghosts) {
    if (ghost.mood === 'gone') continue;
    const d = ghostDistance(ray, ghost);
    if (d !== null && d < distance) {
      distance = d;
      ghostId = ghost.id;
    }
  }
  return {
    x: ray.x + ray.dx * distance,
    y: ray.y + ray.dy * distance,
    z: ray.z + ray.dz * distance,
    ghostId,
  };
}

/** Prolonge l'immobilisation : chaque tir au but s'ajoute au temps restant. */
function addStun(ghost: GhostState, seconds: number): void {
  ghost.stunRemaining = (ghost.stunRemaining ?? 0) + seconds;
}

/** Tire une munition. Retourne l'impact, ou `null` si le tir est refusé (rien n'est consommé). */
export function fireLaser(state: SimState, ray: LaserRay): LaserImpact | null {
  const { extras, player } = state;
  if (state.status !== 'playing' || extras.ammo <= 0) return null;
  const impact = castLaser(state.maze, player, ray, state.ghosts);
  if (!impact) return null;

  extras.ammo -= 1;
  extras.laserShot = {
    x: player.x,
    z: player.z,
    toX: impact.x,
    toZ: impact.z,
    remaining: LASER_SHOT_VISIBLE_SECONDS,
    ghostId: impact.ghostId,
  };
  const target = state.ghosts.find((g) => g.id === impact.ghostId);
  if (target?.kind === 'twin') hitTwin(state, target);
  else if (target) {
    addStun(target, LASER_STUN_SECONDS);
    if (target.kind === 'mimic') target.mood = 'calm';
  }
  emitNoise(state, player.x, player.z, NOISE_LASER_RANGE);
  return impact;
}
