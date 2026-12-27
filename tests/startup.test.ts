import { describe, expect, it } from 'vitest';
import { planWith } from './helpers/levels.ts';
import { applyHostSnapshot, buildHostSnapshot } from '../src/net/protocol.ts';
import { MAX_LIVES, MIN_GHOST_SPAWN_BFS_DISTANCE } from '../src/sim/constants.ts';
import {
  applyRemotePlayerPose,
  createSimState,
  handleFingerCommand,
  markVrConnected,
  markVrReady,
  pauseSimForVrDisconnect,
  stepSimulation,
} from '../src/sim/engine.ts';
import { cellIndex, computeDistanceMap } from '../src/sim/maze.ts';
import {
  applyAuthoritativeWelcome,
  applyDamageEvent,
  applyGameOverEvent,
  applyPeerConnected,
  applySnapshotUpdate,
  createInitialVrHudState,
  deriveVrHudView,
} from '../src/ingame/hudState.ts';

describe('Démarrage conditionné, pause/reprise, cohérence HUD et placement BFS', () => {
  it('gèle totalement la simulation en waiting et ready sur 300 pas', () => {
    const state = createSimState(2026, 1, undefined, planWith(['stalker', 'shy']));
    expect(state.status).toBe('waiting');

    // Place volontairement un fantôme et une pastille sur le joueur.
    const stalker = state.ghosts.find((g) => g.kind === 'stalker');
    const shy = state.ghosts.find((g) => g.kind === 'shy');
    const firstPellet = state.pellets[0];
    if (!stalker || !shy || !firstPellet) {
      throw new Error('Entités initiales introuvables');
    }

    stalker.x = state.player.x;
    stalker.z = state.player.z;
    firstPellet.x = state.player.x;
    firstPellet.z = state.player.z;

    const initialGhosts = state.ghosts.map((g) => ({ x: g.x, z: g.z }));
    const initialPlayer = { x: state.player.x, z: state.player.z, lives: state.player.lives };
    const initialEnergy = state.finger.energy;

    // Tentatives d'actions et 300 pas en état waiting.
    expect(handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z })).toBeNull();
    applyRemotePlayerPose(state, {
      x: state.player.x + 2,
      z: state.player.z + 2,
      y: state.player.y,
      yaw: 1.2,
      standingHeight: state.player.standingHeight,
      crouching: true,
    });

    for (let i = 0; i < 300; i += 1) {
      const evts = stepSimulation(state, 1 / 60);
      expect(evts).toEqual([]);
    }

    expect(state.tick).toBe(0);
    expect(state.elapsedTime).toBe(0);
    expect(state.player.lives).toBe(MAX_LIVES);
    expect(state.player.x).toBe(initialPlayer.x);
    expect(state.player.z).toBe(initialPlayer.z);
    expect(state.finger.energy).toBe(initialEnergy);
    expect(state.finger.phase).toBe('idle');
    expect(state.pellets.every((p) => !p.collected)).toBe(true);
    expect(state.ghosts.map((g) => ({ x: g.x, z: g.z }))).toEqual(initialGhosts);

    // Même comportement tant que le joueur VR est connecté (ready) sans vr_ready.
    expect(markVrConnected(state)).toBe(true);
    expect(state.status).toBe('ready');
    for (let i = 0; i < 300; i += 1) {
      const evts = stepSimulation(state, 1 / 60);
      expect(evts).toEqual([]);
    }
    expect(state.tick).toBe(0);
    expect(state.player.lives).toBe(MAX_LIVES);
    expect(state.pellets.every((p) => !p.collected)).toBe(true);
    expect(state.ghosts.map((g) => ({ x: g.x, z: g.z }))).toEqual(initialGhosts);
  });

  it('ne démarre les fantômes qu’au passage vr_ready -> playing', () => {
    const state = createSimState(4242);
    const initialGhosts = state.ghosts.map((g) => ({ x: g.x, z: g.z }));

    expect(markVrConnected(state)).toBe(true);
    for (let i = 0; i < 60; i += 1) {
      stepSimulation(state, 1 / 60);
    }
    expect(state.tick).toBe(0);
    expect(state.ghosts.map((g) => ({ x: g.x, z: g.z }))).toEqual(initialGhosts);

    expect(markVrReady(state)).toBe(true);
    expect(state.status).toBe('playing');
    expect(markVrReady(state)).toBe(false);

    for (let i = 0; i < 60; i += 1) {
      stepSimulation(state, 1 / 60);
    }

    expect(state.tick).toBe(60);
    const moved = state.ghosts.some((g, i) => {
      const prev = initialGhosts[i];
      return prev !== undefined && (g.x !== prev.x || g.z !== prev.z);
    });
    expect(moved).toBe(true);
  });

  it('met en pause à la déconnexion sans dégâts puis reprend à l’identique à la reconnexion', () => {
    const state = createSimState(9001);
    markVrConnected(state);
    markVrReady(state);

    // Simule une progression en cours : pastilles collectées, 1 vie perdue, énergie entamée.
    const p0 = state.pellets[0];
    const p3 = state.pellets[3];
    if (!p0 || !p3) throw new Error('Pastilles introuvables');
    p0.collected = true;
    p3.collected = true;
    state.player.lives = 2;
    state.player.invincibleRemaining = 0;
    state.finger.phase = 'active';
    state.finger.energy = 55;
    state.tick = 123;
    state.elapsedTime = 2.05;

    const stalker = state.ghosts.find((g) => g.kind === 'stalker');
    if (!stalker) throw new Error('Traqueur introuvable');
    stalker.x = state.player.x;
    stalker.z = state.player.z;

    const snapshotBeforePause = {
      lives: state.player.lives,
      playerX: state.player.x,
      playerZ: state.player.z,
      energy: state.finger.energy,
      collected: state.pellets.map((p) => p.collected),
      ghosts: state.ghosts.map((g) => ({ x: g.x, z: g.z })),
      tick: state.tick,
    };

    // Déconnexion : pause + relâchement du doigt sans perte d'énergie ni réinitialisation.
    expect(pauseSimForVrDisconnect(state)).toBe(true);
    expect(state.status).toBe('waiting');
    expect(state.finger.phase).toBe('idle');
    expect(state.finger.energy).toBe(snapshotBeforePause.energy);

    for (let i = 0; i < 300; i += 1) {
      const evts = stepSimulation(state, 1 / 60);
      expect(evts).toEqual([]);
    }

    expect(state.player.lives).toBe(2);
    expect(state.tick).toBe(snapshotBeforePause.tick);
    expect(state.pellets.map((p) => p.collected)).toEqual(snapshotBeforePause.collected);
    expect(state.ghosts.map((g) => ({ x: g.x, z: g.z }))).toEqual(snapshotBeforePause.ghosts);

    // Reconnexion : welcome transporte l'état exact et reprise via vr_ready.
    expect(markVrConnected(state)).toBe(true);
    const welcomeSnap = applyHostSnapshot(buildHostSnapshot(state, 7, false, 1000), state.pellets.length);
    expect(welcomeSnap.lives).toBe(2);
    expect(welcomeSnap.pelletsCollected[0]).toBe(true);
    expect(welcomeSnap.pelletsCollected[3]).toBe(true);
    expect(welcomeSnap.finger.energy).toBe(55);
    expect(welcomeSnap.player.x).toBeCloseTo(snapshotBeforePause.playerX, 3);
    expect(welcomeSnap.player.z).toBeCloseTo(snapshotBeforePause.playerZ, 3);
    expect(welcomeSnap.status).toBe('ready');

    expect(markVrReady(state)).toBe(true);
    expect(state.status).toBe('playing');
    expect(state.player.lives).toBe(2);
    expect(state.pellets[0]?.collected).toBe(true);
    expect(state.pellets[3]?.collected).toBe(true);
    expect(state.finger.energy).toBe(55);
  });

  it('maintient la cohérence HUD/overlay dans les états attente, en cours et défaite', () => {
    const sim = createSimState(1234, 1);

    // 1. Avant tout snapshot : pas de cœurs trompeurs ni d'overlay Défaite.
    let hud = createInitialVrHudState();
    let view = deriveVrHudView(hud);
    expect(view.hasAuthoritativeState).toBe(false);
    expect(view.lives).toBeNull();
    expect(view.livesText).toBe('—');
    expect(view.gameOverOverlay).toBeNull();

    hud = applyPeerConnected(hud);
    view = deriveVrHudView(hud);
    expect(view.livesText).toBe('—');
    expect(view.gameOverOverlay).toBeNull();

    // 2. Attente (welcome en ready, 3 vies).
    markVrConnected(sim);
    const welcomeSnap = applyHostSnapshot(buildHostSnapshot(sim, 1, false, 100), sim.pellets.length);
    hud = applyAuthoritativeWelcome(hud, sim.roundId, welcomeSnap);
    view = deriveVrHudView(hud);
    expect(view.hasAuthoritativeState).toBe(true);
    expect(view.lives).toBe(3);
    expect(view.livesText).toBe('❤️❤️❤️');
    expect(view.showReadyOverlay).toBe(true);
    expect(view.gameOverOverlay).toBeNull();

    // 3. En cours (2 vies, 5 pastilles).
    markVrReady(sim);
    sim.player.lives = 2;
    for (let i = 0; i < 5; i += 1) {
      const pellet = sim.pellets[i];
      if (pellet) pellet.collected = true;
    }
    const playSnap = applyHostSnapshot(buildHostSnapshot(sim, 2, false, 200), sim.pellets.length);
    hud = applySnapshotUpdate(hud, playSnap);
    view = deriveVrHudView(hud);
    expect(view.lives).toBe(2);
    expect(view.livesText).toBe('❤️❤️🖤');
    expect(view.pelletsCollected).toBe(5);
    expect(view.showReadyOverlay).toBe(false);
    expect(view.gameOverOverlay).toBeNull();

    // 4. Jamais d'overlay Défaite sans gameover_evt pour la partie en cours.
    const defeatSnapWithoutEvent = { ...playSnap, status: 'defeat' as const, lives: 0 };
    hud = applySnapshotUpdate(hud, defeatSnapWithoutEvent);
    expect(deriveVrHudView(hud).gameOverOverlay).toBeNull();

    // Un gameover_evt d'un ancien roundId est ignoré.
    hud = applyGameOverEvent(hud, { roundId: 99, status: 'defeat', lives: 0 });
    expect(deriveVrHudView(hud).gameOverOverlay).toBeNull();

    // 5. Défaite confirmée par gameover_evt : overlay et cœurs atomiquement synchronisés à 0.
    hud = applyDamageEvent(hud, 2);
    hud = applyGameOverEvent(hud, { roundId: sim.roundId, status: 'defeat', lives: 0 });
    view = deriveVrHudView(hud);
    expect(view.gameOverOverlay).toBe('defeat');
    expect(view.lives).toBe(0);
    expect(view.livesText).toBe('🖤🖤🖤');

    // 6. Nouvelle partie (roundId + 1) : efface l'overlay et restaure les 3 vies.
    const nextSim = createSimState(5678, 2);
    markVrConnected(nextSim);
    const nextSnap = applyHostSnapshot(
      buildHostSnapshot(nextSim, 3, false, 300),
      nextSim.pellets.length,
    );
    hud = applyAuthoritativeWelcome(hud, nextSim.roundId, nextSnap);
    view = deriveVrHudView(hud);
    expect(view.gameOverOverlay).toBeNull();
    expect(view.lives).toBe(3);
    expect(view.livesText).toBe('❤️❤️❤️');
    expect(view.showReadyOverlay).toBe(true);
  });

  it('garantit la distance BFS minimale des fantômes sur 50 graines et au moins 3 s de sursis immobile', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const state = createSimState(seed);
      const distMap = computeDistanceMap(
        state.maze.cells,
        state.maze.cols,
        state.maze.rows,
        state.maze.playerSpawn,
      );

      const stalkerDist =
        distMap[
          cellIndex(
            state.maze.ghostSpawns.stalker.col,
            state.maze.ghostSpawns.stalker.row,
            state.maze.cols,
          )
        ] ?? -1;
      const shyDist =
        distMap[
          cellIndex(
            state.maze.ghostSpawns.shy.col,
            state.maze.ghostSpawns.shy.row,
            state.maze.cols,
          )
        ] ?? -1;

      expect(stalkerDist).toBeGreaterThanOrEqual(MIN_GHOST_SPAWN_BFS_DISTANCE);
      expect(shyDist).toBeGreaterThanOrEqual(MIN_GHOST_SPAWN_BFS_DISTANCE);

      markVrConnected(state);
      markVrReady(state);
      for (let step = 0; step < 180; step += 1) {
        const evts = stepSimulation(state, 1 / 60);
        expect(evts.some((e) => e.type === 'player_damaged')).toBe(false);
      }
      expect(state.player.lives).toBe(MAX_LIVES);
    }
  });
});
