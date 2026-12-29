import {
  LOOP_STEPS,
  STEP_SECONDS,
  getMusicNotes,
  midiToHz,
  type MusicNote,
} from './menuScore.ts';

/** Avance de programmation : la musique tient bon si une image du menu tarde. */
const LOOKAHEAD_SECONDS = 0.25;
const TICK_MS = 60;
/** Un léger balancement : la seconde double croche de chaque paire arrive en retard. */
const SWING = 0.12;
const FADE_IN_SECONDS = 1.2;
/** Creux de la nappe et de la mélodie à chaque grosse caisse : l'effet de « pompe ». */
const PUMP_DEPTH = 0.45;

/**
 * Musique du menu : une boucle entièrement synthétisée, aucun fichier. Les notes sont
 * programmées un quart de seconde à l'avance sur l'horloge audio, donc sans à-coup.
 */
export class MenuMusic {
  private readonly ctx: BaseAudioContext;
  private readonly output: GainNode;
  /** Nappe, arpège et mélodie passent ici : la grosse caisse creuse leur volume. */
  private readonly pumped: GainNode;
  private readonly echo: GainNode;
  private readonly noise: AudioBuffer;
  private step = 0;
  private startAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: BaseAudioContext, destination: AudioNode) {
    this.ctx = ctx;
    this.output = ctx.createGain();
    this.output.connect(destination);
    this.pumped = ctx.createGain();
    this.pumped.connect(this.output);

    // Écho à la croche pointée : donne de l'espace sans réverbération coûteuse.
    this.echo = ctx.createGain();
    const delay = ctx.createDelay(1);
    delay.delayTime.value = STEP_SECONDS * 3;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2400;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.38;
    this.echo.connect(delay).connect(damp).connect(this.pumped);
    damp.connect(feedback).connect(delay);

    this.noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.25), ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  }

  get playing(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer !== null) return;
    this.prepare(this.ctx.currentTime + 0.05);
    this.timer = setInterval(() => this.scheduleUntil(this.ctx.currentTime + LOOKAHEAD_SECONDS), TICK_MS);
    this.scheduleUntil(this.ctx.currentTime + LOOKAHEAD_SECONDS);
  }

  /** Coupe la musique en fondu. */
  stop(fadeSeconds = 0.4): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    const { gain } = this.output;
    gain.cancelScheduledValues(this.ctx.currentTime);
    gain.setTargetAtTime(0, this.ctx.currentTime, fadeSeconds / 3);
  }

  /** Instant du prochain pas : un son calé dessus tombe en rythme avec la musique. */
  nextStepTime(): number {
    const now = this.ctx.currentTime;
    if (!this.playing) return now;
    const step = Math.max(0, Math.ceil((now - this.startAt) / STEP_SECONDS));
    return this.timeOf(step);
  }

  /** Repart du début de la boucle à cet instant. */
  prepare(startAt: number): void {
    this.step = 0;
    this.startAt = startAt;
    const { gain } = this.output;
    gain.cancelScheduledValues(startAt);
    gain.setValueAtTime(0.0001, startAt);
    gain.linearRampToValueAtTime(1, startAt + FADE_IN_SECONDS);
  }

  /** Programme toutes les notes jusqu'à cet instant. */
  scheduleUntil(limit: number): void {
    // Après une veille de l'appareil, on reprend au pas courant au lieu de tout rattraper d'un coup.
    const late = Math.floor((this.ctx.currentTime - this.startAt) / STEP_SECONDS) - this.step;
    if (late > 8) this.step += late;
    while (this.timeOf(this.step) < limit) {
      const at = this.timeOf(this.step);
      for (const note of getMusicNotes(this.step % LOOP_STEPS)) this.play(note, at);
      this.step += 1;
    }
  }

  private timeOf(step: number): number {
    return this.startAt + (step + (step % 2 === 1 ? SWING : 0)) * STEP_SECONDS;
  }

  private play(note: MusicNote, at: number): void {
    const seconds = note.length * STEP_SECONDS;
    const hz = midiToHz(note.midi);
    switch (note.voice) {
      case 'kick':
        this.playKick(at, note.velocity);
        break;
      case 'clap':
        this.playNoise(at, 0.16, 1700, 'bandpass', 0.3 * note.velocity);
        break;
      case 'hat':
        this.playNoise(at, 0.045, 8000, 'highpass', 0.085 * note.velocity);
        break;
      case 'bass':
        this.playTone({ type: 'sawtooth', hz, at, seconds: seconds * 0.95, gain: 0.26, attack: 0.006, cutoff: 900, cutoffEnd: 180, to: [this.output] });
        this.playTone({ type: 'sine', hz, at, seconds: seconds * 0.95, gain: 0.3, attack: 0.006, to: [this.output] });
        break;
      case 'pad':
        for (const detune of [-7, 7]) {
          this.playTone({ type: 'sawtooth', hz, detune, at, seconds: seconds * 1.05, gain: 0.034, attack: 0.25, hold: true, cutoff: 1100, to: [this.pumped] });
        }
        break;
      case 'arp':
        this.playTone({ type: 'triangle', hz, at, seconds: 0.16, gain: 0.1 * note.velocity, attack: 0.004, to: [this.pumped, this.echo] });
        break;
      case 'lead':
        this.playTone({ type: 'square', hz, at, seconds: seconds * 0.92, gain: 0.07 * note.velocity, attack: 0.01, hold: true, cutoff: 2600, to: [this.pumped, this.echo] });
        this.playTone({ type: 'triangle', hz, at, seconds: seconds * 0.92, gain: 0.11 * note.velocity, attack: 0.01, hold: true, to: [this.pumped] });
        break;
    }
  }

  private playKick(at: number, velocity: number): void {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.frequency.setValueAtTime(150, at);
    osc.frequency.exponentialRampToValueAtTime(46, at + 0.11);
    gain.gain.setValueAtTime(0.62 * velocity, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.24);
    osc.connect(gain).connect(this.output);
    osc.start(at);
    osc.stop(at + 0.26);
    osc.onended = () => gain.disconnect();

    const pump = this.pumped.gain;
    pump.setValueAtTime(1 - PUMP_DEPTH * velocity, at);
    pump.linearRampToValueAtTime(1, at + STEP_SECONDS * 3);
  }

  private playNoise(at: number, seconds: number, hz: number, type: BiquadFilterType, peak: number): void {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(peak, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    source.connect(filter).connect(gain).connect(this.output);
    source.start(at);
    source.stop(at + seconds + 0.01);
    source.onended = () => gain.disconnect();
  }

  private playTone(tone: {
    type: OscillatorType;
    hz: number;
    detune?: number;
    at: number;
    seconds: number;
    gain: number;
    attack: number;
    /** Note tenue puis relâchée ; sinon elle décroît dès l'attaque, comme une corde pincée. */
    hold?: boolean;
    cutoff?: number;
    cutoffEnd?: number;
    to: readonly AudioNode[];
  }): void {
    const { at, seconds } = tone;
    const osc = this.ctx.createOscillator();
    osc.type = tone.type;
    osc.frequency.setValueAtTime(tone.hz, at);
    osc.detune.value = tone.detune ?? 0;

    const gain = this.ctx.createGain();
    const attack = Math.min(tone.attack, seconds * 0.4);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(tone.gain, at + attack);
    if (tone.hold) gain.gain.setValueAtTime(tone.gain, at + seconds * 0.7);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);

    let source: AudioNode = osc;
    if (tone.cutoff) {
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(tone.cutoff, at);
      if (tone.cutoffEnd) filter.frequency.exponentialRampToValueAtTime(tone.cutoffEnd, at + seconds);
      source = osc.connect(filter);
    }
    source.connect(gain);
    for (const target of tone.to) gain.connect(target);
    osc.start(at);
    osc.stop(at + seconds + 0.02);
    osc.onended = () => gain.disconnect();
  }
}
