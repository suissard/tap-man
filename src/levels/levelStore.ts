import { isPlayable } from '../sim/levelCheck.ts';
import {
  LevelFormatError,
  MAX_LEVEL_NAME_LENGTH,
  parseLevelText,
  resolveLevel,
  tryParseLevel,
  type LevelFile,
} from '../sim/levelFormat.ts';

/** Niveaux du joueur, dans son navigateur : `{ [id]: { savedAtMs, level } }`. */
export const LEVELS_STORAGE_KEY = 'tapman.levels.v1';
/** Préfixe des identifiants des niveaux fournis avec le jeu. */
export const GAME_LEVEL_PREFIX = 'jeu-';

export type LevelStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface StoredLevel {
  id: string;
  level: LevelFile;
  /** Fourni avec le jeu : non modifiable, mais on peut en faire une copie. */
  readonly: boolean;
  /** Date du dernier enregistrement, pour les niveaux du joueur. */
  savedAtMs?: number;
}

function getStorage(): LevelStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

type RawLevels = Record<string, { savedAtMs: number; level: unknown }>;

function readRaw(storage: LevelStorage | null): RawLevels {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(LEVELS_STORAGE_KEY) ?? '{}');
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as RawLevels) : {};
  } catch {
    return {};
  }
}

/** Niveaux du joueur, du plus récent au plus ancien. Une entrée illisible est ignorée, pas effacée. */
export function listPlayerLevels(storage: LevelStorage | null = getStorage()): StoredLevel[] {
  return Object.entries(readRaw(storage))
    .sort(([, a], [, b]) => (b?.savedAtMs ?? 0) - (a?.savedAtMs ?? 0))
    .flatMap(([id, entry]) => {
      const level = tryParseLevel(entry?.level);
      return level ? [{ id, level, readonly: false, savedAtMs: entry.savedAtMs }] : [];
    });
}

/** Faux si le navigateur refuse l'écriture (stockage plein ou interdit). */
function writeRaw(levels: RawLevels, storage: LevelStorage | null): boolean {
  try {
    if (!storage) return false;
    storage.setItem(LEVELS_STORAGE_KEY, JSON.stringify(levels));
    return true;
  } catch {
    return false;
  }
}

export function savePlayerLevel(
  id: string,
  level: LevelFile,
  storage: LevelStorage | null = getStorage(),
  nowMs = Date.now(),
): boolean {
  return writeRaw({ ...readRaw(storage), [id]: { savedAtMs: nowMs, level } }, storage);
}

export function deletePlayerLevel(id: string, storage: LevelStorage | null = getStorage()): boolean {
  const levels = Object.entries(readRaw(storage)).filter(([key]) => key !== id);
  return writeRaw(Object.fromEntries(levels), storage);
}

export function createLevelId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Niveaux des fichiers `src/levels/game/*.json`, classés par nom de fichier. */
export function readGameLevels(files: Readonly<Record<string, unknown>>): StoredLevel[] {
  return Object.keys(files).sort().flatMap((path) => {
    const id = GAME_LEVEL_PREFIX + path.replace(/^.*\//, '').replace(/\.json$/, '');
    const level = tryParseLevel(files[path]);
    if (!level) console.warn(`[niveaux] Fichier illisible ignoré : ${path}`);
    return level ? [{ id, level, readonly: true }] : [];
  });
}

const GAME_LEVELS = readGameLevels(
  import.meta.glob('./game/*.json', { eager: true, import: 'default' }),
);

export function listGameLevels(): StoredLevel[] {
  return [...GAME_LEVELS];
}

export function listLevels(storage: LevelStorage | null = getStorage()): StoredLevel[] {
  return [...listPlayerLevels(storage), ...GAME_LEVELS];
}

export function findLevel(id: string, storage: LevelStorage | null = getStorage()): StoredLevel | null {
  return listLevels(storage).find((entry) => entry.id === id) ?? null;
}

/** Niveaux que l'on peut lancer : un brouillon incomplet reste dans l'éditeur. */
export function listPlayableLevels(storage: LevelStorage | null = getStorage()): StoredLevel[] {
  return listLevels(storage).filter(({ level }) => isPlayable(resolveLevel(level)));
}

/** Nom du fichier exporté : utilisable tel quel dans `src/levels/game/`. */
export function getLevelFileName(level: LevelFile): string {
  const slug = level.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, MAX_LEVEL_NAME_LENGTH);
  return `${slug || `niveau-${level.seed}`}.json`;
}

export type ImportResult = { ok: true; entry: StoredLevel } | { ok: false; reason: string };

/** Ajoute un fichier JSON aux niveaux du joueur, sous un nouvel identifiant : rien n'est écrasé. */
export function importLevelText(
  text: string,
  storage: LevelStorage | null = getStorage(),
  nowMs = Date.now(),
): ImportResult {
  let level: LevelFile;
  try {
    level = parseLevelText(text);
  } catch (error) {
    if (!(error instanceof LevelFormatError)) throw error;
    return { ok: false, reason: error.message };
  }
  const id = createLevelId();
  if (!savePlayerLevel(id, level, storage, nowMs)) {
    return { ok: false, reason: 'Le navigateur refuse l’enregistrement (stockage plein ou interdit).' };
  }
  return { ok: true, entry: { id, level, readonly: false, savedAtMs: nowMs } };
}
