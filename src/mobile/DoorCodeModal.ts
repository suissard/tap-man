import { VAULT_CODE_LENGTH } from '../sim/constants.ts';
import { gridToWorld } from '../sim/maze.ts';
import type { SimState, Vec2 } from '../sim/types.ts';

/** Retourne vrai si le point monde se trouve sur la porte verrouillée de la salle forte. */
export function isVaultDoorAt(state: SimState, point: Vec2): boolean {
  const vault = state.maze.gadgets?.vault;
  if (!vault || state.gadgets.vaultOpen) return false;
  const center = gridToWorld(vault.door.col, vault.door.row, state.maze.cellSize);
  const half = state.maze.cellSize * 0.5;
  return Math.abs(point.x - center.x) <= half && Math.abs(point.z - center.z) <= half;
}

export interface DoorCodeModalOptions {
  overlayEl: HTMLElement;
  onSubmit: (code: string) => boolean;
  onClose?: () => void;
  codeLength?: number;
}

/**
 * Plaque modale de saisie du code de la salle forte côté hôte mobile.
 * Accessible au doigt dès 390 px, sans `prompt()`, avec effacement, validation et fermeture.
 */
export class DoorCodeModal {
  private readonly overlayEl: HTMLElement;
  private readonly onSubmit: (code: string) => boolean;
  private readonly onClose?: () => void;
  private readonly codeLength: number;
  private input = '';
  private errorMessage = '';

  private slotsEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private submitBtnEl!: HTMLButtonElement;

  private readonly onKeyDownBound = (event: KeyboardEvent) => this.handleKeyDown(event);

  constructor(options: DoorCodeModalOptions) {
    this.overlayEl = options.overlayEl;
    this.onSubmit = options.onSubmit;
    this.onClose = options.onClose;
    this.codeLength = options.codeLength ?? VAULT_CODE_LENGTH;

    this.render();
    this.bindEvents();
    this.syncDisplay();
    document.addEventListener('keydown', this.onKeyDownBound);
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKeyDownBound);
  }

  isOpen(): boolean {
    return !this.overlayEl.classList.contains('hidden');
  }

  getInput(): string {
    return this.input;
  }

  open(): void {
    this.input = '';
    this.errorMessage = '';
    this.syncDisplay();
    this.overlayEl.classList.remove('hidden');
  }

  close(): void {
    if (!this.isOpen()) return;
    this.input = '';
    this.errorMessage = '';
    this.syncDisplay();
    this.overlayEl.classList.add('hidden');
    this.onClose?.();
  }

  private render(): void {
    const keypadKeys: ReadonlyArray<{ label: string; attrs: string; extraClass?: string }> = [
      { label: '1', attrs: 'data-digit="1"' },
      { label: '2', attrs: 'data-digit="2"' },
      { label: '3', attrs: 'data-digit="3"' },
      { label: '4', attrs: 'data-digit="4"' },
      { label: '5', attrs: 'data-digit="5"' },
      { label: '6', attrs: 'data-digit="6"' },
      { label: '7', attrs: 'data-digit="7"' },
      { label: '8', attrs: 'data-digit="8"' },
      { label: '9', attrs: 'data-digit="9"' },
      { label: 'Effacer', attrs: 'data-action="clear"', extraClass: 'door-code-key-fn' },
      { label: '0', attrs: 'data-digit="0"' },
      { label: '⌫', attrs: 'data-action="backspace" aria-label="Supprimer le dernier chiffre"', extraClass: 'door-code-key-fn' },
    ];

    const keysHtml = keypadKeys
      .map(
        (k) =>
          `<button class="door-code-key${k.extraClass ? ` ${k.extraClass}` : ''}" type="button" ${k.attrs}>${k.label}</button>`,
      )
      .join('');

    this.overlayEl.innerHTML = `
      <div class="modal door-code-modal">
        <h2 id="door-code-title">Porte verrouillée</h2>
        <p class="door-code-hint">
          Saisissez le code à ${this.codeLength} chiffres lu en chiffres romains sur la porte par le coureur.
        </p>
        <div class="door-code-slots" id="door-code-slots" aria-live="polite"></div>
        <p class="door-code-error hidden" id="door-code-error" role="alert"></p>
        <div class="door-code-keypad" id="door-code-keypad">
          ${keysHtml}
        </div>
        <div class="row door-code-actions">
          <button class="btn" id="btn-door-code-close" type="button">Fermer</button>
          <button class="btn btn-primary" id="btn-door-code-submit" type="button">Valider</button>
        </div>
      </div>
    `;

    this.slotsEl = this.mustEl('door-code-slots');
    this.errorEl = this.mustEl('door-code-error');
    this.submitBtnEl = this.mustEl('btn-door-code-submit') as HTMLButtonElement;
  }

  private bindEvents(): void {
    const keypad = this.mustEl('door-code-keypad');
    keypad.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!btn) return;
      const digit = btn.dataset.digit;
      if (digit !== undefined) {
        this.appendDigit(digit);
        return;
      }
      if (btn.dataset.action === 'clear') {
        this.clearInput();
      } else if (btn.dataset.action === 'backspace') {
        this.backspace();
      }
    });

    this.submitBtnEl.addEventListener('click', () => this.submit());
    this.mustEl('btn-door-code-close').addEventListener('click', () => this.close());
    this.overlayEl.addEventListener('click', (event) => {
      if (event.target === this.overlayEl) this.close();
    });
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (!this.isOpen()) return;
    if (event.key >= '0' && event.key <= '9') {
      event.preventDefault();
      this.appendDigit(event.key);
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      this.backspace();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    }
  }

  private appendDigit(digit: string): void {
    if (this.input.length >= this.codeLength) return;
    this.input += digit;
    this.errorMessage = '';
    this.syncDisplay();
  }

  private backspace(): void {
    if (this.input.length === 0) return;
    this.input = this.input.slice(0, -1);
    this.errorMessage = '';
    this.syncDisplay();
  }

  private clearInput(): void {
    this.input = '';
    this.errorMessage = '';
    this.syncDisplay();
  }

  private submit(): void {
    const accepted = this.onSubmit(this.input);
    if (accepted) {
      this.close();
      return;
    }
    this.input = '';
    this.errorMessage = 'Code incorrect. Vérifiez les chiffres romains et réessayez.';
    this.syncDisplay();
  }

  private syncDisplay(): void {
    this.slotsEl.innerHTML = Array.from({ length: this.codeLength }, (_, i) => {
      const ch = this.input[i];
      return ch !== undefined
        ? `<span class="door-code-slot filled">${ch}</span>`
        : '<span class="door-code-slot">–</span>';
    }).join('');
    this.errorEl.textContent = this.errorMessage;
    this.errorEl.classList.toggle('hidden', this.errorMessage === '');
  }

  private mustEl(id: string): HTMLElement {
    const el = this.overlayEl.querySelector<HTMLElement>(`#${id}`);
    if (!el) throw new Error(`Élément DoorCodeModal introuvable : #${id}`);
    return el;
  }
}
