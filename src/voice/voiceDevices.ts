/** Accès au micro et au haut-parleur, isolé pour pouvoir tester `VoiceChat` sans navigateur. */

export interface MicMeter {
  /** Niveau instantané du micro, de 0 (silence) à 1. */
  read(): number;
  dispose(): void;
}

export interface VoiceOutput {
  play(stream: MediaStream | null): void;
  setVolume(volume: number): void;
  /** À appeler depuis un geste : les navigateurs bloquent le son avant. */
  unlock(): void;
  dispose(): void;
}

export interface VoiceDevices {
  /** `null` si le navigateur n'expose pas le micro (page non sécurisée, appareil ancien). */
  openMic: (() => Promise<MediaStream>) | null;
  createMeter(stream: MediaStream): MicMeter | null;
  createOutput(): VoiceOutput;
  /** Réveille l'analyse du micro, à appeler depuis un geste. */
  unlock(): void;
  dispose(): void;
}

/** L'annulation d'écho évite que le partenaire s'entende dans les haut-parleurs. */
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

/** Amplifie le niveau moyen d'une voix normale (≈ 0,05 à 0,2) pour remplir la jauge. */
const METER_GAIN = 5;

/** iOS ignore `audio.volume` : la valeur écrite n'y est pas conservée. */
function supportsElementVolume(el: HTMLAudioElement): boolean {
  el.volume = 0.5;
  return el.volume === 0.5;
}

class BrowserVoiceOutput implements VoiceOutput {
  private readonly el = document.createElement('audio');
  private readonly elementVolume = supportsElementVolume(this.el);
  private readonly getContext: () => AudioContext | null;
  private source: MediaStreamAudioSourceNode | null = null;
  private gain: GainNode | null = null;
  private volume = 1;

  constructor(getContext: () => AudioContext | null) {
    this.getContext = getContext;
    this.el.autoplay = true;
    this.el.setAttribute('playsinline', '');
  }

  play(stream: MediaStream | null): void {
    this.source?.disconnect();
    this.source = null;
    this.el.srcObject = stream;
    if (!stream) return;
    this.routeThroughGain(stream);
    this.setVolume(this.volume);
    this.start();
  }

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.elementVolume) this.el.volume = volume;
    else if (this.gain) this.gain.gain.value = volume;
    else this.el.muted = volume === 0;
  }

  unlock(): void {
    if (this.el.srcObject && this.el.paused) this.start();
  }

  dispose(): void {
    this.play(null);
    this.gain?.disconnect();
    this.gain = null;
  }

  /** Sans volume réglable sur l'élément, il reste muet et un gain WebAudio joue la voix. */
  private routeThroughGain(stream: MediaStream): void {
    if (this.elementVolume) return;
    const ctx = this.getContext();
    if (!ctx) return;
    if (!this.gain) {
      this.gain = ctx.createGain();
      this.gain.connect(ctx.destination);
    }
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(this.gain);
    this.el.muted = true;
  }

  private start(): void {
    // Refusé avant le premier geste : `unlock()` réessaiera.
    void this.el.play()?.catch(() => {});
  }
}

export function createBrowserVoiceDevices(): VoiceDevices {
  let ctx: AudioContext | null = null;
  const getContext = (): AudioContext | null => {
    if (!ctx && typeof AudioContext !== 'undefined') ctx = new AudioContext();
    return ctx;
  };
  const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;

  return {
    openMic:
      typeof media?.getUserMedia === 'function' ? () => media.getUserMedia(MIC_CONSTRAINTS) : null,

    createMeter(stream) {
      const context = getContext();
      if (!context) return null;
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      const source = context.createMediaStreamSource(stream);
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      return {
        read() {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += sample * sample;
          return Math.min(1, Math.sqrt(sum / samples.length) * METER_GAIN);
        },
        dispose() {
          source.disconnect();
        },
      };
    },

    createOutput: () => new BrowserVoiceOutput(getContext),

    unlock() {
      if (ctx?.state === 'suspended') void ctx.resume().catch(() => {});
    },

    dispose() {
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}
