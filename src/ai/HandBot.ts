import { NOISE_TAP_RANGE, PLAYER_RADIUS } from '../sim/constants.ts';
import { deriveVaultCode } from '../sim/doorCode.ts';
import { handleFingerCommand } from '../sim/engine.ts';
import { getFingerRadius } from '../sim/finger.ts';
import { isTouchBlocked, pressLockKey, submitVaultCode } from '../sim/gadgets.ts';
import { cellIndex, gridToWorld, isWallAtWorld, worldToGrid } from '../sim/maze.ts';
import { createRng } from '../sim/rng.ts';
import { getSimTuning } from '../sim/tuning.ts';
import type { GhostState, Rng, SimEvent, SimState, Vec2 } from '../sim/types.ts';
import { hasLineOfSight } from '../sim/vision.ts';
import { cellAt, cellCenter, distanceMapFrom, exploreSafely, pathTo } from './navigation.ts';
import { isShownOnMap } from './RunnerBot.ts';
import type { AiSkill } from './skill.ts';

const LOCK_KEY_INTERVAL = 0.6;
/** Distance (m) à laquelle le coureur lit la plaque de la porte à code. */
const READ_RANGE = 3;
/** Distance (cellules) en dessous de laquelle un fantôme est à écraser. */
const URGENT_CELLS = 5;
const WATCH_CELLS = 12;
/** L'Électrique coupe le tactile : on ne l'écrase qu'en dernier recours. */
const ELECTRIC_CELLS = 2;
const MIN_ENERGY = 12;
const SPARE_ENERGY = 60;
const HOLD_AFTER_IMPACT = 0.1;
const GIVE_UP_SECONDS = 0.5;
const GUIDE_INTERVAL = 6;
const GUIDE_CELLS = 7;
const TRACE_SPEED = 16;

type Gesture =
  | { kind: 'crush'; age: number; landed: number }
  | { kind: 'slab'; age: number; released: number }
  | { kind: 'trace'; points: Vec2[] };

export interface HandBotOptions {
  /** Trace des chemins de lumière vers les pastilles : utile quand le coureur est humain. */
  guide?: boolean;
}

/**
 * IA de la main : lit la carte et agit uniquement par les commandes tactiles d'un joueur
 * (`handleFingerCommand`, `pressLockKey`, `submitVaultCode`).
 */
export class HandBot {
  private readonly skill: AiSkill;
  private readonly rng: Rng;
  private readonly guides: boolean;
  private gesture: Gesture | null = null;
  private readyIn: number;
  private lockElapsed = 0;
  private nextLockKeyAt = 0;
  private codeHeard = 0;
  private guideIn = GUIDE_INTERVAL / 2;
  private readonly lastSeen = new Map<string, Vec2 & { at: number }>();

  constructor(skill: AiSkill, seed: number, options: HandBotOptions = {}) {
    this.skill = skill;
    this.rng = createRng(seed ^ 0x3c6ef372);
    this.guides = options.guide ?? false;
    this.readyIn = skill.handThinkSeconds;
  }

  /** À appeler avant chaque pas de simulation. */
  step(state: SimState, dt: number): SimEvent[] {
    if (state.status !== 'playing') return [];
    this.guideIn -= dt;
    const events = [...this.unlockScreen(state, dt), ...this.typeVaultCode(state, dt)];
    if (isTouchBlocked(state) || state.extras.touchDisabled > 0) {
      this.gesture = null;
      return events;
    }
    if (this.gesture) {
      events.push(...this.continueGesture(state, this.gesture, dt));
      return events;
    }
    this.readyIn -= dt;
    if (this.readyIn > 0) return events;
    this.readyIn = this.skill.handThinkSeconds * (0.6 + this.rng.next() * 0.8);
    events.push(...this.startGesture(state));
    return events;
  }

  /* ---------------------------------------------------------------- Codes */

  /** Écran verrouillé : le coureur dicte ce qu'il lit dans le ciel. */
  private unlockScreen(state: SimState, dt: number): SimEvent[] {
    const { lock } = state.gadgets;
    if (!lock) {
      this.lockElapsed = 0;
      this.nextLockKeyAt = this.skill.readSeconds;
      return [];
    }
    this.lockElapsed += dt;
    if (this.lockElapsed < this.nextLockKeyAt) return [];
    this.nextLockKeyAt = this.lockElapsed + LOCK_KEY_INTERVAL;
    const ended = pressLockKey(state, lock.keys.indexOf(lock.code[lock.progress] ?? -1));
    return ended ? [ended] : [];
  }

  /** Porte à code : il faut que le coureur soit resté devant la plaque pour la lire. */
  private typeVaultCode(state: SimState, dt: number): SimEvent[] {
    const { maze, player, gadgets } = state;
    const vault = maze.gadgets?.vault;
    if (!vault || gadgets.vaultOpen || isTouchBlocked(state)) return [];
    const { front } = vault;
    const facing = { x: front.x + front.nx * 0.2, z: front.z + front.nz * 0.2 };
    const reads =
      Math.hypot(player.x - front.x, player.z - front.z) <= READ_RANGE &&
      hasLineOfSight(maze, player, facing);
    if (reads) this.codeHeard += dt;
    if (this.codeHeard < this.skill.readSeconds) return [];
    return submitVaultCode(state, deriveVaultCode(maze.seed).join('')).events;
  }

  /* ---------------------------------------------------------------- Doigt */

  private send(state: SimState, type: 'down' | 'move' | 'up', at: Vec2): SimEvent[] {
    const event = handleFingerCommand(state, { type, x: at.x, z: at.z });
    return event ? [event] : [];
  }

  private release(state: SimState): SimEvent[] {
    this.gesture = null;
    return this.send(state, 'up', state.finger);
  }

  private startGesture(state: SimState): SimEvent[] {
    const { finger, gadgets, maze } = state;
    if (finger.phase !== 'idle') return [];
    const gate = maze.gadgets?.gate;
    if (gate && !gadgets.gateOpen && gadgets.leverHeld) {
      this.gesture = { kind: 'slab', age: 0, released: 0 };
      return this.send(state, 'down', gridToWorld(gate.slab.col, gate.slab.row, maze.cellSize));
    }
    const target = this.pickCrushPoint(state);
    if (target) {
      this.gesture = { kind: 'crush', age: 0, landed: 0 };
      return this.send(state, 'down', target);
    }
    if (this.guides && this.guideIn <= 0) {
      this.guideIn = GUIDE_INTERVAL;
      const points = this.planGuide(state);
      const [first, ...rest] = points;
      if (first) {
        this.gesture = { kind: 'trace', points: rest };
        return this.send(state, 'down', first);
      }
    }
    return [];
  }

  private continueGesture(state: SimState, gesture: Gesture, dt: number): SimEvent[] {
    const { finger, gadgets } = state;
    if (gesture.kind === 'trace') {
      const press = state.extras.press;
      const next = gesture.points[0];
      if (!press || !next) return this.release(state);
      const dx = next.x - press.x;
      const dz = next.z - press.z;
      const distance = Math.hypot(dx, dz);
      const step = TRACE_SPEED * dt;
      if (distance <= step) {
        gesture.points.shift();
        return this.send(state, 'move', next);
      }
      return this.send(state, 'move', {
        x: press.x + (dx / distance) * step,
        z: press.z + (dz / distance) * step,
      });
    }

    gesture.age += dt;
    if (finger.phase !== 'telegraph' && finger.phase !== 'active') return this.release(state);
    if (gesture.kind === 'slab') {
      gesture.released = gadgets.leverHeld ? 0 : gesture.released + dt;
      const done = gadgets.gateOpen || gesture.released > 0.5;
      return done ? this.release(state) : [];
    }
    if (finger.phase === 'active') gesture.landed += dt;
    const giveUp = gesture.age > getSimTuning(state).fingerTelegraphSeconds + GIVE_UP_SECONDS;
    return gesture.landed >= HOLD_AFTER_IMPACT || giveUp ? this.release(state) : [];
  }

  /** Vitesse apparente d'un fantôme sur la carte, pour anticiper sa position à l'impact. */
  private velocityOf(ghost: GhostState, now: number): Vec2 {
    const before = this.lastSeen.get(ghost.id);
    this.lastSeen.set(ghost.id, { x: ghost.x, z: ghost.z, at: now });
    const elapsed = before ? now - before.at : 0;
    if (!before || elapsed <= 0 || elapsed > 2) return { x: 0, z: 0 };
    return { x: (ghost.x - before.x) / elapsed, z: (ghost.z - before.z) / elapsed };
  }

  /** Point à frapper pour écraser le fantôme le plus menaçant, ou `null`. */
  private pickCrushPoint(state: SimState): Vec2 | null {
    const { maze, player, finger, elapsedTime: now } = state;
    if (state.extras.power > 0) return null;
    const free = state.extras.titan > 0 || state.gadgets.incident === 'dark';
    const steps = distanceMapFrom(maze, player);
    const lead = getSimTuning(state).fingerTelegraphSeconds;
    const reach = getFingerRadius(finger) + PLAYER_RADIUS + 0.1;
    let best: Vec2 | null = null;
    let bestSteps = Number.POSITIVE_INFINITY;
    for (const ghost of state.ghosts) {
      const velocity = this.velocityOf(ghost, now);
      if (!isShownOnMap(ghost) || ghost.mood === 'gone') continue;
      if (ghost.kind === 'thief' || (ghost.stunRemaining ?? 0) > 1) continue;
      const away = steps[cellAt(maze, ghost)] ?? -1;
      if (away < 0 || away >= bestSteps) continue;
      if (ghost.kind === 'electric' && away > ELECTRIC_CELLS) continue;
      if (!free) {
        if (finger.energy < MIN_ENERGY || away > WATCH_CELLS) continue;
        if (away > URGENT_CELLS && finger.energy < SPARE_ENERGY) continue;
      }
      const ahead = { x: ghost.x + velocity.x * lead, z: ghost.z + velocity.z * lead };
      const at = isWallAtWorld(maze, ahead.x, ahead.z) ? ghost : ahead;
      if (Math.hypot(at.x - player.x, at.z - player.z) < reach) continue;
      best = { x: at.x, z: at.z };
      bestSteps = away;
    }
    if (!best) return null;
    const angle = this.rng.next() * Math.PI * 2;
    const error = this.rng.next() * this.skill.tapError;
    const tap = { x: best.x + Math.cos(angle) * error, z: best.z + Math.sin(angle) * error };
    // Un appui sur un mur est refusé par le jeu : on vise alors le milieu du couloir.
    return isWallAtWorld(maze, tap.x, tap.z) ? cellCenter(maze, cellAt(maze, best)) : tap;
  }

  /** Chemin de lumière du coureur vers la pastille (ou la sortie) la plus proche. */
  private planGuide(state: SimState): Vec2[] {
    const { maze, player, pellets, exitUnlocked } = state;
    const start = worldToGrid(player.x, player.z, maze.cellSize);
    const everywhere = new Float64Array(maze.cells.length).fill(Number.POSITIVE_INFINITY);
    const from = cellIndex(start.col, start.row, maze.cols);
    const explored = exploreSafely(maze, from, everywhere, 0, 0, new Set());
    const goals = exitUnlocked
      ? [cellIndex(maze.exitCell.col, maze.exitCell.row, maze.cols)]
      : pellets.filter((p) => !p.collected).map((p) => cellAt(maze, p));
    const reachable = goals.filter((cell) => (explored.steps[cell] ?? -1) > 0);
    reachable.sort((a, b) => (explored.steps[a] ?? 0) - (explored.steps[b] ?? 0));
    const goal = reachable[0];
    if (goal === undefined) return [];
    const points = pathTo(explored, goal).slice(0, GUIDE_CELLS).map((cell) => cellCenter(maze, cell));
    if (points.length < 2) return [];
    // Le tracé fait du bruit : il attirerait un Aveugle droit sur le coureur.
    const heard = state.ghosts.some(
      (g) =>
        g.kind === 'blind' &&
        points.some((p) => Math.hypot(g.x - p.x, g.z - p.z) <= NOISE_TAP_RANGE),
    );
    return heard ? [] : points;
  }
}
