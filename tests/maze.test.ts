import { describe, expect, it } from 'vitest';
import { generateMaze, isMazeConnected, isWallAtCell } from '../src/sim/maze.ts';

describe('Génération de labyrinthe déterministe', () => {
  it('produit exactement la même grille, les mêmes spawns et pastilles pour une graine donnée', () => {
    const a = generateMaze(424242);
    const b = generateMaze(424242);

    expect(a.cells).toEqual(b.cells);
    expect(a.playerSpawn).toEqual(b.playerSpawn);
    expect(a.exitCell).toEqual(b.exitCell);
    expect(a.ghostSpawns).toEqual(b.ghostSpawns);
    expect(a.pelletCells).toEqual(b.pelletCells);
  });

  it('produit des labyrinthes différents pour des graines différentes', () => {
    const a = generateMaze(1001);
    const b = generateMaze(2002);

    expect(a.cells).not.toEqual(b.cells);
  });

  it('garantit la connectivité complète et des bordures fermées sur plusieurs graines', () => {
    const seeds = [1, 7, 42, 999, 123456, 987654321];
    for (const seed of seeds) {
      const maze = generateMaze(seed);
      expect(isMazeConnected(maze)).toBe(true);
      expect(isWallAtCell(maze, maze.playerSpawn.col, maze.playerSpawn.row)).toBe(false);
      expect(isWallAtCell(maze, maze.exitCell.col, maze.exitCell.row)).toBe(false);
      expect(isWallAtCell(maze, maze.ghostSpawns.stalker.col, maze.ghostSpawns.stalker.row)).toBe(false);
      expect(isWallAtCell(maze, maze.ghostSpawns.shy.col, maze.ghostSpawns.shy.row)).toBe(false);
      expect(maze.pelletCells.length).toBeGreaterThan(0);

      for (let c = 0; c < maze.cols; c += 1) {
        expect(isWallAtCell(maze, c, 0)).toBe(true);
        expect(isWallAtCell(maze, c, maze.rows - 1)).toBe(true);
      }
      for (let r = 0; r < maze.rows; r += 1) {
        expect(isWallAtCell(maze, 0, r)).toBe(true);
        expect(isWallAtCell(maze, maze.cols - 1, r)).toBe(true);
      }
    }
  });
});
