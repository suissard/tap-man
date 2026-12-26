import {
  synthesizeDoorError,
  synthesizeDoorUnlock,
  synthesizeFingerCue,
} from './fingerSounds.ts';
import { synthesizeReward, type RewardSound } from './rewardSounds.ts';

export const MOBILE_AUDIO_STORAGE_KEY = 'tapman.audio';

export interface AudioPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadMobileAudioEnabled(storage: AudioPreferenceStorage | null): boolean {
  try {
    return storage?.getItem(MOBILE_AUDIO_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveMobileAudioEnabled(
  enabled: boolean,
  storage: AudioPreferenceStorage | null,
): void {
  try {
    storage?.setItem(MOBILE_AUDIO_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Stockage indisponible : préférence valable pour cette session uniquement.
  }
}

/** Interface abstraite du bus audio mobile (injectable pour les tests avec un faux AudioBus). */
export interface SoundBus {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  unlock(): void;
  playFingerAppear(): void;
  playFingerRetract(): void;
  playDoorUnlock(): void;
  playDoorError(): void;
  /** `step` : rang de la pastille dans la série en cours (la note monte). */
  playReward(kind: RewardSound, step?: number): void;
  dispose(): void;
}

export type AudioContextCtor = new () => AudioContext;

function getDefaultAudioContextCtor(): AudioContextCtor | null {
  if (typeof globalThis === 'undefined') return null;
  const scope = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/**
 * Bus audio WebAudio léger côté mobile (oscillateur + enveloppe, aucun fichier externe).
 * - Aucun `AudioContext` n'est créé au chargement : initialisation paresseuse dans `unlock()`,
 *   appelé au premier geste utilisateur (politique d'autoplay des navigateurs mobiles).
 * - Repli silencieux sans exception si `AudioContext` est absent ou refusé.
 */
export class AudioBus implements SoundBus {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private enabled: boolean;
  private readonly ctorProvider: () => AudioContextCtor | null;

  constructor(enabled = true, audioContextCtor?: AudioContextCtor | null) {
    this.enabled = enabled;
    this.ctorProvider =
      audioContextCtor === undefined ? getDefaultAudioContextCtor : () => audioContextCtor;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.ctx && this.master) {
      try {
        this.master.gain.setTargetAtTime(enabled ? 0.85 : 0, this.ctx.currentTime, 0.03);
      } catch {
        this.master.gain.value = enabled ? 0.85 : 0;
      }
    }
  }

  unlock(): void {
    if (!this.ctx) {
      const Ctor = this.ctorProvider();
      if (!Ctor) return;
      try {
        const ctx = new Ctor();
        const master = ctx.createGain();
        master.gain.value = this.enabled ? 0.85 : 0;
        master.connect(ctx.destination);
        this.ctx = ctx;
        this.master = master;
      } catch {
        this.ctx = null;
        this.master = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  playFingerAppear(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    synthesizeFingerCue(this.ctx, this.master, 'appear');
  }

  playFingerRetract(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    synthesizeFingerCue(this.ctx, this.master, 'retract');
  }

  playDoorUnlock(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    synthesizeDoorUnlock(this.ctx, this.master);
  }

  playDoorError(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    synthesizeDoorError(this.ctx, this.master);
  }

  playReward(kind: RewardSound, step = 0): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    synthesizeReward(this.ctx, this.master, kind, step);
  }

  dispose(): void {
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx) {
      void ctx.close?.().catch(() => {});
    }
  }
}
