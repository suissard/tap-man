import { describe, expect, it } from 'vitest';
import {
  CROUCH_SPEED_MULTIPLIER,
  DEFAULT_STANDING_HEIGHT,
  FINGER_RADIUS,
  FINGER_TELEGRAPH_SECONDS,
  PLAYER_RADIUS,
  PLAYER_WALK_SPEED,
} from '../src/sim/constants.ts';
import { applyFingerCommand, createInitialFingerState, stepFingerAndEnergy } from '../src/sim/finger.ts';
import { stepGhosts } from '../src/sim/ghosts.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { createExtrasState } from '../src/sim/extras.ts';
import { createGadgetsState } from '../src/sim/gadgets.ts';
import { stepPlayerMovement } from '../src/sim/player.ts';
import type { MazeData, SimState } from '../src/sim/types.ts';

function makeCorridorMaze(): MazeData {
  return {
    seed: 1,
    cols: 7,
    rows: 7,
    cellSize: 2,
    cells: [
      1, 1, 1, 1, 1, 1, 1,
      1, 1, 1, 0, 1, 1, 1,
      1, 1, 1, 0, 1, 1, 1,
      1, 1, 1, 0, 1, 1, 1,
      1, 1, 1, 0, 1, 1, 1,
      1, 1, 1, 0, 1, 1, 1,
      1, 1, 1, 1, 1, 1, 1,
    ],
    playerSpawn: { col: 3, row: 5 },
    exitCell: { col: 3, row: 1 },
    ghostSpawns: { stalker: { col: 3, row: 1 }, shy: { col: 3, row: 2 } },
    pelletCells: [],
  };
}

describe('Doigt géant et accroupissement', () => {
  it('respecte le préavis par défaut (0,2 s) avant de devenir actif', () => {
    const finger = createInitialFingerState();
    applyFingerCommand(finger, { type: 'down', x: 7, z: 7 });
    expect(finger.phase).toBe('telegraph');

    stepFingerAndEnergy(finger, FINGER_TELEGRAPH_SECONDS - 0.05);
    expect(finger.phase).toBe('telegraph');

    stepFingerAndEnergy(finger, 0.06);
    expect(finger.phase).toBe('active');
  });

  it('bloque Le Traqueur en barrage et retient Le Timide observé', () => {
    const maze = makeCorridorMaze();
    const playerPos = gridToWorld(3, 5, maze.cellSize);
    const fingerPos = gridToWorld(3, 3, maze.cellSize);
    const stalkerPos = gridToWorld(3, 1, maze.cellSize);
    const shyPos = gridToWorld(3, 2, maze.cellSize);

    const state: SimState = {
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
        lives: 3,
        invincibleRemaining: 0,
        knockbackRemaining: 0,
        knockbackVx: 0,
        knockbackVz: 0,
      },
      finger: {
        phase: 'active',
        x: fingerPos.x,
        z: fingerPos.z,
        telegraphElapsed: FINGER_TELEGRAPH_SECONDS,
        overheatRemaining: 0,
        energy: 100,
      },
      ghosts: [
        { id: 'stalker', kind: 'stalker', x: stalkerPos.x, z: stalkerPos.z, pinned: false, frozen: false },
        { id: 'shy', kind: 'shy', x: shyPos.x, z: shyPos.z, pinned: false, frozen: false },
      ],
      pellets: [],
      exitUnlocked: false,
      extras: createExtrasState(),
      gadgets: createGadgetsState(maze, 1),
    };

    // Observé, le Timide voudrait reculer : le doigt posé derrière lui le retient.
    state.finger.x = shyPos.x;
    state.finger.z = shyPos.z - 1.3;
    stepGhosts(state, 1 / 60);
    const shy = state.ghosts[1];
    if (!shy) throw new Error('Timide introuvable');
    expect(shy.frozen).toBe(true);
    expect(shy.pinned).toBe(true);

    // Place maintenant le doigt en barrage entre le Traqueur et le joueur.
    state.finger.x = fingerPos.x;
    state.finger.z = fingerPos.z;
    const stalker = state.ghosts[0];
    if (!stalker) throw new Error('Traqueur introuvable');
    for (let i = 0; i < 240; i += 1) {
      stepGhosts(state, 1 / 60);
    }
    expect(stalker.z).toBeLessThan(fingerPos.z);
    expect(stalker.pinned).toBe(true);
  });

  it('barre le passage au joueur, debout comme accroupi (vitesse -40 %)', () => {
    const maze = makeCorridorMaze();
    const startPos = gridToWorld(3, 5, maze.cellSize);
    const fingerPos = gridToWorld(3, 3, maze.cellSize);

    const finger = {
      phase: 'active' as const,
      x: fingerPos.x,
      z: fingerPos.z,
      telegraphElapsed: FINGER_TELEGRAPH_SECONDS,
      overheatRemaining: 0,
      energy: 100,
    };

    let standing = {
      x: startPos.x,
      z: startPos.z,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
      lives: 3,
      invincibleRemaining: 0,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    };

    // Debout : ne peut pas dépasser le barrage.
    for (let i = 0; i < 180; i += 1) {
      standing = stepPlayerMovement(
        standing,
        { moveForward: 1, moveRight: 0, yaw: 0, headHeight: DEFAULT_STANDING_HEIGHT },
        maze,
        finger,
        1 / 60,
      );
    }
    expect(standing.crouching).toBe(false);
    expect(standing.z).toBeGreaterThan(fingerPos.z);

    // Accroupi (<= 70 %) : plus lent de 40 %, et bloqué lui aussi.
    let crouched = { ...standing, z: startPos.z };
    const crouchHeight = DEFAULT_STANDING_HEIGHT * 0.65;
    crouched = stepPlayerMovement(
      crouched,
      { moveForward: 1, moveRight: 0, yaw: 0, headHeight: crouchHeight },
      maze,
      finger,
      0.1,
    );
    expect(crouched.crouching).toBe(true);
    const expectedDist = PLAYER_WALK_SPEED * CROUCH_SPEED_MULTIPLIER * 0.1;
    expect(startPos.z - crouched.z).toBeCloseTo(expectedDist, 4);

    for (let i = 0; i < 240; i += 1) {
      crouched = stepPlayerMovement(
        crouched,
        { moveForward: 1, moveRight: 0, yaw: 0, headHeight: crouchHeight },
        maze,
        finger,
        1 / 60,
      );
    }
    expect(crouched.z).toBeCloseTo(fingerPos.z + FINGER_RADIUS + PLAYER_RADIUS, 1);
  });
});
