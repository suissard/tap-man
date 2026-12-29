import { describe, expect, it } from 'vitest';
import { LOOP_STEPS, STEPS_PER_BAR, getMusicNotes, midiToHz } from '../src/audio/menuScore.ts';

const C_MAJOR = new Set([0, 2, 4, 5, 7, 9, 11]);
const steps = Array.from({ length: LOOP_STEPS }, (_, i) => i);

describe('Partition du menu', () => {
  it('reste en do majeur, la gamme des sons de récompense', () => {
    const pitched = steps.flatMap(getMusicNotes).filter(({ midi }) => midi > 0);
    expect(pitched.length).toBeGreaterThan(500);
    expect(pitched.filter(({ midi }) => !C_MAJOR.has(midi % 12))).toEqual([]);
  });

  it('reboucle sans fin et joue quelque chose à chaque mesure', () => {
    expect(getMusicNotes(LOOP_STEPS + 5)).toEqual(getMusicNotes(5));
    for (let bar = 0; bar < LOOP_STEPS / STEPS_PER_BAR; bar += 1) {
      expect(getMusicNotes(bar * STEPS_PER_BAR).length, `mesure ${bar}`).toBeGreaterThan(2);
    }
  });

  it('garde des intensités et des hauteurs raisonnables', () => {
    for (const note of steps.flatMap(getMusicNotes)) {
      expect(note.velocity).toBeGreaterThan(0);
      expect(note.velocity).toBeLessThanOrEqual(1);
      expect(note.length).toBeGreaterThan(0);
      if (note.midi > 0) expect(midiToHz(note.midi)).toBeLessThan(2500);
    }
  });
});
