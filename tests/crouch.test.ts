import { describe, expect, it } from 'vitest';
import { DEFAULT_STANDING_HEIGHT } from '../src/sim/constants.ts';
import {
  CROUCH_CONFIRMATION_MS,
  CROUCH_HYSTERESIS_M,
  computeCrouchState,
  computeCrouchThreshold,
  createInitialCrouchState,
  isHeadHeightPlausible,
  isHeadsetResting,
  isSeatedHeightPlausible,
  validateCalibrationHeight,
} from '../src/sim/crouch.ts';

describe('Accroupissement réel (src/sim/crouch.ts)', () => {
  it('évite tout clignotement dans la bande d’hystérésis ±3 cm (oscillations ±2 cm)', () => {
    const standingHeight = DEFAULT_STANDING_HEIGHT; // 1,65 m
    const threshold = computeCrouchThreshold(standingHeight); // 1,155 m
    expect(CROUCH_HYSTERESIS_M).toBeCloseTo(0.03, 6);

    // En partant debout, osciller entre seuil - 2 cm et seuil + 2 cm ne bascule jamais.
    let standing = createInitialCrouchState(false);
    const heights = [
      threshold - 0.02,
      threshold + 0.02,
      threshold - 0.02,
      threshold,
      threshold - 0.02,
    ];
    for (const h of heights) {
      standing = computeCrouchState(h, standingHeight, standing, { dtMs: 100 });
      expect(standing.crouching).toBe(false);
    }

    // En partant accroupi, osciller entre seuil + 2 cm et seuil - 2 cm ne relève jamais.
    let crouched = createInitialCrouchState(true);
    for (const h of [threshold + 0.02, threshold - 0.02, threshold + 0.02, threshold]) {
      crouched = computeCrouchState(h, standingHeight, crouched, { dtMs: 100 });
      expect(crouched.crouching).toBe(true);
    }
  });

  it('applique la confirmation temporelle de 80 ms (79 ms ⇒ non, 81 ms ⇒ oui)', () => {
    const standingHeight = 1.65;
    const lowHeight = 1.0;
    const highHeight = 1.6;
    expect(CROUCH_CONFIRMATION_MS).toBe(80);

    // Entrée progressive : 79 ms ne suffit pas, +2 ms (81 ms cumulés) confirme.
    let state = createInitialCrouchState(false);
    state = computeCrouchState(lowHeight, standingHeight, state, { dtMs: 79 });
    expect(state.crouching).toBe(false);
    expect(state.pendingCrouching).toBe(true);
    expect(state.pendingElapsedMs).toBe(79);

    state = computeCrouchState(lowHeight, standingHeight, state, { dtMs: 2 });
    expect(state.crouching).toBe(true);
    expect(state.pendingCrouching).toBeNull();
    expect(state.pendingElapsedMs).toBe(0);

    // Entrée en une seule frame de 81 ms : confirmée directement.
    const oneShot = computeCrouchState(lowHeight, standingHeight, createInitialCrouchState(false), {
      dtMs: 81,
    });
    expect(oneShot.crouching).toBe(true);

    // Interruption avant 80 ms : remet le compteur à zéro sans basculer.
    let aborted = computeCrouchState(lowHeight, standingHeight, createInitialCrouchState(false), {
      dtMs: 60,
    });
    expect(aborted.crouching).toBe(false);
    aborted = computeCrouchState(highHeight, standingHeight, aborted, { dtMs: 30 });
    expect(aborted.crouching).toBe(false);
    expect(aborted.pendingCrouching).toBeNull();
    expect(aborted.pendingElapsedMs).toBe(0);

    // Sortie d'accroupissement soumise à la même confirmation temporelle.
    let exiting = createInitialCrouchState(true);
    exiting = computeCrouchState(highHeight, standingHeight, exiting, { dtMs: 79 });
    expect(exiting.crouching).toBe(true);
    exiting = computeCrouchState(highHeight, standingHeight, exiting, { dtMs: 2 });
    expect(exiting.crouching).toBe(false);
  });

  it('traite explicitement les hauteurs nulles, négatives, NaN et le casque posé', () => {
    const invalidAndResting = [0, -0.4, Number.NaN, 0.35, 0.55, 0.6];
    for (const h of invalidAndResting) {
      expect(isHeadsetResting(h)).toBe(true);
      const res = computeCrouchState(h, 1.65, createInitialCrouchState(true), { dtMs: 200 });
      expect(res.crouching).toBe(false);
      expect(res.headsetResting).toBe(true);
    }

    expect(isHeadsetResting(0.61)).toBe(false);
  });

  it('gère le mode assis sans déclencher d’accroupissement permanent', () => {
    // Joueur assis à 1,20 m (affaissement à 1,10 m) : reste non accroupi.
    let state = createInitialCrouchState(false);
    state = computeCrouchState(1.2, 1.2, state, { dtMs: 200, seated: true, seatedHeight: 1.2 });
    expect(state.crouching).toBe(false);

    state = computeCrouchState(1.1, 1.2, state, { dtMs: 200, seated: true, seatedHeight: 1.2 });
    expect(state.crouching).toBe(false);

    // Abaissement volontaire sous le seuil assis (~0,984 m - 3 cm = 0,954 m).
    state = computeCrouchState(0.9, 1.2, state, { dtMs: 100, seated: true, seatedHeight: 1.2 });
    expect(state.crouching).toBe(true);

    // Sans seatedHeight explicite, dérive une référence assise depuis standingHeight = 1,65 m.
    const derivedThreshold = computeCrouchThreshold(1.65, { seated: true });
    expect(derivedThreshold).toBeCloseTo(1.65 * 0.73 * 0.82, 4);
    const derivedSlump = computeCrouchState(1.1, 1.65, createInitialCrouchState(false), {
      dtMs: 200,
      seated: true,
    });
    expect(derivedSlump.crouching).toBe(false);
  });

  it('valide la plausibilité des hauteurs de tête debout et assise', () => {
    expect(isHeadHeightPlausible(0.7)).toBe(false);
    expect(isHeadHeightPlausible(0.89)).toBe(false);
    expect(isHeadHeightPlausible(0.9)).toBe(true);
    expect(isHeadHeightPlausible(1.65)).toBe(true);
    expect(isHeadHeightPlausible(2.2)).toBe(true);
    expect(isHeadHeightPlausible(2.3)).toBe(false);
    expect(isHeadHeightPlausible(Number.NaN)).toBe(false);
    expect(isHeadHeightPlausible(Number.POSITIVE_INFINITY)).toBe(false);

    expect(isSeatedHeightPlausible(0.84)).toBe(false);
    expect(isSeatedHeightPlausible(1.2)).toBe(true);
    expect(isSeatedHeightPlausible(1.46)).toBe(false);
  });

  it('valide la calibration en affichant toujours la valeur mesurée (jamais le repli)', () => {
    const valid = validateCalibrationHeight(1.78);
    expect(valid.accepted).toBe(true);
    expect(valid.measuredHeight).toBe(1.78);
    expect(valid.warning).toBeNull();
    expect(valid.message).toContain('1.78');

    const tooLow = validateCalibrationHeight(0.7);
    expect(tooLow.accepted).toBe(false);
    expect(tooLow.reason).toBe('out_of_range');
    expect(tooLow.message).toContain('0.70');
    expect(tooLow.message).not.toContain('1.65');

    const tooHigh = validateCalibrationHeight(2.3);
    expect(tooHigh.accepted).toBe(false);
    expect(tooHigh.reason).toBe('out_of_range');
    expect(tooHigh.message).toContain('2.30');

    const resting = validateCalibrationHeight(0.45);
    expect(resting.accepted).toBe(false);
    expect(resting.reason).toBe('headset_resting');
    expect(resting.message).toContain('0.45');

    const invalid = validateCalibrationHeight(Number.NaN);
    expect(invalid.accepted).toBe(false);
    expect(invalid.reason).toBe('headset_resting');

    const lowStanding = validateCalibrationHeight(1.1);
    expect(lowStanding.accepted).toBe(true);
    expect(lowStanding.warning).toBe('low_standing_height');
    expect(lowStanding.message).toContain('1.10');

    const seatedOk = validateCalibrationHeight(1.18, { seated: true });
    expect(seatedOk.accepted).toBe(true);
    expect(seatedOk.message).toContain('1.18');

    const seatedBad = validateCalibrationHeight(1.8, { seated: true });
    expect(seatedBad.accepted).toBe(false);
    expect(seatedBad.reason).toBe('out_of_range');
    expect(seatedBad.message).toContain('1.80');
  });
});
