import { CROUCH_HEIGHT_RATIO, FINGER_CLEARANCE_Y } from './constants.ts';

/** Plage plausible d'une hauteur de tête debout (en mètres). */
export const MIN_PLAUSIBLE_HEAD_HEIGHT_M = 0.9;
export const MAX_PLAUSIBLE_HEAD_HEIGHT_M = 2.2;

/** En dessous ou égal à ce seuil, le casque est considéré posé (sol ou table basse). */
export const HEADSET_RESTING_MAX_HEIGHT_M = 0.6;

/** Demi-bande d'hystérésis autour du seuil d'accroupissement (±3 cm). */
export const CROUCH_HYSTERESIS_M = 0.03;

/** Durée minimale dans le nouvel état avant confirmation de bascule (ms). */
export const CROUCH_CONFIRMATION_MS = 80;

/** Marge de sécurité sous le doigt géant (`1,25 - 0,05 = 1,20 m`). */
export const FINGER_PASS_SAFETY_MARGIN_M = 0.05;

/** Références et ratios du mode assis. */
export const DEFAULT_SEATED_HEIGHT_M = 1.2;
export const MIN_SEATED_HEIGHT_M = 0.85;
export const MAX_SEATED_HEIGHT_M = 1.45;
export const SEATED_CROUCH_RATIO = 0.82;
export const SEATED_TO_STANDING_RATIO = 0.73;

export interface CrouchState {
  crouching: boolean;
  pendingCrouching: boolean | null;
  pendingElapsedMs: number;
  threshold: number;
  headsetResting: boolean;
}

export interface CrouchOptions {
  /** Durée écoulée depuis la frame précédente (ms). */
  dtMs?: number;
  /** Demi-bande d'hystérésis en mètres (défaut : 0,03 m). */
  hysteresisMeters?: number;
  /** Temps de confirmation avant changement d'état en ms (défaut : 80 ms). */
  confirmationMs?: number;
  /** Active le calcul du seuil relatif à une posture assise. */
  seated?: boolean;
  /** Hauteur de référence assise optionnelle (m). */
  seatedHeight?: number;
}

export type CalibrationRejectReason = 'ok' | 'headset_resting' | 'out_of_range';
export type CalibrationWarning = 'low_standing_height' | null;

export interface CalibrationValidationResult {
  accepted: boolean;
  measuredHeight: number;
  reason: CalibrationRejectReason;
  warning: CalibrationWarning;
  message: string;
}

/** Retourne vrai si la hauteur de tête debout est dans la plage plausible `[0,9 ; 2,2 m]`. */
export function isHeadHeightPlausible(height: number): boolean {
  return (
    Number.isFinite(height) &&
    height >= MIN_PLAUSIBLE_HEAD_HEIGHT_M &&
    height <= MAX_PLAUSIBLE_HEAD_HEIGHT_M
  );
}

/** Retourne vrai si la hauteur assise mesurée est dans la plage plausible `[0,85 ; 1,45 m]`. */
export function isSeatedHeightPlausible(height: number): boolean {
  return (
    Number.isFinite(height) &&
    height >= MIN_SEATED_HEIGHT_M &&
    height <= MAX_SEATED_HEIGHT_M
  );
}

/** Retourne vrai si la hauteur indique un casque posé (table, sol) ou une mesure invalide. */
export function isHeadsetResting(headHeight: number): boolean {
  return !Number.isFinite(headHeight) || headHeight <= HEADSET_RESTING_MAX_HEIGHT_M;
}

/**
 * Décision physique de passage sous le doigt géant basée sur la hauteur réelle de la tête
 * avec marge de sécurité (défaut : 5 cm sous `FINGER_CLEARANCE_Y = 1,25 m`, soit `≤ 1,20 m`).
 */
export function canPassUnderFinger(
  headHeight: number,
  clearance = FINGER_CLEARANCE_Y,
): boolean {
  if (!Number.isFinite(headHeight) || headHeight <= 0 || !Number.isFinite(clearance)) {
    return false;
  }
  return headHeight <= clearance - FINGER_PASS_SAFETY_MARGIN_M + 1e-9;
}

function clampSeatedHeight(height: number): number {
  return Math.max(MIN_SEATED_HEIGHT_M, Math.min(MAX_SEATED_HEIGHT_M, height));
}

/** Calcule le seuil d'accroupissement (mode debout ou mode assis). */
export function computeCrouchThreshold(
  standingHeight: number,
  options?: Pick<CrouchOptions, 'seated' | 'seatedHeight'>,
): number {
  if (options?.seated) {
    let seatedRef: number;
    if (options.seatedHeight !== undefined && Number.isFinite(options.seatedHeight)) {
      seatedRef = clampSeatedHeight(options.seatedHeight);
    } else if (Number.isFinite(standingHeight) && standingHeight <= MAX_SEATED_HEIGHT_M) {
      seatedRef = clampSeatedHeight(standingHeight);
    } else {
      const safeStanding = Number.isFinite(standingHeight) ? standingHeight : DEFAULT_SEATED_HEIGHT_M / SEATED_TO_STANDING_RATIO;
      seatedRef = clampSeatedHeight(safeStanding * SEATED_TO_STANDING_RATIO);
    }
    return seatedRef * SEATED_CROUCH_RATIO;
  }

  const safeStanding = Number.isFinite(standingHeight) ? Math.max(0.5, standingHeight) : 0.5;
  return safeStanding * CROUCH_HEIGHT_RATIO;
}

export function createInitialCrouchState(crouching = false): CrouchState {
  return {
    crouching,
    pendingCrouching: null,
    pendingElapsedMs: 0,
    threshold: 0,
    headsetResting: false,
  };
}

/**
 * Calcule l'état d'accroupissement avec hystérésis (±3 cm) et confirmation temporelle (80 ms).
 * - Traite explicitement le cas « casque posé » ou hauteur invalide (`<= 0`, `NaN`).
 * - Sans `previous` ni `dtMs`, effectue une évaluation instantanée (validation hôte stateless).
 */
export function computeCrouchState(
  headHeight: number,
  standingHeight: number,
  previous?: CrouchState | boolean,
  options?: CrouchOptions,
): CrouchState {
  const threshold = computeCrouchThreshold(standingHeight, options);

  if (!Number.isFinite(headHeight) || headHeight <= 0 || isHeadsetResting(headHeight)) {
    return {
      crouching: false,
      pendingCrouching: null,
      pendingElapsedMs: 0,
      threshold,
      headsetResting: true,
    };
  }

  // Appel stateless (ex. validation autoritaire côté hôte dans poseValidation.ts).
  if (previous === undefined && options?.dtMs === undefined) {
    return {
      crouching: headHeight <= threshold,
      pendingCrouching: null,
      pendingElapsedMs: 0,
      threshold,
      headsetResting: false,
    };
  }

  const prevCrouching = typeof previous === 'boolean' ? previous : (previous?.crouching ?? false);
  const prevPending =
    typeof previous === 'object' && previous !== null ? previous.pendingCrouching : null;
  const prevElapsedMs =
    typeof previous === 'object' && previous !== null ? previous.pendingElapsedMs : 0;

  const hysteresis =
    options?.hysteresisMeters !== undefined && Number.isFinite(options.hysteresisMeters)
      ? Math.max(0, options.hysteresisMeters)
      : CROUCH_HYSTERESIS_M;
  const confirmationMs =
    options?.confirmationMs !== undefined && Number.isFinite(options.confirmationMs)
      ? Math.max(0, options.confirmationMs)
      : CROUCH_CONFIRMATION_MS;
  const safeDtMs =
    options?.dtMs !== undefined && Number.isFinite(options.dtMs) ? Math.max(0, options.dtMs) : 0;

  const enterThreshold = threshold - hysteresis;
  const exitThreshold = threshold + hysteresis;
  const desired = prevCrouching ? headHeight < exitThreshold : headHeight <= enterThreshold;

  if (desired === prevCrouching) {
    return {
      crouching: prevCrouching,
      pendingCrouching: null,
      pendingElapsedMs: 0,
      threshold,
      headsetResting: false,
    };
  }

  const baseElapsed = prevPending === desired ? Math.max(0, prevElapsedMs) : 0;
  const elapsed = baseElapsed + safeDtMs;
  if (elapsed + 1e-9 >= confirmationMs) {
    return {
      crouching: desired,
      pendingCrouching: null,
      pendingElapsedMs: 0,
      threshold,
      headsetResting: false,
    };
  }

  return {
    crouching: prevCrouching,
    pendingCrouching: desired,
    pendingElapsedMs: elapsed,
    threshold,
    headsetResting: false,
  };
}

/**
 * Valide une mesure de calibration en affichant toujours la hauteur réellement mesurée
 * (jamais une valeur de repli silencieuse).
 */
export function validateCalibrationHeight(
  measuredHeight: number,
  options?: { seated?: boolean },
): CalibrationValidationResult {
  if (!Number.isFinite(measuredHeight)) {
    return {
      accepted: false,
      measuredHeight,
      reason: 'headset_resting',
      warning: null,
      message: 'Calibration refusée : hauteur du casque invalide ou indisponible.',
    };
  }

  const formatted = measuredHeight.toFixed(2);
  if (isHeadsetResting(measuredHeight)) {
    return {
      accepted: false,
      measuredHeight,
      reason: 'headset_resting',
      warning: null,
      message: `Calibration refusée : casque posé détecté (${formatted} m).`,
    };
  }

  if (options?.seated) {
    if (!isSeatedHeightPlausible(measuredHeight)) {
      return {
        accepted: false,
        measuredHeight,
        reason: 'out_of_range',
        warning: null,
        message: `Calibration assise refusée : ${formatted} m hors plage (${MIN_SEATED_HEIGHT_M.toFixed(2)}–${MAX_SEATED_HEIGHT_M.toFixed(2)} m).`,
      };
    }
    return {
      accepted: true,
      measuredHeight,
      reason: 'ok',
      warning: null,
      message: `Hauteur assise calibrée (${formatted} m).`,
    };
  }

  if (!isHeadHeightPlausible(measuredHeight)) {
    return {
      accepted: false,
      measuredHeight,
      reason: 'out_of_range',
      warning: null,
      message: `Calibration debout refusée : ${formatted} m hors plage (${MIN_PLAUSIBLE_HEAD_HEIGHT_M.toFixed(2)}–${MAX_PLAUSIBLE_HEAD_HEIGHT_M.toFixed(2)} m).`,
    };
  }

  if (measuredHeight <= FINGER_CLEARANCE_Y) {
    return {
      accepted: true,
      measuredHeight,
      reason: 'ok',
      warning: 'low_standing_height',
      message: `Taille debout calibrée (${formatted} m) — mesure basse : vérifiez que vous êtes bien debout (ou activez le mode assis).`,
    };
  }

  return {
    accepted: true,
    measuredHeight,
    reason: 'ok',
    warning: null,
    message: `Taille debout calibrée (${formatted} m).`,
  };
}
