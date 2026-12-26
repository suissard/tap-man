import { describe, expect, it } from 'vitest';
import {
  applyHostSnapshot,
  buildHostSnapshot,
  decodeProtocolMessage,
  encodeProtocolMessage,
  type HostSnapshotPacket,
} from '../src/net/protocol.ts';
import * as C from '../src/sim/constants.ts';
import { createSimState, handleFingerCommand, markVrConnected, markVrReady, stepSimulation } from '../src/sim/engine.ts';
import { getFingerRadius } from '../src/sim/finger.ts';
import { stepGhosts } from '../src/sim/ghosts.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { resolveCircleFingerCollision } from '../src/sim/player.ts';
import { RemotePoseGate } from '../src/sim/poseGate.ts';
import {
  DEFAULT_TUNING,
  GHOST_SPEED_KEYS,
  MAX_TUNING_FINGER_RADIUS,
  MAX_TUNING_FINGER_TELEGRAPH,
  MAX_TUNING_LIVES,
  MIN_TUNING_FINGER_RADIUS,
  MIN_TUNING_FINGER_TELEGRAPH,
  MIN_TUNING_LIVES,
  TUNING_STORAGE_KEY,
  cloneTuning,
  getSpeedBounds,
  isTuningEqual,
  isValidTuning,
  loadTuning,
  sanitizeTuning,
  saveTuning,
  type Tuning,
  type TuningStorage,
} from '../src/sim/tuning.ts';
import type { MazeData, SimState } from '../src/sim/types.ts';
import {
  applyAuthoritativeWelcome,
  applyDamageEvent,
  applySnapshotUpdate,
  createInitialVrHudState,
  deriveVrHudView,
} from '../src/ingame/hudState.ts';
import { deriveXrHudRenderData, formatLivesReadout } from '../src/ingame/xrHudModel.ts';

class MemoryStorage implements TuningStorage {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

function makeOpenArena(): MazeData {
  return {
    seed: 1,
    cols: 11,
    rows: 7,
    cellSize: 2,
    cells: [
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    ],
    playerSpawn: { col: 9, row: 3 },
    exitCell: { col: 1, row: 1 },
    ghostSpawns: { stalker: { col: 1, row: 3 }, shy: { col: 1, row: 5 } },
    pelletCells: [],
  };
}

function makeControlledState(tuning: Tuning): SimState {
  const state = createSimState(42, 1, 1, tuning);
  const maze = makeOpenArena();
  const playerPos = gridToWorld(9, 3, maze.cellSize);
  const stalkerPos = gridToWorld(1, 3, maze.cellSize);
  state.maze = maze;
  state.status = 'playing';
  state.player.x = playerPos.x;
  state.player.z = playerPos.z;
  state.ghosts = [
    {
      id: 'stalker',
      kind: 'stalker',
      x: stalkerPos.x,
      z: stalkerPos.z,
      pinned: false,
      frozen: false,
      homeX: stalkerPos.x,
      homeZ: stalkerPos.z,
    },
  ];
  state.pellets = [];
  return state;
}

describe('1. Non-régression des valeurs par défaut (DEFAULT_TUNING)', () => {
  it('reproduit exactement chaque constante de src/sim/constants.ts', () => {
    expect(DEFAULT_TUNING.lives).toBe(C.MAX_LIVES);
    expect(DEFAULT_TUNING.fingerRadius).toBe(C.FINGER_RADIUS);
    expect(DEFAULT_TUNING.fingerTelegraphSeconds).toBe(C.FINGER_TELEGRAPH_SECONDS);
    expect(DEFAULT_TUNING.fingerTelegraphSeconds).toBe(0.2);
    expect(DEFAULT_TUNING.playerWalkSpeed).toBe(C.PLAYER_WALK_SPEED);

    expect(DEFAULT_TUNING.ghostSpeeds.stalker).toBe(C.STALKER_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.shy).toBe(C.SHY_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.crawler).toBe(C.CRAWLER_SPEED_STRAIGHT);
    expect(DEFAULT_TUNING.ghostSpeeds.electric).toBe(C.ELECTRIC_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.specter).toBe(C.SPECTER_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.balloon).toBe(C.BALLOON_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.blind).toBe(C.BLIND_ALERT_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.mimic).toBe(C.MIMIC_ATTACK_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.thief).toBe(C.THIEF_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.twin).toBe(C.TWIN_RUSH_SPEED);
    expect(DEFAULT_TUNING.ghostSpeeds.power).toBe(C.POWER_GHOST_SPEED_MULTIPLIER);
    expect(isValidTuning(DEFAULT_TUNING)).toBe(true);
  });
});

describe('2. sanitizeTuning — robustesse, bornes et absence d’exception', () => {
  it('retourne DEFAULT_TUNING pour les entrées vides, null, primitives ou tableaux', () => {
    for (const bad of [undefined, null, {}, [], '', 'invalid', 42, true, NaN, Infinity]) {
      const sanitized = sanitizeTuning(bad);
      expect(isValidTuning(sanitized)).toBe(true);
      expect(isTuningEqual(sanitized, DEFAULT_TUNING)).toBe(true);
    }
  });

  it('borne les valeurs négatives, trop grandes, décimales et rejette NaN / Infinity / chaînes numériques / champs inconnus', () => {
    const weird = {
      lives: -5,
      fingerRadius: 99,
      playerWalkSpeed: Number.NaN,
      unknownField: 'pirate',
      ghostSpeeds: {
        stalker: -10,
        shy: Number.POSITIVE_INFINITY,
        crawler: Number.NEGATIVE_INFINITY,
        electric: '5.5',
        specter: '0.1',
        balloon: 100,
        blind: 0,
        mimic: 3.4,
        thief: null,
        extraGhost: 999,
      },
    };

    const sanitized = sanitizeTuning(weird);
    expect(isValidTuning(sanitized)).toBe(true);
    expect(sanitized.lives).toBe(MIN_TUNING_LIVES);
    expect(sanitized.fingerRadius).toBe(MAX_TUNING_FINGER_RADIUS);
    expect(sanitized.playerWalkSpeed).toBe(DEFAULT_TUNING.playerWalkSpeed);
    expect('unknownField' in sanitized).toBe(false);
    expect('extraGhost' in sanitized.ghostSpeeds).toBe(false);

    expect(sanitized.ghostSpeeds.stalker).toBe(getSpeedBounds(C.STALKER_SPEED).min);
    expect(sanitized.ghostSpeeds.shy).toBe(DEFAULT_TUNING.ghostSpeeds.shy);
    expect(sanitized.ghostSpeeds.crawler).toBe(DEFAULT_TUNING.ghostSpeeds.crawler);
    // Chaînes numériques ignorées au profit des valeurs par défaut (jamais d'exception).
    expect(sanitized.ghostSpeeds.electric).toBe(DEFAULT_TUNING.ghostSpeeds.electric);
    expect(sanitized.ghostSpeeds.specter).toBe(DEFAULT_TUNING.ghostSpeeds.specter);
    expect(sanitized.ghostSpeeds.balloon).toBe(getSpeedBounds(C.BALLOON_SPEED).max);
    expect(sanitized.ghostSpeeds.blind).toBe(getSpeedBounds(C.BLIND_ALERT_SPEED).min);
    expect(sanitized.ghostSpeeds.mimic).toBe(3.4);
    expect(sanitized.ghostSpeeds.thief).toBe(DEFAULT_TUNING.ghostSpeeds.thief);
    expect(sanitized.ghostSpeeds.twin).toBe(DEFAULT_TUNING.ghostSpeeds.twin);
    expect(sanitized.ghostSpeeds.power).toBe(DEFAULT_TUNING.ghostSpeeds.power);
  });

  it('arrondit les vies décimales et conserve un objet partiel valide', () => {
    const partial = sanitizeTuning({
      lives: 4.6,
      fingerRadius: 0.2,
      fingerTelegraphSeconds: 2.5,
      ghostSpeeds: { stalker: 4.8 },
    });
    expect(partial.lives).toBe(MAX_TUNING_LIVES);
    expect(partial.fingerRadius).toBe(MIN_TUNING_FINGER_RADIUS);
    expect(partial.fingerTelegraphSeconds).toBe(MAX_TUNING_FINGER_TELEGRAPH);
    expect(partial.ghostSpeeds.stalker).toBe(4.8);
    expect(partial.playerWalkSpeed).toBe(DEFAULT_TUNING.playerWalkSpeed);

    expect(sanitizeTuning({ fingerTelegraphSeconds: 0.001 }).fingerTelegraphSeconds).toBe(
      MIN_TUNING_FINGER_TELEGRAPH,
    );
    expect(sanitizeTuning({ fingerTelegraphSeconds: Number.NaN }).fingerTelegraphSeconds).toBe(0.2);
  });
});

describe('3. Persistance locale (loadTuning / saveTuning)', () => {
  it('sauvegarde puis recharge un Tuning personnalisé à l’identique sous la clé versionnée', () => {
    const storage = new MemoryStorage();
    const custom: Tuning = {
      ...cloneTuning(DEFAULT_TUNING),
      lives: 5,
      fingerRadius: 1.45,
      playerWalkSpeed: 5.2,
      ghostSpeeds: {
        ...DEFAULT_TUNING.ghostSpeeds,
        stalker: 4.2,
        specter: 0.8,
      },
    };

    expect(saveTuning(custom, storage)).toBe(true);
    expect(storage.data.has(TUNING_STORAGE_KEY)).toBe(true);
    const loaded = loadTuning(storage);
    expect(loaded).toEqual(custom);
  });

  it('se replie silencieusement si le stockage lève QuotaExceeded ou contient du JSON corrompu', () => {
    const throwingStorage: TuningStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      },
    };

    expect(() => saveTuning(DEFAULT_TUNING, throwingStorage)).not.toThrow();
    expect(saveTuning(DEFAULT_TUNING, throwingStorage)).toBe(false);
    expect(() => loadTuning(throwingStorage)).not.toThrow();
    expect(loadTuning(throwingStorage)).toEqual(DEFAULT_TUNING);

    const corruptStorage = new MemoryStorage();
    corruptStorage.setItem(TUNING_STORAGE_KEY, '{json-corrompu');
    expect(loadTuning(corruptStorage)).toEqual(DEFAULT_TUNING);
    expect(loadTuning(null)).toEqual(DEFAULT_TUNING);
  });
});

describe('4. Le moteur respecte les réglages (vies, rayon du doigt, vitesse joueur)', () => {
  it('avec lives = 1, une seule touche met fin à la partie', () => {
    const state = makeControlledState({ ...cloneTuning(DEFAULT_TUNING), lives: 1 });
    const stalker = state.ghosts[0];
    if (!stalker) throw new Error('Rôdeur introuvable');
    expect(state.player.lives).toBe(1);

    stalker.x = state.player.x + 0.05;
    stalker.z = state.player.z;
    const events = stepSimulation(state, 1 / 60);
    expect(state.player.lives).toBe(0);
    expect(state.status).toBe('defeat');
    expect(events).toContainEqual({ type: 'game_over', status: 'defeat' });
  });

  it('avec lives = 5, il faut exactement cinq touches pour perdre', () => {
    const state = makeControlledState({ ...cloneTuning(DEFAULT_TUNING), lives: 5 });
    const stalker = state.ghosts[0];
    if (!stalker) throw new Error('Rôdeur introuvable');
    expect(state.player.lives).toBe(5);

    for (let hit = 1; hit <= 4; hit += 1) {
      state.player.invincibleRemaining = 0;
      state.player.knockbackRemaining = 0;
      stalker.x = state.player.x + 0.05;
      stalker.z = state.player.z;
      stepSimulation(state, 1 / 60);
      expect(state.player.lives).toBe(5 - hit);
      expect(state.status).toBe('playing');
    }

    state.player.invincibleRemaining = 0;
    state.player.knockbackRemaining = 0;
    stalker.x = state.player.x + 0.05;
    stalker.z = state.player.z;
    const finalEvents = stepSimulation(state, 1 / 60);
    expect(state.player.lives).toBe(0);
    expect(state.status).toBe('defeat');
    expect(finalEvents).toContainEqual({ type: 'game_over', status: 'defeat' });
  });

  it('doubler fingerRadius double le rayon effectif et la zone de collision du doigt', () => {
    const smallState = makeControlledState({ ...cloneTuning(DEFAULT_TUNING), fingerRadius: 0.7 });
    const doubleState = makeControlledState({ ...cloneTuning(DEFAULT_TUNING), fingerRadius: 1.4 });

    expect(getFingerRadius(smallState.finger)).toBeCloseTo(0.7, 5);
    expect(getFingerRadius(doubleState.finger)).toBeCloseTo(1.4, 5);
    expect(getFingerRadius(doubleState.finger)).toBeCloseTo(
      getFingerRadius(smallState.finger) * 2,
      5,
    );

    // Après un pas de simulation, stepExtras conserve le rayon réglé (sans écraser avec la constante).
    stepSimulation(doubleState, 1 / 60);
    expect(getFingerRadius(doubleState.finger)).toBeCloseTo(1.4, 5);

    // Résolution de collision : un point à 1,4 m du centre du doigt est libre pour r=0,7 mais bloqué pour r=1,4.
    smallState.finger.phase = 'active';
    smallState.finger.x = 10;
    smallState.finger.z = 6;
    doubleState.finger.phase = 'active';
    doubleState.finger.x = 10;
    doubleState.finger.z = 6;

    const smallRes = resolveCircleFingerCollision(11.4, 6, C.PLAYER_RADIUS, smallState.finger);
    const doubleRes = resolveCircleFingerCollision(11.4, 6, C.PLAYER_RADIUS, doubleState.finger);
    expect(smallRes.blocked).toBe(false);
    expect(doubleRes.blocked).toBe(true);
    expect(doubleRes.x - doubleState.finger.x).toBeCloseTo(1.4 + C.PLAYER_RADIUS, 5);
  });

  it('applique playerWalkSpeed dans stepSimulation et dans RemotePoseGate', () => {
    const baseState = makeControlledState(cloneTuning(DEFAULT_TUNING));
    const fastState = makeControlledState({
      ...cloneTuning(DEFAULT_TUNING),
      playerWalkSpeed: DEFAULT_TUNING.playerWalkSpeed * 2,
    });

    // Déplacement vers -X (yaw = +PI/2) dans l'arène ouverte.
    const input = { moveForward: 1, moveRight: 0, yaw: Math.PI / 2, headHeight: 1.65 };
    const baseStartX = baseState.player.x;
    const fastStartX = fastState.player.x;

    for (let i = 0; i < 30; i += 1) {
      stepSimulation(baseState, 1 / 60, input);
      stepSimulation(fastState, 1 / 60, input);
    }

    const baseDist = baseStartX - baseState.player.x;
    const fastDist = fastStartX - fastState.player.x;
    expect(fastDist / baseDist).toBeCloseTo(2, 2);

    // RemotePoseGate crédite le budget selon playerWalkSpeed (pas la constante).
    const gate = new RemotePoseGate();
    const gateState = makeControlledState({
      ...cloneTuning(DEFAULT_TUNING),
      playerWalkSpeed: DEFAULT_TUNING.playerWalkSpeed * 2,
    });
    const pose0 = {
      x: gateState.player.x,
      z: gateState.player.z,
      y: 1.65,
      yaw: Math.PI / 2,
      standingHeight: 1.65,
      crouching: false,
    };
    expect(gate.submit(gateState, pose0, 0, 1000)).toBe('accepted');
    // En 1 s à 2× vitesse (7,6 m/s), un pas de 7 m reste accepté.
    const verdict = gate.submit(gateState, { ...pose0, x: pose0.x - 7.0 }, 0, 2000);
    expect(verdict).toBe('accepted');
  });

  it('respecte fingerTelegraphSeconds de manière déterministe (1,0 s lent vs 0,05 s quasi immédiat)', () => {
    const slow = makeControlledState({
      ...cloneTuning(DEFAULT_TUNING),
      fingerTelegraphSeconds: 1.0,
    });
    const fast = makeControlledState({
      ...cloneTuning(DEFAULT_TUNING),
      fingerTelegraphSeconds: 0.05,
    });

    // Le joueur s'écarte : le doigt ne se pose jamais sur lui.
    for (const state of [slow, fast]) {
      handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
      state.player.x += 100;
    }

    // Après 0,05 s (3 pas à 60 Hz = 0,05 s exact) : fast est actif, slow reste en préavis.
    for (let i = 0; i < 3; i += 1) {
      stepSimulation(slow, 1 / 60);
      stepSimulation(fast, 1 / 60);
    }
    expect(fast.finger.phase).toBe('active');
    expect(slow.finger.phase).toBe('telegraph');

    // Jusqu'à 0,95 s (54 pas supplémentaires, total 57/60 = 0,95 s) : slow toujours en préavis.
    for (let i = 0; i < 54; i += 1) {
      stepSimulation(slow, 1 / 60);
    }
    expect(slow.finger.phase).toBe('telegraph');

    // À 1,0 s (3 pas de plus = 60/60 = 1,0 s) : slow devient actif.
    const eventsAtOneSec = [];
    for (let i = 0; i < 3; i += 1) {
      eventsAtOneSec.push(...stepSimulation(slow, 1 / 60));
    }
    expect(slow.finger.phase).toBe('active');
    expect(eventsAtOneSec.filter((e) => e.type === 'finger_appear')).toHaveLength(1);
  });
});

describe('5. Vitesses des fantômes — mesure déterministe', () => {
  it('avec ghostSpeeds.stalker = 2×, le rôdeur parcourt ~2× la distance sur un état identique', () => {
    const baseState = makeControlledState(cloneTuning(DEFAULT_TUNING));
    const fastTuning = cloneTuning(DEFAULT_TUNING);
    fastTuning.ghostSpeeds.stalker = DEFAULT_TUNING.ghostSpeeds.stalker * 2;
    const fastState = makeControlledState(fastTuning);

    const baseGhost = baseState.ghosts[0];
    const fastGhost = fastState.ghosts[0];
    if (!baseGhost || !fastGhost) throw new Error('Rôdeur introuvable');
    const baseStartX = baseGhost.x;
    const fastStartX = fastGhost.x;

    // 1 seconde exacte à 60 Hz dans le couloir dégagé de 16 m.
    for (let i = 0; i < 60; i += 1) {
      stepGhosts(baseState, 1 / 60);
      stepGhosts(fastState, 1 / 60);
    }

    const baseDist = baseGhost.x - baseStartX;
    const fastDist = fastGhost.x - fastStartX;
    expect(baseDist).toBeCloseTo(C.STALKER_SPEED, 2);
    expect(fastDist).toBeCloseTo(C.STALKER_SPEED * 2, 2);
    expect(fastDist / baseDist).toBeCloseTo(2, 2);
  });

  it('met à l’échelle les vitesses secondaires (Ballon au-delà de l’ancien plafond, Spectre en fuite)', () => {
    const fastBalloon = cloneTuning(DEFAULT_TUNING);
    fastBalloon.ghostSpeeds.balloon = C.BALLOON_SPEED * 2; // 4,2 m/s (> BALLOON_MAX_SPEED par défaut = 3,2)
    const state = makeControlledState(fastBalloon);
    const balloon = {
      id: 'balloon',
      kind: 'balloon' as const,
      x: gridToWorld(1, 3, 2).x,
      z: gridToWorld(1, 3, 2).z,
      pinned: false,
      frozen: false,
    };
    state.ghosts = [balloon];
    const startX = balloon.x;
    for (let i = 0; i < 60; i += 1) stepGhosts(state, 1 / 60);
    expect(balloon.x - startX).toBeCloseTo(C.BALLOON_SPEED * 2, 2);
  });
});

describe('6. Snapshot réseau et HUD casque', () => {
  it('transporte le Tuning à travers buildHostSnapshot → encode → decode → applyHostSnapshot', () => {
    const custom: Tuning = {
      lives: 5,
      fingerRadius: 1.5,
      fingerTelegraphSeconds: 0.65,
      playerWalkSpeed: 5.5,
      ghostSpeeds: {
        stalker: 4.8,
        shy: 2.3,
        crawler: 4.5,
        electric: 3.1,
        specter: 2.0,
        balloon: 3.0,
        blind: 4.0,
        mimic: 2.5,
        thief: 3.5,
        twin: 3.8,
        power: 0.5,
      },
    };

    const sim = createSimState(2026, 2, 1, custom);
    markVrConnected(sim);
    markVrReady(sim);
    const packet = buildHostSnapshot(sim, 7, false, 1234);
    const decoded = decodeProtocolMessage(encodeProtocolMessage(packet)) as HostSnapshotPacket | null;
    if (!decoded) throw new Error('Snapshot décodé nul');
    expect(decoded.tuning).toEqual(custom);
    expect(decoded.finger.radius).toBe(1.5);
    expect(decoded.lives).toBe(5);

    const synced = applyHostSnapshot(decoded, sim.pellets.length);
    expect(synced.tuning).toEqual(custom);
    expect(synced.lives).toBe(5);

    // Un snapshot avec tuning hors bornes est rejeté sans exception.
    const badPacket = { ...packet, tuning: { ...custom, lives: 99 } };
    expect(
      decodeProtocolMessage(new TextEncoder().encode(JSON.stringify(badPacket))),
    ).toBeNull();
    const badTelegraph = { ...packet, tuning: { ...custom, fingerTelegraphSeconds: 5 } };
    expect(
      decodeProtocolMessage(new TextEncoder().encode(JSON.stringify(badTelegraph))),
    ).toBeNull();
    const missingTuning = { ...packet } as Record<string, unknown>;
    delete missingTuning.tuning;
    expect(
      decodeProtocolMessage(new TextEncoder().encode(JSON.stringify(missingTuning))),
    ).toBeNull();
  });

  it('affiche le bon nombre de cœurs sur le HUD VR et dans le HUD 3D XR (5 vies et 1 vie)', () => {
    const sim5 = createSimState(99, 1, 1, { ...cloneTuning(DEFAULT_TUNING), lives: 5 });
    const snap5 = applyHostSnapshot(buildHostSnapshot(sim5, 1, false, 100), sim5.pellets.length);
    let hud = applyAuthoritativeWelcome(createInitialVrHudState(), sim5.roundId, snap5);

    let view = deriveVrHudView(hud);
    expect(view.lives).toBe(5);
    expect(view.maxLives).toBe(5);
    expect(view.livesText).toBe('❤️❤️❤️❤️❤️');

    const xrData = deriveXrHudRenderData(view, {
      hostPaused: false,
      crouching: false,
      networkLabel: 'OK',
      comfortLevelLabel: 'Confort : Moyen',
      fingerAlert: null,
    });
    expect(xrData.maxLives).toBe(5);
    expect(formatLivesReadout(xrData.lives, xrData.maxLives)).toBe('5 / 5');

    // Après 2 touches, 3 cœurs rouges + 2 cœurs noirs.
    hud = applyDamageEvent(hud, 3);
    view = deriveVrHudView(hud);
    expect(view.livesText).toBe('❤️❤️❤️🖤🖤');

    // Snapshot avec 4 vies (ne doit plus être borné à 3 !).
    sim5.player.lives = 4;
    const snap4 = applyHostSnapshot(buildHostSnapshot(sim5, 2, false, 200), sim5.pellets.length);
    hud = applySnapshotUpdate(hud, snap4);
    expect(deriveVrHudView(hud).livesText).toBe('❤️❤️❤️❤️🖤');

    // Partie à 1 vie : 1 seul cœur.
    const sim1 = createSimState(100, 2, 1, { ...cloneTuning(DEFAULT_TUNING), lives: 1 });
    const snap1 = applyHostSnapshot(buildHostSnapshot(sim1, 1, false, 300), sim1.pellets.length);
    const hud1 = applyAuthoritativeWelcome(createInitialVrHudState(), sim1.roundId, snap1);
    expect(deriveVrHudView(hud1).livesText).toBe('❤️');
    expect(GHOST_SPEED_KEYS.length).toBeGreaterThanOrEqual(10);
  });
});
