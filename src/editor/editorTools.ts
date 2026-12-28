import { sameCell } from '../sim/gadgetLayout.ts';
import {
  SIDES,
  SIDE_DIRS,
  hasCell,
  sortCells,
  type GateSpec,
  type LevelContent,
  type MountSpec,
  type RoomSpec,
} from '../sim/level.ts';
import { checkLevel, findRoomAt, listSlides } from '../sim/levelCheck.ts';
import { MAX_LEVEL_BREAKERS, MAX_LEVEL_GHOSTS, MAX_LEVEL_SLIDERS } from '../sim/levelFormat.ts';
import { cellIndex, computeDistanceMap, isWallAtCell } from '../sim/maze.ts';
import type { GhostKind, GridCell, SliderLayout } from '../sim/types.ts';

export type EditorTool =
  | 'wall'
  | 'pellet'
  | 'spawn'
  | 'exit'
  | 'ghost'
  | 'slider'
  | 'crank'
  | 'breaker'
  | 'vault'
  | 'gate'
  | 'lever'
  | 'slab'
  | 'restore';

export interface ToolUse {
  tool: EditorTool;
  /** Murs et pastilles : poser ou enlever, décidé par la première case du geste. */
  paint: boolean;
  ghostKind: GhostKind;
  /** Carte de la graine, si le niveau est un calque. */
  base: LevelContent | null;
}

/** Un nouveau contenu, ou la raison pour laquelle l'outil n'a rien fait. */
export type ToolResult = LevelContent | string | null;

/** Outils que l'on fait glisser sur plusieurs cases. */
export function isPaintTool(tool: EditorTool): boolean {
  return tool === 'wall' || tool === 'pellet' || tool === 'restore';
}

const isWall = (content: LevelContent, cell: GridCell): boolean =>
  isWallAtCell(content, cell.col, cell.row);

function without(cells: readonly GridCell[], ...removed: GridCell[]): GridCell[] {
  return cells.filter((cell) => !hasCell(removed, cell));
}

/** Le premier appui choisit le sens du geste : sur un mur, il ouvre ; sur le sol, il mure. */
export function getPaintValue(content: LevelContent, cell: GridCell, tool: EditorTool): boolean {
  return tool === 'wall' ? !isWall(content, cell) : !hasCell(content.pellets, cell);
}

function paintWall(content: LevelContent, cell: GridCell, wall: boolean): ToolResult {
  if (isWall(content, cell) === wall) return null;
  if (wall && (sameCell(cell, content.spawn) || sameCell(cell, content.exit))) {
    return 'Déplacez d’abord le départ ou la sortie.';
  }
  if (wall && content.ghosts.some((ghost) => sameCell(ghost.cell, cell))) {
    return 'Retirez d’abord le fantôme de cette case.';
  }
  const cells = [...content.cells];
  cells[cellIndex(cell.col, cell.row, content.cols)] = wall ? 1 : 0;
  return { ...content, cells, pellets: wall ? without(content.pellets, cell) : content.pellets };
}

function paintPellet(content: LevelContent, cell: GridCell, add: boolean): ToolResult {
  if (hasCell(content.pellets, cell) === add) return null;
  if (!add) return { ...content, pellets: without(content.pellets, cell) };
  if (isWall(content, cell) || sameCell(cell, content.spawn) || sameCell(cell, content.exit)) return null;
  return { ...content, pellets: sortCells([...content.pellets, cell]) };
}

function moveMarker(content: LevelContent, cell: GridCell, key: 'spawn' | 'exit'): ToolResult {
  if (isWall(content, cell)) return 'Touchez une case de sol.';
  const other = key === 'spawn' ? content.exit : content.spawn;
  if (sameCell(cell, other)) return 'Le départ et la sortie doivent être sur deux cases.';
  return { ...content, [key]: cell, pellets: without(content.pellets, cell) };
}

function toggleGhost(content: LevelContent, cell: GridCell, kind: GhostKind): ToolResult {
  const kept = content.ghosts.filter((ghost) => !sameCell(ghost.cell, cell));
  if (kept.length < content.ghosts.length) return { ...content, ghosts: kept };
  if (isWall(content, cell) || sameCell(cell, content.spawn)) return 'Touchez une case de sol, hors du départ.';
  if (kept.length >= MAX_LEVEL_GHOSTS) return `${MAX_LEVEL_GHOSTS} fantômes au maximum.`;
  return { ...content, ghosts: [...kept, { kind, cell }] };
}

/** Faces d'une case où fixer un mécanisme : des murs qui ne bougent pas. */
function listMounts(content: LevelContent, cell: GridCell): MountSpec[] {
  const moving = content.sliders.map((slider) => slider.from);
  return SIDES.filter((side) => {
    const wall = { col: cell.col + SIDE_DIRS[side].col, row: cell.row + SIDE_DIRS[side].row };
    return isWall(content, wall) && !hasCell(moving, wall);
  }).map((side) => ({ ...cell, side }));
}

/** Premier appui : pose. Appuis suivants : passe au mur d'à côté, puis retire (`null`). */
function nextMount(content: LevelContent, cell: GridCell, current: MountSpec | undefined): MountSpec | null {
  const options = listMounts(content, cell);
  return options[current ? options.findIndex((m) => m.side === current.side) + 1 : 0] ?? null;
}

function placeMount(content: LevelContent, cell: GridCell, tool: 'crank' | 'breaker' | 'lever'): ToolResult {
  const { crank, breakers, gate } = content;
  if (tool === 'lever' && !gate) return 'Posez d’abord une porte à double interrupteur.';
  const own = tool === 'crank' ? [crank] : tool === 'breaker' ? breakers : [gate?.lever];
  const current = own.find((mount) => mount && sameCell(mount, cell)) ?? undefined;
  if (!current) {
    if (isWall(content, cell)) return 'Touchez une case de sol, à côté d’un mur.';
    if (hasCell([crank, ...breakers, gate?.lever].filter((m) => m != null), cell)) {
      return 'Un autre mécanisme occupe déjà cette case.';
    }
  }
  const next = nextMount(content, cell, current);
  if (!next && !current) return 'Il faut un mur fixe à côté de cette case.';

  if (tool === 'crank') return { ...content, crank: next };
  if (tool === 'lever') {
    const lever = next ?? nextMount(content, cell, undefined);
    return gate && lever ? { ...content, gate: { ...gate, lever } } : null;
  }
  if (!current && breakers.length >= MAX_LEVEL_BREAKERS) {
    return `${MAX_LEVEL_BREAKERS} disjoncteurs au maximum.`;
  }
  const others = breakers.filter((mount) => mount !== current);
  return { ...content, breakers: next ? [...others, next] : others };
}

/** Levier près de la porte et dalle à l'écart : les deux joueurs doivent se coordonner. */
function completeGate(content: LevelContent, spec: RoomSpec): GateSpec | null {
  const { cols, rows, crank, breakers, vault, sliders, spawn, exit } = content;
  const front = { col: 2 * spec.door.col - spec.room.col, row: 2 * spec.door.row - spec.room.row };
  const closed = [spec.door, spec.room, ...(vault ? [vault.door, vault.room] : [])];
  const cells = [...content.cells];
  for (const { col, row } of closed) cells[cellIndex(col, row, cols)] = 1;
  const dist = computeDistanceMap(cells, cols, rows, front);
  const free = [...dist]
    .flatMap((d, i) => (d < 0 ? [] : [{ d, cell: { col: i % cols, row: Math.floor(i / cols) } }]))
    .sort((a, b) => a.d - b.d)
    .map(({ cell }) => cell)
    .filter((cell) => !hasCell(sliders.map((slider) => slider.to), cell));
  const mounted = [...(crank ? [crank] : []), ...breakers];
  const lever = free
    .filter((cell) => !hasCell(mounted, cell) && !sameCell(cell, exit))
    .flatMap((cell) => listMounts(content, cell))[0];
  const slab = free
    .slice(Math.floor(free.length * 0.6))
    .find((cell) => !hasCell([spawn, exit], cell));
  return lever && slab ? { ...spec, lever, slab } : null;
}

const countErrors = (content: LevelContent): number =>
  checkLevel(content).filter((issue) => issue.severity === 'error').length;

function toggleRoom(content: LevelContent, cell: GridCell, key: 'vault' | 'gate'): ToolResult {
  const current = content[key];
  if (current && hasCell([current.door, current.room], cell)) return { ...content, [key]: null };
  const spec = findRoomAt(content, cell);
  if (!spec) return 'Touchez le fond d’une impasse : la porte se pose juste devant.';
  const other = key === 'vault' ? content.gate : content.vault;
  if (other && hasCell([other.door, other.room], cell)) return 'Cette impasse a déjà une porte.';
  if (hasCell([content.spawn, content.exit], cell) || hasCell([content.spawn, content.exit], spec.door)) {
    return 'Déplacez d’abord le départ ou la sortie.';
  }
  const placed = key === 'vault' ? spec : completeGate(content, spec);
  if (!placed) return 'Pas de place pour le levier et la dalle.';
  const next = { ...content, [key]: placed, pellets: without(content.pellets, spec.door) };
  return countErrors(next) > countErrors(content)
    ? 'Un mécanisme, un fantôme ou un mur coulissant gêne cette porte.'
    : next;
}

function moveSlab(content: LevelContent, cell: GridCell): ToolResult {
  if (!content.gate) return 'Posez d’abord une porte à double interrupteur.';
  if (isWall(content, cell)) return 'Touchez une case de sol.';
  return { ...content, gate: { ...content.gate, slab: cell } };
}

/** Premier appui : pose. Appuis suivants : change de direction, puis retire. */
function placeSlider(content: LevelContent, cell: GridCell): ToolResult {
  const { sliders } = content;
  const current = sliders.find((slider) => sameCell(slider.from, cell) || sameCell(slider.to, cell));
  const others = sliders.filter((slider) => slider !== current);
  const bare = { ...content, sliders: others };
  if (!current && !isWall(content, cell)) return 'Touchez un mur : il glissera de deux cases.';
  if (others.length >= MAX_LEVEL_SLIDERS) return `${MAX_LEVEL_SLIDERS} murs coulissants au maximum.`;

  const place = (slider: SliderLayout): LevelContent => ({
    ...bare,
    sliders: [...others, slider],
    pellets: without(content.pellets, slider.to),
  });
  const slides = listSlides(content, current?.from ?? cell);
  const rest = current ? slides.slice(slides.findIndex((s) => sameCell(s.to, current.to)) + 1) : slides;
  const allowed = countErrors(bare);
  const next = rest.map(place).find((candidate) => countErrors(candidate) <= allowed);
  if (next) return next;
  return current ? bare : 'Ce mur ne peut pas coulisser ici sans gêner ou couper le labyrinthe.';
}

type SectionKey = 'spawn' | 'exit' | 'ghosts' | 'crank' | 'breakers' | 'vault' | 'gate' | 'sliders';

const SECTION_CELLS: { readonly [K in SectionKey]: (value: LevelContent[K]) => GridCell[] } = {
  spawn: (cell) => [cell],
  exit: (cell) => [cell],
  ghosts: (ghosts) => ghosts.map((ghost) => ghost.cell),
  crank: (mount) => (mount ? [mount] : []),
  breakers: (mounts) => mounts,
  vault: (spec) => (spec ? [spec.door, spec.room] : []),
  gate: (spec) => (spec ? [spec.door, spec.room, spec.lever, spec.slab] : []),
  sliders: (sliders) => sliders.flatMap((slider) => [slider.from, slider.to]),
};
const SECTION_KEYS = Object.keys(SECTION_CELLS) as SectionKey[];

function getSectionCells<K extends SectionKey>(content: LevelContent, key: K): GridCell[] {
  return SECTION_CELLS[key](content[key]);
}

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Gomme du calque : rend à cette case ce que la graine y avait mis. */
function restoreCell(content: LevelContent, base: LevelContent | null, cell: GridCell): ToolResult {
  if (!base) return null;
  const index = cellIndex(cell.col, cell.row, content.cols);
  const cells = [...content.cells];
  cells[index] = base.cells[index] ?? 1;
  const pellets = without(content.pellets, cell);
  if (hasCell(base.pellets, cell)) pellets.push(cell);
  const next: LevelContent = { ...content, cells, pellets: sortCells(pellets) };
  for (const key of SECTION_KEYS) {
    const touched = [...getSectionCells(content, key), ...getSectionCells(base, key)];
    if (!isSame(content[key], base[key]) && hasCell(touched, cell)) Object.assign(next, { [key]: base[key] });
  }
  return isSame(next, content) ? null : next;
}

/** Applique un outil à une case intérieure. Ne modifie jamais `content`. */
export function applyTool(content: LevelContent, cell: GridCell, use: ToolUse): ToolResult {
  if (!isInterior(content, cell)) return null;
  switch (use.tool) {
    case 'wall': return paintWall(content, cell, use.paint);
    case 'pellet': return paintPellet(content, cell, use.paint);
    case 'spawn':
    case 'exit': return moveMarker(content, cell, use.tool);
    case 'ghost': return toggleGhost(content, cell, use.ghostKind);
    case 'slider': return placeSlider(content, cell);
    case 'crank':
    case 'breaker':
    case 'lever': return placeMount(content, cell, use.tool);
    case 'vault':
    case 'gate': return toggleRoom(content, cell, use.tool);
    case 'slab': return moveSlab(content, cell);
    case 'restore': return restoreCell(content, use.base, cell);
  }
}

export function isInterior({ cols, rows }: LevelContent, { col, row }: GridCell): boolean {
  return col > 0 && row > 0 && col < cols - 1 && row < rows - 1;
}

/** Cases où le niveau diffère de la carte de sa graine : ce que contient le calque. */
export function listChangedCells(base: LevelContent, content: LevelContent): GridCell[] {
  const changed: GridCell[] = [];
  const add = (cells: readonly GridCell[]): void => {
    for (const { col, row } of cells) if (!hasCell(changed, { col, row })) changed.push({ col, row });
  };
  const difference = (a: readonly GridCell[], b: readonly GridCell[]): GridCell[] => [
    ...a.filter((item) => !b.some((other) => isSame(item, other))),
    ...b.filter((item) => !a.some((other) => isSame(item, other))),
  ];
  add(content.cells.flatMap((value, i) =>
    value === base.cells[i] ? [] : [{ col: i % content.cols, row: Math.floor(i / content.cols) }]));
  add(difference(content.pellets, base.pellets));
  for (const key of SECTION_KEYS) {
    if (key === 'ghosts') {
      const at = ({ ghosts }: LevelContent): (GridCell & { kind: GhostKind })[] =>
        ghosts.map(({ kind, cell }) => ({ kind, ...cell }));
      add(difference(at(content), at(base)));
    } else if (!isSame(content[key], base[key])) {
      add(difference(getSectionCells(content, key), getSectionCells(base, key)));
    }
  }
  return changed;
}

export interface EditorState {
  /** `null` : niveau complet, sans graine d'origine. */
  base: LevelContent | null;
  content: LevelContent;
}

const MAX_UNDO = 200;

/** États successifs du niveau. Changer de carte d'origine s'annule comme le reste. */
export class EditorHistory {
  private past: EditorState[] = [];
  private future: EditorState[] = [];

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  push(previous: EditorState): void {
    this.past = [...this.past, previous].slice(-MAX_UNDO);
    this.future = [];
  }

  undo(current: EditorState): EditorState {
    const previous = this.past.pop();
    if (previous) this.future.push(current);
    return previous ?? current;
  }

  redo(current: EditorState): EditorState {
    const next = this.future.pop();
    if (next) this.past.push(current);
    return next ?? current;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}
