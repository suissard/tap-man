import { MIN_GHOST_SPAWN_BFS_DISTANCE } from './constants.ts';
import { openNeighbors, sameCell } from './gadgetLayout.ts';
import { SIDES, SIDE_DIRS, hasCell, type LevelContent, type MountSpec, type RoomSpec } from './level.ts';
import { cellIndex, computeDistanceMap, isWallAtCell } from './maze.ts';
import type { GridCell, SliderLayout } from './types.ts';

/** Problème d'un niveau. Une erreur empêche de jouer ; un avertissement, non. */
export interface LevelIssue {
  severity: 'error' | 'warning';
  message: string;
  /** Cases concernées, à montrer sur la carte. */
  cells: GridCell[];
}

const step = (cell: GridCell, dir: GridCell, times = 1): GridCell => ({
  col: cell.col + dir.col * times,
  row: cell.row + dir.row * times,
});

/** Porte et salle si cette case est une impasse où l'on peut fermer une porte, sinon `null`. */
export function findRoomAt(content: LevelContent, room: GridCell): RoomSpec | null {
  if (isWallAtCell(content, room.col, room.row)) return null;
  const [door, ...others] = openNeighbors(content, room);
  if (!door || others.length > 0 || openNeighbors(content, door).length !== 2) return null;
  const outside = { col: 2 * door.col - room.col, row: 2 * door.row - room.row };
  return isWallAtCell(content, outside.col, outside.row) ? null : { door, room };
}

/** Trajets possibles d'un mur : deux cases en ligne droite, de préférence derrière un pilier. */
export function listSlides(content: LevelContent, from: GridCell): SliderLayout[] {
  if (!isWallAtCell(content, from.col, from.row)) return [];
  const isHidden = (dir: GridCell): boolean =>
    isWallAtCell(content, from.col + dir.col, from.row + dir.row);
  return SIDES.map((side) => SIDE_DIRS[side])
    .sort((a, b) => Number(isHidden(b)) - Number(isHidden(a)))
    .map((dir) => ({ from, to: step(from, dir, 2) }))
    .filter(({ to }) => !isWallAtCell(content, to.col, to.row));
}

/** Cases isolées du départ dans au moins une position des murs coulissants, salles fermées. */
function findUnreachable(content: LevelContent, closed: readonly GridCell[]): GridCell[] {
  const { cols, rows, sliders } = content;
  const isolated = new Set<number>();
  for (let mask = 0; mask < 1 << sliders.length; mask += 1) {
    const cells = [...content.cells];
    for (const { col, row } of closed) cells[cellIndex(col, row, cols)] = 1;
    sliders.forEach(({ from, to }, i) => {
      if ((mask & (1 << i)) === 0) return;
      cells[cellIndex(from.col, from.row, cols)] = 0;
      cells[cellIndex(to.col, to.row, cols)] = 1;
    });
    const dist = computeDistanceMap(cells, cols, rows, content.spawn);
    cells.forEach((value, i) => {
      if (value === 0 && dist[i] === -1) isolated.add(i);
    });
  }
  return [...isolated].map((i) => ({ col: i % cols, row: Math.floor(i / cols) }));
}

/**
 * Contrôle un niveau avec les garanties que le générateur donne déjà aux siens : tout s'atteint,
 * quelle que soit la position des murs, et aucun mécanisme n'enferme le coureur.
 */
export function checkLevel(content: LevelContent): LevelIssue[] {
  const issues: LevelIssue[] = [];
  const report = (severity: LevelIssue['severity'], message: string, cells: GridCell[] = []): void => {
    issues.push({ severity, message, cells });
  };
  const reject = (message: string, cells: GridCell[]): void => {
    if (cells.length > 0) report('error', message, cells);
  };
  const isWall = (cell: GridCell): boolean => isWallAtCell(content, cell.col, cell.row);

  const { spawn, exit, pellets, ghosts, crank, breakers, vault, gate, sliders } = content;
  const rooms = [vault, gate].filter((spec) => spec !== null);
  const closed = rooms.flatMap((spec) => [spec.door, spec.room]);
  const moving = [...sliders.flatMap((s) => [s.from, s.to]), ...rooms.map((spec) => spec.door)];
  const unstable = [...moving, ...closed];

  reject('Le départ doit être sur le sol, hors des portes et des murs coulissants.',
    [spawn].filter((cell) => isWall(cell) || hasCell(unstable, cell)));
  reject('La sortie doit être sur le sol, hors des portes et des murs coulissants.',
    [exit].filter((cell) => isWall(cell) || hasCell(unstable, cell)));
  if (sameCell(spawn, exit)) reject('Le départ et la sortie sont sur la même case.', [spawn]);

  if (pellets.length === 0) report('error', 'Il faut au moins une pastille : sans elle, la sortie ne s’ouvre pas.');
  reject('Une pastille est sous une porte ou un mur coulissant.',
    pellets.filter((cell) => isWall(cell) || hasCell(moving, cell)));

  reject('Un fantôme doit partir du sol, hors des portes, des salles et des murs coulissants.',
    ghosts.map((g) => g.cell).filter((cell) => isWall(cell) || hasCell(unstable, cell)));
  const twins = ghosts.filter((g) => g.kind === 'twin').map((g) => g.cell);
  if (twins.length !== 0 && twins.length !== 2) reject('Les Jumeaux vont par deux, ni plus ni moins.', twins);

  for (const spec of rooms) {
    const found = findRoomAt(content, spec.room);
    if (!found || !sameCell(found.door, spec.door)) {
      reject('Une porte doit fermer une impasse, avec un couloir devant elle.', [spec.door, spec.room]);
    }
  }
  if (vault && gate) {
    const front = ({ door, room }: RoomSpec): GridCell => step(door, { col: door.col - room.col, row: door.row - room.row });
    const [a, b] = [[vault.door, vault.room, front(vault)], [gate.door, gate.room, front(gate)]];
    reject('Les deux portes se gênent.', (a ?? []).filter((cell) => hasCell(b ?? [], cell)));
  }
  if (gate) {
    reject('La dalle doit être sur le sol, hors des portes et des murs coulissants.',
      [gate.slab].filter((cell) => isWall(cell) || hasCell(unstable, cell)));
  }

  const mounts: MountSpec[] = [...(crank ? [crank] : []), ...breakers, ...(gate ? [gate.lever] : [])];
  reject('Un mécanisme mural doit être fixé à un mur qui ne bouge pas.',
    mounts.filter((mount) => {
      const wall = step(mount, SIDE_DIRS[mount.side]);
      return isWall(mount) || hasCell(unstable, mount) || !isWall(wall) || hasCell(moving, wall);
    }));
  reject('Deux mécanismes muraux partagent la même case.',
    mounts.filter((mount, i) => hasCell(mounts.slice(0, i), mount)));

  sliders.forEach((slider, i) => {
    const valid = listSlides(content, slider.from).some((other) => sameCell(other.to, slider.to));
    const others = sliders.filter((_, k) => k !== i).flatMap((s) => [s.from, s.to]);
    const middle = { col: (slider.from.col + slider.to.col) / 2, row: (slider.from.row + slider.to.row) / 2 };
    const clash =
      hasCell([...others, ...closed], slider.from) ||
      hasCell([...others, ...closed], slider.to) ||
      hasCell(others, middle) ||
      openNeighbors(content, slider.from).some((cell) => hasCell(closed, cell));
    if (!valid || clash) {
      reject('Un mur coulissant doit glisser de deux cases vers une case libre, loin des portes.',
        [slider.from, slider.to]);
    }
  });

  if (!isWall(spawn) && !hasCell(unstable, spawn)) {
    reject(
      sliders.length > 0
        ? 'Des cases sont inaccessibles depuis le départ, dans au moins une position des murs coulissants.'
        : 'Des cases sont inaccessibles depuis le départ.',
      findUnreachable(content, closed),
    );
    const dist = computeDistanceMap(content.cells, content.cols, content.rows, spawn);
    const near = ghosts
      .map((g) => g.cell)
      .filter((cell) => {
        const steps = dist[cellIndex(cell.col, cell.row, content.cols)] ?? -1;
        return steps >= 0 && steps < MIN_GHOST_SPAWN_BFS_DISTANCE;
      });
    if (near.length > 0) report('warning', 'Un fantôme part très près du coureur.', near);
  }
  if (ghosts.length === 0) report('warning', 'Aucun fantôme : le coureur ne risque rien.');
  if (content.incidents.includes('blackout') && breakers.length === 0) {
    report('warning', 'Sans disjoncteur, la panne de courant n’aura pas lieu.');
  }
  return issues;
}

export function isPlayable(content: LevelContent): boolean {
  return !checkLevel(content).some((issue) => issue.severity === 'error');
}
