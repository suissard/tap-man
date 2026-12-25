import * as C from './constants.ts';

/** Clé versionnée dans `localStorage` pour la persistance des réglages hôte. */
export const TUNING_STORAGE_KEY = 'tapman.tuning.v1';

export const MIN_TUNING_LIVES = 1;
export const MAX_TUNING_LIVES = 5;

export const MIN_TUNING_FINGER_RADIUS = 0.4;
export const MAX_TUNING_FINGER_RADIUS = 1.6;

export const MIN_TUNING_FINGER_TELEGRAPH = 0.05;
export const MAX_TUNING_FINGER_TELEGRAPH = 1.0;

export const MIN_TUNING_SPEED_FACTOR = 0.3;
export const MAX_TUNING_SPEED_FACTOR = 2.5;

/** Vitesses configurables par famille de fantôme (en m/s, sauf `power` qui est un multiplicateur). */
export interface GhostSpeedTuning {
  stalker: number;
  shy: number;
  crawler: number;
  electric: number;
  specter: number;
  balloon: number;
  blind: number;
  mimic: number;
  thief: number;
  twin: number;
  /** Multiplicateur appliqué aux fantômes lorsqu'ils fuient (Super-Gomme). */
  power: number;
}

export type GhostSpeedKey = keyof GhostSpeedTuning;

export const GHOST_SPEED_KEYS: readonly GhostSpeedKey[] = [
  'stalker',
  'shy',
  'crawler',
  'electric',
  'specter',
  'balloon',
  'blind',
  'mimic',
  'thief',
  'twin',
  'power',
];

/** Réglages d'équilibrage d'une partie, portés par `SimState.tuning`. */
export interface Tuning {
  lives: number;
  fingerRadius: number;
  fingerTelegraphSeconds: number;
  playerWalkSpeed: number;
  ghostSpeeds: GhostSpeedTuning;
}

/** Sous-ensemble minimal compatible `Storage` (`localStorage`) pour testabilité sans DOM. */
export interface TuningStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Valeurs par défaut strictement dérivées des constantes de simulation. */
export const DEFAULT_TUNING: Readonly<Tuning> = {
  lives: C.MAX_LIVES,
  fingerRadius: C.FINGER_RADIUS,
  fingerTelegraphSeconds: C.FINGER_TELEGRAPH_SECONDS,
  playerWalkSpeed: C.PLAYER_WALK_SPEED,
  ghostSpeeds: {
    stalker: C.STALKER_SPEED,
    shy: C.SHY_SPEED,
    crawler: C.CRAWLER_SPEED_STRAIGHT,
    electric: C.ELECTRIC_SPEED,
    specter: C.SPECTER_SPEED,
    balloon: C.BALLOON_SPEED,
    blind: C.BLIND_ALERT_SPEED,
    mimic: C.MIMIC_ATTACK_SPEED,
    thief: C.THIEF_SPEED,
    twin: C.TWIN_RUSH_SPEED,
    power: C.POWER_GHOST_SPEED_MULTIPLIER,
  },
};

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Calcule les bornes `[0,3×, 2,5×]` arrondies au millième pour une vitesse par défaut. */
export function getSpeedBounds(defaultValue: number): { min: number; max: number } {
  return {
    min: round3(defaultValue * MIN_TUNING_SPEED_FACTOR),
    max: round3(defaultValue * MAX_TUNING_SPEED_FACTOR),
  };
}

/**
 * Met à l'échelle une vitesse secondaire (ex. virage du Rampeur, retraite du Timide)
 * proportionnellement à la vitesse principale de la même famille.
 * Retourne la constante exacte lorsque le réglage vaut la valeur par défaut.
 */
export function scaleSpeedByRatio(
  baseConstant: number,
  tunedPrimary: number,
  defaultPrimary: number,
): number {
  if (tunedPrimary === defaultPrimary || defaultPrimary === 0) {
    return baseConstant;
  }
  return baseConstant * (tunedPrimary / defaultPrimary);
}

/** Retourne une copie profonde indépendante d'un objet `Tuning`. */
export function cloneTuning(tuning: Tuning): Tuning {
  return {
    lives: tuning.lives,
    fingerRadius: tuning.fingerRadius,
    fingerTelegraphSeconds: tuning.fingerTelegraphSeconds,
    playerWalkSpeed: tuning.playerWalkSpeed,
    ghostSpeeds: { ...tuning.ghostSpeeds },
  };
}

/** Retourne le `Tuning` effectif porté par un état de simulation (repli sur `DEFAULT_TUNING`). */
export function getSimTuning(state: { tuning?: Tuning }): Tuning {
  return state.tuning ?? DEFAULT_TUNING;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeFiniteNumber(
  raw: unknown,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return defaultValue;
  }
  return Math.max(min, Math.min(max, raw));
}

function sanitizeSpeed(raw: unknown, defaultValue: number): number {
  const { min, max } = getSpeedBounds(defaultValue);
  return sanitizeFiniteNumber(raw, defaultValue, min, max);
}

/**
 * Nettoie et borne une valeur arbitraire en un `Tuning` valide.
 * - Ignore tout champ inconnu.
 * - Remplace toute valeur non finie ou non numérique par la valeur par défaut.
 * - Ne lève jamais d'exception.
 */
export function sanitizeTuning(raw: unknown): Tuning {
  if (!isPlainObject(raw)) {
    return cloneTuning(DEFAULT_TUNING);
  }

  const rawLives = raw.lives;
  const lives =
    typeof rawLives === 'number' && Number.isFinite(rawLives)
      ? Math.max(MIN_TUNING_LIVES, Math.min(MAX_TUNING_LIVES, Math.round(rawLives)))
      : DEFAULT_TUNING.lives;

  const fingerRadius = sanitizeFiniteNumber(
    raw.fingerRadius,
    DEFAULT_TUNING.fingerRadius,
    MIN_TUNING_FINGER_RADIUS,
    MAX_TUNING_FINGER_RADIUS,
  );

  const fingerTelegraphSeconds = sanitizeFiniteNumber(
    raw.fingerTelegraphSeconds,
    DEFAULT_TUNING.fingerTelegraphSeconds,
    MIN_TUNING_FINGER_TELEGRAPH,
    MAX_TUNING_FINGER_TELEGRAPH,
  );

  const playerWalkSpeed = sanitizeSpeed(raw.playerWalkSpeed, DEFAULT_TUNING.playerWalkSpeed);

  const rawGhosts = isPlainObject(raw.ghostSpeeds) ? raw.ghostSpeeds : {};
  const defGhosts = DEFAULT_TUNING.ghostSpeeds;

  return {
    lives,
    fingerRadius,
    fingerTelegraphSeconds,
    playerWalkSpeed,
    ghostSpeeds: {
      stalker: sanitizeSpeed(rawGhosts.stalker, defGhosts.stalker),
      shy: sanitizeSpeed(rawGhosts.shy, defGhosts.shy),
      crawler: sanitizeSpeed(rawGhosts.crawler, defGhosts.crawler),
      electric: sanitizeSpeed(rawGhosts.electric, defGhosts.electric),
      specter: sanitizeSpeed(rawGhosts.specter, defGhosts.specter),
      balloon: sanitizeSpeed(rawGhosts.balloon, defGhosts.balloon),
      blind: sanitizeSpeed(rawGhosts.blind, defGhosts.blind),
      mimic: sanitizeSpeed(rawGhosts.mimic, defGhosts.mimic),
      thief: sanitizeSpeed(rawGhosts.thief, defGhosts.thief),
      twin: sanitizeSpeed(rawGhosts.twin, defGhosts.twin),
      power: sanitizeSpeed(rawGhosts.power, defGhosts.power),
    },
  };
}

function isFiniteInBounds(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

/** Validation stricte pour le protocole réseau : exige des nombres finis et déjà bornés. */
export function isValidTuning(raw: unknown): raw is Tuning {
  if (!isPlainObject(raw)) return false;
  if (
    typeof raw.lives !== 'number' ||
    !Number.isInteger(raw.lives) ||
    raw.lives < MIN_TUNING_LIVES ||
    raw.lives > MAX_TUNING_LIVES
  ) {
    return false;
  }
  if (!isFiniteInBounds(raw.fingerRadius, MIN_TUNING_FINGER_RADIUS, MAX_TUNING_FINGER_RADIUS)) {
    return false;
  }
  if (
    !isFiniteInBounds(
      raw.fingerTelegraphSeconds,
      MIN_TUNING_FINGER_TELEGRAPH,
      MAX_TUNING_FINGER_TELEGRAPH,
    )
  ) {
    return false;
  }
  const walkBounds = getSpeedBounds(DEFAULT_TUNING.playerWalkSpeed);
  if (!isFiniteInBounds(raw.playerWalkSpeed, walkBounds.min, walkBounds.max)) {
    return false;
  }
  if (!isPlainObject(raw.ghostSpeeds)) return false;
  for (const key of GHOST_SPEED_KEYS) {
    const bounds = getSpeedBounds(DEFAULT_TUNING.ghostSpeeds[key]);
    if (!isFiniteInBounds(raw.ghostSpeeds[key], bounds.min, bounds.max)) {
      return false;
    }
  }
  return true;
}

/** Compare deux objets `Tuning` champ par champ. */
export function isTuningEqual(a: Tuning, b: Tuning): boolean {
  if (
    a.lives !== b.lives ||
    a.fingerRadius !== b.fingerRadius ||
    a.fingerTelegraphSeconds !== b.fingerTelegraphSeconds ||
    a.playerWalkSpeed !== b.playerWalkSpeed
  ) {
    return false;
  }
  for (const key of GHOST_SPEED_KEYS) {
    if (a.ghostSpeeds[key] !== b.ghostSpeeds[key]) return false;
  }
  return true;
}

function getDefaultStorage(): TuningStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Charge les réglages depuis `localStorage` (repli silencieux sur `DEFAULT_TUNING`). */
export function loadTuning(storage: TuningStorage | null = getDefaultStorage()): Tuning {
  if (!storage) return cloneTuning(DEFAULT_TUNING);
  try {
    const raw = storage.getItem(TUNING_STORAGE_KEY);
    if (!raw) return cloneTuning(DEFAULT_TUNING);
    return sanitizeTuning(JSON.parse(raw));
  } catch {
    return cloneTuning(DEFAULT_TUNING);
  }
}

/** Persiste les réglages bornés dans `localStorage` sans jamais lever si le stockage échoue. */
export function saveTuning(
  tuning: Tuning,
  storage: TuningStorage | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(TUNING_STORAGE_KEY, JSON.stringify(sanitizeTuning(tuning)));
    return true;
  } catch {
    return false;
  }
}
