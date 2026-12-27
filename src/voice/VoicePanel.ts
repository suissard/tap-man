import type { VoiceChat, VoiceView } from './VoiceChat.ts';
import { describeMic, describeMicProblem, formatVolume, voiceTone } from './voiceLabels.ts';

export interface VoicePanelOptions {
  overlayEl: HTMLElement;
  voice: VoiceChat;
  /** « du coureur » ou « du mobile » : complète « Voix … ». */
  partnerLabel: string;
  /** Rappel de la commande « parler » de cet appareil. */
  talkHint: string;
  /** Appelé quand le joueur règle les sons du jeu. */
  onGameVolume: (volume: number) => void;
  /** Faux avec une IA : seuls les sons du jeu ont un sens. */
  hasPartner?: () => boolean;
}

const METER_REFRESH_MS = 100;

/** Réglages « Son et voix », communs au mobile et au coureur. Effet immédiat, sans validation. */
export class VoicePanel {
  private readonly overlayEl: HTMLElement;
  private readonly voice: VoiceChat;
  private readonly hasPartner: () => boolean;
  private readonly micEl: HTMLInputElement;
  private readonly pttEl: HTMLInputElement;
  private readonly voiceVolumeEl: HTMLInputElement;
  private readonly gameVolumeEl: HTMLInputElement;
  private meterId: ReturnType<typeof setInterval> | null = null;

  private readonly onKeyDownBound = (event: KeyboardEvent) => {
    if (event.key === 'Escape') this.close();
  };

  constructor(options: VoicePanelOptions) {
    this.overlayEl = options.overlayEl;
    this.voice = options.voice;
    this.hasPartner = options.hasPartner ?? (() => true);
    this.overlayEl.innerHTML = `
      <div class="modal tuning-modal">
        <div class="tuning-header"><h2 id="voice-title">Son et voix</h2></div>
        <div class="tuning-body">
          <section class="tuning-section" id="voice-section">
            <label class="voice-switch">
              <span>Micro<small id="voice-mic-state"></small></span>
              <input id="voice-mic" type="checkbox" role="switch" />
            </label>
            <div class="voice-meter" aria-hidden="true"><i id="voice-meter"></i></div>
            <p class="status-text error hidden" id="voice-problem" role="alert"></p>
            <label class="voice-switch">
              <span>Push-to-talk<small>${options.talkHint}</small></span>
              <input id="voice-ptt" type="checkbox" role="switch" />
            </label>
            ${this.renderSlider('voice-volume', `Voix ${options.partnerLabel}`)}
          </section>
          <section class="tuning-section">${this.renderSlider('game-volume', 'Sons du jeu')}</section>
        </div>
        <div class="tuning-footer">
          <button class="btn btn-primary" id="btn-voice-close" type="button">Fermer</button>
        </div>
      </div>
    `;
    this.micEl = this.mustEl('voice-mic');
    this.pttEl = this.mustEl('voice-ptt');
    this.voiceVolumeEl = this.mustEl('voice-volume');
    this.gameVolumeEl = this.mustEl('game-volume');

    this.micEl.addEventListener('change', () => void this.voice.setMicOn(this.micEl.checked));
    this.pttEl.addEventListener('change', () => this.voice.setPushToTalk(this.pttEl.checked));
    this.voiceVolumeEl.addEventListener('input', () =>
      this.voice.setVoiceVolume(Number(this.voiceVolumeEl.value) / 100),
    );
    this.gameVolumeEl.addEventListener('input', () => {
      this.voice.setGameVolume(Number(this.gameVolumeEl.value) / 100);
      options.onGameVolume(this.voice.getView().settings.gameVolume);
    });
    this.mustEl('btn-voice-close').addEventListener('click', () => this.close());
    this.overlayEl.addEventListener('click', (event) => {
      if (event.target === this.overlayEl) this.close();
    });
    this.update(this.voice.getView());
  }

  isOpen(): boolean {
    return !this.overlayEl.classList.contains('hidden');
  }

  open(): void {
    if (this.isOpen()) return;
    this.mustEl('voice-section').classList.toggle('hidden', !this.hasPartner());
    this.update(this.voice.getView());
    this.overlayEl.classList.remove('hidden');
    document.addEventListener('keydown', this.onKeyDownBound);
    this.meterId = setInterval(() => {
      this.mustEl('voice-meter').style.width = `${Math.round(this.voice.getLevel() * 100)}%`;
    }, METER_REFRESH_MS);
  }

  close(): void {
    if (this.meterId !== null) clearInterval(this.meterId);
    this.meterId = null;
    document.removeEventListener('keydown', this.onKeyDownBound);
    // Un curseur resté actif avalerait les touches de déplacement.
    if (this.overlayEl.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }
    this.overlayEl.classList.add('hidden');
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  destroy(): void {
    this.close();
  }

  update(view: VoiceView): void {
    const { settings } = view;
    this.micEl.checked = settings.micOn;
    this.pttEl.checked = settings.pushToTalk;
    this.syncSlider(this.voiceVolumeEl, settings.voiceVolume);
    this.syncSlider(this.gameVolumeEl, settings.gameVolume);
    this.mustEl('voice-mic-state').textContent = describeMic(view);
    this.mustEl('voice-mic-state').dataset.voice = voiceTone(view);
    const problem = describeMicProblem(view);
    this.mustEl('voice-problem').textContent = problem;
    this.mustEl('voice-problem').classList.toggle('hidden', problem === '');
  }

  private syncSlider(el: HTMLInputElement, volume: number): void {
    const value = String(Math.round(volume * 100));
    if (el.value !== value) el.value = value;
    this.mustEl(`${el.id}-val`).textContent = formatVolume(volume);
  }

  private renderSlider(id: string, label: string): string {
    return `
      <div class="tuning-row">
        <div class="tuning-row-head">
          <label for="${id}">${label}</label>
          <output class="tuning-value" id="${id}-val" for="${id}"></output>
        </div>
        <input class="tuning-slider" id="${id}" type="range" min="0" max="100" step="5" />
      </div>`;
  }

  private mustEl<T extends HTMLElement = HTMLInputElement>(id: string): T {
    const el = this.overlayEl.querySelector<T>(`#${id}`);
    if (!el) throw new Error(`Élément VoicePanel introuvable : #${id}`);
    return el;
  }
}
