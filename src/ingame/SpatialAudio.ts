import { synthesizeFingerCue, type FingerSoundKind } from '../audio/fingerSounds.ts';
import type { ClientSyncedState } from '../net/protocol.ts';
import type { GhostKind, Vec2 } from '../sim/types.ts';
import type { KeyValueStorage } from './comfort.ts';

/** Hauteur (m) du choc du doigt contre le sol. */
const FINGER_IMPACT_Y = 0.2;

const MASTER_GAIN = 0.8;

export const AUDIO_STORAGE_KEY = 'tapman.audio';

export interface GhostVoice {
  wave: OscillatorType;
  frequency: number;
  /** Modulation d'amplitude (Hz) : rend chaque fantôme reconnaissable à l'oreille. */
  pulseHz: number;
  gain: number;
}

export const GHOST_VOICES: Readonly<Record<GhostKind, GhostVoice>> = {
  stalker: { wave: 'sawtooth', frequency: 78, pulseHz: 2.2, gain: 0.22 },
  shy: { wave: 'sine', frequency: 520, pulseHz: 6.5, gain: 0.16 },
  crawler: { wave: 'triangle', frequency: 165, pulseHz: 11, gain: 0.24 },
  electric: { wave: 'square', frequency: 230, pulseHz: 27, gain: 0.09 },
  specter: { wave: 'sine', frequency: 196, pulseHz: 0.6, gain: 0.26 },
  balloon: { wave: 'sine', frequency: 310, pulseHz: 3.4, gain: 0.18 },
  blind: { wave: 'sawtooth', frequency: 110, pulseHz: 0.9, gain: 0.2 },
  mimic: { wave: 'triangle', frequency: 620, pulseHz: 14, gain: 0.12 },
  thief: { wave: 'triangle', frequency: 410, pulseHz: 8.5, gain: 0.14 },
  twin: { wave: 'square', frequency: 147, pulseHz: 4.6, gain: 0.1 },
};

export type SoundCue =
  | 'power_down'
  | 'power_up'
  | 'unlock'
  | 'wrong'
  | 'key'
  | 'pop'
  | 'throw'
  | 'pellet' | 'damage' | 'bonus' | 'light' | 'light_step' | 'exit' | 'victory' | 'defeat' | 'laser' | 'laser_hit' | 'laser_empty';

/** Notes jouées pour chaque signal : [fréquence Hz, départ s, durée s]. */
const CUES: Readonly<Record<SoundCue, readonly (readonly [number, number, number])[]>> = {
  pellet: [[880, 0, 0.07]],
  damage: [[140, 0, 0.18], [90, 0.12, 0.3]],
  bonus: [[523, 0, 0.1], [659, 0.09, 0.1], [784, 0.18, 0.18]],
  light: [[1046, 0, 0.12], [1318, 0.12, 0.2]],
  light_step: [[1318, 0, 0.08]],
  exit: [[392, 0, 0.2], [523, 0.18, 0.3]],
  victory: [[523, 0, 0.15], [659, 0.14, 0.15], [784, 0.28, 0.15], [1046, 0.42, 0.4]],
  // Claquement sec puis crépitement irrégulier ; prolongé quand le fantôme est électrocuté.
  laser: [[2300, 0, 0.04], [170, 0.01, 0.1], [1500, 0.05, 0.03], [900, 0.09, 0.04], [2000, 0.13, 0.03]],
  laser_hit: [
    [2300, 0, 0.04], [150, 0.01, 0.14], [1500, 0.05, 0.03], [900, 0.09, 0.04], [2000, 0.14, 0.03],
    [110, 0.18, 0.3], [1700, 0.22, 0.03], [1100, 0.29, 0.03], [2100, 0.35, 0.03], [800, 0.42, 0.05],
  ],
  laser_empty: [[170, 0, 0.05]],
  power_down: [[440, 0, 0.2], [220, 0.18, 0.25], [80, 0.4, 0.5]],
  power_up: [[220, 0, 0.12], [440, 0.1, 0.12], [880, 0.2, 0.25]],
  unlock: [[587, 0, 0.1], [880, 0.1, 0.3]],
  wrong: [[130, 0, 0.15], [110, 0.18, 0.25]],
  key: [[990, 0, 0.05]],
  pop: [[1200, 0, 0.03], [300, 0.03, 0.12]],
  throw: [[400, 0, 0.08], [700, 0.07, 0.08], [1000, 0.14, 0.1]],
  defeat: [[330, 0, 0.25], [262, 0.22, 0.25], [196, 0.44, 0.5]],
};

export function loadAudioEnabled(storage: KeyValueStorage | null): boolean {
  try {
    return storage?.getItem(AUDIO_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveAudioEnabled(enabled: boolean, storage: KeyValueStorage | null): void {
  try {
    storage?.setItem(AUDIO_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Stockage indisponible : préférence valable pour cette session seulement.
  }
}

interface SpatialVoice {
  panner: PannerNode;
  gain: GainNode;
  sources: OscillatorNode[];
}

/**
 * Audio 3D entièrement synthétisé (aucun fichier à charger) :
 * une voix HRTF par fantôme, le grondement du doigt géant et de courts signaux.
 * Rien n'est créé avant `unlock()`, à appeler depuis un geste utilisateur.
 */
export class SpatialAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly ghosts = new Map<string, SpatialVoice>();
  private finger: SpatialVoice | null = null;
  /** Crépitement du disjoncteur à réarmer. */
  private hum: SpatialVoice | null = null;
  private enabled: boolean;
  private volume = 1;

  constructor(enabled: boolean) {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.applyGain();
  }

  /** Volume des sons du jeu, de 0 à 1. */
  setVolume(volume: number): void {
    this.volume = volume;
    this.applyGain();
  }

  unlock(): void {
    if (!this.ctx) {
      if (typeof AudioContext === 'undefined') return;
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.targetGain();
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  play(cue: SoundCue): void {
    const { ctx, master } = this;
    if (!ctx || !master || !this.enabled) return;
    for (const [frequency, start, duration] of CUES[cue]) {
      const at = ctx.currentTime + start;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = cue === 'damage' || cue === 'laser' || cue === 'laser_hit' ? 'sawtooth' : 'triangle';
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.25, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
      osc.connect(gain).connect(master);
      osc.start(at);
      osc.stop(at + duration + 0.02);
      osc.onended = () => gain.disconnect();
    }
  }

  /**
   * Joue le son d'apparition (bruit sourd) ou de remontée du doigt, spatialisé à sa position 3D.
   * Respecte le réglage muet et se replie silencieusement si l'AudioContext n'est pas prêt.
   */
  playFingerCue(kind: FingerSoundKind, x: number, z: number): void {
    const { ctx, master } = this;
    if (!ctx || !master || !this.enabled) return;
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1.5;
    panner.rolloffFactor = 1.5;
    const now = ctx.currentTime;
    if ('positionX' in panner && panner.positionX) {
      panner.positionX.setValueAtTime(x, now);
      panner.positionY.setValueAtTime(FINGER_IMPACT_Y, now);
      panner.positionZ.setValueAtTime(z, now);
    } else {
      const legacy = panner as unknown as { setPosition?(px: number, py: number, pz: number): void };
      legacy.setPosition?.(x, FINGER_IMPACT_Y, z);
    }
    panner.connect(master);
    synthesizeFingerCue(ctx, panner, kind, () => panner.disconnect());
  }

  /** Place l'auditeur sur la tête et chaque voix sur sa source. */
  update(state: ClientSyncedState | null, listener: Vec2 & { y: number; yaw: number }, playing: boolean, breaker: Vec2 | null = null): void {
    const { ctx } = this;
    if (!ctx) return;
    const now = ctx.currentTime;
    this.placeListener(ctx, listener, now);

    const seen = new Set<string>();
    for (const ghost of state?.ghosts ?? []) {
      seen.add(ghost.id);
      let voice = this.ghosts.get(ghost.id);
      if (!voice) {
        voice = this.createVoice(ctx, GHOST_VOICES[ghost.kind]);
        this.ghosts.set(ghost.id, voice);
      }
      // Déguisé, le Mime reste silencieux.
      const quiet = !playing || ghost.stunned || ghost.mood === 'disguised';
      const level = quiet ? 0 : GHOST_VOICES[ghost.kind].gain * (ghost.frozen ? 0.35 : 1);
      this.placeVoice(voice, ghost.x, 1, ghost.z, level, now);
    }
    for (const [id, voice] of this.ghosts) {
      if (seen.has(id)) continue;
      this.stopVoice(voice);
      this.ghosts.delete(id);
    }

    this.finger ??= this.createVoice(ctx, {
      wave: 'sawtooth',
      frequency: 38,
      pulseHz: 5,
      gain: 0.5,
    });
    const finger = state?.finger;
    const level =
      !playing || !finger ? 0 : finger.phase === 'telegraph' ? 0.3 : finger.phase === 'active' ? 0.5 : 0;
    this.placeVoice(this.finger, finger?.x ?? 0, 2, finger?.z ?? 0, level, now);

    if (breaker) {
      this.hum ??= this.createVoice(ctx, { wave: 'square', frequency: 95, pulseHz: 19, gain: 0.5 });
    }
    if (this.hum) {
      const at = breaker ?? listener;
      this.placeVoice(this.hum, at.x, 1.3, at.z, breaker && playing ? 0.5 : 0, now);
    }
  }

  dispose(): void {
    for (const voice of this.ghosts.values()) this.stopVoice(voice);
    this.ghosts.clear();
    if (this.finger) this.stopVoice(this.finger);
    this.finger = null;
    if (this.hum) this.stopVoice(this.hum);
    this.hum = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = null;
  }

  private targetGain(): number {
    return this.enabled ? MASTER_GAIN * this.volume : 0;
  }

  private applyGain(): void {
    if (!this.ctx || !this.master) return;
    this.master.gain.setTargetAtTime(this.targetGain(), this.ctx.currentTime, 0.05);
  }

  private placeListener(
    ctx: AudioContext,
    listener: Vec2 & { y: number; yaw: number },
    now: number,
  ): void {
    const l = ctx.listener;
    const fx = -Math.sin(listener.yaw);
    const fz = -Math.cos(listener.yaw);
    // `positionX` & co. n'existent pas encore partout (Firefox) : repli sur l'ancienne API.
    if ('positionX' in l) {
      l.positionX.setTargetAtTime(listener.x, now, 0.02);
      l.positionY.setTargetAtTime(listener.y, now, 0.02);
      l.positionZ.setTargetAtTime(listener.z, now, 0.02);
      l.forwardX.setTargetAtTime(fx, now, 0.02);
      l.forwardZ.setTargetAtTime(fz, now, 0.02);
    } else {
      const legacy = l as unknown as {
        setPosition(x: number, y: number, z: number): void;
        setOrientation(...v: number[]): void;
      };
      legacy.setPosition(listener.x, listener.y, listener.z);
      legacy.setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }

  private createVoice(ctx: AudioContext, config: GhostVoice): SpatialVoice {
    const osc = ctx.createOscillator();
    osc.type = config.wave;
    osc.frequency.value = config.frequency;

    const pulse = ctx.createGain();
    pulse.gain.value = 0.6;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = config.pulseHz;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.4;
    lfo.connect(lfoDepth).connect(pulse.gain);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = Math.max(400, config.frequency * 5);

    const gain = ctx.createGain();
    gain.gain.value = 0;
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1.5;
    panner.rolloffFactor = 1.7;

    osc.connect(filter).connect(pulse).connect(gain).connect(panner);
    if (this.master) panner.connect(this.master);
    osc.start();
    lfo.start();
    return { panner, gain, sources: [osc, lfo] };
  }

  private placeVoice(
    voice: SpatialVoice,
    x: number,
    y: number,
    z: number,
    level: number,
    now: number,
  ): void {
    voice.panner.positionX.setTargetAtTime(x, now, 0.03);
    voice.panner.positionY.setTargetAtTime(y, now, 0.03);
    voice.panner.positionZ.setTargetAtTime(z, now, 0.03);
    voice.gain.gain.setTargetAtTime(level, now, 0.08);
  }

  private stopVoice(voice: SpatialVoice): void {
    for (const source of voice.sources) source.stop();
    voice.panner.disconnect();
  }
}
