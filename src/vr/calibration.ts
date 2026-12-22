/** Durée de l'écran de calibrage à l'entrée en VR (cahier des charges §6.3). */
export const CALIBRATION_SECONDS = 3;
export const MIN_CALIBRATION_HEIGHT = 0.8;
export const MAX_CALIBRATION_HEIGHT = 2.4;
/** En jeu, refuse un recalibrage si la tête est sous cette part de la taille connue. */
export const IN_GAME_CALIBRATION_MIN_RATIO = 0.85;

export function isPlausibleStandingHeight(height: number): boolean {
  return (
    Number.isFinite(height) && height >= MIN_CALIBRATION_HEIGHT && height <= MAX_CALIBRATION_HEIGHT
  );
}

/** Empêche d'enregistrer une posture accroupie comme taille debout pendant la partie. */
export function canRecalibrateInGame(headHeight: number, standingHeight: number): boolean {
  return (
    isPlausibleStandingHeight(headHeight) &&
    headHeight >= standingHeight * IN_GAME_CALIBRATION_MIN_RATIO
  );
}

/**
 * Compte à rebours « tenez-vous droit » : se termine à la gâchette ou après 3 s,
 * en retenant la plus grande hauteur observée. Attend toujours une mesure réelle.
 */
export class CalibrationCountdown {
  private remainingSeconds = CALIBRATION_SECONDS;
  private maxHeight = 0;

  get remaining(): number {
    return this.remainingSeconds;
  }

  /** `headHeight` vaut `null` tant que le casque n'est pas suivi. Retourne la taille retenue. */
  update(dt: number, headHeight: number | null, confirmed: boolean): number | null {
    if (headHeight === null || !isPlausibleStandingHeight(headHeight)) return null;
    if (confirmed) return headHeight;
    this.maxHeight = Math.max(this.maxHeight, headHeight);
    this.remainingSeconds = Math.max(0, this.remainingSeconds - dt);
    return this.remainingSeconds <= 0 ? this.maxHeight : null;
  }
}
