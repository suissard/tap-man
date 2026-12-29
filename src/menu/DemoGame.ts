import { HandBot } from '../ai/HandBot.ts';
import { AiRunner } from '../ai/RunnerBot.ts';
import { AI_SKILLS } from '../ai/skill.ts';
import { isGhostRevealed, isGhostStunned } from '../mobile/ghostPainter.ts';
import { FIXED_DT, MAX_ENERGY } from '../sim/constants.ts';
import { FixedStepRunner, createSimState, handleFingerCommand, markVrReady } from '../sim/engine.ts';
import { gridToWorld, isWallAtCell, worldToGrid } from '../sim/maze.ts';
import type { GhostState, SimEvent, SimState, Vec2 } from '../sim/types.ts';

/** Cartes animées du catalogue : beaucoup de pastilles, au moins quatre fantômes tous visibles. */
export const DEMO_SEEDS = [8, 57, 5, 14, 30, 65, 231, 131, 123, 128, 196, 132] as const;

/** Temps de jeu (s) avant la première image : le menu s'ouvre sur une partie déjà lancée. */
const WARM_UP_SECONDS = 3;
/** Au-delà, la partie a assez duré : on change de carte. */
const MAX_SECONDS = 100;
/** Un appui bref doit quand même laisser au doigt le temps de tomber. */
const MIN_PRESS_SECONDS = 0.45;
/** Distance (m) sous laquelle un appui vise le fantôme le plus proche. */
const AIM_ASSIST_METERS = 3.2;
/** Répit (s) laissé au joueur avant que l'IA ne reprenne la main. */
const HAND_BACK_SECONDS = 1.6;

interface Press {
  age: number;
  held: boolean;
  target: GhostState | null;
}

export interface DemoEvent {
  event: SimEvent;
  /** Vrai si c'est le doigt du joueur qui l'a provoqué. */
  byPlayer: boolean;
}

/**
 * Partie de démonstration du menu : deux IA jouent la vraie simulation, et le joueur peut poser
 * le doigt géant à leur place. Quelques règles sont adoucies pour lui (énergie, pannes, visée) :
 * ce n'est qu'un jouet, sans score ni effet sur les vraies parties.
 */
export class DemoGame {
  state: SimState;
  private readonly random: () => number;
  private readonly clock = new FixedStepRunner();
  private runner: AiRunner;
  private hand: HandBot;
  private press: Press | null = null;
  private handBackIn = 0;

  /** `random` renvoie un entier positif : c'est lui qui choisit la carte et l'humeur des IA. */
  constructor(random: () => number) {
    this.random = random;
    [this.state, this.runner, this.hand] = this.createMatch();
    this.warmUp();
  }

  get finished(): boolean {
    return this.state.status !== 'playing' || this.state.elapsedTime > MAX_SECONDS;
  }

  /** Passe à une autre carte. */
  next(): void {
    [this.state, this.runner, this.hand] = this.createMatch(this.state.seed);
    this.press = null;
    this.handBackIn = 0;
    this.clock.reset();
    this.warmUp();
  }

  advance(dt: number): DemoEvent[] {
    const events: DemoEvent[] = [];
    this.clock.advance(dt, (step) => events.push(...this.step(step)));
    return events;
  }

  /** Pose le doigt du joueur au plus près de ce point ; faux si aucune case libre n'est proche. */
  pressAt(point: Vec2): boolean {
    const { state } = this;
    if (state.status !== 'playing') return false;
    const target = this.findTarget(point);
    const at = target ?? this.findFloor(point);
    if (!at) return false;
    const { finger, extras } = state;
    handleFingerCommand(state, { type: 'cancel', x: finger.x, z: finger.z });
    finger.phase = 'idle';
    finger.overheatRemaining = 0;
    finger.energy = MAX_ENERGY;
    extras.touchDisabled = 0;
    handleFingerCommand(state, { type: 'down', x: at.x, z: at.z });
    this.press = { age: 0, held: true, target };
    return true;
  }

  release(): void {
    if (this.press) this.press.held = false;
  }

  private createMatch(avoid?: number): [SimState, AiRunner, HandBot] {
    const seeds = DEMO_SEEDS.filter((seed) => seed !== avoid);
    const state = createSimState(seeds[this.random() % seeds.length] ?? DEMO_SEEDS[0]);
    // Une panne couperait le tactile : le doigt du joueur doit toujours répondre.
    state.incidents = [];
    markVrReady(state);
    return [
      state,
      new AiRunner(AI_SKILLS.expert, this.random()),
      new HandBot(AI_SKILLS.normal, this.random()),
    ];
  }

  private warmUp(): void {
    for (let t = 0; t < WARM_UP_SECONDS; t += FIXED_DT) this.step(FIXED_DT);
  }

  private step(dt: number): DemoEvent[] {
    const { state, press } = this;
    const before: SimEvent[] = [];
    if (press) {
      press.age += dt;
      this.followTarget(press);
      if (!press.held && press.age >= MIN_PRESS_SECONDS) {
        const lifted = handleFingerCommand(state, { type: 'up', x: state.finger.x, z: state.finger.z });
        if (lifted) before.push(lifted);
        this.press = null;
        this.handBackIn = HAND_BACK_SECONDS;
        // L'IA oublie le geste que le joueur a interrompu.
        this.hand = new HandBot(AI_SKILLS.normal, this.random());
      }
    } else if (this.handBackIn > 0) {
      this.handBackIn -= dt;
    } else {
      before.push(...this.hand.step(state, dt));
    }
    const byPlayer = press !== null;
    return [...before, ...this.runner.step(state, dt)].map((event) => ({ event, byPlayer }));
  }

  /** Pendant le préavis, le doigt suit le fantôme visé : un appui juste ne rate jamais. */
  private followTarget({ target }: Press): void {
    const { finger } = this.state;
    if (!target || finger.phase !== 'telegraph' || !isGhostRevealed(target)) return;
    finger.x = target.x;
    finger.z = target.z;
  }

  private findTarget(point: Vec2): GhostState | null {
    let best: GhostState | null = null;
    let nearest = AIM_ASSIST_METERS;
    for (const ghost of this.state.ghosts) {
      // Viser un fantôme caché trahirait sa position.
      if (!isGhostRevealed(ghost) || isGhostStunned(ghost)) continue;
      const distance = Math.hypot(ghost.x - point.x, ghost.z - point.z);
      if (distance >= nearest) continue;
      nearest = distance;
      best = ghost;
    }
    return best;
  }

  /** Centre de la case libre la plus proche, ou le point lui-même s'il est déjà dans un couloir. */
  private findFloor(point: Vec2): Vec2 | null {
    const { maze } = this.state;
    const cell = worldToGrid(point.x, point.z, maze.cellSize);
    if (!isWallAtCell(maze, cell.col, cell.row)) return point;
    let best: Vec2 | null = null;
    let nearest = Infinity;
    for (let row = cell.row - 1; row <= cell.row + 1; row += 1) {
      for (let col = cell.col - 1; col <= cell.col + 1; col += 1) {
        if (isWallAtCell(maze, col, row)) continue;
        const center = gridToWorld(col, row, maze.cellSize);
        const distance = Math.hypot(center.x - point.x, center.z - point.z);
        if (distance >= nearest) continue;
        nearest = distance;
        best = center;
      }
    }
    return best;
  }
}
