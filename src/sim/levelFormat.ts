import {
  SIDES,
  contentFromSeed,
  hasCell,
  sortCells,
  type GateSpec,
  type GhostPlacement,
  type LevelContent,
  type MountSpec,
  type RoomSpec,
  type Side,
} from './level.ts';
import { SLIDER_COUNT } from './constants.ts';
import { sameCell } from './gadgetLayout.ts';
import { planLevel } from './levelPlan.ts';
import { cellIndex } from './maze.ts';
import type { CellValue, GhostKind, GridCell, IncidentKind, SliderLayout } from './types.ts';

/**
 * Format JSON d'un niveau, le même dans le navigateur du joueur, dans le dossier du jeu et sur le
 * réseau. Deux formes :
 * - calque (`changes`) : une graine et seulement ce qui en diffère, soit quelques centaines d'octets ;
 * - niveau complet (`map`) : indépendant du générateur.
 */
export const LEVEL_FORMAT = 'tapman-level';
export const LEVEL_VERSION = 1;

export const MAX_LEVEL_NAME_LENGTH = 40;
export const UNNAMED_LEVEL = 'Niveau sans nom';
export const MIN_LEVEL_SIZE = 7;
export const MAX_LEVEL_SIZE = 25;
export const MAX_LEVEL_GHOSTS = 10;
export const MAX_LEVEL_BREAKERS = 3;
export const MAX_LEVEL_SLIDERS = SLIDER_COUNT;

type PackedCell = [col: number, row: number];
type PackedMount = [col: number, row: number, side: Side];

/** Éléments posés sur la carte. Dans un calque, une clé absente reprend celle de la graine. */
export interface LevelElements {
  ghosts?: [kind: GhostKind, col: number, row: number][];
  crank?: PackedMount | null;
  breakers?: PackedMount[];
  vault?: { door: PackedCell; room: PackedCell } | null;
  gate?: { door: PackedCell; room: PackedCell; lever: PackedMount; slab: PackedCell } | null;
  sliders?: { from: PackedCell; to: PackedCell }[];
  incidents?: IncidentKind[];
}

export interface LevelChanges extends LevelElements {
  /** Cases ouvertes par la graine et murées par le calque. */
  walls?: PackedCell[];
  /** Murs de la graine ouverts par le calque. */
  floors?: PackedCell[];
  spawn?: PackedCell;
  exit?: PackedCell;
  pelletsAdded?: PackedCell[];
  pelletsRemoved?: PackedCell[];
}

interface LevelHeader {
  format: typeof LEVEL_FORMAT;
  version: typeof LEVEL_VERSION;
  name: string;
  seed: number;
}

export interface OverlayLevel extends LevelHeader {
  /** Empreinte de la carte d'origine : signale un générateur qui a changé depuis. */
  base: string;
  changes: LevelChanges;
}

export interface FullLevel extends LevelHeader {
  /** Une chaîne par rangée : `#` mur, `.` pastille, `S` départ, `E` sortie, espace pour le sol. */
  map: string[];
  elements: LevelElements;
}

export type LevelFile = OverlayLevel | FullLevel;

export class LevelFormatError extends Error {}

const GHOST_KINDS: readonly GhostKind[] = [
  'stalker', 'shy', 'crawler', 'electric', 'specter', 'balloon', 'blind', 'mimic', 'thief', 'twin',
];
const INCIDENT_KINDS: readonly IncidentKind[] = ['blackout', 'lock', 'dark'];

export function isOverlay(level: LevelFile): level is OverlayLevel {
  return 'changes' in level;
}

/** Empreinte FNV-1a. */
function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Identité d'un niveau : deux versions d'un même niveau n'ont pas la même. */
export function getLevelKey(level: LevelFile): string {
  return `${level.seed}:${hashText(JSON.stringify(level))}`;
}

/* ------------------------------------------------------------------ Contenu -> JSON */

const packCell = ({ col, row }: GridCell): PackedCell => [col, row];
const packMount = ({ col, row, side }: MountSpec): PackedMount => [col, row, side];
const packRoom = ({ door, room }: RoomSpec): { door: PackedCell; room: PackedCell } => ({
  door: packCell(door),
  room: packCell(room),
});

function packElements(content: LevelContent): Required<LevelElements> {
  const { crank, vault, gate } = content;
  return {
    ghosts: content.ghosts.map(({ kind, cell }) => [kind, cell.col, cell.row]),
    crank: crank && packMount(crank),
    breakers: content.breakers.map(packMount),
    vault: vault && packRoom(vault),
    gate: gate && { ...packRoom(gate), lever: packMount(gate.lever), slab: packCell(gate.slab) },
    sliders: content.sliders.map(({ from, to }) => ({ from: packCell(from), to: packCell(to) })),
    incidents: INCIDENT_KINDS.filter((kind) => content.incidents.includes(kind)),
  };
}

const header = (name: string, seed: number): LevelHeader => ({
  format: LEVEL_FORMAT,
  version: LEVEL_VERSION,
  name: cleanName(name),
  seed,
});

/** Différences entre la carte d'une graine et sa version modifiée : le calque, sans rien de plus. */
export function diffContent(base: LevelContent, content: LevelContent): LevelChanges {
  const changes: LevelChanges = {};
  const changed = (wanted: CellValue): PackedCell[] =>
    content.cells.flatMap((value, i): PackedCell[] =>
      value === wanted && base.cells[i] !== wanted
        ? [[i % content.cols, Math.floor(i / content.cols)]]
        : [],
    );
  const missingFrom = (list: readonly GridCell[], other: readonly GridCell[]): PackedCell[] =>
    sortCells(list.filter((cell) => !hasCell(other, cell))).map(packCell);

  const lists = {
    walls: changed(1),
    floors: changed(0),
    pelletsAdded: missingFrom(content.pellets, base.pellets),
    pelletsRemoved: missingFrom(base.pellets, content.pellets),
  };
  for (const key of ['walls', 'floors', 'pelletsAdded', 'pelletsRemoved'] as const) {
    if (lists[key].length > 0) changes[key] = lists[key];
  }
  if (!sameCell(base.spawn, content.spawn)) changes.spawn = packCell(content.spawn);
  if (!sameCell(base.exit, content.exit)) changes.exit = packCell(content.exit);

  const before = packElements(base);
  const after = packElements(content);
  const differing = Object.keys(after).filter(
    (key) =>
      JSON.stringify(after[key as keyof LevelElements]) !==
      JSON.stringify(before[key as keyof LevelElements]),
  );
  return Object.assign(changes, Object.fromEntries(differing.map((key) => [key, after[key as keyof LevelElements]])));
}

export function packOverlay(name: string, base: LevelContent, content: LevelContent): OverlayLevel {
  return {
    ...header(name, base.seed),
    base: fingerprintContent(base),
    changes: diffContent(base, content),
  };
}

export function packFull(name: string, content: LevelContent): FullLevel {
  const map = Array.from({ length: content.rows }, (_, row) =>
    Array.from({ length: content.cols }, (_, col) => {
      const cell = { col, row };
      if (content.cells[cellIndex(col, row, content.cols)] !== 0) return '#';
      if (sameCell(cell, content.spawn)) return 'S';
      if (sameCell(cell, content.exit)) return 'E';
      return hasCell(content.pellets, cell) ? '.' : ' ';
    }).join(''),
  );
  return { ...header(name, content.seed), map, elements: packElements(content) };
}

export function fingerprintContent(content: LevelContent): string {
  return hashText(JSON.stringify(packFull('', content)));
}

/** JSON lisible à la main : une case ou un fantôme par ligne plutôt qu'un nombre par ligne. */
export function stringifyLevel(level: LevelFile): string {
  const text = JSON.stringify(level, null, 2).replace(
    /\[\n\s*((?:"[a-z]+"|\d+),\n\s*\d+(?:,\n\s*(?:"[a-z]"|\d+))?)\n\s*\]/g,
    (_, inner: string) => `[${inner.replace(/\n\s*/g, ' ')}]`,
  );
  return `${text}\n`;
}

/* ------------------------------------------------------------------ JSON -> contenu */

function fail(message: string): never {
  throw new LevelFormatError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Nom affiché tel quel aux deux joueurs : sans caractère de contrôle, et court. */
export function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_LEVEL_NAME_LENGTH);
}

interface Size {
  cols: number;
  rows: number;
}

/** Lecteurs stricts : chaque case doit être à l'intérieur de l'enceinte. */
function createReaders({ cols, rows }: Size) {
  const cell = (value: unknown, label: string): PackedCell => {
    const [col, row] = Array.isArray(value) ? (value as unknown[]) : [];
    const inside = (n: unknown, size: number): n is number =>
      Number.isInteger(n) && (n as number) > 0 && (n as number) < size - 1;
    if (!inside(col, cols) || !inside(row, rows)) fail(`${label} : case invalide.`);
    return [col as number, row as number];
  };
  const mount = (value: unknown, label: string): PackedMount => {
    const side = Array.isArray(value) ? (value as unknown[])[2] : null;
    if (!SIDES.includes(side as Side)) fail(`${label} : côté du mur invalide.`);
    return [...cell(value, label), side as Side];
  };
  const list = <T>(
    value: unknown, label: string, max: number, read: (item: unknown, label: string) => T,
  ): T[] => {
    if (!Array.isArray(value) || value.length > max) fail(`${label} : liste invalide.`);
    return (value as unknown[]).map((item) => read(item, label));
  };
  const room = (value: unknown, label: string): { door: PackedCell; room: PackedCell } => {
    if (!isRecord(value)) return fail(`${label} : description invalide.`);
    const [door, inner] = [cell(value.door, label), cell(value.room, label)];
    if (Math.abs(door[0] - inner[0]) + Math.abs(door[1] - inner[1]) !== 1) {
      fail(`${label} : la salle doit toucher sa porte.`);
    }
    return { door, room: inner };
  };
  return { cell, mount, list, room, cells: cols * rows };
}

function readElements(raw: Record<string, unknown>, size: Size): LevelElements {
  const read = createReaders(size);
  const elements: LevelElements = {};
  if (raw.ghosts !== undefined) {
    elements.ghosts = read.list(raw.ghosts, 'Fantômes', MAX_LEVEL_GHOSTS, (item, label) => {
      const [kind, ...at] = Array.isArray(item) ? (item as unknown[]) : [];
      if (!GHOST_KINDS.includes(kind as GhostKind)) fail(`${label} : espèce inconnue.`);
      return [kind as GhostKind, ...read.cell(at, label)];
    });
  }
  if (raw.crank !== undefined) elements.crank = raw.crank === null ? null : read.mount(raw.crank, 'Manivelle');
  if (raw.breakers !== undefined) {
    elements.breakers = read.list(raw.breakers, 'Disjoncteurs', MAX_LEVEL_BREAKERS, read.mount);
  }
  if (raw.vault !== undefined) elements.vault = raw.vault === null ? null : read.room(raw.vault, 'Porte à code');
  if (raw.gate !== undefined) {
    const { gate } = raw;
    elements.gate = isRecord(gate)
      ? {
          ...read.room(gate, 'Double interrupteur'),
          lever: read.mount(gate.lever, 'Levier'),
          slab: read.cell(gate.slab, 'Dalle'),
        }
      : gate === null ? null : fail('Double interrupteur : description invalide.');
  }
  if (raw.sliders !== undefined) {
    elements.sliders = read.list(raw.sliders, 'Murs coulissants', MAX_LEVEL_SLIDERS, (item, label) =>
      isRecord(item)
        ? { from: read.cell(item.from, label), to: read.cell(item.to, label) }
        : fail(`${label} : description invalide.`),
    );
  }
  if (raw.incidents !== undefined) {
    const { incidents } = raw;
    if (!Array.isArray(incidents) || incidents.some((kind) => !INCIDENT_KINDS.includes(kind as IncidentKind))) {
      fail('Pannes : liste invalide.');
    }
    elements.incidents = INCIDENT_KINDS.filter((kind) => (incidents as unknown[]).includes(kind));
  }
  return elements;
}

function readChanges(raw: Record<string, unknown>, size: Size): LevelChanges {
  const read = createReaders(size);
  const changes: LevelChanges = {};
  for (const key of ['walls', 'floors', 'pelletsAdded', 'pelletsRemoved'] as const) {
    if (raw[key] !== undefined) changes[key] = read.list(raw[key], key, read.cells, read.cell);
  }
  if (raw.spawn !== undefined) changes.spawn = read.cell(raw.spawn, 'Départ');
  if (raw.exit !== undefined) changes.exit = read.cell(raw.exit, 'Sortie');
  return { ...changes, ...readElements(raw, size) };
}

function readMap(value: unknown): string[] {
  const isSize = (n: number): boolean => n % 2 === 1 && n >= MIN_LEVEL_SIZE && n <= MAX_LEVEL_SIZE;
  if (!Array.isArray(value) || !isSize(value.length)) return fail('Carte : nombre de rangées invalide.');
  const map = value as unknown[];
  const cols = typeof map[0] === 'string' ? map[0].length : 0;
  if (!isSize(cols)) fail('Carte : largeur invalide.');
  map.forEach((line, row) => {
    if (typeof line !== 'string' || line.length !== cols || !/^#[#. SE]*#$/.test(line)) {
      fail(`Carte : rangée ${row + 1} invalide.`);
    }
  });
  const lines = map as string[];
  if (![lines[0], lines[lines.length - 1]].every((line) => /^#+$/.test(line ?? ''))) {
    fail('Carte : l’enceinte doit être fermée.');
  }
  const count = (mark: string): number => lines.join('').split(mark).length - 1;
  if (count('S') !== 1 || count('E') !== 1) fail('Carte : il faut un départ (S) et une sortie (E).');
  return lines;
}

/**
 * Lit un niveau venu d'ailleurs (fichier, stockage, réseau) : structure et bornes seulement.
 * Ne garde que les champs connus. Lève `LevelFormatError`, dont le message s'adresse au joueur.
 */
export function parseLevel(raw: unknown): LevelFile {
  if (!isRecord(raw) || raw.format !== LEVEL_FORMAT) return fail('Ce fichier n’est pas un niveau Tap-Man.');
  if (raw.version !== LEVEL_VERSION) fail('Ce niveau vient d’une autre version du jeu.');
  const { seed } = raw;
  if (!Number.isInteger(seed) || (seed as number) < 0 || (seed as number) > 0xffff_ffff) {
    fail('Numéro de carte invalide.');
  }
  const base = header(cleanName(raw.name), seed as number);
  if (raw.map !== undefined) {
    const map = readMap(raw.map);
    const elements = isRecord(raw.elements) ? raw.elements : {};
    return { ...base, map, elements: readElements(elements, { cols: map[0]?.length ?? 0, rows: map.length }) };
  }
  if (!isRecord(raw.changes)) return fail('Niveau sans carte ni modifications.');
  return {
    ...base,
    base: typeof raw.base === 'string' ? raw.base.slice(0, 8) : '',
    changes: readChanges(raw.changes, planLevel(seed as number)),
  };
}

export function parseLevelText(text: string): LevelFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('Ce texte n’est pas du JSON valide.');
  }
  return parseLevel(raw);
}

/** Comme `parseLevel`, mais `null` si le niveau est illisible. */
export function tryParseLevel(raw: unknown): LevelFile | null {
  try {
    return parseLevel(raw);
  } catch {
    return null;
  }
}

const unpackCell = ([col, row]: PackedCell): GridCell => ({ col, row });
const unpackMount = ([col, row, side]: PackedMount): MountSpec => ({ col, row, side });
const unpackRoom = (spec: { door: PackedCell; room: PackedCell }): RoomSpec => ({
  door: unpackCell(spec.door),
  room: unpackCell(spec.room),
});

function applyElements(content: LevelContent, elements: LevelElements): void {
  const { ghosts, crank, breakers, vault, gate, sliders, incidents } = elements;
  if (ghosts) {
    content.ghosts = ghosts.map(([kind, col, row]): GhostPlacement => ({ kind, cell: { col, row } }));
  }
  if (crank !== undefined) content.crank = crank && unpackMount(crank);
  if (breakers) content.breakers = breakers.map(unpackMount);
  if (vault !== undefined) content.vault = vault && unpackRoom(vault);
  if (gate !== undefined) {
    content.gate = gate && ({
      ...unpackRoom(gate), lever: unpackMount(gate.lever), slab: unpackCell(gate.slab),
    } satisfies GateSpec);
  }
  if (sliders) {
    content.sliders = sliders.map(({ from, to }): SliderLayout => ({ from: unpackCell(from), to: unpackCell(to) }));
  }
  if (incidents) content.incidents = [...incidents];
}

/** Pose un calque sur la carte de sa graine. `base` n'est pas modifié. */
export function applyChanges(base: LevelContent, changes: LevelChanges): LevelContent {
  const content: LevelContent = { ...base, cells: [...base.cells] };
  const paint = (cells: readonly PackedCell[] | undefined, value: CellValue): void => {
    for (const [col, row] of cells ?? []) content.cells[cellIndex(col, row, base.cols)] = value;
  };
  paint(changes.walls, 1);
  paint(changes.floors, 0);
  if (changes.spawn) content.spawn = unpackCell(changes.spawn);
  if (changes.exit) content.exit = unpackCell(changes.exit);

  const removed = (changes.pelletsRemoved ?? []).map(unpackCell);
  const kept = base.pellets.filter((cell) => !hasCell(removed, cell));
  const added = (changes.pelletsAdded ?? [])
    .map(unpackCell)
    .filter((cell, i, all) => !hasCell(kept, cell) && !hasCell(all.slice(0, i), cell));
  // Une pastille murée ne se ramasse pas : la partie serait impossible à gagner.
  content.pellets = sortCells([...kept, ...added]).filter(
    (cell) => content.cells[cellIndex(cell.col, cell.row, base.cols)] === 0,
  );
  applyElements(content, changes);
  return content;
}

/** Contenu complet d'un niveau enregistré, calque ou non. */
export function resolveLevel(level: LevelFile): LevelContent {
  if (isOverlay(level)) return applyChanges(contentFromSeed(level.seed), level.changes);
  const { map } = level;
  const cols = map[0]?.length ?? 0;
  const text = map.join('');
  const find = (mark: string): GridCell[] =>
    [...text].flatMap((char, i) => (char === mark ? [{ col: i % cols, row: Math.floor(i / cols) }] : []));
  const content: LevelContent = {
    seed: level.seed,
    cols,
    rows: map.length,
    cells: [...text].map((char): CellValue => (char === '#' ? 1 : 0)),
    spawn: find('S')[0] ?? { col: 1, row: 1 },
    exit: find('E')[0] ?? { col: 1, row: 1 },
    pellets: find('.'),
    ghosts: [],
    crank: null,
    breakers: [],
    vault: null,
    gate: null,
    sliders: [],
    incidents: [],
  };
  applyElements(content, level.elements);
  return content;
}

/** Vrai si le générateur a changé depuis : le calque se pose sur une autre carte que prévu. */
export function isBaseOutdated(level: LevelFile): boolean {
  return isOverlay(level) && level.base !== fingerprintContent(contentFromSeed(level.seed));
}
