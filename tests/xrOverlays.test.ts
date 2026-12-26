// @vitest-environment happy-dom
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComfortVignette } from '../src/ingame/ComfortVignette.ts';
import { COMFORT_PRESETS } from '../src/ingame/comfort.ts';
import { XrHudOverlay } from '../src/ingame/XrHudOverlay.ts';
import type { XrHudRenderData } from '../src/ingame/xrHudModel.ts';

function makeHudData(overrides: Partial<XrHudRenderData> = {}): XrHudRenderData {
  return {
    lives: 3,
    maxLives: 3,
    pelletsCollected: 2,
    pelletsTotal: 20,
    exitUnlocked: false,
    statusLabel: 'En cours',
    statusTone: 'ok',
    crouching: false,
    fingerAlert: null,
    networkLabel: 'Connecté · 14 ms',
    comfortLevelLabel: 'Confort : Moyen',
    ...overrides,
  };
}

interface StubContextStats {
  clearRectCalls: number;
  fillRectCalls: number;
  texts: string[];
}

function createCanvas2DStub(stats: StubContextStats): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => {} };
  const stub = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '16px sans-serif',
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    clearRect: () => {
      stats.clearRectCalls += 1;
    },
    fillRect: () => {
      stats.fillRectCalls += 1;
    },
    createRadialGradient: () => gradient,
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    arc: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: () => {},
    fillText: (text: string) => {
      stats.texts.push(text);
    },
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
  };
  return stub as unknown as CanvasRenderingContext2D;
}

describe('Overlays Three.js sans WebGL (XrHudOverlay & ComfortVignette)', () => {
  let stats: StubContextStats;

  beforeEach(() => {
    stats = { clearRectCalls: 0, fillRectCalls: 0, texts: [] };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => {
      if (contextId === '2d') return createCanvas2DStub(stats);
      return null;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ancrage au rig, propriétés matériau, anti-redessin et lissage de XrHudOverlay', () => {
    const rig = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(75, 1, 0.08, 60);
    rig.add(camera);

    const hud = new XrHudOverlay(rig);
    expect(hud.pivot.parent).toBe(rig);
    expect(hud.isVisible()).toBe(false);

    const mat = hud.mesh.material as THREE.MeshBasicMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.depthTest).toBe(false);
    expect(mat.depthWrite).toBe(false);
    expect(mat.toneMapped).toBe(false);
    expect(hud.mesh.renderOrder).toBe(1000);
    expect(hud.mesh.frustumCulled).toBe(false);

    // Anti-redessin : même signature => pas de clearRect / redraw.
    const data = makeHudData();
    expect(hud.update(data)).toBe(true);
    expect(stats.clearRectCalls).toBe(1);
    expect(hud.update(makeHudData())).toBe(false);
    expect(stats.clearRectCalls).toBe(1);
    expect(hud.update(makeHudData({ lives: 2 }))).toBe(true);
    expect(stats.clearRectCalls).toBe(2);

    // Suivi lissé de la tête dans le repère du rig.
    hud.setVisible(true);
    expect(hud.isVisible()).toBe(true);
    camera.position.set(0.2, 1.65, -0.1);
    camera.quaternion.set(0, 0, 0, 1);
    hud.updatePose(camera, 1 / 90);
    expect(hud.pivot.position.equals(camera.position)).toBe(true);
    expect(hud.pivot.quaternion.angleTo(camera.quaternion)).toBeCloseTo(0, 5);

    // Rotation de 90° : le pivot suit progressivement sans coller instantanément.
    camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    hud.updatePose(camera, 1 / 90);
    const angleAfterOneFrame = hud.pivot.quaternion.angleTo(camera.quaternion);
    expect(angleAfterOneFrame).toBeGreaterThan(0);
    expect(angleAfterOneFrame).toBeLessThan(Math.PI / 2);

    // resetFollow recolle immédiatement au prochain updatePose.
    hud.resetFollow();
    hud.updatePose(camera, 1 / 90);
    expect(hud.pivot.quaternion.angleTo(camera.quaternion)).toBeCloseTo(0, 5);

    hud.dispose();
    expect(hud.pivot.parent).toBeNull();
  });

  it('ancrage caméra, opacité progressive, désactivation et reset de ComfortVignette', () => {
    const camera = new THREE.PerspectiveCamera(75, 1, 0.08, 60);
    const vignette = new ComfortVignette(camera);

    expect(vignette.mesh.parent).toBe(camera);
    expect(vignette.mesh.visible).toBe(false);
    expect(vignette.mesh.renderOrder).toBe(900);
    expect(vignette.mesh.frustumCulled).toBe(false);

    const mat = vignette.mesh.material as THREE.MeshBasicMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.depthTest).toBe(false);
    expect(mat.depthWrite).toBe(false);
    expect(mat.toneMapped).toBe(false);
    expect(stats.fillRectCalls).toBe(1);

    // Repos ou désactivé => invisible.
    expect(vignette.update(0, 0, 'medium', 0.016)).toBe(0);
    expect(vignette.mesh.visible).toBe(false);
    expect(vignette.update(4.0, 2.0, 'off', 0.1)).toBe(0);
    expect(vignette.mesh.visible).toBe(false);

    // Mouvement => montée progressive bornée par maxOpacity.
    const risen = vignette.update(3.8, 0, 'medium', 0.1);
    expect(risen).toBeGreaterThan(0);
    expect(risen).toBeLessThanOrEqual(COMFORT_PRESETS.medium.maxOpacity);
    expect(vignette.mesh.visible).toBe(true);
    expect(mat.opacity).toBeCloseTo(risen, 6);

    // Arrêt => décroissance progressive (toujours visible après une courte frame).
    const afterStop = vignette.update(0, 0, 'medium', 0.016);
    expect(afterStop).toBeLessThan(risen);
    expect(afterStop).toBeGreaterThan(0);
    expect(vignette.mesh.visible).toBe(true);

    vignette.reset();
    expect(mat.opacity).toBe(0);
    expect(vignette.mesh.visible).toBe(false);

    vignette.dispose();
    expect(vignette.mesh.parent).toBeNull();
  });
});
