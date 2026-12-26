import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STANDING_HEIGHT,
  MAX_PHYSICAL_DELTA_PER_FRAME_M,
  PLAYER_RADIUS,
} from '../src/sim/constants.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { stepPlayerMovement } from '../src/sim/player.ts';
import type { FingerState, MazeData, PlayerState } from '../src/sim/types.ts';
import {
  DEFAULT_PLAY_AREA_RADIUS_M,
  MAX_RESIDUAL_OFFSET_M,
  SEATED_MODE_STORAGE_KEY,
  applySnapTurn,
  clampPhysicalDelta,
  computeBoundaryProgress,
  computeInitialCorridorYaw,
  computePlayAreaRadius,
  computeRecenterRigYaw,
  computeRoomScaleDelta,
  createRoomScaleState,
  loadSeatedMode,
  recenterRoomScale,
  resetRoomScaleReference,
  rotateLocalToWorld,
  saveSeatedMode,
  syncRoomScaleIdle,
  updateRoomScaleRig,
} from '../src/ingame/locomotion.ts';

function makeOpenRoomMaze(): MazeData {
  return {
    seed: 20,
    cols: 9,
    rows: 9,
    cellSize: 2,
    cells: Array.from({ length: 9 * 9 }, (_, idx) => {
      const col = idx % 9;
      const row = Math.floor(idx / 9);
      return col === 0 || row === 0 || col === 8 || row === 8 ? 1 : 0;
    }),
    playerSpawn: { col: 4, row: 4 },
    exitCell: { col: 7, row: 1 },
    ghostSpawns: { stalker: { col: 1, row: 1 }, shy: { col: 7, row: 7 } },
    pelletCells: [],
  };
}

function makeIdleFinger(): FingerState {
  return {
    phase: 'idle',
    x: 0,
    z: 0,
    telegraphElapsed: 0,
    overheatRemaining: 0,
    energy: 100,
  };
}

function makePlayerAt(x: number, z: number): PlayerState {
  return {
    x,
    z,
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
}

describe('Locomotion physique room-scale et recentrage (src/ingame/locomotion.ts)', () => {
  it('déplace réellement le joueur de 1,5 m lors d’une marche physique sans compenser le rig', () => {
    const maze = makeOpenRoomMaze();
    const spawn = gridToWorld(4, 4, maze.cellSize); // (9, 9)
    let player = makePlayerAt(spawn.x, spawn.z);
    let roomScale = createRoomScaleState(3.0);
    const finger = makeIdleFinger();
    const dt = 1 / 60;

    // Frame 0 : initialise la référence à (0, 0).
    const initDelta = computeRoomScaleDelta(roomScale, 0, 0);
    roomScale = initDelta.state;
    const initRig = updateRoomScaleRig(roomScale, {
      playerBeforeX: player.x,
      playerBeforeZ: player.z,
      playerAfterX: player.x,
      playerAfterZ: player.z,
      joystickDx: 0,
      joystickDz: 0,
      appliedPhysDx: 0,
      appliedPhysDz: 0,
      wasClamped: false,
      camLocalX: 0,
      camLocalZ: 0,
      dt,
    });
    roomScale = initRig.state;
    const initialRigX = initRig.rigX;
    const initialRigZ = initRig.rigZ;

    // 15 pas de 0,10 m vers -Z => 1,50 m réels.
    let lastRigX = initialRigX;
    let lastRigZ = initialRigZ;
    for (let i = 1; i <= 15; i += 1) {
      const camZ = -0.1 * i;
      const beforeX = player.x;
      const beforeZ = player.z;
      const delta = computeRoomScaleDelta(roomScale, 0, camZ);
      roomScale = delta.state;
      expect(delta.clamped).toBe(false);

      player = stepPlayerMovement(
        player,
        {
          moveForward: 0,
          moveRight: 0,
          yaw: 0,
          headHeight: DEFAULT_STANDING_HEIGHT,
          physicalDeltaX: delta.worldDx,
          physicalDeltaZ: delta.worldDz,
        },
        maze,
        finger,
        dt,
      );

      const rig = updateRoomScaleRig(roomScale, {
        playerBeforeX: beforeX,
        playerBeforeZ: beforeZ,
        playerAfterX: player.x,
        playerAfterZ: player.z,
        joystickDx: 0,
        joystickDz: 0,
        appliedPhysDx: delta.worldDx,
        appliedPhysDz: delta.worldDz,
        wasClamped: delta.clamped,
        camLocalX: 0,
        camLocalZ: camZ,
        dt,
      });
      roomScale = rig.state;
      lastRigX = rig.rigX;
      lastRigZ = rig.rigZ;
    }

    expect(spawn.z - player.z).toBeCloseTo(1.5, 5);
    expect(player.x).toBeCloseTo(spawn.x, 5);
    // Le rig reste immobile en espace libre : aucune compensation absolue !
    expect(lastRigX).toBeCloseTo(initialRigX, 5);
    expect(lastRigZ).toBeCloseTo(initialRigZ, 5);
  });

  it('bloque le pas physique contre un mur et conserve le glissement tangentiel', () => {
    const maze = makeOpenRoomMaze();
    // Mur ouest à x <= 2,0 => limite centre joueur = 2,35 m.
    const startX = maze.cellSize + PLAYER_RADIUS + 0.1; // 2,45 m
    const startZ = 9.0;
    let player = makePlayerAt(startX, startZ);
    let roomScale = createRoomScaleState(3.0);
    const finger = makeIdleFinger();

    roomScale = computeRoomScaleDelta(roomScale, 0, 0).state;
    const delta = computeRoomScaleDelta(roomScale, -0.2, -0.15);
    roomScale = delta.state;

    const beforeX = player.x;
    const beforeZ = player.z;
    player = stepPlayerMovement(
      player,
      {
        moveForward: 0,
        moveRight: 0,
        yaw: 0,
        headHeight: DEFAULT_STANDING_HEIGHT,
        physicalDeltaX: delta.worldDx,
        physicalDeltaZ: delta.worldDz,
      },
      maze,
      finger,
      1 / 60,
    );

    expect(player.x).toBeCloseTo(maze.cellSize + PLAYER_RADIUS, 5);
    expect(player.z).toBeCloseTo(startZ - 0.15, 5);

    const rig = updateRoomScaleRig(roomScale, {
      playerBeforeX: beforeX,
      playerBeforeZ: beforeZ,
      playerAfterX: player.x,
      playerAfterZ: player.z,
      joystickDx: 0,
      joystickDz: 0,
      appliedPhysDx: delta.worldDx,
      appliedPhysDz: delta.worldDz,
      wasClamped: delta.clamped,
      camLocalX: -0.2,
      camLocalZ: -0.15,
      dt: 1 / 60,
    });
    expect(Math.hypot(rig.residualX, rig.residualZ)).toBeGreaterThan(0);
    expect(Math.hypot(rig.residualX, rig.residualZ)).toBeLessThanOrEqual(MAX_RESIDUAL_OFFSET_M + 1e-6);
  });

  it('borne un saut brutal de 20 m à MAX_PHYSICAL_DELTA_PER_FRAME_M sans téléportation', () => {
    const maze = makeOpenRoomMaze();
    const spawn = gridToWorld(4, 4, maze.cellSize);
    let player = makePlayerAt(spawn.x, spawn.z);
    let roomScale = createRoomScaleState();

    roomScale = computeRoomScaleDelta(roomScale, 0, 0).state;
    const jump = computeRoomScaleDelta(roomScale, 20, 0);
    expect(jump.clamped).toBe(true);
    expect(Math.hypot(jump.worldDx, jump.worldDz)).toBeCloseTo(MAX_PHYSICAL_DELTA_PER_FRAME_M, 6);

    player = stepPlayerMovement(
      player,
      {
        moveForward: 0,
        moveRight: 0,
        yaw: 0,
        headHeight: DEFAULT_STANDING_HEIGHT,
        physicalDeltaX: 20, // même si injecté brut, player.ts borne aussi
        physicalDeltaZ: 0,
      },
      maze,
      makeIdleFinger(),
      1 / 60,
    );
    expect(player.x - spawn.x).toBeCloseTo(MAX_PHYSICAL_DELTA_PER_FRAME_M, 6);
  });

  it('annule le delta après resetRoomScaleReference (remise à zéro système XR)', () => {
    let roomScale = createRoomScaleState();
    roomScale = computeRoomScaleDelta(roomScale, 0.2, -0.3).state;
    roomScale = resetRoomScaleReference(roomScale);
    expect(roomScale.initialized).toBe(false);
    expect(roomScale.residualX).toBe(0);
    expect(roomScale.residualZ).toBe(0);

    const afterReset = computeRoomScaleDelta(roomScale, 20, -20);
    expect(afterReset.worldDx).toBe(0);
    expect(afterReset.worldDz).toBe(0);
    expect(afterReset.clamped).toBe(false);
    expect(afterReset.state.initialized).toBe(true);
  });

  it('ramène progressivement le décalage résiduel à zéro aux limites de la zone physique', () => {
    const bounds = [
      { x: -1.5, z: -1.5 },
      { x: 1.5, z: -1.5 },
      { x: 1.5, z: 1.5 },
      { x: -1.5, z: 1.5 },
    ];
    expect(computePlayAreaRadius(bounds)).toBeCloseTo(1.5, 5);
    expect(computePlayAreaRadius(null)).toBe(DEFAULT_PLAY_AREA_RADIUS_M);
    expect(computePlayAreaRadius([{ x: 0, z: 0 }])).toBe(DEFAULT_PLAY_AREA_RADIUS_M);
    expect(computePlayAreaRadius([{ x: Number.NaN, z: 0 }, { x: 1, z: 0 }, { x: 0, z: 1 }])).toBe(
      DEFAULT_PLAY_AREA_RADIUS_M,
    );

    expect(computeBoundaryProgress(0, 0, 1.5)).toBe(0);
    expect(computeBoundaryProgress(1.5, 0, 1.5)).toBe(1);

    // Centre : le résiduel décroît mais reste > 0 après un court pas.
    let state = { ...createRoomScaleState(1.5), initialized: true, residualX: MAX_RESIDUAL_OFFSET_M };
    const centerStep = updateRoomScaleRig(state, {
      playerBeforeX: 5,
      playerBeforeZ: 5,
      playerAfterX: 5,
      playerAfterZ: 5,
      joystickDx: 0,
      joystickDz: 0,
      appliedPhysDx: 0,
      appliedPhysDz: 0,
      wasClamped: false,
      camLocalX: 0,
      camLocalZ: 0,
      dt: 0.05,
    });
    expect(Math.abs(centerStep.residualX)).toBeLessThan(MAX_RESIDUAL_OFFSET_M);
    expect(Math.abs(centerStep.residualX)).toBeGreaterThan(0);

    // Limite atteinte : le résiduel est ramené strictement à zéro.
    state = centerStep.state;
    const edgeStep = updateRoomScaleRig(state, {
      playerBeforeX: 5,
      playerBeforeZ: 5,
      playerAfterX: 5,
      playerAfterZ: 5,
      joystickDx: 0,
      joystickDz: 0,
      appliedPhysDx: 0,
      appliedPhysDz: 0,
      wasClamped: false,
      camLocalX: 1.5,
      camLocalZ: 0,
      dt: 0.016,
    });
    expect(edgeStep.residualX).toBe(0);
    expect(edgeStep.residualZ).toBe(0);
  });

  it('aligne le regard sur l’axe du couloir de départ sans déplacer le joueur et pivote les deltas après snap-turn', () => {
    const eastCorridorMaze: MazeData = {
      seed: 3,
      cols: 7,
      rows: 5,
      cellSize: 2,
      cells: [
        1, 1, 1, 1, 1, 1, 1,
        1, 0, 0, 0, 0, 0, 1,
        1, 1, 1, 1, 1, 1, 1,
        1, 1, 1, 1, 1, 1, 1,
        1, 1, 1, 1, 1, 1, 1,
      ],
      playerSpawn: { col: 1, row: 1 },
      exitCell: { col: 5, row: 1 },
      ghostSpawns: { stalker: { col: 5, row: 1 }, shy: { col: 4, row: 1 } },
      pelletCells: [],
    };
    const corridorYaw = computeInitialCorridorYaw(eastCorridorMaze);
    expect(corridorYaw).toBeCloseTo(-Math.PI / 2, 6);

    const headLocalYaw = 0.4;
    expect(computeRecenterRigYaw(headLocalYaw, corridorYaw)).toBeCloseTo(-Math.PI / 2 - 0.4, 6);

    let state = {
      ...createRoomScaleState(),
      initialized: true,
      prevCamLocalX: 0.5,
      prevCamLocalZ: -0.2,
      residualX: 0.08,
      residualZ: 0.03,
    };
    state = recenterRoomScale(state, headLocalYaw, corridorYaw);
    expect(state.rigYawOffset).toBeCloseTo(-Math.PI / 2 - 0.4, 6);
    expect(state.prevCamLocalX).toBe(0.5);
    expect(state.prevCamLocalZ).toBe(-0.2);
    expect(state.residualX).toBe(0);
    expect(state.residualZ).toBe(0);

    // Après snap-turn de +π/2, un pas local en -Z avance en -X en repère monde.
    let turned = createRoomScaleState();
    turned = applySnapTurn(turned, Math.PI / 2);
    turned = computeRoomScaleDelta(turned, 0, 0).state;
    const step = computeRoomScaleDelta(turned, 0, -0.2);
    const expected = rotateLocalToWorld(0, -0.2, Math.PI / 2);
    expect(step.worldDx).toBeCloseTo(expected.x, 6);
    expect(step.worldDz).toBeCloseTo(expected.z, 6);
  });

  it('synchronise la référence hors phase playing sans accumuler de delta fantôme', () => {
    const start = { ...createRoomScaleState(), residualX: 0.05, residualZ: -0.04 };
    const idle = syncRoomScaleIdle(start, 0.8, -0.6, 9, 9);
    expect(idle.residualX).toBe(0);
    expect(idle.residualZ).toBe(0);
    expect(idle.state.initialized).toBe(true);
    expect(idle.state.prevCamLocalX).toBe(0.8);
    expect(idle.state.prevCamLocalZ).toBe(-0.6);

    const nextDelta = computeRoomScaleDelta(idle.state, 0.8, -0.6);
    expect(nextDelta.worldDx).toBe(0);
    expect(nextDelta.worldDz).toBe(0);
  });

  it('persiste et charge la préférence locale de mode assis de façon robuste', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(loadSeatedMode(null)).toBe(false);
    expect(loadSeatedMode(storage)).toBe(false);
    expect(saveSeatedMode(true, storage)).toBe(true);
    expect(store.get(SEATED_MODE_STORAGE_KEY)).toBe('true');
    expect(loadSeatedMode(storage)).toBe(true);
    expect(saveSeatedMode(false, storage)).toBe(true);
    expect(loadSeatedMode(storage)).toBe(false);

    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadSeatedMode(broken)).toBe(false);
    expect(saveSeatedMode(true, broken)).toBe(false);
  });

  it('rejette proprement les coordonnées non finies dans locomotion', () => {
    expect(clampPhysicalDelta(Number.NaN, 0)).toEqual({ x: 0, z: 0, clamped: true });
    expect(clampPhysicalDelta(0, Number.POSITIVE_INFINITY)).toEqual({ x: 0, z: 0, clamped: true });
    expect(computeBoundaryProgress(Number.NaN, 0, 2.0)).toBe(0);
    const state = createRoomScaleState(Number.NaN);
    expect(state.playAreaRadius).toBe(DEFAULT_PLAY_AREA_RADIUS_M);
    const invalidDelta = computeRoomScaleDelta(state, Number.NaN, 0);
    expect(invalidDelta.worldDx).toBe(0);
    expect(invalidDelta.worldDz).toBe(0);
  });
});
