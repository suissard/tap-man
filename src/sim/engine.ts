import {
  AMMO_PER_PELLET,
  DEFAULT_STANDING_HEIGHT,
  ENERGY_DRAIN_PER_SEC,
  EXIT_TRIGGER_RADIUS,
  FIXED_DT,
  GHOST_RADIUS,
  INVINCIBILITY_SECONDS,
  KNOCKBACK_DURATION,
  KNOCKBACK_SPEED,
  MAX_FRAME_DT,
  NETWORK_SYNC_INTERVAL,
  PELLET_PICKUP_RADIUS,
  PLAYER_RADIUS,
  POWER_EAT_ENERGY,
  TRACE_START_METERS,
} from './constants.ts';
import { getSeedLevel, rateLevel } from './difficulty.ts';
import { createExtrasState, lightPath, stepExtras } from './extras.ts';
import {
  addFingerEnergy,
  applyFingerCommand,
  createInitialFingerState,
  detectFingerTransitionEvent,
  getFingerRadius,
  rechargeEnergyFromPellet,
  stepFingerAndEnergy,
} from './finger.ts';
import { applyGadgetCells } from './gadgetLayout.ts';
import { createGadgetsState, isTouchBlocked, stepGadgets } from './gadgets.ts';
import { applyElectricShock, crushGhostsUnderFinger, stepGhosts } from './ghosts.ts';
import { buildLevelMaze, placeGhosts, type GhostPlacement } from './level.ts';
import { getLevelKey, resolveLevel, type LevelFile } from './levelFormat.ts';
import { planLevel, type LevelPlan } from './levelPlan.ts';
import {
  generateMaze,
  gridToWorld,
  isWallAtCell,
  worldToGrid,
} from './maze.ts';
import { isFingerBlockedByPlayer, stepPlayerKnockback, stepPlayerMovement } from './player.ts';
import { acceptRemotePose } from './poseValidation.ts';
import {
  DEFAULT_TUNING,
  cloneTuning,
  getSimTuning,
  sanitizeTuning,
  type Tuning,
} from './tuning.ts';
import { TUTORIAL_SEED, getTutorialPlan, getTutorialTuning, startTutorial, stepTutorial } from './tutorial.ts';
import type {
  FingerCommand,
  GhostState,
  MazeData,
  PlayerMoveInput,
  RemotePlayerPose,
  SimEvent,
  SimState,
  Vec2,
} from './types.ts';
import { hasLineOfSight } from './vision.ts';

function createGhosts(maze: MazeData, placements: readonly GhostPlacement[]): GhostState[] {
  let twins = 0;
  return placements.map(({ kind, cell }, i) => {
    // Un niveau personnalisé peut compter plusieurs fantômes d'une même espèce.
    const rank = placements.slice(0, i).filter((other) => other.kind === kind).length + 1;
    const { x, z } = gridToWorld(cell.col, cell.row, maze.cellSize);
    const ghost: GhostState = {
      id: rank === 1 ? kind : `${kind}-${rank}`,
      kind,
      x,
      z,
      pinned: false,
      frozen: false,
      homeX: x,
      homeZ: z,
    };
    if (kind === 'mimic') ghost.mood = 'disguised';
    if (kind === 'twin') {
      twins += 1;
      ghost.id = `twin-${twins}`;
      ghost.rusher = twins === 1;
    }
    return ghost;
  });
}

/**
 * Crée un état de simulation initial déterministe en attente du joueur VR.
 * La graine décide de tout le niveau ; `plan` ne sert qu'à imposer une composition dans les tests.
 */
export function createSimState(
  seed: number,
  roundId = 1,
  tuning?: Tuning,
  plan: LevelPlan = planLevel(seed),
): SimState {
  const maze = generateMaze(seed, plan);
  return createStateOn(maze, placeGhosts(maze, plan.ghosts), getSeedLevel(maze.seed), roundId, tuning);
}

/** Partie sur un niveau personnalisé, calque ou complet. */
export function createLevelSimState(custom: LevelFile, roundId = 1, tuning?: Tuning): SimState {
  const content = resolveLevel(custom);
  const maze = buildLevelMaze(content, getLevelKey(custom));
  const state = createStateOn(maze, content.ghosts, rateLevel(custom).level, roundId, tuning);
  state.custom = custom;
  state.incidents = content.incidents;
  return state;
}

function createStateOn(
  maze: MazeData,
  ghosts: readonly GhostPlacement[],
  level: number,
  roundId: number,
  tuning: Tuning | undefined,
): SimState {
  const resolvedTuning = tuning ? sanitizeTuning(tuning) : cloneTuning(DEFAULT_TUNING);
  const spawn = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);
  const gadgets = createGadgetsState(maze);
  applyGadgetCells(maze, gadgets);

  return {
    seed: maze.seed,
    roundId: Math.max(1, Math.floor(roundId)),
    level,
    poseEpoch: 0,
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
      lives: resolvedTuning.lives,
      invincibleRemaining: 0,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    },
    finger: createInitialFingerState(resolvedTuning.fingerRadius),
    ghosts: createGhosts(maze, ghosts),
    pellets: maze.pelletCells.map((cell) => {
      const pos = gridToWorld(cell.col, cell.row, maze.cellSize);
      return { x: pos.x, z: pos.z, collected: false };
    }),
    exitUnlocked: false,
    extras: createExtrasState(),
    gadgets,
    tuning: resolvedTuning,
  };
}

/** Partie d'entraînement : une étape par interaction entre les deux joueurs. */
export function createTutorialSimState(roundId = 1): SimState {
  const state = createSimState(TUTORIAL_SEED, roundId, getTutorialTuning(), getTutorialPlan());
  startTutorial(state);
  return state;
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

/** Distance (m) du joueur au segment parcouru par le doigt. */
function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSq = dx * dx + dz * dz;
  const t = lengthSq > 0 ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / lengthSq : 0;
  const k = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - dx * k, p.z - a.z - dz * k);
}

/**
 * Applique une commande tactile dans l'état hôte (rejette les murs sur down/move).
 * - Chaque case touchée s'éclaire, même en surchauffe : la lumière ne coûte rien.
 * - Glisser avant l'impact transforme l'appui en tracé : le doigt géant ne tombe pas.
 * - Relâché ou transformé en tracé avant l'impact, l'appui rembourse son énergie.
 * - Glisser un doigt posé par-dessus un mur ou le joueur relance le préavis ; il ne peut pas
 *   être poussé dans le joueur.
 */
export function handleFingerCommand(state: SimState, cmd: FingerCommand): SimEvent | null {
  if (state.status !== 'playing') return null;
  const { finger, extras } = state;
  const prevPhase = finger.phase;
  const prevX = finger.x;
  const prevZ = finger.z;
  const transition = (): SimEvent =>
    detectFingerTransitionEvent(prevPhase, finger.phase, prevX, prevZ) ?? {
      type: 'finger_changed',
      phase: finger.phase,
      x: finger.x,
      z: finger.z,
    };
  const refund = (): void => {
    if (finger.phase !== 'telegraph' || !extras.press || extras.press.struck) return;
    if (extras.titan > 0 || state.gadgets.incident === 'dark') return;
    addFingerEnergy(finger, finger.telegraphElapsed * ENERGY_DRAIN_PER_SEC);
  };

  if (cmd.type === 'up' || cmd.type === 'cancel') {
    refund();
    extras.press = null;
    return applyFingerCommand(finger, cmd) ? transition() : null;
  }

  if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.z)) return null;
  const cell = worldToGrid(cmd.x, cmd.z, state.maze.cellSize);
  if (isWallAtCell(state.maze, cell.col, cell.row)) return null;
  if (extras.touchDisabled > 0 || isTouchBlocked(state)) return null;

  if (cmd.type === 'down') {
    extras.press = { x: cmd.x, z: cmd.z, startX: cmd.x, startZ: cmd.z, struck: false };
    lightPath(state, cmd, cmd);
    return applyFingerCommand(finger, cmd) ? transition() : null;
  }

  const { press } = extras;
  if (press) {
    if (finger.phase === 'active') press.struck = true;
    lightPath(state, press, cmd);
    press.x = cmd.x;
    press.z = cmd.z;
    const slid = Math.hypot(cmd.x - press.startX, cmd.z - press.startZ) > TRACE_START_METERS;
    if (finger.phase === 'telegraph' && !press.struck && slid) {
      refund();
      applyFingerCommand(finger, { ...cmd, type: 'cancel' });
      return transition();
    }
  }

  if (finger.phase === 'active') {
    const radius = getFingerRadius(finger);
    if (isFingerBlockedByPlayer(state.player, cmd, radius)) return null;
    const jumps =
      !hasLineOfSight(state.maze, finger, cmd) ||
      distanceToSegment(state.player, finger, cmd) < radius + PLAYER_RADIUS;
    if (jumps) {
      applyFingerCommand(finger, cmd);
      finger.phase = 'telegraph';
      finger.telegraphElapsed = 0;
      return transition();
    }
  }
  applyFingerCommand(finger, cmd);
  return null;
}

/** Valide et applique la pose joueur transmise par le client VR. */
export function applyRemotePlayerPose(
  state: SimState,
  pose: RemotePlayerPose,
  dtSeconds = NETWORK_SYNC_INTERVAL,
): boolean {
  if (state.status !== 'playing') return false;
  const result = acceptRemotePose(
    state.player,
    pose,
    dtSeconds,
    state.maze,
    undefined,
    getSimTuning(state).playerWalkSpeed,
  );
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
    state.player = stepPlayerMovement(
      state.player,
      localInput,
      state.maze,
      state.finger,
      safeDt,
      getSimTuning(state).playerWalkSpeed,
    );
  } else {
    stepPlayerKnockback(state.player, state.maze, safeDt);
  }

  const phaseBeforeGadgets = state.finger.phase;
  events.push(...stepExtras(state, safeDt), ...stepGadgets(state, safeDt), ...stepTutorial(state, safeDt));
  const gadgetFingerTransition = detectFingerTransitionEvent(
    phaseBeforeGadgets,
    state.finger.phase,
    state.finger.x,
    state.finger.z,
  );
  if (gadgetFingerTransition) events.push(gadgetFingerTransition);

  const phaseBeforeFinger = state.finger.phase;
  const fingerChanged = stepFingerAndEnergy(
    state.finger,
    safeDt,
    // Panne de lampe : le doigt éclaire le labyrinthe, gratuitement.
    state.extras.titan > 0 || state.gadgets.incident === 'dark',
    getSimTuning(state).fingerTelegraphSeconds,
    isFingerBlockedByPlayer(state.player, state.finger, getFingerRadius(state.finger)),
  );
  if (fingerChanged) {
    const transition = detectFingerTransitionEvent(
      phaseBeforeFinger,
      state.finger.phase,
      state.finger.x,
      state.finger.z,
    );
    if (transition) events.push(transition);
    events.push({
      type: 'finger_changed',
      phase: state.finger.phase,
      x: state.finger.x,
      z: state.finger.z,
    });
  }

  const phaseBeforeShock = state.finger.phase;
  events.push(...crushGhostsUnderFinger(state), ...stepGhosts(state, safeDt));
  const shock = applyElectricShock(state);
  if (shock) events.push(shock);
  const shockTransition = detectFingerTransitionEvent(
    phaseBeforeShock,
    state.finger.phase,
    state.finger.x,
    state.finger.z,
  );
  if (shockTransition) events.push(shockTransition);

  // Ramassage des pastilles.
  let collectedCount = state.pellets.filter((p) => p.collected).length;
  for (let i = 0; i < state.pellets.length; i += 1) {
    const pellet = state.pellets[i] as { x: number; z: number; collected: boolean };
    if (pellet.collected) continue;
    const dist = Math.hypot(state.player.x - pellet.x, state.player.z - pellet.z);
    if (dist <= PELLET_PICKUP_RADIUS) {
      pellet.collected = true;
      collectedCount += 1;
      rechargeEnergyFromPellet(state.finger);
      state.extras.ammo += AMMO_PER_PELLET;
      events.push({
        type: 'pellet_collected',
        pelletIndex: i,
        collectedCount,
        totalCount: state.pellets.length,
        energy: state.finger.energy,
      });
    }
  }

  // Dans le tutoriel, la sortie est la dernière étape.
  if (!state.tutorial && !state.exitUnlocked && state.pellets.length > 0 && collectedCount === state.pellets.length) {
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

  // Super-Gomme : un fantôme touché retourne à son point de départ et recharge le mobile.
  if (state.extras.power > 0) {
    for (const ghost of state.ghosts) {
      if (ghost.mood === 'gone') continue;
      const dist = Math.hypot(state.player.x - ghost.x, state.player.z - ghost.z);
      if (dist >= PLAYER_RADIUS + GHOST_RADIUS) continue;
      ghost.x = ghost.homeX ?? ghost.x;
      ghost.z = ghost.homeZ ?? ghost.z;
      addFingerEnergy(state.finger, POWER_EAT_ENERGY);
      events.push({ type: 'ghost_eaten', ghostId: ghost.id });
    }
    return events;
  }

  // Collision fantômes ↔ joueur : -1 vie, invincibilité 2 s, recul (sauf fantôme étourdi).
  if (state.player.invincibleRemaining <= 0) {
    for (const ghost of state.ghosts) {
      if ((ghost.stunRemaining ?? 0) > 0 || ghost.kind === 'thief') continue;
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
