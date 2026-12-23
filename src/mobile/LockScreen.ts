import type { ScreenLock } from '../sim/types.ts';

/** Écrans de panne du mobile : noir (courant coupé) ou grille à débloquer. */
export class LockScreen {
  private readonly blackoutEl: HTMLElement;
  private readonly lockEl: HTMLElement;
  private readonly onKey: (key: number) => void;
  private signature = '';

  constructor(blackoutEl: HTMLElement, lockEl: HTMLElement, onKey: (key: number) => void) {
    this.blackoutEl = blackoutEl;
    this.lockEl = lockEl;
    this.onKey = onKey;
    // `pointerdown` : réponse immédiate, sans attendre la fin de l'appui.
    this.lockEl.addEventListener('pointerdown', (event) => {
      const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
      if (key !== undefined) this.onKey(Number(key));
    });
  }

  update(blackout: boolean, lock: ScreenLock | null): void {
    const signature = `${blackout}|${lock?.keys.join('') ?? ''}|${lock?.progress ?? ''}`;
    if (signature === this.signature) return;
    this.signature = signature;
    this.blackoutEl.classList.toggle('hidden', !blackout);
    this.lockEl.classList.toggle('hidden', lock === null);
    if (!lock) return;
    const slots = lock.code
      .map((digit, i) =>
        i < lock.progress
          ? `<span class="lock-slot filled">${digit}</span>`
          : '<span class="lock-slot">?</span>',
      )
      .join('');
    const keys = lock.keys
      .map((digit, i) => `<button class="lock-key" type="button" data-key="${i}">${digit}</button>`)
      .join('');
    this.lockEl.innerHTML = `
      <strong>Écran verrouillé</strong>
      <p>Le coureur voit la solution en regardant le ciel.</p>
      <div class="lock-slots">${slots}</div>
      <div class="lock-grid">${keys}</div>
    `;
  }
}
