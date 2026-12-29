import {
  getDefaultAudioContextCtor,
  loadMobileAudioEnabled,
  type AudioContextCtor,
  type AudioPreferenceStorage,
} from '../audio/AudioBus.ts';
import { MenuMusic } from '../audio/MenuMusic.ts';
import { getPelletPitch, synthesizeReward } from '../audio/rewardSounds.ts';

/** Préférence propre au menu : couper sa musique ne coupe pas les sons du jeu. */
export const MENU_AUDIO_STORAGE_KEY = 'tapman.menuAudio';

const MASTER_GAIN = 0.8;
const MUSIC_GAIN = 0.8;

/** Sans choix fait ici, le menu suit le réglage du son déjà fait en jeu. */
export function loadMenuAudioEnabled(storage: AudioPreferenceStorage | null): boolean {
  try {
    const saved = storage?.getItem(MENU_AUDIO_STORAGE_KEY) ?? null;
    return saved === null ? loadMobileAudioEnabled(storage) : saved !== 'off';
  } catch {
    return true;
  }
}

function saveMenuAudioEnabled(enabled: boolean, storage: AudioPreferenceStorage | null): void {
  try {
    storage?.setItem(MENU_AUDIO_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Stockage indisponible : préférence valable pour cette visite uniquement.
  }
}

/** Musique et petits sons du menu. Rien n'est créé avant le premier geste (politique d'autoplay). */
export class MenuAudio {
  private readonly storage: AudioPreferenceStorage | null;
  private readonly ctor: AudioContextCtor | null;
  private enabled: boolean;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: MenuMusic | null = null;

  constructor(
    storage: AudioPreferenceStorage | null,
    ctor: AudioContextCtor | null = getDefaultAudioContextCtor(),
  ) {
    this.storage = storage;
    this.ctor = ctor;
    this.enabled = loadMenuAudioEnabled(storage);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isPlaying(): boolean {
    return this.enabled && this.ctx?.state === 'running' && this.music?.playing === true;
  }

  /** À appeler dans un geste du joueur. Se résout quand le navigateur a répondu. */
  async unlock(): Promise<void> {
    if (!this.enabled || !this.ctor) return;
    try {
      if (!this.ctx) this.build(new this.ctor());
      if (this.ctx?.state !== 'running') await this.ctx?.resume();
    } catch {
      return;
    }
    if (this.enabled && this.ctx?.state === 'running') this.music?.start();
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    saveMenuAudioEnabled(enabled, this.storage);
    if (enabled) await this.unlock();
    else this.music?.stop(0.2);
  }

  /** Onglet masqué ou page quittée : silence immédiat, reprise au même endroit. */
  suspend(): void {
    void this.ctx?.suspend().catch(() => {});
  }

  resume(): void {
    if (this.enabled && this.ctx) void this.unlock();
  }

  /** Petit « blop » d'appui, plus aigu pour chaque choix suivant. */
  press(step: number): void {
    this.note(getPelletPitch(step) / 2, 0, 0.14, 0.24, 'sine', 1.5);
    this.note(getPelletPitch(step), 0.05, 0.16, 0.12);
  }

  hover(step: number): void {
    this.note(getPelletPitch(step), 0, 0.05, 0.045);
  }

  /** Ouverture d'un panneau : trois notes montantes ; retour : deux notes descendantes. */
  open(): void {
    [2, 4, 7].forEach((step, i) => this.note(getPelletPitch(step), 0.05 + i * 0.055, 0.15, 0.1));
  }

  back(): void {
    [4, 2].forEach((step, i) => this.note(getPelletPitch(step), i * 0.06, 0.13, 0.1));
  }

  /** Départ en partie : la musique s'efface derrière un arpège. */
  launch(): void {
    this.reward('exit');
    this.music?.stop(0.5);
  }

  squash(): void {
    this.reward('pop');
    this.note(130, 0, 0.18, 0.4, 'sine', 0.35);
  }

  codeComplete(): void {
    this.reward('bonus');
  }

  /** Pastille prise dans la partie de fond : une clochette discrète, calée sur la musique. */
  pellet(step: number): void {
    if (!this.music || !this.ctx || !this.isPlaying()) return;
    const delay = Math.max(0, this.music.nextStepTime() - this.ctx.currentTime);
    this.note(getPelletPitch(step) * 2, delay, 0.18, 0.035, 'sine');
  }

  private build(ctx: AudioContext): void {
    // Le compresseur arrondit les crêtes quand musique et effets tombent ensemble.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.ratio.value = 6;
    limiter.connect(ctx.destination);
    const master = ctx.createGain();
    master.gain.value = MASTER_GAIN;
    master.connect(limiter);
    const musicBus = ctx.createGain();
    musicBus.gain.value = MUSIC_GAIN;
    musicBus.connect(master);
    this.ctx = ctx;
    this.master = master;
    this.music = new MenuMusic(ctx, musicBus);
  }

  /** Un contexte encore suspendu convient : le son du tout premier appui part dès son réveil. */
  private get ready(): boolean {
    return this.enabled && this.ctx !== null;
  }

  private reward(kind: 'exit' | 'pop' | 'bonus'): void {
    if (this.ready && this.ctx && this.master) synthesizeReward(this.ctx, this.master, kind);
  }

  private note(
    hz: number,
    delay: number,
    seconds: number,
    peak: number,
    type: OscillatorType = 'triangle',
    glide = 1,
  ): void {
    if (!this.ready || !this.ctx || !this.master) return;
    const at = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(hz, at);
    if (glide !== 1) osc.frequency.exponentialRampToValueAtTime(hz * glide, at + seconds * 0.6);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    osc.connect(gain).connect(this.master);
    osc.start(at);
    osc.stop(at + seconds + 0.02);
    osc.onended = () => gain.disconnect();
  }
}
