import {
  ENERGY_DRAIN_PER_SEC,
  ENERGY_IDLE_RECHARGE_PER_SEC,
  ENERGY_PELLET_RECHARGE,
  FINGER_OVERHEAT_SECONDS,
  FINGER_TELEGRAPH_SECONDS,
  MAX_ENERGY,
} from './constants.ts';
import { DEFAULT_TUNING } from './tuning.ts';
import type { FingerCommand, FingerState } from './types.ts';

export function createInitialFingerState(radius = DEFAULT_TUNING.fingerRadius): FingerState {
  return {
    phase: 'idle',
    x: 0,
    z: 0,
    telegraphElapsed: 0,
    overheatRemaining: 0,
    energy: MAX_ENERGY,
    radius,
  };
}

/** Rayon effectif du doigt (réglage de la partie, doublé par le Doigt Titanesque). */
export function getFingerRadius(
  finger: FingerState,
  baseRadius = DEFAULT_TUNING.fingerRadius,
): number {
  return typeof finger.radius === 'number' && Number.isFinite(finger.radius)
    ? finger.radius
    : baseRadius;
}

/**
 * Applique une commande tactile du mobile (`down`, `move`, `up`, `cancel`).
 * Retourne vrai si la phase du doigt a changé.
 */
export function applyFingerCommand(state: FingerState, command: FingerCommand): boolean {
  const prevPhase = state.phase;

  if (command.type === 'down') {
    if (state.phase === 'overheated' || state.energy <= 0) {
      return false;
    }
    state.x = command.x;
    state.z = command.z;
    state.phase = 'telegraph';
    state.telegraphElapsed = 0;
    return prevPhase !== state.phase;
  }

  if (command.type === 'move') {
    if (state.phase === 'telegraph' || state.phase === 'active') {
      state.x = command.x;
      state.z = command.z;
    }
    return false;
  }

  // command.type === 'up' | 'cancel'
  if (state.phase === 'telegraph' || state.phase === 'active') {
    state.phase = 'idle';
    state.telegraphElapsed = 0;
    return true;
  }

  return false;
}

/**
 * Fait avancer le préavis (0,4 s), la consommation d'énergie, la surchauffe (4 s)
 * et la recharge passive très lente au repos.
 * `freeEnergy` (Doigt Titanesque) suspend la consommation.
 * Retourne vrai si la phase a changé pendant ce pas.
 */
export function stepFingerAndEnergy(state: FingerState, dt: number, freeEnergy = false): boolean {
  const safeDt = Math.max(0, dt);
  const prevPhase = state.phase;

  if (state.phase === 'telegraph' || state.phase === 'active') {
    if (!freeEnergy) {
      state.energy = Math.max(0, state.energy - ENERGY_DRAIN_PER_SEC * safeDt);
    }

    if (state.energy <= 0) {
      state.energy = 0;
      state.phase = 'overheated';
      state.telegraphElapsed = 0;
      state.overheatRemaining = FINGER_OVERHEAT_SECONDS;
      return prevPhase !== state.phase;
    }

    if (state.phase === 'telegraph') {
      state.telegraphElapsed += safeDt;
      if (state.telegraphElapsed >= FINGER_TELEGRAPH_SECONDS) {
        state.telegraphElapsed = FINGER_TELEGRAPH_SECONDS;
        state.phase = 'active';
      }
    }
    return prevPhase !== state.phase;
  }

  if (state.phase === 'overheated') {
    state.overheatRemaining = Math.max(0, state.overheatRemaining - safeDt);
    state.energy = Math.min(MAX_ENERGY, state.energy + ENERGY_IDLE_RECHARGE_PER_SEC * safeDt);
    if (state.overheatRemaining <= 0) {
      state.overheatRemaining = 0;
      state.phase = 'idle';
    }
    return prevPhase !== state.phase;
  }

  // phase === 'idle' : recharge très lente pour éviter tout blocage définitif.
  state.energy = Math.min(MAX_ENERGY, state.energy + ENERGY_IDLE_RECHARGE_PER_SEC * safeDt);
  return false;
}

/** Recharge la jauge mobile lorsque le joueur VR ramasse une pastille. */
export function rechargeEnergyFromPellet(state: FingerState): void {
  addFingerEnergy(state, ENERGY_PELLET_RECHARGE);
}

export function addFingerEnergy(state: FingerState, amount: number): void {
  state.energy = Math.min(MAX_ENERGY, state.energy + Math.max(0, amount));
}
