import type { MicStatus, VoiceChat } from '../voice/VoiceChat.ts';
import { formatVolume } from '../voice/voiceLabels.ts';
import type { XrPrompt } from './xrPrompt.ts';

type MenuItem = 'mic' | 'ptt' | 'voice' | 'game';
const STICK_ACTIVATE = 0.6;
const STICK_RELEASE = 0.3;
const VOLUME_STEP = 0.1;

const MIC_LABELS: Readonly<Record<MicStatus, string>> = {
  closed: 'coupé',
  open: 'activé',
  requesting: 'autorisation…',
  denied: 'refusé',
  unavailable: 'indisponible',
};

/**
 * Réglages « Son et voix » dans le casque, où aucun élément HTML n'est visible.
 * Le stick de déplacement choisit la ligne (haut/bas) et la règle (gauche/droite).
 */
export class XrVoiceMenu {
  private readonly voice: VoiceChat;
  private readonly onGameVolume: (volume: number) => void;
  private readonly items: readonly MenuItem[];
  private opened = false;
  private index = 0;
  private armed = false;

  /** `solo` : sans partenaire, seuls les sons du jeu se règlent. */
  constructor(voice: VoiceChat, onGameVolume: (volume: number) => void, solo = false) {
    this.items = solo ? ['game'] : ['mic', 'ptt', 'voice', 'game'];
    this.voice = voice;
    this.onGameVolume = onGameVolume;
  }

  isOpen(): boolean {
    return this.opened;
  }

  toggle(): void {
    this.opened = !this.opened;
    // Un stick déjà incliné à l'ouverture ne doit rien changer.
    this.armed = false;
  }

  close(): void {
    this.opened = false;
  }

  /** Un cran par inclinaison : le stick doit revenir au centre entre deux. */
  steer(right: number, forward: number): void {
    if (!this.opened) return;
    const amount = Math.max(Math.abs(right), Math.abs(forward));
    if (amount < STICK_RELEASE) this.armed = true;
    if (!this.armed || amount < STICK_ACTIVATE) return;
    this.armed = false;
    if (Math.abs(forward) >= Math.abs(right)) {
      this.index = (this.index + (forward > 0 ? -1 : 1) + this.items.length) % this.items.length;
    } else {
      this.adjust(right > 0 ? 1 : -1);
    }
  }

  getPrompt(): XrPrompt | null {
    if (!this.opened) return null;
    const view = this.voice.getView();
    const { settings } = view;
    const titles: Record<MenuItem, string> = {
      mic: `Micro : ${view.micStatus === 'open' && !settings.micOn ? 'coupé' : MIC_LABELS[view.micStatus]}`,
      ptt: `Push-to-talk : ${settings.pushToTalk ? 'oui' : 'non'}`,
      voice: `Voix du mobile : ${formatVolume(settings.voiceVolume)}`,
      game: `Sons du jeu : ${formatVolume(settings.gameVolume)}`,
    };
    return {
      title: titles[this.items[this.index] ?? 'game'],
      body: `${this.index + 1}/${this.items.length} · Stick : ◀ ▶ régler, ▲ ▼ suivant · clic : fermer`,
      tone: 'info',
    };
  }

  private adjust(direction: 1 | -1): void {
    const { settings } = this.voice.getView();
    const step = (volume: number): number =>
      Math.round((volume + direction * VOLUME_STEP) * 10) / 10;
    switch (this.items[this.index]) {
      case 'mic':
        void this.voice.setMicOn(direction > 0);
        break;
      case 'ptt':
        this.voice.setPushToTalk(direction > 0);
        break;
      case 'voice':
        this.voice.setVoiceVolume(step(settings.voiceVolume));
        break;
      case 'game':
        this.voice.setGameVolume(step(settings.gameVolume));
        this.onGameVolume(this.voice.getView().settings.gameVolume);
        break;
    }
  }
}
