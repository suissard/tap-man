import { describe, expect, it } from 'vitest';
import { FULL_PLAN } from './helpers/levels.ts';
import {
  MAX_PROTOCOL_ABS_YAW,
  MAX_PROTOCOL_GHOSTS,
  MAX_PROTOCOL_PELLETS,
  MAX_PROTOCOL_SEQ,
  PROTOCOL_VERSION,
  SequenceGuard,
  applyHostSnapshot,
  buildHostSnapshot,
  createDamageEvent,
  createExitEvent,
  createFingerCueEvent,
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
      createFingerCueEvent({
        kind: 'appear',
        x: 5,
        z: 7,
      }),
      createFingerCueEvent({
        kind: 'retract',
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

  it('rejette sans lever les paquets hors bornes sémantiques et accepte les snapshots complets', () => {
    const enc = new TextEncoder();
    const state = createSimState(2026, 1, undefined, FULL_PLAN);
    const fullSnap = buildHostSnapshot(state, 1, false, 1000);
    // Un niveau complet (7 fantômes, le maximum de `planLevel`) doit rester accepté.
    expect(fullSnap.ghosts.length).toBe(7);
    expect(decodeProtocolMessage(encodeProtocolMessage(fullSnap))).toEqual(fullSnap);

    // 10 000 fantômes et MAX_PROTOCOL_GHOSTS + 1 rejetés sans lever.
    const oneGhost = fullSnap.ghosts[0];
    if (!oneGhost) throw new Error('Fantôme manquant');
    const hugeGhosts = { ...fullSnap, ghosts: Array.from({ length: 10000 }, () => oneGhost) };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify(hugeGhosts)))).toBeNull();
    const tooManyGhosts = {
      ...fullSnap,
      ghosts: Array.from({ length: MAX_PROTOCOL_GHOSTS + 1 }, () => oneGhost),
    };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify(tooManyGhosts)))).toBeNull();

    // pelletsMask de 1 Mo, trop long ou non hexadécimal rejetés.
    const hugeMask = { ...fullSnap, pelletsMask: 'f'.repeat(1024 * 1024) };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify(hugeMask)))).toBeNull();
    const tooLongMask = {
      ...fullSnap,
      pelletsTotal: 36,
      pelletsMask: 'f'.repeat(Math.ceil(36 / 4) + 1),
    };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify(tooLongMask)))).toBeNull();
    const badHexMask = { ...fullSnap, pelletsTotal: 4, pelletsMask: 'z' };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify(badHexMask)))).toBeNull();
    // decodePelletsMask borne également la lecture directe.
    expect(decodePelletsMask('f'.repeat(1000), 8)).toHaveLength(8);

    // pellet_evt : pelletIndex négatif, décimal ou hors bornes, et totalCount = 1e9 rejetés.
    const basePellet = { v: PROTOCOL_VERSION, t: 'pellet_evt', collectedCount: 1, totalCount: 36, energy: 50 };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...basePellet, pelletIndex: -1 })))).toBeNull();
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...basePellet, pelletIndex: 1.5 })))).toBeNull();
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...basePellet, pelletIndex: 36 })))).toBeNull();
    expect(
      decodeProtocolMessage(
        enc.encode(JSON.stringify({ ...basePellet, pelletIndex: 0, totalCount: 1e9 })),
      ),
    ).toBeNull();
    expect(
      decodeProtocolMessage(
        enc.encode(
          JSON.stringify({ ...basePellet, pelletIndex: 0, totalCount: MAX_PROTOCOL_PELLETS + 1 }),
        ),
      ),
    ).toBeNull();
    expect(
      decodeProtocolMessage(enc.encode(JSON.stringify({ ...basePellet, pelletIndex: 0 }))),
    ).not.toBeNull();

    // movedPellets avec indice hors [0, pelletsTotal) rejeté.
    const badMoved = { ...fullSnap, movedPellets: [[-1, 2, 2]] };
    expect(decodeProtocolMessage(enc.encode(JSON.stringify(badMoved)))).toBeNull();

    // yaw et seq hors bornes rejetés sur la pose VR.
    const validPose: VrPosePacket = {
      v: PROTOCOL_VERSION,
      t: 'p',
      seq: 1,
      x: 3,
      z: 3,
      y: 1.6,
      yaw: 0.5,
      standingHeight: 1.65,
      crouching: false,
      epoch: 0,
    };
    expect(decodeProtocolMessage(encodeProtocolMessage(validPose))).toEqual(validPose);
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...validPose, yaw: MAX_PROTOCOL_ABS_YAW + 1 })))).toBeNull();
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...validPose, yaw: -100 })))).toBeNull();
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...validPose, seq: -1 })))).toBeNull();
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...validPose, seq: 1.5 })))).toBeNull();
    expect(decodeProtocolMessage(enc.encode(JSON.stringify({ ...validPose, seq: MAX_PROTOCOL_SEQ + 1 })))).toBeNull();
  });
});
