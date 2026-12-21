import { FINGER_RADIUS, GHOST_RADIUS, SHY_SPEED, STALKER_SPEED } from './constants.ts';
import { resolveCircleWallCollision } from './maze.ts';
import { getNextWaypointWorld } from './pathfinding.ts';
import { resolveCircleFingerCollision } from './player.ts';
import { isPointInVisionCone } from './vision.ts';
import type { GhostState, SimState } from './types.ts';

function moveGhostTowardPlayer(ghost: GhostState, state: SimState, speed: number, dt: number): void {
  const { maze, player, finger } = state;

  // Vérifie d'abord si le doigt actif maintient déjà ce fantôme bloqué/plaqué.
  if (finger.phase === 'active') {
    const distToFinger = Math.hypot(ghost.x - finger.x, ghost.z - finger.z);
    if (distToFinger < FINGER_RADIUS + GHOST_RADIUS + 0.05) {
      ghost.pinned = true;
      const pushed = resolveCircleFingerCollision(ghost.x, ghost.z, GHOST_RADIUS, finger);
      const safe = resolveCircleWallCollision(pushed.x, pushed.z, GHOST_RADIUS, maze);
      ghost.x = safe.x;
      ghost.z = safe.z;
      return;
    }
  }

  ghost.pinned = false;

  const target = getNextWaypointWorld(maze, ghost, player);
  const dx = target.x - ghost.x;
  const dz = target.z - ghost.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return;

  const step = Math.min(dist, speed * dt);
  const nextX = ghost.x + (dx / dist) * step;
  const nextZ = ghost.z + (dz / dist) * step;

  let resolved = resolveCircleWallCollision(nextX, nextZ, GHOST_RADIUS, maze);
  if (finger.phase === 'active') {
    const fingerRes = resolveCircleFingerCollision(resolved.x, resolved.z, GHOST_RADIUS, finger);
    if (fingerRes.blocked) {
      ghost.pinned = true;
      resolved = resolveCircleWallCollision(fingerRes.x, fingerRes.z, GHOST_RADIUS, maze);
    }
  }

  ghost.x = resolved.x;
  ghost.z = resolved.z;
}

/**
 * Fait avancer les deux fantômes des jalons 1 et 2 :
 * - Le Traqueur : poursuite par plus court chemin BFS, bloqué par le doigt en barrage.
 * - Le Timide : très rapide hors cône, figé dès qu'il entre dans le cône de vision,
 *   et totalement insensible au doigt tant qu'il est figé.
 */
export function stepGhosts(state: SimState, dt: number): void {
  const safeDt = Math.max(0, dt);
  const { maze, player } = state;

  for (const ghost of state.ghosts) {
    if (ghost.kind === 'stalker') {
      ghost.frozen = false;
      moveGhostTowardPlayer(ghost, state, STALKER_SPEED, safeDt);
      continue;
    }

    // kind === 'shy'
    const observed = isPointInVisionCone(maze, player, player.yaw, ghost);
    if (observed) {
      ghost.frozen = true;
      ghost.pinned = false;
      continue;
    }

    ghost.frozen = false;
    moveGhostTowardPlayer(ghost, state, SHY_SPEED, safeDt);
  }
}
