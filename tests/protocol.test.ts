import { describe, expect, it } from 'vitest';
import {
  PROTOCOL_VERSION,
  SequenceGuard,
  applyHostSnapshot,
  buildHostSnapshot,
  createDamageEvent,
  createExitEvent,
  createFingerEvent,
  createGameOverEvent,
  createHostStatus,
  createPelletEvent,
  createRestartEvent,
  createWelcomeMessage,
  decodePelletsMask,
  decodeProtocolMessage,
  encodePelletsMask,
  encodeProtocolMessage,
  type HostSnapshotPacket,
  type ReliableMessage,
  type VrPosePacket,
} from '../src/net/protocol.ts';
import { createSimState } from '../src/sim/engine.ts';

describe('Protocole de synchronisation et tolérance aux pertes', () => {
  it('sérialise et désérialise sans perte le bitmask des pastilles', () => {
    const flags = Array.from({ length: 36 }, (_, i) => i % 3 === 0 || i === 35);
    const mask = encodePelletsMask(flags);
    expect(decodePelletsMask(mask, flags.length)).toEqual(flags);
  });

  it('sérialise et désérialise sans perte les paquets de pose, snapshot et événements fiables', () => {
    const pose: VrPosePacket = {
      v: PROTOCOL_VERSION,
      t: 'p',
      seq: 12,
      x: 5.25,
      z: 9.75,
      y: 1.62,
      yaw: -1.25,
      standingHeight: 1.7,
      crouching: true,
      epoch: 3,
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(pose))).toEqual(pose);

    const state = createSimState(2026);
    const p0 = state.pellets[0];
    const p5 = state.pellets[5];
    if (!p0 || !p5) throw new Error('Pastilles initiales introuvables');
    p0.collected = true;
    p5.collected = true;
    state.finger.phase = 'active';
    state.finger.energy = 64.5;
    const snap = buildHostSnapshot(state, 42, false, 12345);
    const decodedSnap = decodeProtocolMessage(encodeProtocolMessage(snap)) as HostSnapshotPacket;
    expect(decodedSnap).toEqual(snap);

    const applied = applyHostSnapshot(decodedSnap, state.pellets.length);
    expect(applied.pelletsCollected[0]).toBe(true);
    expect(applied.pelletsCollected[5]).toBe(true);
    expect(applied.pelletsCollected[1]).toBe(false);
    expect(applied.finger.phase).toBe('active');
    expect(applied.lives).toBe(3);

    const reliable: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'damage_evt',
      lives: 2,
      knockbackVx: 4.5,
      knockbackVz: -2.0,
      duration: 0.25,
      invincibleSeconds: 2.0,
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(reliable))).toEqual(reliable);
  });

  it('rejette les paquets invalides ou d’une mauvaise version de protocole', () => {
    const badJson = new TextEncoder().encode('{invalid');
    expect(decodeProtocolMessage(badJson)).toBeNull();

    const wrongVersion = new TextEncoder().encode(JSON.stringify({ v: 99, t: 'exit_evt' }));
    expect(decodeProtocolMessage(wrongVersion)).toBeNull();

    const missingField = new TextEncoder().encode(JSON.stringify({ v: PROTOCOL_VERSION, t: 'p', seq: 1 }));
    expect(decodeProtocolMessage(missingField)).toBeNull();
  });

  it('reste cohérent face aux paquets perdus ou hors-ordre via SequenceGuard', () => {
    const guard = new SequenceGuard();
    expect(guard.accept(1)).toBe(true);
    expect(guard.accept(2)).toBe(true);
    // Paquets 3 et 4 perdus : le snapshot 5 reste accepté et resynchronise tout l'état.
    expect(guard.accept(5)).toBe(true);
    expect(guard.estimatedLost).toBe(2);
    // Paquet tardif / doublon rejeté.
    expect(guard.accept(3)).toBe(false);
    expect(guard.accept(5)).toBe(false);
    expect(guard.droppedOutOfOrder).toBe(2);
    expect(guard.getLastSeq()).toBe(5);
  });

  it('valide les nouveaux messages de cycle de vie (welcome avec snapshot, vr_ready, vr_inactive, gameover_evt, restart_evt)', () => {
    const state = createSimState(404);
    const snapshot = buildHostSnapshot(state, 1, false, 999);

    const welcome: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'welcome',
      seed: state.seed,
      code: 'ABCD',
      roundId: state.roundId,
      paused: false,
      snapshot,
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(welcome))).toEqual(welcome);

    const ready: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'vr_ready',
      roundId: state.roundId,
      trigger: 'enter_vr',
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(ready))).toEqual(ready);

    const inactive: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'vr_inactive',
      roundId: state.roundId,
      reason: 'hidden',
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(inactive))).toEqual(inactive);

    const inactiveXrHidden: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'vr_inactive',
      roundId: state.roundId,
      reason: 'xr_hidden',
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(inactiveXrHidden))).toEqual(inactiveXrHidden);

    expect(
      decodeProtocolMessage(
        new TextEncoder().encode(
          JSON.stringify({ v: PROTOCOL_VERSION, t: 'vr_inactive', roundId: state.roundId, reason: 'unknown' }),
        ),
      ),
    ).toBeNull();

    const gameOver: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'gameover_evt',
      roundId: state.roundId,
      status: 'defeat',
      lives: 0,
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(gameOver))).toEqual(gameOver);

    const restart: ReliableMessage = {
      v: PROTOCOL_VERSION,
      t: 'restart_evt',
      seed: 505,
      roundId: 2,
      snapshot: { ...snapshot, roundId: 2, seq: 2 },
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(restart))).toEqual(restart);

    // Variantes invalides rejetées.
    expect(
      decodeProtocolMessage(
        encodeProtocolMessage({ v: PROTOCOL_VERSION, t: 'vr_ready', roundId: 0, trigger: 'enter_vr' } as unknown as ReliableMessage),
      ),
    ).toBeNull();
    expect(
      decodeProtocolMessage(
        new TextEncoder().encode(
          JSON.stringify({ v: PROTOCOL_VERSION, t: 'welcome', seed: 1, code: 'ABCD', roundId: 1, paused: false }),
        ),
      ),
    ).toBeNull();
    expect(
      decodeProtocolMessage(
        new TextEncoder().encode(
          JSON.stringify({ v: PROTOCOL_VERSION, t: 'gameover_evt', status: 'defeat' }),
        ),
      ),
    ).toBeNull();
  });

  it('produit des messages valides et réversibles depuis toutes les fabriques hôte', () => {
    const state = createSimState(707, 3);
    const snapshot = buildHostSnapshot(state, 9, false, 4567);

    const messages: ReliableMessage[] = [
      createWelcomeMessage({
        seed: state.seed,
        code: 'WXYZ',
        roundId: state.roundId,
        paused: false,
        snapshot,
      }),
      createRestartEvent({
        seed: 808,
        roundId: 4,
        snapshot: { ...snapshot, roundId: 4, seq: 10 },
      }),
      createPelletEvent({
        pelletIndex: 2,
        collectedCount: 3,
        totalCount: 36,
        energy: 88,
      }),
      createDamageEvent({
        lives: 2,
        knockbackVx: 3.5,
        knockbackVz: -1.5,
        duration: 0.25,
        invincibleSeconds: 2,
      }),
      createFingerEvent({
        cmd: 'down',
        phase: 'telegraph',
        x: 5,
        z: 7,
      }),
      createHostStatus(true, 'background'),
      createHostStatus(false),
      createGameOverEvent({
        roundId: 3,
        status: 'victory',
        lives: 2,
      }),
      createExitEvent(),
    ];

    for (const msg of messages) {
      expect(msg.v).toBe(PROTOCOL_VERSION);
      expect(decodeProtocolMessage(encodeProtocolMessage(msg))).toEqual(msg);
    }
  });
});
