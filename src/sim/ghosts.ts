import {
  CRAWLER_CRUSH_RATIO,
  CRAWLER_SPEED_STRAIGHT,
  CRAWLER_SPEED_TURN,
  CRAWLER_STUN_SECONDS,
  DECOY_ATTRACT_RANGE,
  ELECTRIC_SHOCK_SECONDS,
  ELECTRIC_SPEED,
  GHOST_RADIUS,
  POWER_GHOST_SPEED_MULTIPLIER,
  SHY_SPEED,
  SPECTER_SPEED,
  STALKER_SPEED,
} from './constants.ts';
import { getFingerRadius } from './finger.ts';
import {
  cellIndex,
  clampToPlayableArea,
  computeDistanceMap,
  gridToWorld,
  isWallAtCell,
  resolveCircleWallCollision,
  worldToGrid,
} from './maze.ts';
import { findShortestPath, getNextWaypointWorld } from './pathfinding.ts';
import { resolveCircleFingerCollision } from './player.ts';
import { createRng } from './rng.ts';
import type { GhostKind, GhostState, GridCell, SimEvent, SimState, Vec2 } from './types.ts';
import { isPointInVisionCone } from './vision.ts';

/** Fantômes présents à chaque niveau (indice 0 = niveau 1). */
export const LEVEL_GHOSTS: readonly (readonly GhostKind[])[] = [
  ['stalker', 'shy'],
  ['stalker', 'shy', 'crawler', 'electric'],
  ['stalker', 'shy', 'crawler', 'electric', 'specter'],
];

const CARDINALS: readonly GridCell[] = [
  { col: 0, row: -1 },
  { col: 1, row: 0 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
];

function fingerDistance(ghost: GhostState, state: SimState): number {
  return Math.hypot(ghost.x - state.finger.x, ghost.z - state.finger.z);
}

/** Cellule voisine qui éloigne le plus le fantôme du joueur (Super-Gomme). */
function fleeTarget(ghost: GhostState, state: SimState): Vec2 {
  const { maze, player } = state;
  const dist = computeDistanceMap(
    maze.cells,
    maze.cols,
    maze.rows,
    worldToGrid(player.x, player.z, maze.cellSize),
  );
  const cell = worldToGrid(ghost.x, ghost.z, maze.cellSize);
  let best = cell;
  let bestDist = dist[cellIndex(cell.col, cell.row, maze.cols)] ?? -1;
  for (const dir of CARDINALS) {
    const col = cell.col + dir.col;
    const row = cell.row + dir.row;
    if (isWallAtCell(maze, col, row)) continue;
    const d = dist[cellIndex(col, row, maze.cols)] ?? -1;
    if (d > bestDist) {
      bestDist = d;
      best = { col, row };
    }
  }
  return gridToWorld(best.col, best.row, maze.cellSize);
}

/** Ronde de l'Électrique : vers le bonus présent, sinon de pastille en pastille. */
function patrolTarget(ghost: GhostState, state: SimState): Vec2 {
  if (state.extras.bonus) return state.extras.bonus;
  const arrived =
    ghost.patrolX === undefined ||
    ghost.patrolZ === undefined ||
    Math.hypot(ghost.x - ghost.patrolX, ghost.z - ghost.patrolZ) < 0.3;
  if (arrived) {
    const left = state.pellets.filter((p) => !p.collected);
    const step = (ghost.patrolStep ?? 0) + 1;
    const pick = left[createRng(state.seed + step * 7919).nextInt(left.length)];
    ghost.patrolStep = step;
    ghost.patrolX = pick?.x ?? state.player.x;
    ghost.patrolZ = pick?.z ?? state.player.z;
  }
  return { x: ghost.patrolX ?? ghost.x, z: ghost.patrolZ ?? ghost.z };
}

function chaseTarget(ghost: GhostState, state: SimState): Vec2 {
  const { decoy } = state.extras;
  if (decoy && Math.hypot(ghost.x - decoy.x, ghost.z - decoy.z) <= DECOY_ATTRACT_RANGE) {
    return decoy;
  }
  return ghost.kind === 'electric' ? patrolTarget(ghost, state) : state.player;
}

/** Le Rampant accélère tant que les deux prochaines cellules sont alignées. */
function crawlerSpeed(ghost: GhostState, target: Vec2, state: SimState): number {
  const { maze } = state;
  const path = findShortestPath(
    maze,
    worldToGrid(ghost.x, ghost.z, maze.cellSize),
    worldToGrid(target.x, target.z, maze.cellSize),
  );
  const [a, b, c] = path;
  if (!a || !b || !c) return CRAWLER_SPEED_STRAIGHT;
  const straight = b.col - a.col === c.col - b.col && b.row - a.row === c.row - b.row;
  return straight ? CRAWLER_SPEED_STRAIGHT : CRAWLER_SPEED_TURN;
}

function moveGhost(
  ghost: GhostState,
  state: SimState,
  target: Vec2,
  speed: number,
  dt: number,
  blockedByFinger: boolean,
): void {
  const { maze, finger } = state;

  // Vérifie d'abord si le doigt actif maintient déjà ce fantôme bloqué/plaqué.
  if (
    blockedByFinger &&
    finger.phase === 'active' &&
    fingerDistance(ghost, state) < getFingerRadius(finger) + GHOST_RADIUS + 0.05
  ) {
    ghost.pinned = true;
    const pushed = resolveCircleFingerCollision(ghost.x, ghost.z, GHOST_RADIUS, finger);
    const safe = resolveCircleWallCollision(pushed.x, pushed.z, GHOST_RADIUS, maze);
    ghost.x = safe.x;
    ghost.z = safe.z;
    return;
  }

  ghost.pinned = false;

  const waypoint = getNextWaypointWorld(maze, ghost, target);
  const dx = waypoint.x - ghost.x;
  const dz = waypoint.z - ghost.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return;

  const step = Math.min(dist, speed * dt);
  let resolved: Vec2 = resolveCircleWallCollision(
    ghost.x + (dx / dist) * step,
    ghost.z + (dz / dist) * step,
    GHOST_RADIUS,
    maze,
  );
  if (blockedByFinger && finger.phase === 'active') {
    const fingerRes = resolveCircleFingerCollision(resolved.x, resolved.z, GHOST_RADIUS, finger);
    if (fingerRes.blocked) {
      ghost.pinned = true;
      resolved = resolveCircleWallCollision(fingerRes.x, fingerRes.z, GHOST_RADIUS, maze);
    }
  }

  ghost.x = resolved.x;
  ghost.z = resolved.z;
}

/** Le Spectre avance en ligne droite à travers les murs ; seul le doigt l'arrête. */
function moveSpecter(ghost: GhostState, state: SimState, fleeing: boolean, dt: number): void {
  const { finger, maze } = state;
  ghost.pinned =
    finger.phase === 'active' &&
    fingerDistance(ghost, state) < getFingerRadius(finger) + GHOST_RADIUS;
  if (ghost.pinned) return;

  const target = fleeing ? state.player : chaseTarget(ghost, state);
  const dx = target.x - ghost.x;
  const dz = target.z - ghost.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return;
  const step = fleeing
    ? -SPECTER_SPEED * POWER_GHOST_SPEED_MULTIPLIER * dt
    : Math.min(dist, SPECTER_SPEED * dt);
  const next = clampToPlayableArea(
    ghost.x + (dx / dist) * step,
    ghost.z + (dz / dist) * step,
    GHOST_RADIUS,
    maze,
  );
  ghost.x = next.x;
  ghost.z = next.z;
}

/**
 * Fait avancer les fantômes :
 * - Traqueur : plus court chemin, bloqué par le doigt en barrage.
 * - Timide : très rapide hors cône, figé (et insensible au doigt) dès qu'il est observé.
 * - Rampant : passe sous le barrage, rapide en ligne droite, écrasable par un appui direct.
 * - Électrique : patrouille autour des pastilles et bonus, désactive le tactile au contact du doigt.
 * - Spectre : lent, traverse les murs, invisible sur la carte mobile.
 * Pendant la Super-Gomme, tous fuient le joueur ; un leurre proche les attire.
 */
export function stepGhosts(state: SimState, dt: number): void {
  const safeDt = Math.max(0, dt);
  const { maze, player, extras } = state;
  const fleeing = extras.power > 0;

  for (const ghost of state.ghosts) {
    ghost.frozen = false;

    if ((ghost.stunRemaining ?? 0) > 0) {
      ghost.stunRemaining = Math.max(0, (ghost.stunRemaining ?? 0) - safeDt);
      ghost.pinned = false;
      continue;
    }

    if (
      ghost.kind === 'shy' &&
      !fleeing &&
      isPointInVisionCone(maze, player, player.yaw, ghost)
    ) {
      ghost.frozen = true;
      ghost.pinned = false;
      continue;
    }

    if (ghost.kind === 'specter') {
      moveSpecter(ghost, state, fleeing, safeDt);
      continue;
    }

    const target = fleeing ? fleeTarget(ghost, state) : chaseTarget(ghost, state);
    let speed: number;
    switch (ghost.kind) {
      case 'stalker':
        speed = STALKER_SPEED;
        break;
      case 'shy':
        speed = SHY_SPEED;
        break;
      case 'crawler':
        speed = crawlerSpeed(ghost, target, state);
        break;
      case 'electric':
        speed = ELECTRIC_SPEED;
        break;
    }
    if (fleeing) speed *= POWER_GHOST_SPEED_MULTIPLIER;
    const blockedByFinger = ghost.kind === 'stalker' || ghost.kind === 'shy';
    moveGhost(ghost, state, target, speed, safeDt, blockedByFinger);
  }
}

/** Impact du doigt à l'instant où il devient actif : écrase le Rampant visé directement. */
export function applyFingerImpact(state: SimState): void {
  const reach = getFingerRadius(state.finger) * CRAWLER_CRUSH_RATIO;
  for (const ghost of state.ghosts) {
    if (ghost.kind === 'crawler' && fingerDistance(ghost, state) <= reach) {
      ghost.stunRemaining = Math.max(ghost.stunRemaining ?? 0, CRAWLER_STUN_SECONDS);
    }
  }
}

/** Décharge de l'Électrique touché par le doigt actif : coupe le tactile quelques secondes. */
export function applyElectricShock(state: SimState): SimEvent | null {
  const { finger } = state;
  if (finger.phase !== 'active') return null;
  const touched = state.ghosts.some(
    (ghost) =>
      ghost.kind === 'electric' &&
      (ghost.stunRemaining ?? 0) <= 0 &&
      fingerDistance(ghost, state) < getFingerRadius(finger) + GHOST_RADIUS,
  );
  if (!touched) return null;
  finger.phase = 'idle';
  finger.telegraphElapsed = 0;
  state.extras.touchDisabled = ELECTRIC_SHOCK_SECONDS;
  return { type: 'finger_shock' };
}
