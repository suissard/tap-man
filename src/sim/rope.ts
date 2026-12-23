import { gridToWorld, worldToGrid } from './maze.ts';
import { findShortestPath } from './pathfinding.ts';
import type { GhostKind, GhostMood, MazeData, Vec2 } from './types.ts';

/**
 * Tracé du fil reliant les Jumeaux : il suit les couloirs, si bien que le remonter
 * mène au jumeau caché. Vide si l'un des deux est absent.
 */
export function computeTwinRope(
  maze: MazeData,
  ghosts: readonly (Vec2 & { kind: GhostKind; mood?: GhostMood })[],
): Vec2[] {
  const [a, b] = ghosts.filter((g) => g.kind === 'twin' && g.mood !== 'gone');
  if (!a || !b) return [];
  const path = findShortestPath(
    maze,
    worldToGrid(a.x, a.z, maze.cellSize),
    worldToGrid(b.x, b.z, maze.cellSize),
  );
  const inner = path.slice(1, -1).map((c) => gridToWorld(c.col, c.row, maze.cellSize));
  return [{ x: a.x, z: a.z }, ...inner, { x: b.x, z: b.z }];
}
