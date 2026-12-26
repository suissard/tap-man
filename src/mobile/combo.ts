/** Délai (s de jeu) pour enchaîner la pastille suivante sans perdre la série. */
export const COMBO_WINDOW_SECONDS = 3;

const TIERS: readonly (readonly [number, string])[] = [
  [16, 'Légendaire !'],
  [11, 'Incroyable !'],
  [7, 'Génial !'],
  [4, 'Super !'],
  [2, 'Bien !'],
];

export function getComboLabel(count: number): string {
  return TIERS.find(([min]) => count >= min)?.[1] ?? '';
}

/** Série de pastilles, mesurée en temps de jeu : une pause ne la casse pas. Sans effet sur la simulation. */
export class ComboTracker {
  private count = 0;
  private bestCount = 0;
  private lastAt = 0;

  get best(): number {
    return this.bestCount;
  }

  reset(): void {
    this.count = 0;
    this.bestCount = 0;
    this.lastAt = 0;
  }

  break(): void {
    this.count = 0;
  }

  hit(elapsedTime: number): number {
    this.count = this.current(elapsedTime) + 1;
    this.lastAt = elapsedTime;
    this.bestCount = Math.max(this.bestCount, this.count);
    return this.count;
  }

  current(elapsedTime: number): number {
    return elapsedTime - this.lastAt <= COMBO_WINDOW_SECONDS ? this.count : 0;
  }

  /** Part de temps restant avant la fin de la série (1 → 0). */
  remainingRatio(elapsedTime: number): number {
    if (this.current(elapsedTime) === 0) return 0;
    return Math.max(0, 1 - (elapsedTime - this.lastAt) / COMBO_WINDOW_SECONDS);
  }
}

/** Étoiles de fin de niveau : 3 sans perdre de vie, 2 s'il en reste plusieurs, sinon 1. */
export function getVictoryStars(lives: number, maxLives: number): 1 | 2 | 3 {
  if (lives >= maxLives) return 3;
  return lives > 1 ? 2 : 1;
}
