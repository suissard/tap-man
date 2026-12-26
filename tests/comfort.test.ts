import { describe, expect, it } from 'vitest';
import { buildHostSnapshot } from '../src/net/protocol.ts';
import { createSimState } from '../src/sim/engine.ts';
import {
  COMFORT_LEVEL_ORDER,
  COMFORT_PRESETS,
  COMFORT_STORAGE_KEY,
  DEFAULT_COMFORT_LEVEL,
  computeTargetVignetteOpacity,
  computeVignetteOpacity,
  formatComfortLabel,
  isComfortLevel,
  loadComfortLevel,
  nextComfortLevel,
  saveComfortLevel,
  type ComfortLevel,
  type KeyValueStorage,
} from '../src/ingame/comfort.ts';

function makeMemoryStorage(): KeyValueStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe('Vignettage de confort anti-cinétose (computeVignetteOpacity)', () => {
  const activeLevels: ComfortLevel[] = ['low', 'medium', 'high'];

  it('retourne 0 en dessous des seuils bas (marche lente et micro-rotations)', () => {
    for (const level of activeLevels) {
      const preset = COMFORT_PRESETS[level];
      expect(
        computeVignetteOpacity(0, 0, { level }),
      ).toBe(0);
      expect(
        computeVignetteOpacity(preset.speedThreshold * 0.5, preset.angularThreshold * 0.5, { level }),
      ).toBe(0);
      expect(
        computeVignetteOpacity(preset.speedThreshold, preset.angularThreshold, { level }),
      ).toBe(0);
    }
  });

  it('est strictement croissant avec la vitesse horizontale et la vitesse angulaire', () => {
    for (const level of activeLevels) {
      const preset = COMFORT_PRESETS[level];

      const linSamples = [0.1, 0.35, 0.65, 0.95].map((t) =>
        computeVignetteOpacity(
          preset.speedThreshold + (preset.speedFull - preset.speedThreshold) * t,
          0,
          { level },
        ),
      );
      for (let i = 1; i < linSamples.length; i += 1) {
        expect(linSamples[i] ?? 0).toBeGreaterThan(linSamples[i - 1] ?? 0);
      }

      const angSamples = [0.1, 0.35, 0.65, 0.95].map((t) =>
        computeVignetteOpacity(
          0,
          preset.angularThreshold + (preset.angularFull - preset.angularThreshold) * t,
          { level },
        ),
      );
      for (let i = 1; i < angSamples.length; i += 1) {
        expect(angSamples[i] ?? 0).toBeGreaterThan(angSamples[i - 1] ?? 0);
      }
    }
  });

  it('plafonne l’opacité strictement sous 1 pour conserver une vision minimale', () => {
    for (const level of activeLevels) {
      const preset = COMFORT_PRESETS[level];
      expect(preset.maxOpacity).toBeGreaterThan(0);
      expect(preset.maxOpacity).toBeLessThan(1);

      expect(computeVignetteOpacity(100, 0, { level })).toBeCloseTo(preset.maxOpacity, 6);
      expect(computeVignetteOpacity(0, 100, { level })).toBeCloseTo(preset.maxOpacity, 6);
      expect(computeVignetteOpacity(100, 100, { level })).toBeCloseTo(preset.maxOpacity, 6);
      expect(computeVignetteOpacity(100, 100, { level })).toBeLessThan(1);
    }
  });

  it('cumule vitesse linéaire et angulaire sans jamais dépasser le plafond', () => {
    for (const level of activeLevels) {
      const preset = COMFORT_PRESETS[level];
      const midSpeed = (preset.speedThreshold + preset.speedFull) * 0.5;
      const midAngular = (preset.angularThreshold + preset.angularFull) * 0.5;

      const onlyLinear = computeTargetVignetteOpacity(midSpeed, 0, level);
      const onlyAngular = computeTargetVignetteOpacity(0, midAngular, level);
      const combined = computeTargetVignetteOpacity(midSpeed, midAngular, level);

      expect(combined).toBeGreaterThan(onlyLinear);
      expect(combined).toBeGreaterThan(onlyAngular);
      expect(combined).toBeLessThanOrEqual(preset.maxOpacity);

      const highLinear = preset.speedFull * 0.95;
      const highAngular = preset.angularFull * 0.95;
      expect(computeTargetVignetteOpacity(highLinear, highAngular, level)).toBeLessThanOrEqual(
        preset.maxOpacity,
      );
    }
  });

  it('décroît strictement plus lentement qu’il ne monte (pas de clignotement)', () => {
    const dt = 0.05;
    for (const level of activeLevels) {
      const preset = COMFORT_PRESETS[level];
      expect(preset.decayRate).toBeLessThan(preset.attackRate);

      const risen = computeVignetteOpacity(preset.speedFull, 0, {
        level,
        currentOpacity: 0,
        dt,
      });
      const decayed = computeVignetteOpacity(0, 0, {
        level,
        currentOpacity: preset.maxOpacity,
        dt,
      });

      const deltaRise = risen - 0;
      const deltaDecay = preset.maxOpacity - decayed;
      expect(deltaRise).toBeGreaterThan(0);
      expect(deltaDecay).toBeGreaterThan(0);
      expect(deltaDecay).toBeLessThan(deltaRise);

      // Une brève chute à 0 ne doit pas éteindre brutalement la vignette.
      const afterShortStop = computeVignetteOpacity(0, 0, {
        level,
        currentOpacity: preset.maxOpacity,
        dt: 0.016,
      });
      expect(afterShortStop).toBeGreaterThan(preset.maxOpacity * 0.85);

      // Retourne bien à 0 lorsque l'opacité passe sous le seuil négligeable.
      expect(
        computeVignetteOpacity(0, 0, {
          level,
          currentOpacity: 0.0005,
          dt: 0.5,
        }),
      ).toBe(0);
    }
  });

  it('retourne toujours 0 quand le réglage est désactivé (off)', () => {
    expect(computeVignetteOpacity(0, 0, { level: 'off' })).toBe(0);
    expect(computeVignetteOpacity(10, 10, { level: 'off' })).toBe(0);
    expect(
      computeVignetteOpacity(10, 10, { level: 'off', currentOpacity: 0.7, dt: 0.1 }),
    ).toBe(0);
    expect(computeTargetVignetteOpacity(5, 5, 'off')).toBe(0);
  });

  it('gère proprement les valeurs invalides (NaN, négatives, Infinity)', () => {
    expect(computeVignetteOpacity(Number.NaN, -Number.POSITIVE_INFINITY, { level: 'medium' })).toBe(0);
    expect(computeVignetteOpacity(-4, 0, { level: 'medium' })).toBeCloseTo(
      COMFORT_PRESETS.medium.maxOpacity,
      6,
    );
    expect(
      computeVignetteOpacity(2, 0, { level: 'medium', currentOpacity: Number.NaN, dt: -1 }),
    ).toBe(0);
  });

  it('cycle les réglages, persiste dans storage et reste isolé du protocole et de la seed', () => {
    expect(COMFORT_LEVEL_ORDER).toEqual(['off', 'low', 'medium', 'high']);
    expect(nextComfortLevel('off')).toBe('low');
    expect(nextComfortLevel('low')).toBe('medium');
    expect(nextComfortLevel('medium')).toBe('high');
    expect(nextComfortLevel('high')).toBe('off');

    expect(isComfortLevel('medium')).toBe(true);
    expect(isComfortLevel('ultra')).toBe(false);
    expect(formatComfortLabel('high')).toBe('Confort : Fort');

    const storage = makeMemoryStorage();
    expect(loadComfortLevel(storage)).toBe(DEFAULT_COMFORT_LEVEL);
    expect(saveComfortLevel('high', storage)).toBe(true);
    expect(storage.getItem(COMFORT_STORAGE_KEY)).toBe('high');
    expect(loadComfortLevel(storage)).toBe('high');

    storage.setItem(COMFORT_STORAGE_KEY, 'corrompu');
    expect(loadComfortLevel(storage)).toBe(DEFAULT_COMFORT_LEVEL);

    const throwingStorage: KeyValueStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadComfortLevel(throwingStorage)).toBe(DEFAULT_COMFORT_LEVEL);
    expect(saveComfortLevel('low', throwingStorage)).toBe(false);

    // Vérifie qu'aucune donnée de confort n'entre dans le snapshot réseau ni dans la simulation.
    const sim = createSimState(42);
    const snap = buildHostSnapshot(sim, 1, false, 100);
    expect(JSON.stringify(sim)).not.toContain('comfort');
    expect(JSON.stringify(sim)).not.toContain(COMFORT_STORAGE_KEY);
    expect(JSON.stringify(snap)).not.toContain('comfort');
    expect(JSON.stringify(snap)).not.toContain(COMFORT_STORAGE_KEY);
  });
});
