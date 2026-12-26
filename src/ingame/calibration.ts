import { isHeadHeightPlausible, isSeatedHeightPlausible } from '../sim/crouch.ts';

/** Durée de l'écran de calibrage à l'entrée en VR (cahier des charges §6.3). */
export const CALIBRATION_SECONDS = 3;
/** En jeu, refuse un recalibrage si la tête est sous cette part de la taille connue. */
export const IN_GAME_CALIBRATION_MIN_RATIO = 0.85;

/** Empêche d'enregistrer une posture accroupie comme taille de référence pendant la partie. */
export function canRecalibrateInGame(headHeight: number, referenceHeight: number): boolean {
  return headHeight >= referenceHeight * IN_GAME_CALIBRATION_MIN_RATIO;
}

/**
 * Compte à rebours « tenez-vous droit » : se termine à la gâchette ou après 3 s,
 * en retenant la plus grande hauteur observée. Attend toujours une mesure réelle.
 */
export class CalibrationCountdown {
  private remainingSeconds = CALIBRATION_SECONDS;
  private maxHeight = 0;
  private readonly isPlausible: (height: number) => boolean;

  constructor(seated = false) {
    this.isPlausible = seated ? isSeatedHeightPlausible : isHeadHeightPlausible;
  }

  get remaining(): number {
    return this.remainingSeconds;
  }

  /** `headHeight` vaut `null` tant que le casque n'est pas suivi. Retourne la taille retenue. */
  update(dt: number, headHeight: number | null, confirmed: boolean): number | null {
    if (headHeight === null || !this.isPlausible(headHeight)) return null;
    if (confirmed) return headHeight;
    this.maxHeight = Math.max(this.maxHeight, headHeight);
    this.remainingSeconds = Math.max(0, this.remainingSeconds - dt);
    return this.remainingSeconds <= 0 ? this.maxHeight : null;
  }
}
