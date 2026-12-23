import { describe, expect, it } from 'vitest';
import { SHY_RETREAT_SPEED } from '../src/sim/constants.ts';
import { createExtrasState } from '../src/sim/extras.ts';
import { createGadgetsState } from '../src/sim/gadgets.ts';
import { createInitialFingerState } from '../src/sim/finger.ts';
import { stepGhosts } from '../src/sim/ghosts.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { isPointInVisionCone } from '../src/sim/vision.ts';
import type { MazeData, SimState } from '../src/sim/types.ts';

function makeOpenArena(): MazeData {
  return {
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
    playerSpawn: { col: 3, row: 5 },
    exitCell: { col: 3, row: 1 },
    ghostSpawns: { stalker: { col: 1, row: 1 }, shy: { col: 3, row: 2 } },
    pelletCells: [],
  };
}

function makeShyState(maze: MazeData): SimState {
  const playerPos = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);
  const shyPos = gridToWorld(maze.ghostSpawns.shy.col, maze.ghostSpawns.shy.row, maze.cellSize);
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
      y: 1.65,
      yaw: 0, // Regarde vers -Z (le Timide est droit devant).
      standingHeight: 1.65,
      crouching: false,
      lives: 3,
      invincibleRemaining: 0,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    },
    finger: createInitialFingerState(),
    ghosts: [{ id: 'shy', kind: 'shy', x: shyPos.x, z: shyPos.z, pinned: false, frozen: false }],
    pellets: [],
    exitUnlocked: false,
    extras: createExtrasState(),
    gadgets: createGadgetsState(maze, 1),
  };
}

describe('Comportement du Timide', () => {
  it('recule doucement lorsqu’il est observé puis fonce dès que le joueur détourne le regard', () => {
    const state = makeShyState(makeOpenArena());
    const shy = state.ghosts[0];
    if (!shy) throw new Error('Timide introuvable');
    const initialZ = shy.z;

    // 1. Joueur regarde droit vers le Timide (yaw = 0 -> -Z).
    stepGhosts(state, 1 / 60);
    expect(shy.frozen).toBe(true);
    expect(initialZ - shy.z).toBeCloseTo(SHY_RETREAT_SPEED / 60, 5);

    // 2. Joueur se retourne (yaw = PI -> +Z) : le Timide n'est plus dans le cône et bouge vite.
    state.player.yaw = Math.PI;
    for (let i = 0; i < 30; i += 1) {
      stepGhosts(state, 1 / 60);
    }
    expect(shy.frozen).toBe(false);
    expect(shy.z - initialZ).toBeGreaterThan(2.0);

    // 3. Joueur se retourne à nouveau face au Timide : il recule à nouveau.
    const zBeforeRetreat = shy.z;
    state.player.yaw = 0;
    for (let i = 0; i < 10; i += 1) {
      stepGhosts(state, 1 / 60);
    }
    expect(shy.frozen).toBe(true);
    expect(zBeforeRetreat - shy.z).toBeCloseTo((SHY_RETREAT_SPEED * 10) / 60, 5);
  });

  it('s’arrête dos au mur, sans jamais avancer vers le joueur qui le regarde', () => {
    const state = makeShyState(makeOpenArena());
    const shy = state.ghosts[0];
    if (!shy) throw new Error('Timide introuvable');
    let previous = Math.hypot(shy.x - state.player.x, shy.z - state.player.z);
    for (let i = 0; i < 600; i += 1) {
      stepGhosts(state, 1 / 60);
      if (!shy.frozen) break;
      const distance = Math.hypot(shy.x - state.player.x, shy.z - state.player.z);
      expect(distance).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = distance;
    }
  });

  it('le doigt lui barre la retraite', () => {
    const state = makeShyState(makeOpenArena());
    const shy = state.ghosts[0];
    if (!shy) throw new Error('Timide introuvable');
    state.finger = { ...state.finger, phase: 'active', x: shy.x, z: shy.z - 1.4 };
    const { z } = shy;
    for (let i = 0; i < 60; i += 1) stepGhosts(state, 1 / 60);
    expect(shy.pinned).toBe(true);
    expect(z - shy.z).toBeLessThan(0.2);
  });

  it('ne recule pas lorsqu’un mur bloque la ligne de vue', () => {
    const maze = makeOpenArena();
    // Place un mur entre le joueur (3,5) et le Timide (3,2).
    maze.cells[3 * maze.cols + 3] = 1;
    const state = makeShyState(maze);
    const shy = state.ghosts[0];
    if (!shy) throw new Error('Timide introuvable');

    expect(isPointInVisionCone(maze, state.player, 0, shy)).toBe(false);
    stepGhosts(state, 1 / 60);
    expect(shy.frozen).toBe(false);
  });
});
