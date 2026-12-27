import type { VoiceChat, VoiceView } from '../voice/VoiceChat.ts';
import { describeMic, voiceTone } from '../voice/voiceLabels.ts';

export interface VoiceBarElements {
  talkButton: HTMLElement;
  partnerBadge: HTMLElement;
}

/** Commande « parler » du mobile : bouton à maintenir (ou touche T), et voix du coureur. */
export class VoiceBar {
  private readonly el: VoiceBarElements;
  private readonly voice: VoiceChat;
  /** Contact qui tient le bouton : l'autre main peut jouer sur la carte en même temps. */
  private pointerId: number | null = null;

  private readonly onDownBound = (event: PointerEvent) => {
    if (event.button !== 0 || this.pointerId !== null) return;
    event.preventDefault();
    this.pointerId = event.pointerId;
    try {
      this.el.talkButton.setPointerCapture?.(event.pointerId);
    } catch {
      // Contact déjà terminé : rien à capturer.
    }
    this.voice.press();
  };
  private readonly onUpBound = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.voice.release();
  };
  /** Clavier et lecteurs d'écran : un clic sans pointeur (`detail` nul) vaut un appui bref. */
  private readonly onClickBound = (event: MouseEvent) => {
    if (event.detail !== 0) return;
    this.voice.press();
    this.voice.release();
  };
  private readonly onContextMenuBound = (event: Event) => event.preventDefault();
  private readonly onKeyDownBound = (event: KeyboardEvent) => {
    if (event.code !== 'KeyT' || event.repeat || this.isHidden()) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    this.voice.press();
  };
  private readonly onKeyUpBound = (event: KeyboardEvent) => {
    if (event.code === 'KeyT') this.voice.release();
  };
  private readonly onBlurBound = () => {
    this.pointerId = null;
    this.voice.releaseAll();
  };

  constructor(elements: VoiceBarElements, voice: VoiceChat) {
    this.el = elements;
    this.voice = voice;
    const { talkButton } = elements;
    talkButton.addEventListener('pointerdown', this.onDownBound);
    talkButton.addEventListener('pointerup', this.onUpBound);
    talkButton.addEventListener('pointercancel', this.onUpBound);
    talkButton.addEventListener('click', this.onClickBound);
    talkButton.addEventListener('contextmenu', this.onContextMenuBound);
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    this.update(voice.getView());
  }

  /** Avec une IA, il n'y a personne à qui parler. */
  setHidden(hidden: boolean): void {
    this.el.talkButton.classList.toggle('hidden', hidden);
  }

  update(view: VoiceView): void {
    const { talkButton, partnerBadge } = this.el;
    talkButton.textContent = describeMic(view);
    talkButton.dataset.voice = voiceTone(view);
    partnerBadge.classList.toggle('hidden', !view.partnerTalking);
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
  }

  private isHidden(): boolean {
    return this.el.talkButton.classList.contains('hidden');
  }
}
