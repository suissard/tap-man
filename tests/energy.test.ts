import { describe, expect, it } from 'vitest';
import {
  ENERGY_DRAIN_PER_SEC,
  ENERGY_IDLE_RECHARGE_PER_SEC,
  ENERGY_PELLET_RECHARGE,
  FINGER_OVERHEAT_SECONDS,
  MAX_ENERGY,
} from '../src/sim/constants.ts';
import {
  applyFingerCommand,
  createInitialFingerState,
  rechargeEnergyFromPellet,
  stepFingerAndEnergy,
} from '../src/sim/finger.ts';

describe('Jauge d’énergie mobile et surchauffe', () => {
  it('consomme de l’énergie tant que le doigt est maintenu', () => {
    const state = createInitialFingerState();
    applyFingerCommand(state, { type: 'down', x: 4, z: 4 });
    stepFingerAndEnergy(state, 1.0);
    expect(state.energy).toBeCloseTo(MAX_ENERGY - ENERGY_DRAIN_PER_SEC, 4);
    expect(state.phase).toBe('active');
  });

  it('se recharge au ramassage d’une pastille et très lentement au repos', () => {
    const state = createInitialFingerState();
    state.energy = 40;
    rechargeEnergyFromPellet(state);
    expect(state.energy).toBeCloseTo(40 + ENERGY_PELLET_RECHARGE, 4);

    const beforeIdle = state.energy;
    stepFingerAndEnergy(state, 1.0);
    expect(state.energy).toBeCloseTo(beforeIdle + ENERGY_IDLE_RECHARGE_PER_SEC, 4);
  });

  it('déclenche une surchauffe de 4 s quand la jauge atteint 0 et bloque le doigt', () => {
    const state = createInitialFingerState();
    applyFingerCommand(state, { type: 'down', x: 4, z: 4 });

    // Vide intégralement la jauge.
    const drainDuration = MAX_ENERGY / ENERGY_DRAIN_PER_SEC + 0.1;
    stepFingerAndEnergy(state, drainDuration);
    expect(state.phase).toBe('overheated');
    expect(state.energy).toBe(0);
    expect(state.overheatRemaining).toBeCloseTo(FINGER_OVERHEAT_SECONDS, 4);

    // Doigt indisponible pendant la surchauffe.
    expect(applyFingerCommand(state, { type: 'down', x: 5, z: 5 })).toBe(false);
    expect(state.phase).toBe('overheated');

    stepFingerAndEnergy(state, 3.9);
    expect(state.phase).toBe('overheated');
    expect(applyFingerCommand(state, { type: 'down', x: 5, z: 5 })).toBe(false);

    // Après 4 s écoulées, le doigt redevient disponible.
    stepFingerAndEnergy(state, 0.2);
    expect(state.phase).toBe('idle');
    expect(state.energy).toBeGreaterThan(0);
    expect(applyFingerCommand(state, { type: 'down', x: 5, z: 5 })).toBe(true);
    expect(state.phase).toBe('telegraph');
  });
});
