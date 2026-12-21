/**
 * Modèle pur du vignettage de confort anti-cinétose (sans Three.js ni DOM).
 * - Opacité nulle sous les seuils bas (marche lente / micro-mouvements).
 * - Montée progressive jusqu'à un plafond strictement < 1 (conserve une vision minimale).
 * - Décroissance plus lente que la montée pour éviter tout clignotement.
 * - Désactivation totale lorsque `level === 'off'`.
 *
 * Les retours d'état `crouching` et `damaged` sont gérés séparément et ne doivent
 * jamais être fusionnés avec cette formule.
 */

export type ComfortLevel = 'off' | 'low' | 'medium' | 'high';

export const COMFORT_LEVEL_ORDER: readonly ComfortLevel[] = ['off', 'low', 'medium', 'high'];

export const COMFORT_LEVEL_LABELS: Record<ComfortLevel, string> = {
  off: 'Désactivé',
  low: 'Faible',
  medium: 'Moyen',
  high: 'Fort',
};

export const DEFAULT_COMFORT_LEVEL: ComfortLevel = 'medium';

/** Clé `localStorage` locale : n'entre jamais dans la seed ni dans le protocole réseau. */
export const COMFORT_STORAGE_KEY = 'tapman.vr.comfortLevel';

export interface ComfortPreset {
  /** Opacité maximale atteignable [0, 1) (jamais 100 %). */
  maxOpacity: number;
  /** Vitesse horizontale minimale déclenchant le vignettage (m/s). */
  speedThreshold: number;
  /** Vitesse horizontale atteignant la contribution maximale (m/s). */
  speedFull: number;
  /** Vitesse angulaire minimale déclenchant le vignettage (rad/s). */
  angularThreshold: number;
  /** Vitesse angulaire atteignant la contribution maximale (rad/s). */
  angularFull: number;
  /** Taux de montée exponentielle (1/s). */
  attackRate: number;
  /** Taux de décroissance exponentielle (1/s), strictement inférieur à `attackRate`. */
  decayRate: number;
}

export const COMFORT_PRESETS: Record<ComfortLevel, ComfortPreset> = {
  off: {
    maxOpacity: 0,
    speedThreshold: 0,
    speedFull: 1,
    angularThreshold: 0,
    angularFull: 1,
    attackRate: 1,
    decayRate: 1,
  },
  low: {
    maxOpacity: 0.42,
    speedThreshold: 0.8,
    speedFull: 4.0,
    angularThreshold: 0.45,
    angularFull: 3.2,
    attackRate: 8.0,
    decayRate: 2.2,
  },
  medium: {
    maxOpacity: 0.64,
    speedThreshold: 0.55,
    speedFull: 3.6,
    angularThreshold: 0.35,
    angularFull: 2.6,
    attackRate: 9.0,
    decayRate: 2.4,
  },
  high: {
    maxOpacity: 0.8,
    speedThreshold: 0.35,
    speedFull: 3.0,
    angularThreshold: 0.25,
    angularFull: 2.0,
    attackRate: 11.0,
    decayRate: 2.6,
  },
};

export interface VignetteSettings {
  level: ComfortLevel;
  /** Opacité courante (si fournie avec `dt`, applique le lissage asymétrique). */
  currentOpacity?: number;
  /** Pas de temps écoulé en secondes. */
  dt?: number;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function sanitizeSpeed(value: number): number {
  return Number.isFinite(value) ? Math.abs(value) : 0;
}

/** Calcule l'opacité cible instantanée avant lissage temporel. */
export function computeTargetVignetteOpacity(
  speed: number,
  angularSpeed: number,
  level: ComfortLevel,
): number {
  if (level === 'off') return 0;
  const preset = COMFORT_PRESETS[level];

  const s = sanitizeSpeed(speed);
  const w = sanitizeSpeed(angularSpeed);

  const linNorm =
    s <= preset.speedThreshold
      ? 0
      : Math.min(1, (s - preset.speedThreshold) / (preset.speedFull - preset.speedThreshold));
  const angNorm =
    w <= preset.angularThreshold
      ? 0
      : Math.min(
          1,
          (w - preset.angularThreshold) / (preset.angularFull - preset.angularThreshold),
        );

  const combined = Math.min(1, linNorm + angNorm);
  return combined * preset.maxOpacity;
}

/**
 * Calcule l'opacité du vignettage de confort.
 * - Sans `currentOpacity` / `dt`, retourne directement la valeur cible instantanée.
 * - Avec `currentOpacity` et `dt`, applique un lissage exponentiel où la décroissance
 *   est strictement plus lente que la montée.
 */
export function computeVignetteOpacity(
  speed: number,
  angularSpeed: number,
  settings: VignetteSettings,
): number {
  if (settings.level === 'off') return 0;
  const preset = COMFORT_PRESETS[settings.level];
  const target = computeTargetVignetteOpacity(speed, angularSpeed, settings.level);

  if (settings.currentOpacity === undefined || settings.dt === undefined) {
    return target;
  }

  const safePrev = Number.isFinite(settings.currentOpacity)
    ? Math.max(0, Math.min(preset.maxOpacity, settings.currentOpacity))
    : 0;
  const safeDt = Number.isFinite(settings.dt) ? Math.max(0, settings.dt) : 0;

  const rate = target >= safePrev ? preset.attackRate : preset.decayRate;
  const next = safePrev + (target - safePrev) * (1 - Math.exp(-rate * safeDt));

  if (target === 0 && next < 0.001) return 0;
  return Math.max(0, Math.min(preset.maxOpacity, next));
}

export function isComfortLevel(value: unknown): value is ComfortLevel {
  return (
    value === 'off' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high'
  );
}

/** Passe au réglage suivant dans le cycle `off -> low -> medium -> high -> off`. */
export function nextComfortLevel(current: ComfortLevel): ComfortLevel {
  const idx = COMFORT_LEVEL_ORDER.indexOf(current);
  const nextIdx = (idx + 1) % COMFORT_LEVEL_ORDER.length;
  return COMFORT_LEVEL_ORDER[nextIdx] ?? DEFAULT_COMFORT_LEVEL;
}

export function formatComfortLabel(level: ComfortLevel): string {
  return `Confort : ${COMFORT_LEVEL_LABELS[level]}`;
}

/** Charge le niveau de confort depuis un stockage clé/valeur (défaut : `'medium'`). */
export function loadComfortLevel(storage?: KeyValueStorage | null): ComfortLevel {
  if (!storage) return DEFAULT_COMFORT_LEVEL;
  try {
    const raw = storage.getItem(COMFORT_STORAGE_KEY);
    return isComfortLevel(raw) ? raw : DEFAULT_COMFORT_LEVEL;
  } catch {
    return DEFAULT_COMFORT_LEVEL;
  }
}

/** Persiste le niveau de confort sans jamais faire échouer le client si le stockage est bloqué. */
export function saveComfortLevel(
  level: ComfortLevel,
  storage?: KeyValueStorage | null,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(COMFORT_STORAGE_KEY, level);
    return true;
  } catch {
    return false;
  }
}
