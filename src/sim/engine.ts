import {
  DEFAULT_STANDING_HEIGHT,
  EXIT_TRIGGER_RADIUS,
  FIXED_DT,
  GHOST_RADIUS,
  INVINCIBILITY_SECONDS,
  KNOCKBACK_DURATION,
  KNOCKBACK_SPEED,
  MAX_FRAME_DT,
  MAX_LIVES,
  NETWORK_SYNC_INTERVAL,
  PELLET_PICKUP_RADIUS,
  PLAYER_RADIUS,
} from './constants.ts';
import { applyFingerCommand, createInitialFingerState, rechargeEnergyFromPellet, stepFingerAndEnergy } from './finger.ts';
import { stepGhosts } from './ghosts.ts';
import { generateMaze, gridToWorld, isWallAtCell, worldToGrid } from './maze.ts';
import { stepPlayerKnockback, stepPlayerMovement } from './player.ts';
import { acceptRemotePose } from './poseValidation.ts';
import type {
  FingerCommand,
  PlayerMoveInput,
  RemotePlayerPose,
  SimEvent,
  SimState,
} from './types.ts';

/** Crée un état de simulation initial déterministe en attente du joueur VR. */
export function createSimState(seed: number, roundId = 1): SimState {
  const maze = generateMaze(seed);
  const spawn = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);
  const stalkerPos = gridToWorld(maze.ghostSpawns.stalker.col, maze.ghostSpawns.stalker.row, maze.cellSize);
  const shyPos = gridToWorld(maze.ghostSpawns.shy.col, maze.ghostSpawns.shy.row, maze.cellSize);

  return {
    seed: maze.seed,
    roundId: Math.max(1, Math.floor(roundId)),
    tick: 0,
    elapsedTime: 0,
    status: 'waiting',
    maze,
    player: {
      x: spawn.x,
      z: spawn.z,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
      lives: MAX_LIVES,
      invincibleRemaining: 0,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    },
    finger: createInitialFingerState(),
    ghosts: [
      { id: 'stalker', kind: 'stalker', x: stalkerPos.x, z: stalkerPos.z, pinned: false, frozen: false },
      { id: 'shy', kind: 'shy', x: shyPos.x, z: shyPos.z, pinned: false, frozen: false },
    ],
    pellets: maze.pelletCells.map((cell) => {
      const pos = gridToWorld(cell.col, cell.row, maze.cellSize);
      return { x: pos.x, z: pos.z, collected: false };
    }),
    exitUnlocked: false,
  };
}

/** Passe l'état de `waiting` à `ready` quand le client VR est connecté. */
export function markVrConnected(state: SimState): boolean {
  if (state.status !== 'waiting') return false;
  state.status = 'ready';
  return true;
}

/** Démarre ou reprend la partie quand le client VR a confirmé son entrée (`vr_ready`). */
export function markVrReady(state: SimState): boolean {
  if (state.status !== 'waiting' && state.status !== 'ready') return false;
  state.status = 'playing';
  return true;
}

/**
 * Met la simulation en pause (`waiting`) lors d'une déconnexion ou inactivité du client VR.
 * Aucune progression (pastilles, vies, positions, énergie, surchauffe, tick) n'est réinitialisée.
 */
export function pauseSimForVrDisconnect(state: SimState): boolean {
  if (state.status !== 'playing' && state.status !== 'ready') return false;
  state.status = 'waiting';
  if (state.finger.phase === 'telegraph' || state.finger.phase === 'active') {
    state.finger.phase = 'idle';
    state.finger.telegraphElapsed = 0;
  }
  return true;
}

/** Applique une commande du doigt géant dans l'état hôte (rejette les murs sur down/move). */
export function handleFingerCommand(state: SimState, cmd: FingerCommand): SimEvent | null {
  if (state.status !== 'playing') return null;
  if (cmd.type === 'down' || cmd.type === 'move') {
    if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.z)) return null;
    const cell = worldToGrid(cmd.x, cmd.z, state.maze.cellSize);
    if (isWallAtCell(state.maze, cell.col, cell.row)) return null;
  }
  const changed = applyFingerCommand(state.finger, cmd);
  if (!changed) return null;
  return {
    type: 'finger_changed',
    phase: state.finger.phase,
    x: state.finger.x,
    z: state.finger.z,
  };
}

/** Valide et applique la pose joueur transmise par le client VR. */
export function applyRemotePlayerPose(
  state: SimState,
  pose: RemotePlayerPose,
  dtSeconds = NETWORK_SYNC_INTERVAL,
): boolean {
  if (state.status !== 'playing') return false;
  const result = acceptRemotePose(state.player, pose, dtSeconds, state.maze);
  if (!result.accepted) return false;
  state.player.x = result.x;
  state.player.z = result.z;
  state.player.y = result.y;
  state.player.yaw = result.yaw;
  state.player.standingHeight = result.standingHeight;
  state.player.crouching = result.crouching;
  return true;
}

/**
 * Exécute un pas de simulation déterministe sur `state` (muté sur place pour performance).
 * - Si `localInput` est fourni, fait aussi avancer le joueur localement (utile en tests).
 * - Si un recul est actif sans `localInput`, applique quand même le recul contre les murs.
 */
export function stepSimulation(
  state: SimState,
  dt: number,
  localInput?: PlayerMoveInput,
): SimEvent[] {
  const events: SimEvent[] = [];
  if (state.status !== 'playing') return events;

  const safeDt = Math.max(0, dt);
  state.tick += 1;
  state.elapsedTime += safeDt;

  if (localInput) {
    state.player = stepPlayerMovement(state.player, localInput, state.maze, state.finger, safeDt);
  } else {
    stepPlayerKnockback(state.player, state.maze, safeDt);
  }

  const fingerChanged = stepFingerAndEnergy(state.finger, safeDt);
  if (fingerChanged) {
    events.push({
      type: 'finger_changed',
      phase: state.finger.phase,
      x: state.finger.x,
      z: state.finger.z,
    });
  }

  stepGhosts(state, safeDt);

  // Ramassage des pastilles.
  let collectedCount = 0;
  for (let i = 0; i < state.pellets.length; i += 1) {
    const pellet = state.pellets[i] as { x: number; z: number; collected: boolean };
    if (pellet.collected) {
      collectedCount += 1;
      continue;
    }
    const dist = Math.hypot(state.player.x - pellet.x, state.player.z - pellet.z);
    if (dist <= PELLET_PICKUP_RADIUS) {
      pellet.collected = true;
      collectedCount += 1;
      rechargeEnergyFromPellet(state.finger);
      events.push({
        type: 'pellet_collected',
        pelletIndex: i,
        collectedCount,
        totalCount: state.pellets.length,
        energy: state.finger.energy,
      });
    }
  }

  if (!state.exitUnlocked && state.pellets.length > 0 && collectedCount === state.pellets.length) {
    state.exitUnlocked = true;
    events.push({ type: 'exit_unlocked' });
  }

  // Victoire : le joueur atteint la sortie une fois déverrouillée.
  if (state.exitUnlocked) {
    const exitWorld = gridToWorld(state.maze.exitCell.col, state.maze.exitCell.row, state.maze.cellSize);
    const distExit = Math.hypot(state.player.x - exitWorld.x, state.player.z - exitWorld.z);
    if (distExit <= EXIT_TRIGGER_RADIUS) {
      state.status = 'victory';
      events.push({ type: 'game_over', status: 'victory' });
      return events;
    }
  }

  // Collision fantômes ↔ joueur : -1 vie, invincibilité 2 s, recul.
  if (state.player.invincibleRemaining <= 0) {
    for (const ghost of state.ghosts) {
      const dx = state.player.x - ghost.x;
      const dz = state.player.z - ghost.z;
      const dist = Math.hypot(dx, dz);
      if (dist < PLAYER_RADIUS + GHOST_RADIUS) {
        state.player.lives = Math.max(0, state.player.lives - 1);
        state.player.invincibleRemaining = INVINCIBILITY_SECONDS;

        const dirX = dist > 1e-5 ? dx / dist : Math.sin(state.player.yaw);
        const dirZ = dist > 1e-5 ? dz / dist : Math.cos(state.player.yaw);
        state.player.knockbackVx = dirX * KNOCKBACK_SPEED;
        state.player.knockbackVz = dirZ * KNOCKBACK_SPEED;
        state.player.knockbackRemaining = KNOCKBACK_DURATION;

        events.push({
          type: 'player_damaged',
          lives: state.player.lives,
          knockbackVx: state.player.knockbackVx,
          knockbackVz: state.player.knockbackVz,
          duration: KNOCKBACK_DURATION,
          invincibleSeconds: INVINCIBILITY_SECONDS,
        });

        if (state.player.lives <= 0) {
          state.status = 'defeat';
          events.push({ type: 'game_over', status: 'defeat' });
        }
        break;
      }
    }
  }

  return events;
}

/** Accumulateur à pas fixe (60 Hz par défaut) pour la boucle hôte. */
export class FixedStepRunner {
  private accumulator = 0;
  private readonly fixedDt: number;
  private readonly maxFrameDt: number;

  constructor(fixedDt = FIXED_DT, maxFrameDt = MAX_FRAME_DT) {
    this.fixedDt = fixedDt;
    this.maxFrameDt = maxFrameDt;
  }

  reset(): void {
    this.accumulator = 0;
  }

  advance(rawDt: number, onStep: (dt: number) => void): number {
    const clamped = Math.max(0, Math.min(rawDt, this.maxFrameDt));
    this.accumulator += clamped;
    let steps = 0;
    while (this.accumulator >= this.fixedDt) {
      onStep(this.fixedDt);
      this.accumulator -= this.fixedDt;
      steps += 1;
    }
    return steps;
  }
}
