/**
 * Partition de la musique du menu : fonction pure du temps, sans WebAudio. Do majeur, comme les
 * sons de récompense du jeu : une pastille ramassée sonne toujours juste par-dessus.
 */

export const MUSIC_BPM = 112;
/** Une mesure compte 16 pas (doubles croches). */
export const STEPS_PER_BAR = 16;
export const STEP_SECONDS = 60 / MUSIC_BPM / 4;
const BARS_PER_SECTION = 8;
/** Entrée, thème, respiration, thème complet : un peu plus d'une minute avant de reboucler. */
const SECTIONS = ['intro', 'theme', 'break', 'full'] as const;
export const LOOP_STEPS = SECTIONS.length * BARS_PER_SECTION * STEPS_PER_BAR;

export type MusicVoice = 'kick' | 'clap' | 'hat' | 'bass' | 'pad' | 'arp' | 'lead';

export interface MusicNote {
  voice: MusicVoice;
  /** Hauteur MIDI ; ignorée par les percussions. */
  midi: number;
  /** Durée en pas. */
  length: number;
  /** Intensité de 0 à 1. */
  velocity: number;
}

interface Chord {
  bass: number;
  tones: readonly [number, number, number, number];
}

const F: Chord = { bass: 41, tones: [65, 69, 72, 76] };
const G: Chord = { bass: 43, tones: [62, 67, 71, 76] };
const EM: Chord = { bass: 40, tones: [64, 67, 71, 74] };
const AM: Chord = { bass: 45, tones: [64, 67, 69, 72] };
const C: Chord = { bass: 48, tones: [64, 67, 72, 74] };
const PROGRESSION: readonly Chord[] = [F, G, EM, AM, F, G, C, C];

/** Basse rebondissante : pas dans la mesure, octave ajoutée, durée. */
const BASS_LINE = [[0, 0, 2], [3, 0, 2], [6, 12, 1], [8, 0, 2], [11, 0, 2], [14, 12, 1]] as const;
const ARP_ORDER = [0, 2, 1, 3, 2, 1, 3, 2, 0, 2, 1, 3, 2, 3, 1, 2] as const;

/** Mélodie des huit mesures : pas dans la mesure, hauteur, durée. */
const MELODY: readonly (readonly (readonly [step: number, midi: number, length: number])[])[] = [
  [[0, 76, 3], [3, 79, 3], [6, 81, 5], [12, 79, 2], [14, 76, 2]],
  [[0, 74, 3], [3, 76, 3], [6, 79, 8]],
  [[0, 76, 3], [3, 79, 3], [6, 83, 5], [12, 81, 2], [14, 79, 2]],
  [[0, 76, 3], [3, 74, 3], [6, 72, 8]],
  [[0, 81, 3], [3, 84, 3], [6, 81, 2], [8, 79, 4], [12, 76, 2], [14, 79, 2]],
  [[0, 74, 3], [3, 79, 3], [6, 83, 5], [12, 81, 4]],
  [[0, 79, 3], [3, 76, 3], [6, 72, 2], [8, 74, 2], [10, 76, 6]],
  [[8, 72, 2], [10, 74, 2], [12, 76, 2], [14, 79, 2]],
];

/** Notes qui commencent à ce pas ; la partition reboucle sans fin. */
export function getMusicNotes(step: number): MusicNote[] {
  const at = ((step % LOOP_STEPS) + LOOP_STEPS) % LOOP_STEPS;
  const bar = Math.floor(at / STEPS_PER_BAR);
  const inBar = at % STEPS_PER_BAR;
  const section = SECTIONS[Math.floor(bar / BARS_PER_SECTION)] ?? 'intro';
  const barInSection = bar % BARS_PER_SECTION;
  const chord = PROGRESSION[barInSection] ?? C;
  const notes: MusicNote[] = [];
  const add = (voice: MusicVoice, midi: number, length: number, velocity: number): void => {
    notes.push({ voice, midi, length, velocity });
  };

  if (inBar === 0) for (const tone of chord.tones) add('pad', tone - 12, STEPS_PER_BAR, 1);

  const line = BASS_LINE.find(([start]) => start === inBar);
  // La respiration garde la basse, mais seulement sur le premier temps.
  if (line && (section !== 'break' || inBar === 0)) {
    add('bass', chord.bass + line[1], section === 'break' ? 10 : line[2], 1);
  }

  const tone = chord.tones[ARP_ORDER[inBar] ?? 0] ?? chord.tones[0];
  if (section !== 'theme' || inBar % 2 === 0) {
    add('arp', tone + (section === 'break' ? 12 : 0), 1, inBar % 4 === 0 ? 1 : 0.6);
  }

  if (section === 'theme' || section === 'full') {
    for (const [start, midi, length] of MELODY[barInSection] ?? []) {
      if (start !== inBar) continue;
      add('lead', midi, length, 1);
      // Reprise : la mélodie est doublée une octave plus bas.
      if (section === 'full') add('lead', midi - 12, length, 0.55);
    }
  }

  // La respiration n'a pas de batterie, sauf un roulement qui ramène le thème.
  const fill = barInSection === BARS_PER_SECTION - 1 && inBar >= 8 && section !== 'theme';
  if (section === 'break') {
    if (fill && inBar % 2 === 0) add('clap', 0, 1, 0.35 + (inBar - 8) * 0.08);
    return notes;
  }
  if (inBar % 4 === 0) add('kick', 0, 1, section === 'intro' ? 0.7 : 1);
  if (inBar % 4 === 2) add('hat', 0, 1, 1);
  else if (inBar % 2 === 1 && section !== 'intro') add('hat', 0, 1, 0.35);
  if (section !== 'intro' && (inBar === 4 || inBar === 12)) add('clap', 0, 1, 1);
  else if (section === 'intro' && fill && inBar % 2 === 0) add('clap', 0, 1, 0.35 + (inBar - 8) * 0.08);
  return notes;
}

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}
