import { describe, expect, it } from 'vitest';
import { planWith } from './helpers/levels.ts';
import { createSimState } from '../src/sim/engine.ts';
import { stepGhosts } from '../src/sim/ghosts.ts';
import { generateMaze, gridToWorld, isWallAtCell, isWallAtWorld } from '../src/sim/maze.ts';
import { findShortestPath } from '../src/sim/pathfinding.ts';
import type { MazeData } from '../src/sim/types.ts';

describe('Pathfinding du Traqueur', () => {
  it('trouve le plus court chemin autour d’un mur sans jamais traverser de mur', () => {
    // Couloir en U : mur central sur la colonne 2, passage en ligne 3.
    const maze: MazeData = {
      seed: 1,
      cols: 5,
      rows: 5,
      cellSize: 2,
      cells: [
        1, 1, 1, 1, 1,
        1, 0, 1, 0, 1,
        1, 0, 1, 0, 1,
        1, 0, 0, 0, 1,
        1, 1, 1, 1, 1,
      ],
      playerSpawn: { col: 3, row: 1 },
      exitCell: { col: 1, row: 1 },
      ghostSpawns: { stalker: { col: 1, row: 1 }, shy: { col: 3, row: 3 } },
      pelletCells: [],
    };

    const path = findShortestPath(maze, { col: 1, row: 1 }, { col: 3, row: 1 });
    expect(path).toEqual([
      { col: 1, row: 1 },
      { col: 1, row: 2 },
      { col: 1, row: 3 },
      { col: 2, row: 3 },
      { col: 3, row: 3 },
      { col: 3, row: 2 },
      { col: 3, row: 1 },
    ]);

    for (const step of path) {
      expect(isWallAtCell(maze, step.col, step.row)).toBe(false);
    }
  });

  it('fait progresser Le Traqueur vers le joueur sans jamais traverser un mur', () => {
    const state = createSimState(777, 1, undefined, planWith(['stalker', 'shy']));
    // Neutralise le Timide pour isoler le Traqueur.
    state.ghosts = state.ghosts.filter((g) => g.kind === 'stalker');
    const stalker = state.ghosts[0];
    if (!stalker) throw new Error('Traqueur introuvable');
    const startDist = Math.hypot(stalker.x - state.player.x, stalker.z - state.player.z);

    // Pour seed=777, le plus court chemin fait ~46 m ; 1500 pas (25 s à 2.4 m/s) suffisent.
    for (let i = 0; i < 1500; i += 1) {
      stepGhosts(state, 1 / 60);
      expect(isWallAtWorld(state.maze, stalker.x, stalker.z)).toBe(false);
      const dist = Math.hypot(stalker.x - state.player.x, stalker.z - state.player.z);
      if (dist < 0.25) break;
    }

    const endDist = Math.hypot(stalker.x - state.player.x, stalker.z - state.player.z);
    expect(endDist).toBeLessThan(startDist);
    expect(endDist).toBeLessThan(0.5);
  });

  it('renvoie une liste vide si la cible est dans un mur', () => {
    const maze = generateMaze(99);
    const spawnWorld = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);
    expect(spawnWorld.x).toBeGreaterThan(0);
    expect(findShortestPath(maze, maze.playerSpawn, { col: 0, row: 0 })).toEqual([]);
  });
});
