/**
 * Synthèse WebAudio pure (aucun fichier externe, aucune dépendance Three.js)
 * partagée entre le bus audio mobile et l'audio spatial 3D VR.
 */

export type FingerSoundKind = 'appear' | 'retract';

/** Paramètres acoustiques du bruit sourd à l'apparition du doigt (~100 ms, grave, sans aigu). */
export const FINGER_APPEAR_SOUND = {
  wave: 'sine' as OscillatorType,
  startHz: 115,
  endHz: 46,
  lowpassHz: 220,
  attackSec: 0.006,
  durationSec: 0.105,
  peakGain: 0.55,
} as const;

/** Paramètres acoustiques de la remontée du doigt (~65 ms, plus aigu et plus court). */
export const FINGER_RETRACT_SOUND = {
  wave: 'triangle' as OscillatorType,
  startHz: 380,
  endHz: 590,
  attackSec: 0.004,
  durationSec: 0.065,
  peakGain: 0.24,
} as const;

/**
 * Synthétise le son d'apparition ou de remontée du doigt vers `destination`.
 * Appelle `onEnded` une fois la note terminée pour libérer les nœuds (ex. PannerNode).
 */
export function synthesizeFingerCue(
  ctx: AudioContext,
  destination: AudioNode,
  kind: FingerSoundKind,
  onEnded?: () => void,
): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  if (kind === 'appear') {
    const spec = FINGER_APPEAR_SOUND;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(spec.lowpassHz, now);

    osc.type = spec.wave;
    osc.frequency.setValueAtTime(spec.startHz, now);
    osc.frequency.exponentialRampToValueAtTime(spec.endHz, now + spec.durationSec);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(spec.peakGain, now + spec.attackSec);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + spec.durationSec);

    osc.connect(filter).connect(gain).connect(destination);
    osc.start(now);
    osc.stop(now + spec.durationSec + 0.02);
    osc.onended = () => {
      filter.disconnect();
      gain.disconnect();
      onEnded?.();
    };
    return;
  }

  const spec = FINGER_RETRACT_SOUND;
  osc.type = spec.wave;
  osc.frequency.setValueAtTime(spec.startHz, now);
  osc.frequency.exponentialRampToValueAtTime(spec.endHz, now + spec.durationSec);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(spec.peakGain, now + spec.attackSec);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + spec.durationSec);

  osc.connect(gain).connect(destination);
  osc.start(now);
  osc.stop(now + spec.durationSec + 0.02);
  osc.onended = () => {
    gain.disconnect();
    onEnded?.();
  };
}

/** Son bref de déverrouillage de la salle forte (deux notes montantes). */
export function synthesizeDoorUnlock(ctx: AudioContext, destination: AudioNode): void {
  const notes: readonly (readonly [number, number, number])[] = [
    [587, 0, 0.09],
    [880, 0.08, 0.22],
  ];
  for (const [freq, offset, duration] of notes) {
    const at = ctx.currentTime + offset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.24, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain).connect(destination);
    osc.start(at);
    osc.stop(at + duration + 0.02);
    osc.onended = () => gain.disconnect();
  }
}

/** Son bref d'erreur de code (deux notes graves descendantes). */
export function synthesizeDoorError(ctx: AudioContext, destination: AudioNode): void {
  const notes: readonly (readonly [number, number, number])[] = [
    [150, 0, 0.09],
    [115, 0.1, 0.14],
  ];
  for (const [freq, offset, duration] of notes) {
    const at = ctx.currentTime + offset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.18, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain).connect(destination);
    osc.start(at);
    osc.stop(at + duration + 0.02);
    osc.onended = () => gain.disconnect();
  }
}
