import { describe, expect, it } from 'vitest';
import {
  VR_INACTIVITY_TIMEOUT_MS,
  VrActivityGuard,
  VrInactivityGuard,
} from '../src/sessionPolicy.ts';
import { FIXED_DT, MAX_LIVES, NETWORK_SYNC_HZ } from '../src/sim/constants.ts';
import {
  FixedStepRunner,
  createSimState,
  markVrConnected,
  markVrReady,
  pauseSimForVrDisconnect,
  stepSimulation,
} from '../src/sim/engine.ts';

describe('Pause d’inactivité VR en session de bureau et hors session de bureau', () => {
  it('en session de bureau, 60 s sans aucune entrée maintiennent le statut playing', () => {
    const state = createSimState(2026);
    markVrConnected(state);
    markVrReady(state);
    // Invincibilité prolongée pour isoler la politique d'inactivité de la défaite par les fantômes.
    state.player.invincibleRemaining = 120;

    const guard = new VrInactivityGuard(true);
    guard.onPlayingStarted(0);
    const runner = new FixedStepRunner();

    for (let i = 0; i < 3600; i += 1) {
      const nowMs = (i + 1) * (1000 / 60);
      expect(guard.shouldPause(state.status, nowMs)).toBe(false);
      runner.advance(FIXED_DT, (dt) => {
        stepSimulation(state, dt);
      });
    }

    expect(state.status).toBe('playing');
    expect(state.tick).toBe(3600);
    expect(state.elapsedTime).toBeCloseTo(60, 2);
    expect(guard.getSilenceDurationMs(60_000)).toBeCloseTo(60_000, 1);
  });

  it('hors session de bureau, 3 s sans pose déclenchent la pause (non-régression)', () => {
    const state = createSimState(2026);
    markVrConnected(state);
    markVrReady(state);

    const guard = new VrInactivityGuard(false);
    guard.onPlayingStarted(0);
    const runner = new FixedStepRunner();
    let pausedAtMs: number | null = null;

    for (let i = 0; i < 180; i += 1) {
      const nowMs = (i + 1) * (1000 / 60);
      if (guard.shouldPause(state.status, nowMs)) {
        pausedAtMs = nowMs;
        pauseSimForVrDisconnect(state);
        guard.reset();
      }
      if (nowMs <= 2400) {
        expect(state.status).toBe('playing');
      }
      runner.advance(FIXED_DT, (dt) => {
        stepSimulation(state, dt);
      });
    }

    expect(pausedAtMs).not.toBeNull();
    expect(pausedAtMs as number).toBeGreaterThan(VR_INACTIVITY_TIMEOUT_MS);
    expect(pausedAtMs as number).toBeLessThanOrEqual(3000);
    expect(state.status).toBe('waiting');
    expect(state.tick).toBeGreaterThan(0);
    expect(state.tick).toBeLessThan(180);
    expect(state.player.lives).toBe(MAX_LIVES);
  });

  it('une pose reçue remet le compteur de silence à zéro dans les deux modes', () => {
    // 1. Hors session de bureau (casque réel).
    const vrGuard = new VrInactivityGuard(false);
    vrGuard.onPlayingStarted(0);
    expect(vrGuard.getSilenceDurationMs(2000)).toBe(2000);
    expect(vrGuard.shouldPause('playing', 2000)).toBe(false);

    vrGuard.onPoseReceived(2000);
    expect(vrGuard.getSilenceDurationMs(2000)).toBe(0);
    expect(vrGuard.getSilenceDurationMs(4000)).toBe(2000);
    expect(vrGuard.shouldPause('playing', 4000)).toBe(false);

    // Émission continue à 30 Hz pendant 10 s (pose immobile identique) : jamais de pause.
    const poseStepMs = 1000 / NETWORK_SYNC_HZ;
    for (let i = 1; i <= NETWORK_SYNC_HZ * 10; i += 1) {
      const nowMs = 4000 + i * poseStepMs;
      vrGuard.onPoseReceived(nowMs);
      expect(vrGuard.shouldPause('playing', nowMs)).toBe(false);
    }

    // Arrêt des poses pendant 3 s : déclenche la pause.
    expect(vrGuard.shouldPause('playing', 17_000)).toBe(true);

    // 2. Session de bureau (?desktop=1).
    const desktopGuard = new VrInactivityGuard(true);
    desktopGuard.onPlayingStarted(0);
    expect(desktopGuard.getSilenceDurationMs(10_000)).toBe(10_000);
    expect(desktopGuard.shouldPause('playing', 10_000)).toBe(false);

    desktopGuard.onPoseReceived(10_000);
    expect(desktopGuard.getSilenceDurationMs(10_000)).toBe(0);
    expect(desktopGuard.getSilenceDurationMs(12_000)).toBe(2000);
    expect(desktopGuard.shouldPause('playing', 12_000)).toBe(false);
  });

  it('ne déclenche jamais de pause d’inactivité en statut waiting ni ready', () => {
    const state = createSimState(2026);
    expect(state.status).toBe('waiting');

    const guard = new VrInactivityGuard(false);

    for (let i = 0; i < 3600; i += 1) {
      const nowMs = (i + 1) * (1000 / 60);
      expect(guard.shouldPause(state.status, nowMs)).toBe(false);
      stepSimulation(state, FIXED_DT);
    }
    expect(state.status).toBe('waiting');
    expect(state.tick).toBe(0);

    expect(markVrConnected(state)).toBe(true);
    expect(state.status).toBe('ready');

    for (let i = 0; i < 3600; i += 1) {
      const nowMs = 60_000 + (i + 1) * (1000 / 60);
      expect(guard.shouldPause(state.status, nowMs)).toBe(false);
      stepSimulation(state, FIXED_DT);
    }
    expect(state.status).toBe('ready');
    expect(state.tick).toBe(0);

    expect(markVrReady(state)).toBe(true);
    guard.onPlayingStarted(120_000);
    expect(guard.shouldPause(state.status, 120_000)).toBe(false);
  });

  it('autorise l’émission continue de pose en session WebXR active même immobile et l’arrête sur xr_hidden', () => {
    const vrActivity = new VrActivityGuard(false);
    expect(vrActivity.canEmitPose()).toBe(true);

    vrActivity.onDocumentVisibilityChange(true);
    expect(vrActivity.canEmitPose()).toBe(false);

    vrActivity.onXrSessionStart('visible');
    expect(vrActivity.canEmitPose()).toBe(true);

    vrActivity.onXrVisibilityChange('visible-blurred');
    expect(vrActivity.canEmitPose()).toBe(true);

    vrActivity.onXrVisibilityChange('hidden');
    expect(vrActivity.canEmitPose()).toBe(false);

    vrActivity.onXrSessionEnd();
    expect(vrActivity.canEmitPose()).toBe(false);

    vrActivity.onDocumentVisibilityChange(false);
    expect(vrActivity.canEmitPose()).toBe(true);

    const desktopActivity = new VrActivityGuard(true);
    desktopActivity.onDocumentVisibilityChange(true);
    expect(desktopActivity.canEmitPose()).toBe(true);
  });
});
