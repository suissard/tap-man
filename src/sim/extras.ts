import {
  BONUS_FIRST_SPAWN_SECONDS,
  BONUS_LIFETIME_SECONDS,
  BONUS_MIN_PLAYER_CELLS,
  BONUS_PICKUP_RADIUS,
  BONUS_RESPAWN_SECONDS,
  DECOY_BLIND_RANGE,
  DECOY_BLIND_SECONDS,
  DECOY_SECONDS,
  DECOY_THROW_RANGE,
  LIGHT_SECONDS,
  MAX_LIGHTS,
  NOISE_TAP_HOLD_SECONDS,
  NOISE_TAP_RANGE,
  POWER_SECONDS,
  TELEPORT_MAX_CELLS,
  TITAN_RADIUS_MULTIPLIER,
  TITAN_SECONDS,
  XRAY_SECONDS,
} from './constants.ts';
import { gridToWorld, isInsideGrid, isWallAtCell, isWallAtWorld, worldToGrid } from './maze.ts';
import { isGadgetCell, sameCell } from './gadgetLayout.ts';
import { emitNoise } from './noise.ts';
import { createRng } from './rng.ts';
import { getSimTuning } from './tuning.ts';
import type {
  BonusKind,
  ExtrasState,
  GridCell,
  HeldItemKind,
  SimEvent,
  SimState,
  Vec2,
} from './types.ts';
import { getForwardVector } from './vision.ts';

export const BONUS_KINDS: readonly BonusKind[] = ['power', 'titan', 'xray', 'decoy', 'teleporter'];

export const BONUS_LABELS: Readonly<Record<BonusKind, string>> = {
  power: 'Super-Gomme',
  titan: 'Doigt Titanesque',
  xray: 'Vision Rayon-X',
  decoy: 'Grenade leurre',
  teleporter: 'Téléporteur',
};

export function createExtrasState(): ExtrasState {
  return {
    lights: [],
    press: null,
    decoy: null,
    bonus: null,
    bonusCooldown: BONUS_FIRST_SPAWN_SECONDS,
    bonusSpawnCount: 0,
    heldItem: null,
    power: 0,
    titan: 0,
    xray: 0,
    touchDisabled: 0,
    ammo: 0,
    laserShot: null,
  };
}

/** Éclaire la case sous le doigt (visible au-dessus des murs en VR) et y attire l'Aveugle. */
function lightCell(state: SimState, x: number, z: number): void {
  const { maze, extras } = state;
  const cell = worldToGrid(x, z, maze.cellSize);
  if (isWallAtCell(maze, cell.col, cell.row)) return;
  const center = gridToWorld(cell.col, cell.row, maze.cellSize);
  extras.lights = extras.lights.filter((l) => l.x !== center.x || l.z !== center.z);
  extras.lights.push({ ...center, remaining: LIGHT_SECONDS });
  if (extras.lights.length > MAX_LIGHTS) extras.lights.shift();
  emitNoise(state, center.x, center.z, NOISE_TAP_RANGE, NOISE_TAP_HOLD_SECONDS);
}

/** Éclaire toutes les cases entre deux points du tracé : un geste rapide ne laisse aucun trou. */
export function lightPath(state: SimState, from: Vec2, to: Vec2): void {
  const { cellSize } = state.maze;
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / (cellSize / 4)));
  let last = '';
  for (let i = 0; i <= steps; i += 1) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const z = from.z + ((to.z - from.z) * i) / steps;
    const cell = worldToGrid(x, z, cellSize);
    const key = `${cell.col},${cell.row}`;
    if (key !== last) lightCell(state, x, z);
    last = key;
  }
}

function spawnBonus(state: SimState): void {
  const { maze, extras, player } = state;
  const rng = createRng((state.seed ^ Math.imul(extras.bonusSpawnCount + 1, 0x9e3779b1)) >>> 0);
  const playerCell = worldToGrid(player.x, player.z, maze.cellSize);
  const candidates: GridCell[] = [];
  for (let row = 1; row < maze.rows - 1; row += 1) {
    for (let col = 1; col < maze.cols - 1; col += 1) {
      if (isWallAtCell(maze, col, row) || isGadgetCell(maze, { col, row })) continue;
      if (col === maze.exitCell.col && row === maze.exitCell.row) continue;
      const cells = Math.abs(col - playerCell.col) + Math.abs(row - playerCell.row);
      if (cells >= BONUS_MIN_PLAYER_CELLS) candidates.push({ col, row });
    }
  }
  const cell = candidates[rng.nextInt(candidates.length)];
  const kind = BONUS_KINDS[rng.nextInt(BONUS_KINDS.length)];
  extras.bonusSpawnCount += 1;
  if (!cell || !kind) {
    extras.bonusCooldown = BONUS_RESPAWN_SECONDS;
    return;
  }
  extras.bonus = {
    ...gridToWorld(cell.col, cell.row, maze.cellSize),
    kind,
    remaining: BONUS_LIFETIME_SECONDS,
  };
}

function collectBonus(state: SimState, kind: BonusKind): void {
  const { extras } = state;
  switch (kind) {
    case 'power':
      extras.power = POWER_SECONDS;
      break;
    case 'titan':
      extras.titan = TITAN_SECONDS;
      break;
    case 'xray':
      extras.xray = XRAY_SECONDS;
      break;
    case 'decoy':
    case 'teleporter':
      extras.heldItem = kind;
      break;
  }
}

/** Fait avancer minuteries, apparition et ramassage des bonus. */
export function stepExtras(state: SimState, dt: number): SimEvent[] {
  const { extras, player, finger } = state;
  const events: SimEvent[] = [];

  extras.power = Math.max(0, extras.power - dt);
  extras.titan = Math.max(0, extras.titan - dt);
  extras.xray = Math.max(0, extras.xray - dt);
  extras.touchDisabled = Math.max(0, extras.touchDisabled - dt);

  if (extras.laserShot) {
    extras.laserShot.remaining -= dt;
    if (extras.laserShot.remaining <= 0) extras.laserShot = null;
  }

  for (const light of extras.lights) light.remaining -= dt;
  if (extras.lights.some((l) => l.remaining <= 0)) {
    extras.lights = extras.lights.filter((l) => l.remaining > 0);
  }

  if (extras.decoy) {
    extras.decoy.remaining -= dt;
    if (extras.decoy.remaining <= 0) {
      // Fin du leurre : flash aveuglant pour les fantômes attirés autour.
      for (const ghost of state.ghosts) {
        const dist = Math.hypot(ghost.x - extras.decoy.x, ghost.z - extras.decoy.z);
        if (dist <= DECOY_BLIND_RANGE) {
          ghost.stunRemaining = Math.max(ghost.stunRemaining ?? 0, DECOY_BLIND_SECONDS);
        }
      }
      extras.decoy = null;
    }
  }

  if (extras.bonus) {
    const { kind, x, z } = extras.bonus;
    extras.bonus.remaining -= dt;
    if (Math.hypot(player.x - x, player.z - z) <= BONUS_PICKUP_RADIUS) {
      collectBonus(state, kind);
      extras.bonus = null;
      extras.bonusCooldown = BONUS_RESPAWN_SECONDS;
      events.push({ type: 'bonus_collected', kind });
    } else if (extras.bonus.remaining <= 0) {
      extras.bonus = null;
      extras.bonusCooldown = BONUS_RESPAWN_SECONDS;
    }
  } else {
    extras.bonusCooldown -= dt;
    if (extras.bonusCooldown <= 0) spawnBonus(state);
  }

  finger.radius = getSimTuning(state).fingerRadius * (extras.titan > 0 ? TITAN_RADIUS_MULTIPLIER : 1);
  return events;
}

/** Première cellule libre derrière le mur situé devant le joueur, ou `null`. */
export function findTeleportTarget(state: SimState, yaw: number): Vec2 | null {
  const { maze, player } = state;
  const forward = getForwardVector(yaw);
  const alongX = Math.abs(forward.x) >= Math.abs(forward.z);
  const dCol = alongX ? Math.sign(forward.x) : 0;
  const dRow = alongX ? 0 : Math.sign(forward.z);
  const from = worldToGrid(player.x, player.z, maze.cellSize);

  // Avance d'abord jusqu'au mur en face, puis cherche l'autre côté.
  let col = from.col + dCol;
  let row = from.row + dRow;
  if (!isWallAtCell(maze, col, row)) return null;
  for (let i = 0; i < TELEPORT_MAX_CELLS; i += 1) {
    col += dCol;
    row += dRow;
    if (!isInsideGrid(col, row, maze.cols, maze.rows)) return null;
    if (!isWallAtCell(maze, col, row)) return gridToWorld(col, row, maze.cellSize);
  }
  return null;
}

/** Utilise l'objet tenu. Retourne l'objet consommé, ou `null` si rien ne s'est passé. */
export function consumeHeldItem(state: SimState, yaw: number): HeldItemKind | null {
  const { extras, player, maze } = state;
  if (state.status !== 'playing' || !extras.heldItem || !Number.isFinite(yaw)) return null;

  if (extras.heldItem === 'teleporter') {
    const target = findTeleportTarget(state, yaw);
    if (!target) return null;
    player.x = target.x;
    player.z = target.z;
    player.knockbackRemaining = 0;
    state.poseEpoch += 1;
    extras.heldItem = null;
    const vault = maze.gadgets?.vault;
    if (vault && !state.gadgets.vaultOpen) {
      const destCell = worldToGrid(target.x, target.z, maze.cellSize);
      if (sameCell(vault.room, destCell)) {
        state.gadgets.vaultTeleportRescue = true;
      }
    }
    return 'teleporter';
  }

  const forward = getForwardVector(yaw);
  let x = player.x;
  let z = player.z;
  for (let d = 0.1; d <= DECOY_THROW_RANGE; d += 0.1) {
    const nx = player.x + forward.x * d;
    const nz = player.z + forward.z * d;
    if (isWallAtWorld(maze, nx, nz)) break;
    x = nx;
    z = nz;
  }
  extras.decoy = { x, z, remaining: DECOY_SECONDS };
  extras.heldItem = null;
  return 'decoy';
}
