import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CalibrationCountdown, canRecalibrateInGame } from '../src/ingame/calibration.ts';
import { createInitialVrHudState, deriveVrHudView } from '../src/ingame/hudState.ts';
import { WebXrInputAdapter } from '../src/ingame/input/webxr.ts';
import { disposeObjectTree } from '../src/ingame/InGameScene.ts';
import { deriveXrPrompt, type XrPromptInput } from '../src/ingame/xrPrompt.ts';

function button(pressed = false) {
  return { pressed };
}

function setupXr() {
  const pulse = vi.fn(() => Promise.resolve(true));
  const right = {
    handedness: 'right',
    gamepad: {
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 6 }, () => button()),
      hapticActuators: [{ pulse }],
    },
  };
  const left = {
    handedness: 'left',
    gamepad: { axes: [0, 0, 0, 0], buttons: Array.from({ length: 6 }, () => button()) },
  };
  const renderer = {
    xr: {
      getSession: () => ({ inputSources: [left, right] }),
      getReferenceSpace: () => null,
      getCamera: () => new THREE.PerspectiveCamera(),
    },
  };
  const adapter = new WebXrInputAdapter(renderer as unknown as THREE.WebGLRenderer);
  return { adapter, right, pulse };
}

describe('WebXrInputAdapter', () => {
  it('déclenche la gâchette sur front montant et fait vibrer la manette', () => {
    const { adapter, right, pulse } = setupXr();
    right.gamepad.buttons[0] = button(true);
    expect(adapter.sample(0.016, 1.65).confirmPressed).toBe(true);
    expect(adapter.sample(0.016, 1.65).confirmPressed).toBe(false);
    adapter.pulse(2, 50);
    expect(pulse).toHaveBeenCalledWith(1, 50);
  });
});

describe('Calibrage', () => {
  it('attend une vraie mesure, puis retient la plus grande hauteur après 3 s', () => {
    const countdown = new CalibrationCountdown();
    expect(countdown.update(10, null, true)).toBeNull();
    expect(countdown.remaining).toBe(3);
    expect(countdown.update(1.5, 1.72, false)).toBeNull();
    expect(countdown.update(1.6, 1.6, false)).toBeCloseTo(1.72, 6);
  });

  it('valide tout de suite à la gâchette et refuse une posture accroupie en jeu', () => {
    expect(new CalibrationCountdown().update(0.1, 1.2, true)).toBe(1.2);
    expect(canRecalibrateInGame(1.0, 1.7)).toBe(false);
    expect(canRecalibrateInGame(1.65, 1.7)).toBe(true);
  });
});

describe('Messages en immersion', () => {
  const base: XrPromptInput = {
    view: { ...deriveVrHudView(createInitialVrHudState()), hasAuthoritativeState: true },
    connected: true,
    hostPaused: false,
    hostStale: false,
    calibrationRemaining: null,
    seated: false,
    mapLabel: null, toast: null,
  };

  it('couvre chaque situation auparavant visible seulement en HTML', () => {
    const title = (patch: Partial<XrPromptInput>) => deriveXrPrompt({ ...base, ...patch })?.title;
    expect(title({})).toBeUndefined();
    expect(title({ connected: false })).toBe('Connexion perdue');
    expect(title({ hostPaused: true })).toBe('Mobile en pause');
    expect(title({ hostStale: true })).toBe('Signal interrompu');
    expect(title({ calibrationRemaining: 2.2 })).toBe('Tenez-vous droit');
    expect(title({ view: { ...base.view, gameOverOverlay: 'defeat' } })).toBe('Défaite');
    const ready = deriveXrPrompt({ ...base, view: { ...base.view, showReadyOverlay: true } });
    expect(ready?.body).toContain('gâchette');
    expect(title({ toast: 'Super-Gomme !' })).toBe('Super-Gomme !');
  });
});

describe('Libération mémoire GPU', () => {
  it('libère géométries, matériaux et instances du sous-arbre', () => {
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshBasicMaterial();
    const instanced = new THREE.InstancedMesh(geometry, material, 2);
    const spies = [
      vi.spyOn(geometry, 'dispose'),
      vi.spyOn(material, 'dispose'),
      vi.spyOn(instanced, 'dispose'),
    ];
    disposeObjectTree(new THREE.Group().add(instanced));
    for (const spy of spies) expect(spy).toHaveBeenCalled();
  });
});
