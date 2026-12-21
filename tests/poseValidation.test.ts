import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STANDING_HEIGHT,
  NETWORK_SYNC_INTERVAL,
  PLAYER_RADIUS,
  PLAYER_WALK_SPEED,
} from '../src/sim/constants.ts';
import {
  applyRemotePlayerPose,
  createSimState,
  markVrConnected,
  markVrReady,
  stepSimulation,
} from '../src/sim/engine.ts';
import { generateMaze, gridToWorld, resolveCircleWallCollision } from '../src/sim/maze.ts';
import {
  MAX_STANDING_HEIGHT,
  REMOTE_POSE_SPEED_TOLERANCE,
  acceptRemotePose,
  clampToPlayableArea,
  segmentCrossesWall,
} from '../src/sim/poseValidation.ts';
import type { MazeData, RemotePlayerPose } from '../src/sim/types.ts';

function makeOpenMaze(): MazeData {
  return {
    seed: 1,
    cols: 15,
    rows: 15,
    cellSize: 2,
    cells: Array.from({ length: 15 * 15 }, (_, idx) => {
      const col = idx % 15;
      const row = Math.floor(idx / 15);
      return col === 0 || row === 0 || col === 14 || row === 14 ? 1 : 0;
    }),
    playerSpawn: { col: 1, row: 7 },
    exitCell: { col: 13, row: 7 },
    ghostSpawns: { stalker: { col: 12, row: 1 }, shy: { col: 12, row: 13 } },
    pelletCells: [],
  };
}

function makeWallDividerMaze(): MazeData {
  return {
    seed: 2,
    cols: 7,
    rows: 7,
    cellSize: 2,
    cells: [
      1, 1, 1, 1, 1, 1, 1,
      1, 0, 0, 1, 0, 0, 1,
      1, 0, 0, 1, 0, 0, 1,
      1, 0, 0, 1, 0, 0, 1,
      1, 0, 0, 1, 0, 0, 1,
      1, 0, 0, 1, 0, 0, 1,
      1, 1, 1, 1, 1, 1, 1,
    ],
    playerSpawn: { col: 2, row: 3 },
    exitCell: { col: 5, row: 3 },
    ghostSpawns: { stalker: { col: 5, row: 1 }, shy: { col: 5, row: 5 } },
    pelletCells: [],
  };
}

describe('Validation autoritaire de pose et clamp hors-carte', () => {
  it('accepte une pose nominale dans la limite de vitesse', () => {
    const maze = makeOpenMaze();
    const prev = {
      x: 5,
      z: 15,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };
    const dt = 0.05;
    const pose: RemotePlayerPose = {
      x: 5 + PLAYER_WALK_SPEED * dt * 0.9,
      z: 15,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0.4,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };

    const res = acceptRemotePose(prev, pose, dt, maze);
    expect(res.accepted).toBe(true);
    expect(res.x).toBeCloseTo(pose.x, 5);
    expect(res.z).toBeCloseTo(pose.z, 5);
    expect(res.yaw).toBeCloseTo(0.4, 5);
    expect(res.crouching).toBe(false);
  });

  it('refuse une téléportation 2 -> 27 et conserve la position précédente', () => {
    const maze = makeOpenMaze();
    const prev = {
      x: 2.5,
      z: 15,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };
    const teleport: RemotePlayerPose = {
      x: 27,
      z: 15,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 1.2,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };

    const res = acceptRemotePose(prev, teleport, NETWORK_SYNC_INTERVAL, maze);
    expect(res.accepted).toBe(false);
    expect(res.x).toBe(prev.x);
    expect(res.z).toBe(prev.z);
    expect(res.yaw).toBe(prev.yaw);
  });

  it('refuse un déplacement dépassant PLAYER_WALK_SPEED * 1.5 * dt', () => {
    const maze = makeOpenMaze();
    const prev = {
      x: 10,
      z: 10,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };
    const dt = 0.1;
    const maxAllowed = PLAYER_WALK_SPEED * REMOTE_POSE_SPEED_TOLERANCE * dt;

    const tooFast = acceptRemotePose(
      prev,
      { ...prev, x: prev.x + maxAllowed + 0.05 },
      dt,
      maze,
    );
    expect(tooFast.accepted).toBe(false);
    expect(tooFast.x).toBe(prev.x);

    const atLimit = acceptRemotePose(
      prev,
      { ...prev, x: prev.x + maxAllowed * 0.99 },
      dt,
      maze,
    );
    expect(atLimit.accepted).toBe(true);
  });

  it('refuse une traversée de mur même si la vitesse est autorisée', () => {
    const maze = makeWallDividerMaze();
    const left = gridToWorld(2, 3, maze.cellSize); // x = 5, z = 7
    const right = gridToWorld(4, 3, maze.cellSize); // x = 9, z = 7 (mur à col = 3, x ∈ [6, 8])

    expect(segmentCrossesWall(left.x, left.z, right.x, right.z, maze)).toBe(true);

    const prev = {
      x: left.x,
      z: left.z,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };
    const res = acceptRemotePose(
      prev,
      { ...prev, x: right.x, z: right.z },
      1.0, // dt large pour isoler le test de segment
      maze,
    );
    expect(res.accepted).toBe(false);
    expect(res.x).toBe(prev.x);
    expect(res.z).toBe(prev.z);
  });

  it('recalcule crouching avec computeCrouchState et clamp standingHeight à 2,4 m', () => {
    const maze = makeOpenMaze();
    const prev = {
      x: 10,
      z: 10,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };

    // crouching forgé à true alors que y = 1.6 m / standingHeight = 1.65 m (> 70 %).
    const forged = acceptRemotePose(
      prev,
      {
        x: 10,
        z: 10,
        y: 1.6,
        yaw: 0,
        standingHeight: 1.65,
        crouching: true,
      },
      0.05,
      maze,
    );
    expect(forged.accepted).toBe(true);
    expect(forged.crouching).toBe(false);

    // standingHeight = 9 m clampé à 2,4 m ; y = 1.6 m <= 2.4 * 0.7 (= 1.68 m) => accroupi.
    const clampedHeight = acceptRemotePose(
      prev,
      {
        x: 10,
        z: 10,
        y: 1.6,
        yaw: 0,
        standingHeight: 9,
        crouching: false,
      },
      0.05,
      maze,
    );
    expect(clampedHeight.accepted).toBe(true);
    expect(clampedHeight.standingHeight).toBe(MAX_STANDING_HEIGHT);
    expect(clampedHeight.crouching).toBe(true);
  });

  it('ramène x = -100 dans la zone jouable (clampToPlayableArea et acceptRemotePose)', () => {
    const maze = makeOpenMaze();
    const minPlayableX = maze.cellSize + PLAYER_RADIUS;

    const clamped = clampToPlayableArea(-100, 15, PLAYER_RADIUS, maze);
    expect(clamped.x).toBeCloseTo(minPlayableX, 5);
    expect(clamped.z).toBeCloseTo(15, 5);

    const prev = {
      x: minPlayableX,
      z: 15,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };
    const res = acceptRemotePose(prev, { ...prev, x: -100, z: 15 }, 0.05, maze);
    expect(res.accepted).toBe(true);
    expect(res.x).toBeCloseTo(minPlayableX, 5);
  });

  it('refuse sans lever les coordonnées NaN, +Infinity, -Infinity ou dt négatif', () => {
    const maze = makeOpenMaze();
    const prev = {
      x: 10,
      z: 10,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
    };

    const invalidPoses: Array<[RemotePlayerPose, number]> = [
      [{ ...prev, x: Number.NaN }, 0.05],
      [{ ...prev, z: Number.POSITIVE_INFINITY }, 0.05],
      [{ ...prev, x: Number.NEGATIVE_INFINITY }, 0.05],
      [{ ...prev, y: Number.NaN }, 0.05],
      [{ ...prev, yaw: Number.POSITIVE_INFINITY }, 0.05],
      [{ ...prev, standingHeight: Number.NaN }, 0.05],
      [prev, Number.NaN],
      [prev, -0.01],
    ];

    for (const [pose, dt] of invalidPoses) {
      const res = acceptRemotePose(prev, pose, dt, maze);
      expect(res.accepted).toBe(false);
      expect(res.x).toBe(prev.x);
      expect(res.z).toBe(prev.z);
    }
  });

  it('non-régression constat 3 : resolveCircleWallCollision(-100, 15, 0.35) ramène dans la carte', () => {
    const maze = generateMaze(42);
    const resolved = resolveCircleWallCollision(-100, 15, PLAYER_RADIUS, maze);
    expect(resolved.x).toBeGreaterThanOrEqual(maze.cellSize + PLAYER_RADIUS);
    expect(resolved.x).toBeLessThanOrEqual((maze.cols - 1) * maze.cellSize - PLAYER_RADIUS);
    expect(resolved.z).toBeGreaterThanOrEqual(maze.cellSize + PLAYER_RADIUS);
    expect(resolved.z).toBeLessThanOrEqual((maze.rows - 1) * maze.cellSize - PLAYER_RADIUS);
  });

  it('retourne le centre du spawn si la zone jouable est plus étroite que 2r', () => {
    const narrowMaze: MazeData = {
      seed: 3,
      cols: 3,
      rows: 3,
      cellSize: 1,
      cells: [1, 1, 1, 1, 0, 1, 1, 1, 1],
      playerSpawn: { col: 1, row: 1 },
      exitCell: { col: 1, row: 1 },
      ghostSpawns: { stalker: { col: 1, row: 1 }, shy: { col: 1, row: 1 } },
      pelletCells: [],
    };
    const spawn = gridToWorld(1, 1, narrowMaze.cellSize);
    const res = clampToPlayableArea(99, -99, 0.8, narrowMaze);
    expect(res).toEqual(spawn);
  });

  it('autorise la sortie placée sur un bord tout en bloquant le reste du bord muré', () => {
    const maze = makeOpenMaze();
    // Ouvre une sortie sur le bord ouest (col = 0, row = 7).
    maze.cells[7 * maze.cols + 0] = 0;
    maze.exitCell = { col: 0, row: 7 };

    const exitWorld = gridToWorld(0, 7, maze.cellSize);
    const atExit = clampToPlayableArea(exitWorld.x, exitWorld.z, PLAYER_RADIUS, maze);
    expect(atExit.x).toBeCloseTo(exitWorld.x, 5);
    expect(atExit.z).toBeCloseTo(exitWorld.z, 5);

    const atWallRow = clampToPlayableArea(exitWorld.x, 3 * maze.cellSize, PLAYER_RADIUS, maze);
    expect(atWallRow.x).toBeCloseTo(maze.cellSize + PLAYER_RADIUS, 5);
  });

  it('ne fige pas le joueur après un refus sur une partie scriptée', () => {
    const state = createSimState(777);
    markVrConnected(state);
    markVrReady(state);

    // Trouve une cellule sol voisine praticable pour le pas nominal.
    const startX = state.player.x;
    const startZ = state.player.z;
    const dt = 0.05;
    const step = PLAYER_WALK_SPEED * dt * 0.5;
    const candidates = [
      { x: startX + step, z: startZ },
      { x: startX - step, z: startZ },
      { x: startX, z: startZ + step },
      { x: startX, z: startZ - step },
    ];
    const validTarget = candidates.find(
      (c) => !segmentCrossesWall(startX, startZ, c.x, c.z, state.maze),
    );
    if (!validTarget) throw new Error('Aucune direction praticable trouvée depuis le spawn');

    // Pose invalide (téléportation) : refusée, la position est conservée.
    const rejected = applyRemotePlayerPose(
      state,
      {
        x: 27,
        z: 27,
        y: DEFAULT_STANDING_HEIGHT,
        yaw: 0,
        standingHeight: DEFAULT_STANDING_HEIGHT,
        crouching: false,
      },
      dt,
    );
    expect(rejected).toBe(false);
    expect(state.player.x).toBe(startX);
    expect(state.player.z).toBe(startZ);

    stepSimulation(state, 1 / 60);

    // Pose valide suivante : immédiatement acceptée.
    const accepted = applyRemotePlayerPose(
      state,
      {
        x: validTarget.x,
        z: validTarget.z,
        y: DEFAULT_STANDING_HEIGHT,
        yaw: 0.25,
        standingHeight: DEFAULT_STANDING_HEIGHT,
        crouching: false,
      },
      dt,
    );
    expect(accepted).toBe(true);
    expect(state.player.x).toBeCloseTo(validTarget.x, 4);
    expect(state.player.z).toBeCloseTo(validTarget.z, 4);
  });
});
