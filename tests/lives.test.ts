import { describe, expect, it } from 'vitest';
import { createExtrasState } from '../src/sim/extras.ts';
import { createGadgetsState } from '../src/sim/gadgets.ts';
import { DEFAULT_STANDING_HEIGHT, INVINCIBILITY_SECONDS, MAX_LIVES } from '../src/sim/constants.ts';
import { createSimState, markVrConnected, markVrReady, stepSimulation } from '../src/sim/engine.ts';
import { createInitialFingerState } from '../src/sim/finger.ts';
import { gridToWorld, isWallAtWorld } from '../src/sim/maze.ts';
import type { MazeData, SimState } from '../src/sim/types.ts';

function makeOpenArenaState(): SimState {
  const maze: MazeData = {
    seed: 1,
    cols: 7,
    rows: 7,
    cellSize: 2,
    cells: [
      1, 1, 1, 1, 1, 1, 1,
      1, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 1,
      1, 0, 0, 0, 0, 0, 1,
      1, 1, 1, 1, 1, 1, 1,
    ],
    playerSpawn: { col: 3, row: 3 },
    exitCell: { col: 5, row: 1 },
    ghostSpawns: { stalker: { col: 4, row: 3 }, shy: { col: 1, row: 1 } },
    pelletCells: [],
  };
  const playerPos = gridToWorld(3, 3, maze.cellSize);
  const stalkerPos = gridToWorld(4, 3, maze.cellSize);
  const shyPos = gridToWorld(1, 1, maze.cellSize);
  return {
    seed: 1,
    roundId: 1,
    level: 1,
    poseEpoch: 0,
    tick: 0,
    elapsedTime: 0,
    status: 'playing',
    maze,
    player: {
      x: playerPos.x,
      z: playerPos.z,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
      lives: MAX_LIVES,
      invincibleRemaining: 0,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    },
    finger: createInitialFingerState(),
    ghosts: [
      { id: 'stalker', kind: 'stalker', x: stalkerPos.x, z: stalkerPos.z, pinned: false, frozen: false },
      { id: 'shy', kind: 'shy', x: shyPos.x, z: shyPos.z, pinned: false, frozen: false },
    ],
    pellets: [],
    exitUnlocked: false,
    extras: createExtrasState(),
    gadgets: createGadgetsState(maze, 1),
  };
}

describe('Système de vies, invincibilité et recul', () => {
  it('retire 1 vie au contact, applique invincibilité 2 s + recul, et déclenche la défaite à 0', () => {
    const state = makeOpenArenaState();
    const stalker = state.ghosts.find((g) => g.kind === 'stalker');
    const shy = state.ghosts.find((g) => g.kind === 'shy');
    if (!stalker || !shy) {
      throw new Error('Fantômes initiaux introuvables');
    }
    // Éloigne le Timide pour isoler les contacts du Traqueur.
    shy.x = 3;
    shy.z = 3;

    expect(state.player.lives).toBe(MAX_LIVES);

    // Place le Traqueur juste à droite du joueur (chevauchement).
    stalker.x = state.player.x + 0.1;
    stalker.z = state.player.z;
    const xBefore = state.player.x;

    const events1 = stepSimulation(state, 1 / 60);
    expect(state.player.lives).toBe(2);
    expect(state.player.invincibleRemaining).toBeCloseTo(INVINCIBILITY_SECONDS, 1);
    expect(state.player.knockbackRemaining).toBeGreaterThan(0);
    expect(events1.some((e) => e.type === 'player_damaged')).toBe(true);

    // Les pas suivants appliquent effectivement le recul à l'opposé du fantôme sans traverser de mur.
    for (let i = 0; i < 10; i += 1) {
      stepSimulation(state, 1 / 60);
      expect(isWallAtWorld(state.maze, state.player.x, state.player.z)).toBe(false);
    }
    expect(state.player.x).toBeLessThan(xBefore - 0.5);

    // Pendant les 2 s d'invincibilité, un nouveau contact ne retire pas de vie.
    stalker.x = state.player.x + 0.05;
    stalker.z = state.player.z;
    const eventsInv = stepSimulation(state, 0.5);
    expect(state.player.lives).toBe(2);
    expect(eventsInv.some((e) => e.type === 'player_damaged')).toBe(false);

    // Après expiration de l'invincibilité : -1 vie (1 restante).
    state.player.invincibleRemaining = 0;
    stalker.x = state.player.x + 0.05;
    stalker.z = state.player.z;
    stepSimulation(state, 1 / 60);
    expect(state.player.lives).toBe(1);

    // Troisième contact : 0 vie => défaite immédiate.
    state.player.invincibleRemaining = 0;
    stalker.x = state.player.x + 0.05;
    stalker.z = state.player.z;
    const eventsDefeat = stepSimulation(state, 1 / 60);
    expect(state.player.lives).toBe(0);
    expect(state.status).toBe('defeat');
    expect(eventsDefeat.some((e) => e.type === 'game_over' && e.status === 'defeat')).toBe(true);
  });

  it('ne pousse jamais le joueur dans un mur lors d’un recul sur un labyrinthe réel', () => {
    const state = createSimState(314159);
    markVrConnected(state);
    markVrReady(state);
    const stalker = state.ghosts.find((g) => g.kind === 'stalker');
    if (!stalker) throw new Error('Traqueur introuvable');
    stalker.x = state.player.x + 0.1;
    stalker.z = state.player.z;
    stepSimulation(state, 1 / 60);
    expect(state.player.lives).toBe(MAX_LIVES - 1);
    for (let i = 0; i < 20; i += 1) {
      stepSimulation(state, 1 / 60);
      expect(isWallAtWorld(state.maze, state.player.x, state.player.z)).toBe(false);
    }
  });
});
