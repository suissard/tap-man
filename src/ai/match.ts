import { FIXED_DT, GHOST_RADIUS, PLAYER_RADIUS } from '../sim/constants.ts';
import { createSimState, markVrReady } from '../sim/engine.ts';
import type { Tuning } from '../sim/tuning.ts';
import { getSimTuning } from '../sim/tuning.ts';
import type { GhostKind, SimState } from '../sim/types.ts';
import { HandBot } from './HandBot.ts';
import { AiRunner } from './RunnerBot.ts';
import { AI_SKILLS, type AiSkillName } from './skill.ts';

export interface MatchOptions {
  /** Graine du niveau. */
  seed: number;
  runner: AiSkillName;
  /** `null` : le coureur joue seul, sans personne sur la carte. */
  hand: AiSkillName | null;
  /** Numéro de l'essai : change le comportement des IA, pas la carte. */
  attempt?: number;
  tuning?: Tuning;
  /** Durée de jeu maximale (s) avant d'abandonner la partie. */
  maxSeconds?: number;
}

export interface MatchResult {
  seed: number;
  /** Difficulté de la graine au catalogue (1 à 5), mesurée ou estimée. */
  level: number;
  attempt: number;
  outcome: 'victory' | 'defeat' | 'timeout';
  /** Durée de la partie, en temps de jeu. */
  seconds: number;
  lives: number;
  maxLives: number;
  pellets: number;
  pelletsTotal: number;
  /** Vies perdues par type de fantôme. */
  hitsBy: Partial<Record<GhostKind, number>>;
  crushed: number;
  shotsFired: number;
  shotsHit: number;
  bonuses: number;
}

export const DEFAULT_MAX_SECONDS = 600;

/** Fantôme au contact du joueur, responsable de la vie qu'il vient de perdre. */
function findAttacker(state: SimState): GhostKind | null {
  let kind: GhostKind | null = null;
  let nearest = PLAYER_RADIUS + GHOST_RADIUS + 0.05;
  for (const ghost of state.ghosts) {
    if ((ghost.stunRemaining ?? 0) > 0 || ghost.kind === 'thief') continue;
    const distance = Math.hypot(ghost.x - state.player.x, ghost.z - state.player.z);
    if (distance >= nearest) continue;
    nearest = distance;
    kind = ghost.kind;
  }
  return kind;
}

/**
 * Joue une partie entière entre IA, sans affichage ni réseau, aussi vite que possible.
 * Même simulation, même pas de temps et mêmes règles que la vraie partie ; entièrement
 * déterministe : les mêmes options donnent toujours le même résultat.
 */
export function playMatch(options: MatchOptions): MatchResult {
  const { seed, attempt = 0, maxSeconds = DEFAULT_MAX_SECONDS } = options;
  const state = createSimState(seed, 1, options.tuning);
  markVrReady(state);
  const botSeed = (seed ^ Math.imul(attempt + 1, 0x9e3779b1)) >>> 0;
  const runner = new AiRunner(AI_SKILLS[options.runner], botSeed);
  const hand = options.hand ? new HandBot(AI_SKILLS[options.hand], botSeed) : null;

  const hitsBy: MatchResult['hitsBy'] = {};
  let crushed = 0;
  let bonuses = 0;
  while (state.status === 'playing' && state.elapsedTime < maxSeconds) {
    const events = hand?.step(state, FIXED_DT) ?? [];
    events.push(...runner.step(state, FIXED_DT));
    for (const event of events) {
      if (event.type === 'ghost_popped') crushed += 1;
      else if (event.type === 'bonus_collected') bonuses += 1;
      else if (event.type === 'player_damaged') {
        const kind = findAttacker(state);
        if (kind) hitsBy[kind] = (hitsBy[kind] ?? 0) + 1;
      }
    }
  }

  return {
    seed: state.seed,
    level: state.level,
    attempt,
    outcome: state.status === 'victory' || state.status === 'defeat' ? state.status : 'timeout',
    seconds: state.elapsedTime,
    lives: state.player.lives,
    maxLives: getSimTuning(state).lives,
    pellets: state.pellets.filter((p) => p.collected).length,
    pelletsTotal: state.pellets.length,
    hitsBy,
    crushed,
    shotsFired: runner.shotsFired,
    shotsHit: runner.shotsHit,
    bonuses,
  };
}
