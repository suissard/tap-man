/** Petits sons de récompense du mobile : synthèse WebAudio pure, aucun fichier externe. */

export type RewardSound =
  | 'pellet'
  | 'bonus'
  | 'hit'
  | 'pop'
  | 'exit'
  | 'hurt'
  | 'victory'
  | 'defeat';

interface Note {
  hz: number;
  toHz?: number;
  at: number;
  duration: number;
  gain: number;
  wave: OscillatorType;
}

/** Gamme pentatonique majeure : toute suite de notes sonne juste. */
const PENTATONIC_SEMITONES = [0, 2, 4, 7, 9] as const;
const PELLET_BASE_HZ = 523.25;
export const PELLET_MAX_STEP = 12;

/** Hauteur de la pastille selon le rang dans la série : elle monte, puis plafonne. */
export function getPelletPitch(step: number): number {
  const s = Math.max(0, Math.min(PELLET_MAX_STEP, Math.floor(step)));
  const semitones =
    Math.floor(s / PENTATONIC_SEMITONES.length) * 12
    + (PENTATONIC_SEMITONES[s % PENTATONIC_SEMITONES.length] ?? 0);
  return PELLET_BASE_HZ * 2 ** (semitones / 12);
}

function arpeggio(hz: readonly number[], gap: number, duration: number, gain: number): Note[] {
  return hz.map((f, i) => ({ hz: f, at: i * gap, duration, gain, wave: 'triangle' as const }));
}

function getNotes(kind: RewardSound, step: number): Note[] {
  switch (kind) {
    case 'pellet': {
      const hz = getPelletPitch(step);
      return [
        { hz, at: 0, duration: 0.09, gain: 0.16, wave: 'triangle' },
        { hz: hz * 2, at: 0.035, duration: 0.12, gain: 0.07, wave: 'sine' },
      ];
    }
    case 'bonus':
      return arpeggio([659, 880, 1175, 1568], 0.055, 0.16, 0.17);
    case 'hit':
      return [{ hz: 240, toHz: 90, at: 0, duration: 0.16, gain: 0.3, wave: 'square' }];
    case 'pop':
      return [
        { hz: 320, toHz: 1250, at: 0, duration: 0.09, gain: 0.26, wave: 'sine' },
        ...arpeggio([1047, 1568], 0.07, 0.14, 0.12).map((n) => ({ ...n, at: n.at + 0.07 })),
      ];
    case 'exit':
      return arpeggio([523, 659, 784, 1047, 1319], 0.08, 0.3, 0.17);
    case 'hurt':
      return [{ hz: 330, toHz: 80, at: 0, duration: 0.38, gain: 0.22, wave: 'sawtooth' }];
    case 'victory':
      return [
        ...arpeggio([523, 659, 784], 0.12, 0.16, 0.2),
        ...arpeggio([1047, 1319, 1568], 0, 0.75, 0.13).map((n) => ({ ...n, at: 0.38 })),
      ];
    case 'defeat':
      return arpeggio([392, 349, 311, 262], 0.17, 0.3, 0.17);
  }
}

export function synthesizeReward(
  ctx: AudioContext,
  destination: AudioNode,
  kind: RewardSound,
  step = 0,
): void {
  for (const note of getNotes(kind, step)) {
    const at = ctx.currentTime + note.at;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = note.wave;
    osc.frequency.setValueAtTime(note.hz, at);
    if (note.toHz) osc.frequency.exponentialRampToValueAtTime(note.toHz, at + note.duration);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(note.gain, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + note.duration);
    osc.connect(gain).connect(destination);
    osc.start(at);
    osc.stop(at + note.duration + 0.02);
    osc.onended = () => gain.disconnect();
  }
}
