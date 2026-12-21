import { describe, expect, it } from 'vitest';
import {
  VIEW_PADDING_PX,
  computeViewTransform,
  screenToWalkableWorld,
  screenToWorld,
  worldToScreen,
} from '../src/mobile/viewTransform.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import type { MazeData } from '../src/sim/types.ts';

function makeTestMaze(): MazeData {
  return {
    seed: 1,
    cols: 5,
    rows: 5,
    cellSize: 2,
    cells: [
      1, 1, 1, 1, 1,
      1, 0, 0, 0, 1,
      1, 0, 1, 0, 1,
      1, 0, 0, 0, 1,
      1, 1, 1, 1, 1,
    ],
    playerSpawn: { col: 1, row: 1 },
    exitCell: { col: 3, row: 3 },
    ghostSpawns: { stalker: { col: 3, row: 1 }, shy: { col: 1, row: 3 } },
    pelletCells: [],
  };
}

describe('Conversion écran <-> monde (viewTransform)', () => {
  it('mappe coin haut-gauche, centre et coin bas-droit en cohérence avec worldToScreen', () => {
    const maze = makeTestMaze();
    const worldW = maze.cols * maze.cellSize;
    const worldH = maze.rows * maze.cellSize;
    const transform = computeViewTransform(400, 400, maze);

    const expectedScale = (400 - VIEW_PADDING_PX * 2) / worldW;
    expect(transform.scale).toBeCloseTo(expectedScale, 6);
    expect(transform.offsetX).toBeCloseTo(VIEW_PADDING_PX, 6);
    expect(transform.offsetY).toBeCloseTo(VIEW_PADDING_PX, 6);

    const points = [
      { x: 0, z: 0 },
      { x: worldW * 0.5, z: worldH * 0.5 },
      { x: worldW, z: worldH },
    ];
    for (const pt of points) {
      const screen = worldToScreen(pt.x, pt.z, transform);
      const back = screenToWorld(screen.sx, screen.sy, transform, maze);
      expect(back.x).toBeCloseTo(pt.x, 5);
      expect(back.z).toBeCloseTo(pt.z, 5);
    }
  });

  it('gère le letterbox hors plateau sur canvas paysage et portrait', () => {
    const maze = makeTestMaze();
    const worldW = maze.cols * maze.cellSize;
    const worldH = maze.rows * maze.cellSize;

    // Paysage : marges horizontales.
    const landscape = computeViewTransform(800, 400, maze);
    expect(landscape.offsetX).toBeGreaterThan(VIEW_PADDING_PX);
    expect(landscape.offsetY).toBeCloseTo(VIEW_PADDING_PX, 6);

    expect(screenToWorld(0, 200, landscape, maze)).toEqual({ x: 0, z: worldH * 0.5 });
    expect(screenToWorld(800, 200, landscape, maze)).toEqual({ x: worldW, z: worldH * 0.5 });
    expect(screenToWalkableWorld(0, 200, landscape, maze)).toBeNull();
    expect(screenToWalkableWorld(800, 200, landscape, maze)).toBeNull();

    // Portrait : marges verticales.
    const portrait = computeViewTransform(400, 800, maze);
    expect(portrait.offsetX).toBeCloseTo(VIEW_PADDING_PX, 6);
    expect(portrait.offsetY).toBeGreaterThan(VIEW_PADDING_PX);
    expect(screenToWalkableWorld(200, 0, portrait, maze)).toBeNull();
    expect(screenToWalkableWorld(200, 800, portrait, maze)).toBeNull();
  });

  it('gère un canvas dégénéré 0×0 ou plus petit que les marges sans lever ni NaN', () => {
    const maze = makeTestMaze();

    const zero = computeViewTransform(0, 0, maze);
    expect(zero).toEqual({ scale: 0, offsetX: 0, offsetY: 0 });
    expect(screenToWorld(10, 10, zero, maze)).toEqual({ x: 0, z: 0 });
    expect(screenToWalkableWorld(10, 10, zero, maze)).toBeNull();

    const tiny = computeViewTransform(10, 10, maze);
    expect(tiny).toEqual({ scale: 0, offsetX: 0, offsetY: 0 });
    expect(screenToWalkableWorld(5, 5, tiny, maze)).toBeNull();
  });

  it('rejette un tap sur une cellule mur et accepte une cellule sol', () => {
    const maze = makeTestMaze();
    const transform = computeViewTransform(500, 500, maze);

    const floorWorld = gridToWorld(1, 1, maze.cellSize);
    const floorScreen = worldToScreen(floorWorld.x, floorWorld.z, transform);
    const hitFloor = screenToWalkableWorld(floorScreen.sx, floorScreen.sy, transform, maze);
    expect(hitFloor).not.toBeNull();
    expect(hitFloor?.x).toBeCloseTo(floorWorld.x, 5);
    expect(hitFloor?.z).toBeCloseTo(floorWorld.z, 5);

    const wallWorld = gridToWorld(2, 2, maze.cellSize);
    const wallScreen = worldToScreen(wallWorld.x, wallWorld.z, transform);
    expect(screenToWalkableWorld(wallScreen.sx, wallScreen.sy, transform, maze)).toBeNull();

    const borderWall = gridToWorld(0, 0, maze.cellSize);
    const borderScreen = worldToScreen(borderWall.x, borderWall.z, transform);
    expect(screenToWalkableWorld(borderScreen.sx, borderScreen.sy, transform, maze)).toBeNull();
  });
});
