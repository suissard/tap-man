import {
  DEFAULT_TUNING,
  MAX_TUNING_FINGER_RADIUS,
  MAX_TUNING_FINGER_TELEGRAPH,
  MAX_TUNING_LIVES,
  MIN_TUNING_FINGER_RADIUS,
  MIN_TUNING_FINGER_TELEGRAPH,
  MIN_TUNING_LIVES,
  cloneTuning,
  getSpeedBounds,
  sanitizeTuning,
  type GhostSpeedKey,
  type Tuning,
} from '../sim/tuning.ts';

export interface GhostSpeedControlMeta {
  key: GhostSpeedKey;
  label: string;
  unit: 'm/s' | '×';
}

/** Libellés français en clair des vitesses de fantômes exposées dans l'écran de réglages. */
export const GHOST_SPEED_CONTROLS: readonly GhostSpeedControlMeta[] = [
  { key: 'stalker', label: 'Rôdeur', unit: 'm/s' },
  { key: 'shy', label: 'Timide', unit: 'm/s' },
  { key: 'crawler', label: 'Rampeur', unit: 'm/s' },
  { key: 'electric', label: 'Électrique', unit: 'm/s' },
  { key: 'specter', label: 'Spectre', unit: 'm/s' },
  { key: 'balloon', label: 'Ballon', unit: 'm/s' },
  { key: 'blind', label: 'Aveugle', unit: 'm/s' },
  { key: 'mimic', label: 'Imitateur', unit: 'm/s' },
  { key: 'thief', label: 'Voleur', unit: 'm/s' },
  { key: 'twin', label: 'Jumeaux', unit: 'm/s' },
  { key: 'power', label: 'Fuite (Super-Gomme)', unit: '×' },
];

export const MIN_FINGER_DIAMETER_CM = Math.round(MIN_TUNING_FINGER_RADIUS * 200);
export const MAX_FINGER_DIAMETER_CM = Math.round(MAX_TUNING_FINGER_RADIUS * 200);
export const FINGER_DIAMETER_STEP_CM = 5;

export function fingerRadiusToDiameterCm(radiusMeters: number): number {
  return Math.round(radiusMeters * 200);
}

export function diameterCmToFingerRadius(diameterCm: number): number {
  return diameterCm / 200;
}

export function formatLivesValue(lives: number): string {
  return lives === 1 ? '1 vie' : `${lives} vies`;
}

export function formatDiameterCm(radiusMeters: number): string {
  return `${fingerRadiusToDiameterCm(radiusMeters)} cm`;
}

export function formatSpeedValue(value: number, unit: 'm/s' | '×' = 'm/s'): string {
  const formatted = value.toFixed(2).replace('.', ',');
  return unit === '×' ? `${formatted}×` : `${formatted} m/s`;
}

export function formatSecondsValue(value: number): string {
  return `${value.toFixed(2).replace('.', ',')} s`;
}

export interface TuningPanelOptions {
  overlayEl: HTMLElement;
  initialTuning: Tuning;
  onChange: (tuning: Tuning) => void;
  onClose?: () => void;
}

/**
 * Écran modal de réglages d'équilibrage côté hôte mobile.
 * Utilisable dès 390 px de large, sans dépendance externe.
 */
export class TuningPanel {
  private readonly overlayEl: HTMLElement;
  private readonly onChange: (tuning: Tuning) => void;
  private readonly onClose?: () => void;
  private tuning: Tuning;

  private livesInput!: HTMLInputElement;
  private livesValueEl!: HTMLElement;
  private fingerInput!: HTMLInputElement;
  private fingerValueEl!: HTMLElement;
  private fingerTelegraphInput!: HTMLInputElement;
  private fingerTelegraphValueEl!: HTMLElement;
  private walkInput!: HTMLInputElement;
  private walkValueEl!: HTMLElement;
  private readonly ghostInputs = new Map<GhostSpeedKey, HTMLInputElement>();
  private readonly ghostValueEls = new Map<GhostSpeedKey, HTMLElement>();

  private readonly onKeyDownBound = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.isOpen()) {
      this.close();
    }
  };

  constructor(options: TuningPanelOptions) {
    this.overlayEl = options.overlayEl;
    this.onChange = options.onChange;
    this.onClose = options.onClose;
    this.tuning = sanitizeTuning(options.initialTuning);

    this.render();
    this.bindEvents();
    this.syncControls();
    document.addEventListener('keydown', this.onKeyDownBound);
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKeyDownBound);
  }

  isOpen(): boolean {
    return !this.overlayEl.classList.contains('hidden');
  }

  open(): void {
    this.syncControls();
    this.overlayEl.classList.remove('hidden');
  }

  close(): void {
    if (!this.isOpen()) return;
    this.overlayEl.classList.add('hidden');
    this.onClose?.();
  }

  getTuning(): Tuning {
    return cloneTuning(this.tuning);
  }

  setTuning(tuning: Tuning): void {
    this.tuning = sanitizeTuning(tuning);
    this.syncControls();
  }

  private render(): void {
    const walkBounds = getSpeedBounds(DEFAULT_TUNING.playerWalkSpeed);
    const ghostRowsHtml = GHOST_SPEED_CONTROLS.map((meta) => {
      const bounds = getSpeedBounds(DEFAULT_TUNING.ghostSpeeds[meta.key]);
      const inputId = `tuning-ghost-${meta.key}`;
      const valueId = `tuning-ghost-${meta.key}-val`;
      return `
        <div class="tuning-row">
          <div class="tuning-row-head">
            <label for="${inputId}">${meta.label}</label>
            <output class="tuning-value" id="${valueId}" for="${inputId}"></output>
          </div>
          <input
            class="tuning-slider"
            id="${inputId}"
            type="range"
            min="${bounds.min}"
            max="${bounds.max}"
            step="0.01"
            data-ghost-speed="${meta.key}"
          />
        </div>
      `;
    }).join('');

    this.overlayEl.innerHTML = `
      <div class="modal tuning-modal">
        <div class="tuning-header">
          <h2 id="tuning-title">Réglages de la partie</h2>
          <p class="tuning-notice" role="note">
            Enregistrés automatiquement. Les changements prennent effet à la
            <strong>nouvelle partie</strong> (appuyez sur « Rejouer » pour les appliquer).
          </p>
        </div>

        <div class="tuning-body">
          <section class="tuning-section" aria-label="Paramètres généraux">
            <h3>Général</h3>

            <div class="tuning-row">
              <div class="tuning-row-head">
                <label for="tuning-lives">Vies</label>
                <output class="tuning-value" id="tuning-lives-val" for="tuning-lives"></output>
              </div>
              <input
                class="tuning-slider"
                id="tuning-lives"
                type="range"
                min="${MIN_TUNING_LIVES}"
                max="${MAX_TUNING_LIVES}"
                step="1"
              />
            </div>

            <div class="tuning-row">
              <div class="tuning-row-head">
                <label for="tuning-finger">Diamètre du doigt</label>
                <output class="tuning-value" id="tuning-finger-val" for="tuning-finger"></output>
              </div>
              <input
                class="tuning-slider"
                id="tuning-finger"
                type="range"
                min="${MIN_FINGER_DIAMETER_CM}"
                max="${MAX_FINGER_DIAMETER_CM}"
                step="${FINGER_DIAMETER_STEP_CM}"
              />
            </div>

            <div class="tuning-row">
              <div class="tuning-row-head">
                <label for="tuning-finger-telegraph">Délai d’apparition du doigt</label>
                <output class="tuning-value" id="tuning-finger-telegraph-val" for="tuning-finger-telegraph"></output>
              </div>
              <input
                class="tuning-slider"
                id="tuning-finger-telegraph"
                type="range"
                min="${MIN_TUNING_FINGER_TELEGRAPH}"
                max="${MAX_TUNING_FINGER_TELEGRAPH}"
                step="0.01"
              />
            </div>

            <div class="tuning-row">
              <div class="tuning-row-head">
                <label for="tuning-walk">Vitesse du joueur</label>
                <output class="tuning-value" id="tuning-walk-val" for="tuning-walk"></output>
              </div>
              <input
                class="tuning-slider"
                id="tuning-walk"
                type="range"
                min="${walkBounds.min}"
                max="${walkBounds.max}"
                step="0.01"
              />
            </div>
          </section>

          <section class="tuning-section" aria-label="Vitesse des fantômes">
            <h3>Vitesse des fantômes</h3>
            ${ghostRowsHtml}
          </section>
        </div>

        <div class="tuning-footer">
          <button class="btn" id="btn-tuning-reset" type="button">Réinitialiser</button>
          <button class="btn btn-primary" id="btn-tuning-close" type="button">Fermer</button>
        </div>
      </div>
    `;

    this.livesInput = this.mustEl<HTMLInputElement>('tuning-lives');
    this.livesValueEl = this.mustEl<HTMLElement>('tuning-lives-val');
    this.fingerInput = this.mustEl<HTMLInputElement>('tuning-finger');
    this.fingerValueEl = this.mustEl<HTMLElement>('tuning-finger-val');
    this.fingerTelegraphInput = this.mustEl<HTMLInputElement>('tuning-finger-telegraph');
    this.fingerTelegraphValueEl = this.mustEl<HTMLElement>('tuning-finger-telegraph-val');
    this.walkInput = this.mustEl<HTMLInputElement>('tuning-walk');
    this.walkValueEl = this.mustEl<HTMLElement>('tuning-walk-val');

    for (const meta of GHOST_SPEED_CONTROLS) {
      this.ghostInputs.set(meta.key, this.mustEl<HTMLInputElement>(`tuning-ghost-${meta.key}`));
      this.ghostValueEls.set(meta.key, this.mustEl<HTMLElement>(`tuning-ghost-${meta.key}-val`));
    }
  }

  private bindEvents(): void {
    const onControlUpdate = () => this.applyFromControls();

    this.livesInput.addEventListener('input', onControlUpdate);
    this.livesInput.addEventListener('change', onControlUpdate);
    this.fingerInput.addEventListener('input', onControlUpdate);
    this.fingerInput.addEventListener('change', onControlUpdate);
    this.fingerTelegraphInput.addEventListener('input', onControlUpdate);
    this.fingerTelegraphInput.addEventListener('change', onControlUpdate);
    this.walkInput.addEventListener('input', onControlUpdate);
    this.walkInput.addEventListener('change', onControlUpdate);

    for (const input of this.ghostInputs.values()) {
      input.addEventListener('input', onControlUpdate);
      input.addEventListener('change', onControlUpdate);
    }

    this.mustEl<HTMLButtonElement>('btn-tuning-reset').addEventListener('click', () => {
      this.tuning = cloneTuning(DEFAULT_TUNING);
      this.syncControls();
      this.onChange(cloneTuning(this.tuning));
    });

    this.mustEl<HTMLButtonElement>('btn-tuning-close').addEventListener('click', () => {
      this.close();
    });

    this.overlayEl.addEventListener('click', (event) => {
      if (event.target === this.overlayEl) {
        this.close();
      }
    });
  }

  private applyFromControls(): void {
    const ghostSpeeds = { ...this.tuning.ghostSpeeds };
    for (const meta of GHOST_SPEED_CONTROLS) {
      const input = this.ghostInputs.get(meta.key);
      if (input) {
        ghostSpeeds[meta.key] = Number.parseFloat(input.value);
      }
    }

    const next = sanitizeTuning({
      lives: Number.parseInt(this.livesInput.value, 10),
      fingerRadius: diameterCmToFingerRadius(Number.parseFloat(this.fingerInput.value)),
      fingerTelegraphSeconds: Number.parseFloat(this.fingerTelegraphInput.value),
      playerWalkSpeed: Number.parseFloat(this.walkInput.value),
      ghostSpeeds,
    });

    this.tuning = next;
    this.syncValueLabels();
    this.onChange(cloneTuning(next));
  }

  private syncControls(): void {
    this.livesInput.value = String(this.tuning.lives);
    this.fingerInput.value = String(fingerRadiusToDiameterCm(this.tuning.fingerRadius));
    this.fingerTelegraphInput.value = String(this.tuning.fingerTelegraphSeconds);
    this.walkInput.value = String(this.tuning.playerWalkSpeed);

    for (const meta of GHOST_SPEED_CONTROLS) {
      const input = this.ghostInputs.get(meta.key);
      if (input) {
        input.value = String(this.tuning.ghostSpeeds[meta.key]);
      }
    }

    this.syncValueLabels();
  }

  private syncValueLabels(): void {
    this.livesValueEl.textContent = formatLivesValue(this.tuning.lives);
    this.fingerValueEl.textContent = formatDiameterCm(this.tuning.fingerRadius);
    this.fingerTelegraphValueEl.textContent = formatSecondsValue(
      this.tuning.fingerTelegraphSeconds,
    );
    this.walkValueEl.textContent = formatSpeedValue(this.tuning.playerWalkSpeed, 'm/s');

    for (const meta of GHOST_SPEED_CONTROLS) {
      const valueEl = this.ghostValueEls.get(meta.key);
      if (valueEl) {
        valueEl.textContent = formatSpeedValue(this.tuning.ghostSpeeds[meta.key], meta.unit);
      }
    }
  }

  private mustEl<T extends HTMLElement>(id: string): T {
    const el = this.overlayEl.querySelector<T>(`#${id}`);
    if (!el) throw new Error(`Élément TuningPanel introuvable : #${id}`);
    return el;
  }
}
