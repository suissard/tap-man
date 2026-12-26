import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LIGHT_SECONDS } from '../src/sim/constants.ts';
import { createRng } from '../src/sim/rng.ts';
import { getColumnIntensity } from '../src/ingame/LightColumns.ts';
import { LightningBolt, buildBoltPath, buildForkedBolt } from '../src/ingame/LightningBolt.ts';
import { getGiantEyeOpen } from '../src/ingame/SkyGiant.ts';

const FROM = { x: 1, y: 1.4, z: 2 };
const TO = { x: 1, y: 1, z: -10 };

describe('Éclair du fusil', () => {
  it('part exactement du canon, arrive exactement sur la cible et zigzague entre les deux', () => {
    const rng = createRng(4);
    const path = buildBoltPath(FROM, TO, () => rng.next());
    expect(path).toHaveLength(17);
    expect(path[0]).toMatchObject(FROM);
    expect(path[16]).toMatchObject(TO);
    const line = new THREE.Line3(path[0], path[16]);
    const gaps = path.map((p) => p.distanceTo(line.closestPointToPoint(p, true, new THREE.Vector3())));
    expect(Math.max(...gaps)).toBeGreaterThan(0.05);
    expect(Math.max(...gaps)).toBeLessThan(1.5);
  });

  it('se ramifie et ne produit que des sommets finis, même à portée nulle ou à la verticale', () => {
    expect(buildForkedBolt(FROM, TO, 5)).toHaveLength(6);
    const bolt = new LightningBolt(0.03, '#22d3ee');
    for (const to of [TO, FROM, { ...FROM, y: 5 }]) {
      bolt.setPaths(buildForkedBolt(FROM, to, 5));
      for (const mesh of bolt.group.children as THREE.Mesh[]) {
        const positions = mesh.geometry.getAttribute('position').array;
        expect(Array.from(positions).every(Number.isFinite)).toBe(true);
      }
    }
    bolt.setIntensity(0);
    expect(bolt.group.visible).toBe(false);
  });
});

describe('Colonnes de lumière en VR', () => {
  it('s’estompent avec le temps et s’effacent quand on les traverse', () => {
    expect(getColumnIntensity(LIGHT_SECONDS, 10)).toBe(1);
    expect(getColumnIntensity(LIGHT_SECONDS / 2, 10)).toBeCloseTo(0.5);
    expect(getColumnIntensity(0, 10)).toBe(0);
    expect(getColumnIntensity(LIGHT_SECONDS, 0)).toBeLessThan(0.2);
  });
});

describe('Géant du ciel', () => {
  it('garde les yeux ouverts la plupart du temps et cligne lentement', () => {
    const samples = Array.from({ length: 6000 }, (_, i) => getGiantEyeOpen(i / 100));
    expect(samples.every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(samples.filter((v) => v === 1).length / samples.length).toBeGreaterThan(0.85);
    const closings = samples.filter((v, i) => v < 0.1 && (samples[i - 1] ?? 1) >= 0.1).length;
    expect(closings).toBeGreaterThan(10);
    // Très en dessous de 3 clignements par seconde.
    expect(closings / 60).toBeLessThan(0.5);
  });
});
