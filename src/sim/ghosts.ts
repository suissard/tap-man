import * as C from './constants.ts';
import { getFingerRadius } from './finger.ts';
import { isGadgetCell } from './gadgetLayout.ts';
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
import { DEFAULT_TUNING, getSimTuning, scaleSpeedByRatio } from './tuning.ts';
import type { GhostKind, GhostState, GridCell, Hideout, SimEvent, SimState, Vec2 } from './types.ts';
import { hasLineOfSight, isPointInVisionCone } from './vision.ts';

/** Fantômes présents à chaque niveau (indice 0 = niveau 1). */
export const LEVEL_GHOSTS: readonly (readonly GhostKind[])[] = [
  ['stalker', 'shy', 'balloon'],
  ['stalker', 'shy', 'crawler', 'electric', 'mimic'],
  ['stalker', 'blind', 'specter', 'thief', 'balloon'],
  ['shy', 'twin', 'twin', 'electric', 'blind'],
  ['stalker', 'twin', 'twin', 'thief', 'mimic', 'specter', 'crawler'],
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

function distancesFrom(state: SimState, point: Vec2): Int32Array {
  const { cells, cols, rows, cellSize } = state.maze;
  return computeDistanceMap(cells, cols, rows, worldToGrid(point.x, point.z, cellSize));
}

/** Cellule voisine qui éloigne le plus le fantôme du joueur (sa propre cellule s'il est acculé). */
function fleeTarget(ghost: GhostState, state: SimState): Vec2 {
  const { maze } = state;
  const dist = distancesFrom(state, state.player);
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
    const dist = distancesFrom(state, ghost);
    const left = state.pellets.filter((p) => {
      const cell = worldToGrid(p.x, p.z, state.maze.cellSize);
      return !p.collected && (dist[cellIndex(cell.col, cell.row, state.maze.cols)] ?? -1) >= 0;
    });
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
  if (decoy && Math.hypot(ghost.x - decoy.x, ghost.z - decoy.z) <= C.DECOY_ATTRACT_RANGE) {
    return decoy;
  }
  return ghost.kind === 'electric' ? patrolTarget(ghost, state) : state.player;
}

/** Le Rampant accélère tant que les deux prochaines cellules sont alignées. */
function crawlerSpeed(ghost: GhostState, target: Vec2, state: SimState): number {
  const { maze } = state;
  const straightSpeed = getSimTuning(state).ghostSpeeds.crawler;
  const path = findShortestPath(
    maze,
    worldToGrid(ghost.x, ghost.z, maze.cellSize),
    worldToGrid(target.x, target.z, maze.cellSize),
  );
  const [a, b, c] = path;
  if (!a || !b || !c) return straightSpeed;
  const straight = b.col - a.col === c.col - b.col && b.row - a.row === c.row - b.row;
  return straight
    ? straightSpeed
    : scaleSpeedByRatio(C.CRAWLER_SPEED_TURN, straightSpeed, DEFAULT_TUNING.ghostSpeeds.crawler);
}

function moveGhost(
  ghost: GhostState,
  state: SimState,
  target: Vec2,
  speed: number,
  dt: number,
): void {
  const { maze, finger } = state;

  // Vérifie d'abord si le doigt actif retient déjà ce fantôme.
  if (
    finger.phase === 'active' &&
    fingerDistance(ghost, state) < getFingerRadius(finger) + C.GHOST_RADIUS + 0.05
  ) {
    ghost.pinned = true;
    const pushed = resolveCircleFingerCollision(ghost.x, ghost.z, C.GHOST_RADIUS, finger);
    const safe = resolveCircleWallCollision(pushed.x, pushed.z, C.GHOST_RADIUS, maze);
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
    C.GHOST_RADIUS,
    maze,
  );
  if (finger.phase === 'active') {
    const fingerRes = resolveCircleFingerCollision(resolved.x, resolved.z, C.GHOST_RADIUS, finger);
    if (fingerRes.blocked) {
      ghost.pinned = true;
      resolved = resolveCircleWallCollision(fingerRes.x, fingerRes.z, C.GHOST_RADIUS, maze);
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
    fingerDistance(ghost, state) < getFingerRadius(finger) + C.GHOST_RADIUS;
  if (ghost.pinned) return;

  const target = fleeing ? state.player : chaseTarget(ghost, state);
  const dx = target.x - ghost.x;
  const dz = target.z - ghost.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return;
  const speeds = getSimTuning(state).ghostSpeeds;
  const step = fleeing
    ? -speeds.specter * speeds.power * dt
    : Math.min(dist, speeds.specter * dt);
  const next = clampToPlayableArea(
    ghost.x + (dx / dist) * step,
    ghost.z + (dz / dist) * step,
    C.GHOST_RADIUS,
    maze,
  );
  ghost.x = next.x;
  ghost.z = next.z;
}

/** Cellule atteignable tirée au sort à au moins `minCells` cellules de `from`, ou `null`. */
function pickCell(state: SimState, from: Vec2, minCells: number, salt: number): GridCell | null {
  const { maze } = state;
  const dist = distancesFrom(state, from);
  const pool: GridCell[] = [];
  for (let row = 1; row < maze.rows - 1; row += 1) {
    for (let col = 1; col < maze.cols - 1; col += 1) {
      const cell = { col, row };
      if ((dist[cellIndex(col, row, maze.cols)] ?? -1) < minCells || isGadgetCell(maze, cell)) continue;
      const pos = gridToWorld(col, row, maze.cellSize);
      if (state.pellets.some((p) => !p.collected && p.x === pos.x && p.z === pos.z)) continue;
      pool.push(cell);
    }
  }
  return pool[createRng((state.seed + salt * 7919) >>> 0).nextInt(pool.length)] ?? null;
}

/** Destination de ronde, renouvelée à chaque arrivée. */
function wanderTarget(ghost: GhostState, state: SimState, minCells: number): Vec2 {
  const { patrolX, patrolZ } = ghost;
  const here = { x: ghost.x, z: ghost.z };
  if (patrolX !== undefined && patrolZ !== undefined) {
    const target = { x: patrolX, z: patrolZ };
    // Un mur coulissant a pu condamner la destination : on en change.
    const waypoint = getNextWaypointWorld(state.maze, here, target);
    const blocked = waypoint.x === here.x && waypoint.z === here.z;
    if (!blocked && Math.hypot(ghost.x - patrolX, ghost.z - patrolZ) > 0.2) return target;
  }
  const step = (ghost.patrolStep ?? 0) + 1;
  ghost.patrolStep = step;
  const cell = pickCell(state, ghost, minCells, step + ghost.id.length * 101);
  const next = cell ? gridToWorld(cell.col, cell.row, state.maze.cellSize) : here;
  ghost.patrolX = next.x;
  ghost.patrolZ = next.z;
  return next;
}

interface Move {
  target: Vec2;
  speed: number;
}

/** Aveugle : va vers le dernier bruit, s'y attarde, sinon erre lentement. */
function planBlind(ghost: GhostState, state: SimState, dt: number): Move {
  const alertSpeed = getSimTuning(state).ghostSpeeds.blind;
  const wanderSpeed = scaleSpeedByRatio(
    C.BLIND_WANDER_SPEED,
    alertSpeed,
    DEFAULT_TUNING.ghostSpeeds.blind,
  );
  ghost.heardHold = Math.max(0, (ghost.heardHold ?? 0) - dt);
  const { heardX, heardZ } = ghost;
  if (heardX === undefined || heardZ === undefined) {
    ghost.mood = 'calm';
    return { target: wanderTarget(ghost, state, 4), speed: wanderSpeed };
  }
  ghost.mood = 'alert';
  const target = { x: heardX, z: heardZ };
  const waypoint = getNextWaypointWorld(state.maze, ghost, target);
  const arrived =
    Math.hypot(ghost.x - heardX, ghost.z - heardZ) < 0.4 ||
    (waypoint.x === ghost.x && waypoint.z === ghost.z);
  if (arrived) {
    ghost.moodTimer = (ghost.moodTimer ?? C.BLIND_LINGER_SECONDS) - dt;
    if (ghost.moodTimer <= 0) {
      ghost.heardX = undefined;
      ghost.heardZ = undefined;
      ghost.moodTimer = undefined;
    }
  }
  return { target, speed: alertSpeed };
}

/** Mime : déguisé et immobile, attaque de près, puis file se déguiser ailleurs. */
function planMimic(ghost: GhostState, state: SimState, dt: number): Move | null {
  const { player, maze } = state;
  const attackSpeed = getSimTuning(state).ghostSpeeds.mimic;
  const travelSpeed = scaleSpeedByRatio(
    C.MIMIC_TRAVEL_SPEED,
    attackSpeed,
    DEFAULT_TUNING.ghostSpeeds.mimic,
  );
  ghost.mood ??= 'disguised';
  if (ghost.mood === 'disguised') {
    const near = Math.hypot(ghost.x - player.x, ghost.z - player.z) <= C.MIMIC_TRIGGER_RANGE;
    if (!near || !hasLineOfSight(maze, ghost, player)) return null;
    ghost.mood = 'alert';
    ghost.moodTimer = C.MIMIC_ATTACK_SECONDS;
  }
  if (ghost.mood === 'alert') {
    ghost.moodTimer = (ghost.moodTimer ?? 0) - dt;
    if (ghost.moodTimer > 0) return { target: player, speed: attackSpeed };
    ghost.mood = 'hidden';
    ghost.patrolX = undefined;
  }
  const { patrolX, patrolZ } = ghost;
  const arrived =
    patrolX !== undefined &&
    patrolZ !== undefined &&
    Math.hypot(ghost.x - patrolX, ghost.z - patrolZ) < 0.25;
  if (arrived) {
    ghost.mood = 'disguised';
    ghost.patrolX = undefined;
    return null;
  }
  const target = wanderTarget(ghost, state, 6);
  return { target, speed: travelSpeed };
}

/** Voleur : inoffensif, il lance des pastilles ailleurs dans le labyrinthe et fuit le joueur. */
function planThief(
  ghost: GhostState,
  state: SimState,
  dt: number,
  events: SimEvent[],
): Move | null {
  const { pellets, player, maze } = state;
  if (ghost.mood === 'carry') {
    const pellet = pellets[ghost.pelletIndex ?? -1];
    ghost.moodTimer = (ghost.moodTimer ?? 0) - dt;
    if (pellet && !pellet.collected && ghost.moodTimer > 0) return null;
    if (pellet && !pellet.collected) {
      const step = (ghost.patrolStep ?? 0) + 1;
      ghost.patrolStep = step;
      const cell = pickCell(state, ghost, C.THIEF_THROW_MIN_CELLS, step + 211);
      if (cell) {
        Object.assign(pellet, gridToWorld(cell.col, cell.row, maze.cellSize));
        events.push({ type: 'pellet_thrown', pelletIndex: ghost.pelletIndex ?? -1 });
      }
    }
    ghost.mood = 'calm';
    ghost.pelletIndex = undefined;
    ghost.cooldown = C.THIEF_COOLDOWN_SECONDS;
  }

  const thiefSpeed = getSimTuning(state).ghostSpeeds.thief;
  ghost.cooldown = Math.max(0, (ghost.cooldown ?? C.THIEF_COOLDOWN_SECONDS / 2) - dt);
  if (Math.hypot(ghost.x - player.x, ghost.z - player.z) < C.THIEF_FLEE_RANGE) {
    return { target: fleeTarget(ghost, state), speed: thiefSpeed };
  }
  const left = pellets.filter((p) => !p.collected);
  if (ghost.cooldown > 0 || left.length < C.THIEF_MIN_PELLETS) {
    return { target: wanderTarget(ghost, state, 4), speed: thiefSpeed * 0.6 };
  }
  const dist = distancesFrom(state, ghost);
  let best: Vec2 | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const pellet of left) {
    const cell = worldToGrid(pellet.x, pellet.z, maze.cellSize);
    const d = dist[cellIndex(cell.col, cell.row, maze.cols)] ?? -1;
    if (d >= 0 && d < bestDist) {
      best = pellet;
      bestDist = d;
    }
  }
  if (!best) return { target: wanderTarget(ghost, state, 4), speed: thiefSpeed * 0.6 };
  if (Math.hypot(ghost.x - best.x, ghost.z - best.z) < 0.25) {
    ghost.mood = 'carry';
    ghost.moodTimer = C.THIEF_WINDUP_SECONDS;
    ghost.pelletIndex = pellets.findIndex((p) => p === best);
    return null;
  }
  return { target: best, speed: thiefSpeed };
}

/**
 * Cachette derrière un tournant : cellule hors de vue du joueur, voisine d'une cellule visible.
 * `peek` est le point où le fantôme commence tout juste à dépasser de l'angle.
 */
function findHideout(ghost: GhostState, state: SimState): Hideout | null {
  const { maze, player } = state;
  const fromPlayer = distancesFrom(state, player);
  const fromGhost = distancesFrom(state, ghost);
  let best: Hideout | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let row = 1; row < maze.rows - 1; row += 1) {
    for (let col = 1; col < maze.cols - 1; col += 1) {
      const index = cellIndex(col, row, maze.cols);
      const away = fromPlayer[index] ?? -1;
      const walk = fromGhost[index] ?? -1;
      if (away < C.TWIN_HIDE_MIN_CELLS || away > C.TWIN_HIDE_MAX_CELLS || walk < 0) continue;
      if (walk >= bestScore) continue;
      const hide = gridToWorld(col, row, maze.cellSize);
      if (hasLineOfSight(maze, player, hide)) continue;
      for (const dir of CARDINALS) {
        if (isWallAtCell(maze, col + dir.col, row + dir.row)) continue;
        for (let t = 0.1; t <= maze.cellSize; t += 0.1) {
          // Seul le bord du corps doit dépasser de l'angle.
          const edge = {
            x: hide.x + dir.col * (t + C.GHOST_RADIUS * 0.5),
            z: hide.z + dir.row * (t + C.GHOST_RADIUS * 0.5),
          };
          if (!hasLineOfSight(maze, player, edge)) continue;
          best = { hide, peek: { x: hide.x + dir.col * t, z: hide.z + dir.row * t } };
          bestScore = walk;
          break;
        }
        if (bestScore === walk) break;
      }
    }
  }
  return best;
}

/** Jumeau guetteur : reste loin, caché à un tournant, et se dévoile de biais par moments. */
function planWatcher(ghost: GhostState, state: SimState, dt: number): Move {
  const speed = scaleSpeedByRatio(
    C.TWIN_HIDE_SPEED,
    getSimTuning(state).ghostSpeeds.twin,
    DEFAULT_TUNING.ghostSpeeds.twin,
  );
  ghost.hideoutAge = (ghost.hideoutAge ?? Number.POSITIVE_INFINITY) + dt;
  // Recherche coûteuse : rafraîchie quelques fois par seconde, jamais pendant qu'il épie.
  if (ghost.hideoutAge >= C.TWIN_HIDEOUT_REFRESH_SECONDS && ghost.mood !== 'peek') {
    ghost.hideout = findHideout(ghost, state);
    ghost.hideoutAge = 0;
  }
  const spot = ghost.hideout;
  if (!spot) {
    if (ghost.mood === 'peek') ghost.mood = 'calm';
    return { target: fleeTarget(ghost, state), speed };
  }
  const distTo = (p: Vec2): number => Math.hypot(ghost.x - p.x, ghost.z - p.z);
  const inPlace = Math.min(distTo(spot.hide), distTo(spot.peek)) < 0.25;
  if (inPlace) ghost.moodTimer = (ghost.moodTimer ?? C.TWIN_HIDE_SECONDS) - dt;
  if (ghost.mood === 'peek') {
    // Surpris par le regard du joueur, il se cache plus vite.
    if (isPointInVisionCone(state.maze, state.player, state.player.yaw, ghost)) {
      ghost.moodTimer = (ghost.moodTimer ?? 0) - dt;
    }
    if ((ghost.moodTimer ?? 0) > 0) return { target: spot.peek, speed: speed * 0.4 };
    ghost.mood = 'calm';
    ghost.moodTimer = C.TWIN_HIDE_SECONDS;
  } else if (inPlace && (ghost.moodTimer ?? 0) <= 0) {
    ghost.mood = 'peek';
    ghost.moodTimer = C.TWIN_PEEK_SECONDS;
    return { target: spot.peek, speed: speed * 0.4 };
  }
  return { target: spot.hide, speed };
}

function planTwin(ghost: GhostState, state: SimState, dt: number): Move {
  const rushSpeed = getSimTuning(state).ghostSpeeds.twin;
  const hideSpeed = scaleSpeedByRatio(
    C.TWIN_HIDE_SPEED,
    rushSpeed,
    DEFAULT_TUNING.ghostSpeeds.twin,
  );
  let slow = 1;
  if (ghost.mood === 'inflated') {
    ghost.moodTimer = (ghost.moodTimer ?? 0) - dt;
    if (ghost.moodTimer > 0) slow = C.TWIN_INFLATED_SPEED_MULTIPLIER;
    else {
      ghost.mood = 'calm';
      ghost.moodTimer = undefined;
    }
  }
  if (ghost.rusher) return { target: chaseTarget(ghost, state), speed: rushSpeed * slow };
  // Gonflé, il ne s'attarde pas à épier : il s'éloigne du joueur.
  if (ghost.mood === 'inflated') {
    return { target: fleeTarget(ghost, state), speed: hideSpeed * slow };
  }
  return planWatcher(ghost, state, dt);
}

/**
 * Fait avancer les fantômes. Le doigt posé barre le passage à tous :
 * - Traqueur : plus court chemin.
 * - Timide : très rapide hors cône ; observé, il recule doucement.
 * - Rampant : rapide en ligne droite, lent dans les virages.
 * - Électrique : patrouille autour des pastilles et bonus, désactive le tactile au contact du doigt.
 * - Spectre : lent, traverse les murs, invisible sur la carte mobile.
 * - Gonflé : chaque éclatement le rend un peu plus rapide.
 * - Aveugle : guidé par le bruit. Mime : déguisé sur la carte. Voleur : déplace les pastilles.
 * - Jumeaux : l'un fonce, l'autre épie ; il faut les neutraliser coup sur coup.
 * Pendant la Super-Gomme, tous fuient le joueur ; un leurre proche les attire.
 */
export function stepGhosts(state: SimState, dt: number): SimEvent[] {
  const events: SimEvent[] = [];
  const safeDt = Math.max(0, dt);
  const { maze, player, extras } = state;
  const fleeing = extras.power > 0;
  const { incident } = state.gadgets;
  // Le mobile ne peut plus aider : les fantômes ralentissent pour rester équitables.
  const slow = incident === 'blackout' || incident === 'lock' ? C.INCIDENT_GHOST_SPEED_MULTIPLIER : 1;

  for (const ghost of state.ghosts) {
    ghost.frozen = false;

    if ((ghost.stunRemaining ?? 0) > 0) {
      ghost.stunRemaining = Math.max(0, (ghost.stunRemaining ?? 0) - safeDt);
      ghost.pinned = false;
      if (ghost.stunRemaining === 0) wakeUp(ghost);
      continue;
    }

    if (
      ghost.kind === 'shy' &&
      !fleeing &&
      isPointInVisionCone(maze, player, player.yaw, ghost)
    ) {
      ghost.frozen = true;
      ghost.pinned = false;
      const retreat = fleeTarget(ghost, state);
      const cell = worldToGrid(ghost.x, ghost.z, maze.cellSize);
      const own = gridToWorld(cell.col, cell.row, maze.cellSize);
      // Dos au mur : il ne peut plus reculer.
      if (retreat.x === own.x && retreat.z === own.z) continue;
      const shyRetreatSpeed = scaleSpeedByRatio(
        C.SHY_RETREAT_SPEED,
        getSimTuning(state).ghostSpeeds.shy,
        DEFAULT_TUNING.ghostSpeeds.shy,
      );
      moveGhost(ghost, state, retreat, shyRetreatSpeed * slow, safeDt);
      continue;
    }

    if (ghost.kind === 'specter') {
      moveSpecter(ghost, state, fleeing, safeDt * slow);
      continue;
    }

    let move: Move | null;
    if (fleeing && ghost.kind !== 'thief') {
      if (ghost.kind === 'mimic') {
        ghost.mood = 'alert';
        ghost.moodTimer = 0;
      }
      move = {
        target: fleeTarget(ghost, state),
        speed: baseSpeed(ghost, state) * getSimTuning(state).ghostSpeeds.power,
      };
    } else {
      move = planMove(ghost, state, safeDt, events);
    }
    if (!move) {
      ghost.pinned = false;
      continue;
    }
    moveGhost(ghost, state, move.target, move.speed * slow, safeDt);
  }
  return events;
}

function baseSpeed(ghost: GhostState, state: SimState): number {
  const speeds = getSimTuning(state).ghostSpeeds;
  switch (ghost.kind) {
    case 'stalker':
      return speeds.stalker;
    case 'shy':
      return speeds.shy;
    case 'crawler':
      return crawlerSpeed(ghost, chaseTarget(ghost, state), state);
    case 'electric':
      return speeds.electric;
    case 'specter':
      return speeds.specter;
    case 'balloon': {
      const defBalloon = DEFAULT_TUNING.ghostSpeeds.balloon;
      const step = scaleSpeedByRatio(C.BALLOON_SPEED_STEP, speeds.balloon, defBalloon);
      const maxSpeed = scaleSpeedByRatio(C.BALLOON_MAX_SPEED, speeds.balloon, defBalloon);
      return Math.min(maxSpeed, speeds.balloon + (ghost.pops ?? 0) * step);
    }
    case 'blind':
      return speeds.blind;
    case 'mimic':
      return speeds.mimic;
    case 'thief':
      return speeds.thief;
    case 'twin':
      return speeds.twin;
  }
}

function planMove(
  ghost: GhostState,
  state: SimState,
  dt: number,
  events: SimEvent[],
): Move | null {
  const { decoy } = state.extras;
  const lured =
    decoy !== null &&
    Math.hypot(ghost.x - decoy.x, ghost.z - decoy.z) <= C.DECOY_ATTRACT_RANGE;
  if (!lured) {
    switch (ghost.kind) {
      case 'blind':
        return planBlind(ghost, state, dt);
      case 'mimic':
        return planMimic(ghost, state, dt);
      case 'twin':
        return planTwin(ghost, state, dt);
      default:
        break;
    }
  }
  if (ghost.kind === 'thief') return planThief(ghost, state, dt, events);
  return { target: chaseTarget(ghost, state), speed: baseSpeed(ghost, state) };
}

function wakeUp(ghost: GhostState): void {
  ghost.moodTimer = undefined;
  ghost.patrolX = undefined;
  ghost.hideoutAge = undefined;
  // Démasqué, le Mime doit d'abord changer de cachette.
  ghost.mood = ghost.kind === 'mimic' ? 'hidden' : 'calm';
}

/** Éclate un fantôme : retour au point de départ, absent pendant `seconds`. */
function popGhost(ghost: GhostState, seconds: number): SimEvent {
  ghost.x = ghost.homeX ?? ghost.x;
  ghost.z = ghost.homeZ ?? ghost.z;
  ghost.mood = 'gone';
  ghost.moodTimer = undefined;
  ghost.stunRemaining = seconds;
  ghost.pinned = false;
  ghost.frozen = false;
  ghost.heardX = undefined;
  ghost.heardZ = undefined;
  return { type: 'ghost_popped', ghostId: ghost.id };
}

/**
 * Neutralise un jumeau. Le premier est étourdi et l'autre gonfle ;
 * toucher le jumeau gonflé à temps les fait éclater tous les deux et échange leurs rôles.
 */
export function hitTwin(state: SimState, ghost: GhostState): SimEvent[] {
  const partner = state.ghosts.find((g) => g.kind === 'twin' && g !== ghost);
  if (ghost.mood === 'gone') return [];
  if (partner && ghost.mood === 'inflated') {
    return [ghost, partner].map((twin) => {
      twin.rusher = !twin.rusher;
      return popGhost(twin, C.TWIN_RESPAWN_SECONDS);
    });
  }
  ghost.stunRemaining = C.TWIN_WINDOW_SECONDS;
  ghost.mood = 'calm';
  if (partner && (partner.stunRemaining ?? 0) <= 0) {
    partner.mood = 'inflated';
    partner.moodTimer = C.TWIN_WINDOW_SECONDS;
  }
  return [];
}

/**
 * Tue tout fantôme dont le centre est sous le doigt posé : il repart de son point de départ.
 * À appeler avant `stepGhosts`, qui repousse les fantômes au bord du doigt.
 */
export function crushGhostsUnderFinger(state: SimState): SimEvent[] {
  const { finger } = state;
  if (finger.phase !== 'active') return [];
  const events: SimEvent[] = [];
  let shocked = false;
  for (const ghost of state.ghosts) {
    if (ghost.mood === 'gone' || fingerDistance(ghost, state) > getFingerRadius(finger)) continue;
    if (ghost.kind === 'balloon') {
      ghost.pops = (ghost.pops ?? 0) + 1;
      events.push(popGhost(ghost, C.BALLOON_RESPAWN_SECONDS));
    } else if (ghost.kind === 'twin') {
      // Le survivant gonfle : l'écraser à son tour dans le délai élimine la paire pour longtemps.
      const pair = (ghost.stunRemaining ?? 0) > 0 ? [] : hitTwin(state, ghost);
      events.push(...(pair.length > 0 ? pair : [popGhost(ghost, C.TWIN_WINDOW_SECONDS)]));
    } else {
      events.push(popGhost(ghost, C.CRUSH_RESPAWN_SECONDS));
      if (ghost.kind === 'electric') shocked = true;
    }
  }
  if (shocked) events.push(shockFinger(state));
  return events;
}

/** Décharge de l'Électrique : relève le doigt et coupe le tactile quelques secondes. */
function shockFinger(state: SimState): SimEvent {
  state.finger.phase = 'idle';
  state.finger.telegraphElapsed = 0;
  state.extras.touchDisabled = C.ELECTRIC_SHOCK_SECONDS;
  return { type: 'finger_shock' };
}

/** L'Électrique qui bute contre le doigt posé le foudroie. */
export function applyElectricShock(state: SimState): SimEvent | null {
  const { finger } = state;
  if (finger.phase !== 'active') return null;
  const touched = state.ghosts.some(
    (ghost) => ghost.kind === 'electric' && ghost.pinned && (ghost.stunRemaining ?? 0) <= 0,
  );
  return touched ? shockFinger(state) : null;
}
