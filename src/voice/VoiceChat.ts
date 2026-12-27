import { createVoiceState, type ReliableMessage, type VoiceStateMessage } from '../net/protocol.ts';
import {
  createBrowserVoiceDevices,
  type MicMeter,
  type VoiceDevices,
  type VoiceOutput,
} from './voiceDevices.ts';
import {
  clampVolume,
  loadVoiceSettings,
  saveVoiceSettings,
  type VoiceSettings,
  type VoiceStorage,
} from './voiceSettings.ts';

/** `denied` : refusé par le joueur. `unavailable` : pas de micro, ou page non sécurisée. */
export type MicStatus = 'closed' | 'requesting' | 'open' | 'denied' | 'unavailable';

export interface VoiceView {
  settings: Readonly<VoiceSettings>;
  micStatus: MicStatus;
  /** Le micro est ouvert et envoie la voix en ce moment. */
  transmitting: boolean;
  /** Le joueur parle et est envoyé : c'est ce que voit le partenaire. */
  talking: boolean;
  partnerConnected: boolean;
  partnerMicOn: boolean;
  partnerTalking: boolean;
}

/** Ce que la voix attend de la connexion (`PeerSession`). */
export interface VoiceLink {
  setVoiceStream(stream: MediaStream | null): void;
  sendReliable(msg: ReliableMessage): void;
}

export interface VoiceChatOptions {
  storage: VoiceStorage | null;
  onChange?: (view: VoiceView) => void;
  devices?: VoiceDevices;
}

const TICK_MS = 100;
/** Niveau à partir duquel on considère que le joueur parle. */
export const TALKING_LEVEL = 0.12;
/** Durée pendant laquelle « parle » reste affiché après un silence (entre deux mots). */
export const TALKING_HOLD_MS = 500;

/**
 * Chat vocal entre les deux joueurs : le micro part directement dans la connexion WebRTC.
 * - Rien n'est capté avant que le joueur l'ait demandé une première fois.
 * - `press()` / `release()` sont l'unique commande « parler », pour tous les appareils : elle
 *   ouvre le micro la première fois, puis se maintient (push-to-talk) ou bascule (micro ouvert).
 */
export class VoiceChat {
  private readonly storage: VoiceStorage | null;
  private readonly onChange?: (view: VoiceView) => void;
  private readonly devices: VoiceDevices;
  private readonly output: VoiceOutput;
  private readonly settings: VoiceSettings;

  private link: VoiceLink | null = null;
  private partnerConnected = false;
  private partner = { on: false, talking: false };
  private stream: MediaStream | null = null;
  private meter: MicMeter | null = null;
  private micStatus: MicStatus = 'closed';
  private held = false;
  private nearMouth = false;
  private level = 0;
  private silentMs = Number.POSITIVE_INFINITY;
  private tickId: ReturnType<typeof setInterval> | null = null;
  private lastSent = '';
  private lastEmitted = '';
  private disposed = false;
  /** Au toucher, seul le relâchement compte comme geste pour les navigateurs. */
  private readonly onGestureBound = () => this.unlock();

  constructor(options: VoiceChatOptions) {
    this.storage = options.storage;
    this.onChange = options.onChange;
    this.devices = options.devices ?? createBrowserVoiceDevices();
    this.settings = loadVoiceSettings(this.storage);
    this.output = this.devices.createOutput();
    this.output.setVolume(this.settings.voiceVolume);
    window.addEventListener('pointerup', this.onGestureBound, true);
    window.addEventListener('keydown', this.onGestureBound, true);
  }

  getView(): VoiceView {
    const transmitting = this.isTransmitting();
    return {
      settings: { ...this.settings },
      micStatus: this.micStatus,
      transmitting,
      // Sans mesure du niveau, ou en push-to-talk, envoyer vaut parler.
      talking:
        transmitting &&
        (this.settings.pushToTalk || !this.meter || this.silentMs < TALKING_HOLD_MS),
      partnerConnected: this.partnerConnected,
      partnerMicOn: this.partner.on,
      partnerTalking: this.partner.talking,
    };
  }

  /** Niveau du micro envoyé au partenaire, de 0 à 1. */
  getLevel(): number {
    return this.level;
  }

  /* ---------------------------------------------------------------- Connexion */

  onPartnerConnected(link: VoiceLink): void {
    this.link = link;
    this.partnerConnected = true;
    this.lastSent = '';
    if (this.stream) link.setVoiceStream(this.stream);
    // Le joueur avait laissé son micro activé la dernière fois.
    else if (this.settings.micOn) void this.openMic();
    this.refresh();
  }

  onPartnerDisconnected(): void {
    this.link = null;
    this.partnerConnected = false;
    this.partner = { on: false, talking: false };
    this.output.play(null);
    this.refresh();
  }

  onPartnerStream(stream: MediaStream | null): void {
    this.output.play(stream);
  }

  onPartnerState(msg: VoiceStateMessage): void {
    this.partner = { on: msg.on, talking: msg.on && msg.talking };
    this.refresh();
  }

  /* ---------------------------------------------------------------- Commandes */

  /** Appui sur la commande « parler ». */
  press(): void {
    this.held = true;
    if (!this.settings.micOn) void this.setMicOn(true);
    else if (!this.settings.pushToTalk) void this.setMicOn(false);
    this.refresh();
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    this.refresh();
  }

  /** Main portée devant la bouche, en VR : équivaut à maintenir la commande en push-to-talk. */
  setNearMouth(near: boolean): void {
    if (near === this.nearMouth) return;
    this.nearMouth = near;
    this.refresh();
  }

  async setMicOn(on: boolean): Promise<void> {
    if (on !== this.settings.micOn) this.update({ micOn: on });
    if (on && !this.stream) await this.openMic();
  }

  setPushToTalk(enabled: boolean): void {
    this.update({ pushToTalk: enabled });
  }

  setVoiceVolume(volume: number): void {
    this.update({ voiceVolume: clampVolume(volume) });
    this.output.setVolume(this.settings.voiceVolume);
  }

  setGameVolume(volume: number): void {
    this.update({ gameVolume: clampVolume(volume) });
  }

  /** Relâche tout : perte de focus, onglet masqué. En push-to-talk, le micro se coupe. */
  releaseAll(): void {
    this.held = false;
    this.nearMouth = false;
    this.refresh();
  }

  /** Ferme le micro sans oublier la préférence du joueur (partie avec une IA). */
  stopCapture(): void {
    this.closeMic();
    this.refresh();
  }

  private unlock(): void {
    this.devices.unlock();
    this.output.unlock();
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('pointerup', this.onGestureBound, true);
    window.removeEventListener('keydown', this.onGestureBound, true);
    this.link = null;
    this.closeMic();
    this.output.dispose();
    this.devices.dispose();
  }

  /* ---------------------------------------------------------------- Interne */

  private isTransmitting(): boolean {
    const { micOn, pushToTalk } = this.settings;
    return this.stream !== null && micOn && (!pushToTalk || this.held || this.nearMouth);
  }

  private update(changes: Partial<VoiceSettings>): void {
    Object.assign(this.settings, changes);
    saveVoiceSettings(this.settings, this.storage);
    this.refresh();
  }

  private async openMic(): Promise<void> {
    if (this.stream || this.micStatus === 'requesting' || this.disposed) return;
    if (!this.devices.openMic) {
      this.failMic('unavailable');
      return;
    }
    this.micStatus = 'requesting';
    this.refresh();
    let stream: MediaStream;
    try {
      stream = await this.devices.openMic();
    } catch (err) {
      const refused = err instanceof Error && err.name === 'NotAllowedError';
      this.failMic(refused ? 'denied' : 'unavailable');
      return;
    }
    // Le joueur a pu changer d'avis pendant la demande d'autorisation.
    if (this.disposed || !this.settings.micOn) {
      for (const track of stream.getTracks()) track.stop();
      this.micStatus = 'closed';
      this.refresh();
      return;
    }
    this.stream = stream;
    this.micStatus = 'open';
    for (const track of stream.getAudioTracks()) {
      // Micro débranché, ou autorisation retirée en cours de partie.
      track.addEventListener('ended', () => {
        if (this.stream === stream) this.failMic('unavailable');
      });
    }
    try {
      this.meter = this.devices.createMeter(stream);
    } catch {
      this.meter = null;
    }
    this.tickId = setInterval(() => this.tick(), TICK_MS);
    this.applyTrackState();
    this.link?.setVoiceStream(stream);
    this.refresh();
  }

  private failMic(status: MicStatus): void {
    this.closeMic();
    this.micStatus = status;
    if (!this.disposed) this.update({ micOn: false });
  }

  private closeMic(): void {
    if (this.tickId !== null) clearInterval(this.tickId);
    this.tickId = null;
    this.meter?.dispose();
    this.meter = null;
    this.level = 0;
    if (!this.stream) return;
    this.link?.setVoiceStream(null);
    for (const track of this.stream.getTracks()) track.stop();
    this.stream = null;
    this.micStatus = 'closed';
  }

  private tick(): void {
    this.level = this.isTransmitting() ? (this.meter?.read() ?? 0) : 0;
    this.silentMs = this.level >= TALKING_LEVEL ? 0 : this.silentMs + TICK_MS;
    this.refresh();
  }

  /** Une piste désactivée envoie du silence : le partenaire n'entend rien, sans renégociation. */
  private applyTrackState(): void {
    const enabled = this.isTransmitting();
    for (const track of this.stream?.getAudioTracks() ?? []) {
      if (track.enabled !== enabled) track.enabled = enabled;
    }
  }

  /** Applique l'état au micro, puis prévient le partenaire et l'interface s'il a changé. */
  private refresh(): void {
    if (this.disposed) return;
    this.applyTrackState();
    const view = this.getView();
    const on = view.settings.micOn && view.micStatus === 'open';
    const sent = `${on}|${view.talking}`;
    if (this.link && sent !== this.lastSent) {
      this.lastSent = sent;
      this.link.sendReliable(createVoiceState({ on, talking: view.talking }));
    }
    const emitted = JSON.stringify(view);
    if (emitted === this.lastEmitted) return;
    this.lastEmitted = emitted;
    this.onChange?.(view);
  }
}
