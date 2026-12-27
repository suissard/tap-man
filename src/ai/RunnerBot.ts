import { computeCameraRay } from '../ingame/aim.ts';
import { GadgetInteraction, dispatchGrabUseAction } from '../ingame/gadgetInteraction.ts';
import {
  BALLOON_MAX_SPEED,
  BALLOON_SPEED_STEP,
  BLIND_WANDER_SPEED,
  INCIDENT_GHOST_SPEED_MULTIPLIER,
  MAX_ENERGY,
  NOISE_CRANK_RANGE,
  NOISE_STEP_RANGE,
  SIM_CROUCH_HEIGHT_RATIO,
} from '../sim/constants.ts';
import { deriveVaultCode, formatRomanDigits } from '../sim/doorCode.ts';
import { stepSimulation } from '../sim/engine.ts';
import { consumeHeldItem, findTeleportTarget } from '../sim/extras.ts';
import { sameCell } from '../sim/gadgetLayout.ts';
import { interactWithGadget } from '../sim/gadgets.ts';
import { fireLaser } from '../sim/laser.ts';
import { cellIndex, worldToGrid } from '../sim/maze.ts';
import { createRng } from '../sim/rng.ts';
import { getSimTuning } from '../sim/tuning.ts';
import { getLesson, isReadingLesson, type LessonId } from '../sim/tutorial.ts';
import type {
  GhostKind,
  GhostMood,
  GhostState,
  GridCell,
  InteractDevice,
  Rng,
  SimEvent,
  SimState,
  Vec2,
  WallMount,
} from '../sim/types.ts';
import { getForwardVector, getRightVector, hasLineOfSight, isPointInVisionCone, normalizeAngle } from '../sim/vision.ts';
import {
  cellAt,
  cellCenter,
  computeArrivalTimes,
  exploreSafely,
  findDeadEnds,
  fingerCells,
  pathTo,
  type Exploration,
  type Threat,
} from './navigation.ts';
import type { AiSkill } from './skill.ts';

/** Intentions du coureur pour un pas : les mêmes que produit un clavier ou un écran tactile. */
export interface RunnerCommand {
  moveForward: number;
  moveRight: number;
  yaw: number;
  pitch: number;
  headHeight: number;
  firePressed: boolean;
  actionPressed: boolean;
  actionHeld: boolean;
}

/** Dernière position connue d'un fantôme : vue, entendue ou annoncée par la main. */
interface Sighting extends Vec2 {
  kind: GhostKind;
  mood: GhostMood | undefined;
  rusher: boolean;
  pops: number;
  stunUntil: number;
  seenAt: number;
}

interface Goal {
  cell: number;
  /** Cellules ajoutées au trajet : négatif pour un objectif prioritaire. */
  offset: number;
  /** Temps à passer sur place (s). */
  dwell: number;
  /** Rien à craindre ensuite (sortie) : inutile de prévoir le retour. */
  final?: boolean;
  /** Mécanisme à regarder et à actionner une fois arrivé. */
  gadget?: { device: InteractDevice; mount: WallMount };
}

const HEARING_RANGE = 5;
/** Au-delà, un fantôme que la carte ne montre pas est oublié. */
const FORGET_SECONDS = 4;
const SHOOT_RANGE = 9;
const SHOOT_INTERVAL = 0.4;
const STARE_RANGE = 9;
const LOW_ENERGY = 30;
const CRANK_UNTIL_ENERGY = 80;
/** Durée d'attente devant un mécanisme avant de passer à autre chose, puis de réessayer. */
const ERRAND_PATIENCE = 15;
const ERRAND_RETRY = 20;
/** Cases éclairées d'affilée à partir desquelles un tracé est compris comme un chemin. */
const GUIDE_MIN_LIGHTS = 3;
const GUIDE_SECONDS = 12;
/** Sans progrès pendant ce temps, le coureur prend de plus en plus de risques. */
const PATIENCE_SECONDS = 10;
const BOLDNESS_PER_SECOND = 0.1;
/** Chaque munition (jusqu'à dix) rend plus hardi : on peut s'ouvrir la voie au fusil. */
const BOLDNESS_PER_AMMO = 0.02;
const MAX_BOLDNESS = 10;
/** Au-delà de cette audace, il s'engage dans une impasse sans garantie d'en ressortir. */
const DEAD_END_BOLDNESS = 1;

/** La carte de la main ne montre ni le Spectre, ni le Mime caché. */
export function isShownOnMap(ghost: Pick<GhostState, 'kind' | 'mood' | 'stunRemaining'>): boolean {
  if (ghost.kind === 'specter') return false;
  return ghost.kind !== 'mimic' || ghost.mood === 'alert' || (ghost.stunRemaining ?? 0) > 0;
}

/**
 * IA du coureur. Elle ne modifie jamais la partie : elle lit ce qu'un binôme humain sait (ce que
 * voit et entend le coureur, ce que la main voit sur sa carte) et rend des intentions.
 */
export class RunnerBot {
  private readonly skill: AiSkill;
  private readonly rng: Rng;
  private readonly sightings = new Map<string, Sighting>();
  private thinkIn = 0;
  private path: number[] = [];
  private goal: Goal | null = null;
  private yaw: number | null = null;
  private shot: { ghostId: string; error: number } | null = null;
  private shootIn = 0;
  private crouch = false;
  private escapeYaw: number | null = null;
  private throwDecoy = false;
  private readonly errands = new Map<InteractDevice, { waited: number; retryAt: number }>();
  private guide: { cell: number; until: number } | null = null;
  private guideDone = -1;
  private vaultRead = 0;
  private lockRead = 0;
  private progress = { mark: '', since: 0 };

  constructor(skill: AiSkill, seed: number) {
    this.skill = skill;
    this.rng = createRng(seed);
  }

  /** Ce que le coureur dit à voix haute, affiché quand la main est humaine. */
  getMessage(state: SimState): string | null {
    const { gadgets, maze } = state;
    if (gadgets.incident === 'lock' && gadgets.lock) {
      return this.lockRead >= this.skill.readSeconds
        ? `Je lis dans le ciel : ${gadgets.lock.code.join(' ')}`
        : 'Écran verrouillé ? Je regarde le ciel…';
    }
    if (gadgets.incident === 'blackout') return 'Panne ! Je cours au disjoncteur.';
    if (gadgets.leverHeld && !gadgets.gateOpen) return 'Je tiens le levier : appuie sur la dalle !';
    if (this.vaultRead >= this.skill.readSeconds && !gadgets.vaultOpen) {
      return `Sur la porte dorée : ${formatRomanDigits(deriveVaultCode(maze.seed))}`;
    }
    return this.guide ? 'Je suis ton chemin !' : null;
  }

  decide(state: SimState, dt: number): RunnerCommand {
    const { player } = state;
    this.yaw ??= player.yaw;
    this.shootIn = Math.max(0, this.shootIn - dt);
    this.lockRead = state.gadgets.incident === 'lock' ? this.lockRead + dt : 0;
    this.thinkIn -= dt;
    if (this.thinkIn <= 0) {
      this.thinkIn = this.skill.runnerThinkSeconds * (0.7 + this.rng.next() * 0.6);
      this.think(state);
    }

    const heading = this.followPath(state);
    const task = heading ? null : (this.goal?.gadget ?? null);
    this.waitAtErrand(state, task?.device ?? null, dt);

    const command: RunnerCommand = {
      moveForward: 0,
      moveRight: 0,
      yaw: this.yaw,
      pitch: 0,
      headHeight: player.standingHeight * (this.crouch ? SIM_CROUCH_HEIGHT_RATIO : 1),
      firePressed: false,
      actionPressed: false,
      actionHeld: task !== null && task.device !== 'keypad',
    };

    const target = this.shot
      ? state.ghosts.find((g) => g.id === this.shot?.ghostId && this.canShoot(state, g))
      : undefined;
    const stare = target ?? this.findShyToStare(state);
    const lookAt = stare ?? task?.mount ?? null;
    let wanted = this.yaw;
    if (this.escapeYaw !== null) wanted = this.escapeYaw;
    else if (lookAt) wanted = Math.atan2(player.x - lookAt.x, player.z - lookAt.z);
    else if (heading) wanted = Math.atan2(-heading.x, -heading.z);
    if (target && this.shot) wanted += this.shot.error;

    const turn = normalizeAngle(wanted - this.yaw);
    const maxTurn = this.skill.turnSpeed * dt;
    this.yaw = normalizeAngle(this.yaw + Math.max(-maxTurn, Math.min(maxTurn, turn)));
    command.yaw = this.yaw;
    const aligned = Math.abs(turn) <= maxTurn;

    if (heading) {
      const forward = getForwardVector(this.yaw);
      const right = getRightVector(this.yaw);
      command.moveForward = heading.x * forward.x + heading.z * forward.z;
      command.moveRight = heading.x * right.x + heading.z * right.z;
    }
    if (target && aligned && this.shootIn <= 0) {
      const distance = Math.hypot(target.x - player.x, target.z - player.z);
      command.pitch = target.kind === 'crawler' ? Math.atan2(0.5 - player.y, distance) : 0;
      command.firePressed = true;
      this.shootIn = Math.max(SHOOT_INTERVAL, this.skill.runnerThinkSeconds);
      this.shot = null;
    }
    if (aligned && (this.escapeYaw !== null || this.throwDecoy)) {
      command.actionPressed = true;
      this.escapeYaw = null;
      this.throwDecoy = false;
    }
    return command;
  }

  /** Direction (unitaire) vers la prochaine cellule du trajet, ou `null` une fois arrivé. */
  private followPath(state: SimState): Vec2 | null {
    const { player, maze } = state;
    while (this.path.length > 0) {
      const center = cellCenter(maze, this.path[0] as number);
      const dx = center.x - player.x;
      const dz = center.z - player.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 0.3) return { x: dx / distance, z: dz / distance };
      this.path.shift();
    }
    return null;
  }

  private waitAtErrand(state: SimState, device: InteractDevice | null, dt: number): void {
    if (device === 'keypad' && !state.gadgets.vaultOpen) this.vaultRead += dt;
    if (!device || device === 'breaker') return;
    const errand = this.errands.get(device) ?? { waited: 0, retryAt: 0 };
    errand.waited += dt;
    if (errand.waited >= ERRAND_PATIENCE) {
      errand.waited = 0;
      errand.retryAt = state.elapsedTime + ERRAND_RETRY;
      this.thinkIn = 0;
    }
    this.errands.set(device, errand);
  }

  /* ---------------------------------------------------------------- Perception */

  private observe(state: SimState): void {
    const { maze, player, elapsedTime: now } = state;
    for (const ghost of state.ghosts) {
      const known = this.sightings.get(ghost.id);
      const near = Math.hypot(ghost.x - player.x, ghost.z - player.z) < HEARING_RANGE;
      const sensed =
        isPointInVisionCone(maze, player, player.yaw, ghost) ||
        (near && ghost.mood !== 'disguised');
      const called = isShownOnMap(ghost) && this.rng.next() < this.skill.attention;
      if (!sensed && !called) {
        if (known && !isShownOnMap(ghost) && now - known.seenAt > FORGET_SECONDS) {
          this.sightings.delete(ghost.id);
        }
        continue;
      }
      this.sightings.set(ghost.id, {
        x: ghost.x,
        z: ghost.z,
        kind: ghost.kind,
        mood: ghost.mood,
        rusher: ghost.rusher ?? false,
        pops: ghost.pops ?? 0,
        stunUntil: now + (ghost.stunRemaining ?? 0),
        seenAt: now,
      });
    }
  }

  private listThreats(state: SimState): Threat[] {
    if (state.extras.power > 0) return [];
    const speeds = getSimTuning(state).ghostSpeeds;
    const { incident } = state.gadgets;
    const slow =
      incident === 'blackout' || incident === 'lock' ? INCIDENT_GHOST_SPEED_MULTIPLIER : 1;
    const threats: Threat[] = [];
    for (const seen of this.sightings.values()) {
      let speed: number;
      switch (seen.kind) {
        case 'thief':
          continue;
        case 'stalker':
          // Le tutoriel l'a retiré du jeu entre deux étapes.
          if (state.tutorial && seen.mood === 'gone') continue;
          speed = speeds.stalker;
          break;
        case 'shy':
          // Regardé, il recule ; sinon il fonce, mais on a le temps de se retourner.
          speed = isPointInVisionCone(state.maze, state.player, state.player.yaw, seen)
            ? 0.1
            : speeds.shy * 0.6;
          break;
        case 'balloon':
          speed = Math.min(BALLOON_MAX_SPEED, speeds.balloon + seen.pops * BALLOON_SPEED_STEP);
          break;
        case 'blind':
          speed = seen.mood === 'alert' ? speeds.blind : BLIND_WANDER_SPEED;
          break;
        case 'mimic':
          speed = seen.mood === 'alert' ? speeds.mimic : 1;
          break;
        case 'twin':
          speed = speeds.twin * (seen.rusher ? 1 : 0.5);
          break;
        case 'electric':
          speed = speeds.electric * 0.8;
          break;
        case 'crawler':
          speed = speeds.crawler * 0.8;
          break;
        default:
          speed = speeds[seen.kind];
      }
      threats.push({
        x: seen.x,
        z: seen.z,
        speed: speed * slow,
        delay: Math.max(0, seen.stunUntil - state.elapsedTime),
        throughWalls: seen.kind === 'specter',
      });
    }
    return threats;
  }

  /* ---------------------------------------------------------------- Décision */

  private think(state: SimState): void {
    this.observe(state);
    this.updateGuide(state);
    const { maze, player, extras } = state;
    const start = cellAt(maze, player);
    const threats = this.listThreats(state);
    const arrival = computeArrivalTimes(maze, threats);
    const walkSpeed = getSimTuning(state).playerWalkSpeed;
    const secondsPerCell = maze.cellSize / Math.max(0.1, walkSpeed);
    const blocked = fingerCells(maze, state.finger);
    const deadEnds = findDeadEnds(maze);
    const goals = this.listGoals(state);

    // Invincible, on peut traverser un fantôme ; sinon on accepte moins de marge s'il le faut.
    const boldness = this.measureBoldness(state);
    const strict = this.skill.safetySeconds - player.invincibleRemaining;
    const careful = boldness < DEAD_END_BOLDNESS ? deadEnds : null;
    let explored: Exploration | null = null;
    let goal: Goal | null = null;
    for (const margin of [strict, Math.min(0, strict) - boldness]) {
      explored = exploreSafely(maze, start, arrival, secondsPerCell, margin, blocked);
      goal = this.pickGoal(goals, explored, arrival, secondsPerCell, margin, careful);
      if (goal) break;
    }
    const cornered = goal === null && (arrival[start] ?? 0) < 1.2;
    if (goal && explored) {
      this.goal = goal;
      // Objectif dans la cellule courante : il reste à en rejoindre le centre.
      this.path = goal.cell === start ? [start] : pathTo(explored, goal.cell);
    } else if (explored) {
      this.goal = null;
      this.path = this.flee(state, explored, arrival, secondsPerCell, deadEnds, blocked);
    }

    this.shot = this.pickShot(state);
    this.crouch = this.shouldCrouch(state, arrival[start] ?? 0);
    this.escapeYaw = null;
    this.throwDecoy = false;
    if (cornered && extras.heldItem === 'decoy') this.throwDecoy = true;
    if (cornered && extras.heldItem === 'teleporter') {
      this.escapeYaw = this.findEscapeYaw(state, arrival);
    }
  }

  /** Audace (s de marge abandonnées) : croît tant que ni pastille ni porte n'avance. */
  private measureBoldness(state: SimState): number {
    const { gadgets, pellets, elapsedTime: now } = state;
    const collected = pellets.filter((p) => p.collected).length;
    const mark = `${collected}|${gadgets.vaultOpen}|${gadgets.gateOpen}`;
    if (mark !== this.progress.mark) this.progress = { mark, since: now };
    const idle = now - this.progress.since - PATIENCE_SECONDS;
    const pace = BOLDNESS_PER_SECOND + Math.min(10, state.extras.ammo) * BOLDNESS_PER_AMMO;
    return Math.max(0, Math.min(MAX_BOLDNESS, idle * pace));
  }

  private listGoals(state: SimState): Goal[] {
    const { maze, gadgets, extras, finger, pellets, elapsedTime: now } = state;
    const goals: Goal[] = [];
    const indexOf = (cell: GridCell): number => cellIndex(cell.col, cell.row, maze.cols);
    const layout = maze.gadgets;
    const lesson = getLesson(state);
    if (lesson && lesson.id !== 'exit') return this.listLessonGoals(state, lesson.id);
    if (state.exitUnlocked) {
      return [{ cell: indexOf(maze.exitCell), offset: 0, dwell: 0, final: true }];
    }

    const left = pellets.filter((p) => !p.collected);
    for (const pellet of left) goals.push({ cell: cellAt(maze, pellet), offset: 0, dwell: 0 });
    if (extras.bonus) goals.push({ cell: cellAt(maze, extras.bonus), offset: -3, dwell: 0 });
    if (this.guide) goals.push({ cell: this.guide.cell, offset: -20, dwell: 0 });
    if (!layout) return goals;

    const add = (device: InteractDevice, mount: WallMount, offset: number, dwell: number): void => {
      if (now < (this.errands.get(device)?.retryAt ?? 0)) return;
      goals.push({ cell: indexOf(mount.cell), offset, dwell, gadget: { device, mount } });
    };
    const holdsPellet = (room: GridCell): boolean =>
      left.some((p) => sameCell(worldToGrid(p.x, p.z, maze.cellSize), room));

    const breaker = layout.breakers[gadgets.breaker];
    if (gadgets.incident === 'blackout' && breaker) add('breaker', breaker, -12, 0.8);
    const touchable = gadgets.incident !== 'blackout' && gadgets.incident !== 'lock';
    // Une salle sans pastille ne vaut que son bonus : on ne s'y arrête qu'en passant.
    if (layout.vault && !gadgets.vaultOpen && touchable) {
      add('keypad', layout.vault.front, holdsPellet(layout.vault.room) ? 2 : 8, 2);
    }
    if (layout.gate && !gadgets.gateOpen && touchable && finger.phase !== 'overheated') {
      add('lever', layout.gate.lever, holdsPellet(layout.gate.room) ? 2 : 8, 2.5);
    }
    const cranking = this.goal?.gadget?.device === 'crank';
    const blindNear = [...this.sightings.values()].some(
      (s) => s.kind === 'blind' && Math.hypot(s.x - state.player.x, s.z - state.player.z) < NOISE_CRANK_RANGE,
    );
    if (layout.crank && !blindNear && finger.energy < (cranking ? CRANK_UNTIL_ENERGY : LOW_ENERGY)) {
      add('crank', layout.crank, Math.min(0, (finger.energy - MAX_ENERGY / 2) / 10), 2);
    }
    return goals;
  }

  /** Tutoriel : ne fait que ce que l'étape demande, et attend la main le temps qu'il faut. */
  private listLessonGoals(state: SimState, lesson: LessonId): Goal[] {
    const { maze, gadgets, pellets, tutorial } = state;
    const goals: Goal[] = [];
    if (this.guide) goals.push({ cell: this.guide.cell, offset: -20, dwell: 0 });
    if (tutorial?.praise || isReadingLesson(state)) return goals;
    const layout = maze.gadgets;
    const use = (device: InteractDevice, mount: WallMount | null | undefined): Goal[] =>
      mount
        ? [{
            cell: cellIndex(mount.cell.col, mount.cell.row, maze.cols),
            offset: 0,
            dwell: 0,
            gadget: { device, mount },
          }]
        : [];
    switch (lesson) {
      case 'pellets':
      case 'crush':
      case 'combo':
        for (const pellet of pellets) {
          if (!pellet.collected) goals.push({ cell: cellAt(maze, pellet), offset: 0, dwell: 0 });
        }
        return goals;
      case 'crank':
        return use('crank', layout?.crank);
      case 'vault':
        return use('keypad', layout?.vault?.front);
      case 'gate':
        return use('lever', layout?.gate?.lever);
      case 'blackout':
        return use('breaker', layout?.breakers[gadgets.breaker]);
      default:
        return goals;
    }
  }

  private pickGoal(
    goals: readonly Goal[],
    explored: Exploration,
    arrival: Float64Array,
    secondsPerCell: number,
    margin: number,
    /** `null` : les impasses ne font plus peur. */
    deadEnds: Uint8Array | null,
  ): Goal | null {
    let best: Goal | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const goal of goals) {
      const steps = explored.steps[goal.cell] ?? -1;
      if (steps < 0) continue;
      const cost = steps + goal.offset - (goal.cell === this.goal?.cell ? 2 : 0);
      if (cost >= bestCost) continue;

      const leaveAt = steps * secondsPerCell + goal.dwell;
      if (goal.dwell > 0 && (arrival[goal.cell] ?? 0) <= leaveAt + margin) continue;
      // Au fond d'une impasse, il faut pouvoir en ressortir avant l'arrivée d'un fantôme.
      let gate = goal.cell;
      let back = 0;
      while (!goal.final && deadEnds?.[gate] === 1 && gate !== explored.start) {
        gate = explored.parent[gate] ?? explored.start;
        back += 1;
      }
      if (back > 0 && (arrival[gate] ?? 0) <= leaveAt + back * secondsPerCell + margin) continue;
      best = goal;
      bestCost = cost;
    }
    return best;
  }

  /** Rejoint la cellule où l'avance sur les fantômes est la plus grande. */
  private flee(
    state: SimState,
    explored: Exploration,
    arrival: Float64Array,
    secondsPerCell: number,
    deadEnds: Uint8Array,
    blocked: ReadonlySet<number>,
  ): number[] {
    let best = explored.start;
    let bestScore = Number.NEGATIVE_INFINITY;
    explored.steps.forEach((steps, i) => {
      if (steps < 0) return;
      const lead = Math.min(8, (arrival[i] ?? 0) - steps * secondsPerCell);
      const score = lead - steps * 0.05 - (deadEnds[i] === 1 ? 3 : 0);
      if (score <= bestScore) return;
      bestScore = score;
      best = i;
    });
    if (best !== explored.start) return pathTo(explored, best);

    // Encerclé : la voisine la moins exposée.
    const { maze } = state;
    const around = [1, -1, maze.cols, -maze.cols]
      .map((delta) => explored.start + delta)
      .filter((i) => maze.cells[i] === 0 && !blocked.has(i));
    const exit = around.sort((a, b) => (arrival[b] ?? 0) - (arrival[a] ?? 0))[0];
    return exit !== undefined && (arrival[exit] ?? 0) > (arrival[explored.start] ?? 0) ? [exit] : [];
  }

  /** Chemin de lumière tracé par la main : le coureur en rejoint le bout. */
  private updateGuide(state: SimState): void {
    const { maze, extras, elapsedTime: now } = state;
    const { lights } = extras;
    const last = lights[lights.length - 1];
    let length = last ? 1 : 0;
    for (let i = lights.length - 1; i > 0; i -= 1) {
      const a = lights[i] as Vec2;
      const b = lights[i - 1] as Vec2;
      if (Math.hypot(a.x - b.x, a.z - b.z) > maze.cellSize * 1.05) break;
      length += 1;
    }
    if (!last) this.guideDone = -1;
    const end = last ? cellAt(maze, last) : -1;
    if (length >= GUIDE_MIN_LIGHTS && end !== this.guideDone && end !== this.guide?.cell) {
      this.guide = { cell: end, until: now + GUIDE_SECONDS };
    }
    if (!this.guide) return;
    if (now > this.guide.until || cellAt(maze, state.player) === this.guide.cell) {
      this.guideDone = this.guide.cell;
      this.guide = null;
    }
  }

  /* ---------------------------------------------------------------- Défense */

  private canShoot(state: SimState, ghost: GhostState): boolean {
    const { player, maze, extras } = state;
    if (extras.ammo <= 0 || extras.power > 0 || ghost.kind === 'thief') return false;
    if (ghost.mood === 'gone' || ghost.mood === 'disguised' || ghost.mood === 'peek') return false;
    if ((ghost.stunRemaining ?? 0) > 0.3) return false;
    return (
      Math.hypot(ghost.x - player.x, ghost.z - player.z) <= SHOOT_RANGE &&
      hasLineOfSight(maze, player, ghost)
    );
  }

  private pickShot(state: SimState): { ghostId: string; error: number } | null {
    const { player } = state;
    let best: GhostState | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const ghost of state.ghosts) {
      // On ne tire que sur un fantôme déjà repéré.
      if (!this.sightings.has(ghost.id) || !this.canShoot(state, ghost)) continue;
      const distance = Math.hypot(ghost.x - player.x, ghost.z - player.z);
      if (distance >= bestDistance) continue;
      best = ghost;
      bestDistance = distance;
    }
    if (!best) return null;
    return { ghostId: best.id, error: (this.rng.next() * 2 - 1) * this.skill.aimError };
  }

  /** Le Timide n'avance pas tant qu'on le regarde. */
  private findShyToStare(state: SimState): GhostState | undefined {
    const { player, maze } = state;
    if (state.extras.power > 0) return undefined;
    return state.ghosts.find(
      (g) =>
        g.kind === 'shy' &&
        (g.stunRemaining ?? 0) <= 0 &&
        this.sightings.has(g.id) &&
        Math.hypot(g.x - player.x, g.z - player.z) <= STARE_RANGE &&
        hasLineOfSight(maze, player, g),
    );
  }

  /** Accroupi, on n'attire pas l'Aveugle ; mais on marche trop lentement pour fuir les autres. */
  private shouldCrouch(state: SimState, secondsBeforeContact: number): boolean {
    if (secondsBeforeContact < 4) return false;
    return [...this.sightings.values()].some(
      (s) =>
        s.kind === 'blind' &&
        s.mood !== 'alert' &&
        s.stunUntil <= state.elapsedTime &&
        Math.hypot(s.x - state.player.x, s.z - state.player.z) <= NOISE_STEP_RANGE,
    );
  }

  private findEscapeYaw(state: SimState, arrival: Float64Array): number | null {
    let best: number | null = null;
    let bestTime = 2;
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const target = findTeleportTarget(state, yaw);
      const time = target ? (arrival[cellAt(state.maze, target)] ?? 0) : 0;
      if (time <= bestTime) continue;
      best = yaw;
      bestTime = time;
    }
    return best;
  }
}

/** Coureur joué par l'IA : applique ses intentions avec les règles communes à tous les appareils. */
export class AiRunner {
  readonly bot: RunnerBot;
  shotsFired = 0;
  shotsHit = 0;
  private readonly gadgets = new GadgetInteraction();

  constructor(skill: AiSkill, seed: number) {
    this.bot = new RunnerBot(skill, seed);
  }

  /** Fait avancer la partie d'un pas, coureur compris. */
  step(state: SimState, dt: number): SimEvent[] {
    if (state.status !== 'playing') return [];
    const events: SimEvent[] = [];
    const command = this.bot.decide(state, dt);
    const { player } = state;
    const ray = computeCameraRay(player.x, player.y, player.z, command.yaw, command.pitch);
    const gadget = this.gadgets.update({
      maze: state.maze,
      gadgets: state.gadgets,
      player: { x: player.x, z: player.z, yaw: command.yaw },
      ray,
      fire: command.firePressed,
      actionHeld: command.actionHeld,
      hands: [],
      xrActive: false,
      dt,
    });
    for (const { device, value } of gadget.sends) {
      events.push(...interactWithGadget(state, device, value));
    }
    dispatchGrabUseAction(command.actionPressed, gadget.consumesUse, () => {
      consumeHeldItem(state, command.yaw);
    });
    if (command.firePressed && !gadget.consumesFire) {
      const impact = fireLaser(state, ray);
      if (impact) this.shotsFired += 1;
      if (impact?.ghostId) this.shotsHit += 1;
    }
    events.push(
      ...stepSimulation(state, dt, {
        moveForward: command.moveForward,
        moveRight: command.moveRight,
        yaw: command.yaw,
        headHeight: command.headHeight,
      }),
    );
    return events;
  }
}
