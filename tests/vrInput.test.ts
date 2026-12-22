import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CalibrationCountdown, canRecalibrateInGame } from '../src/vr/calibration.ts';
import { createInitialVrHudState, deriveVrHudView } from '../src/vr/hudState.ts';
import { WebXrInputAdapter } from '../src/vr/input.ts';
import { RoomScaleTracker, computeRigPosition } from '../src/vr/roomScale.ts';
import { disposeObjectTree } from '../src/vr/VrScene.ts';
import { deriveXrPrompt, type XrPromptInput } from '../src/vr/xrPrompt.ts';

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
  const renderer = { xr: { getSession: () => ({ inputSources: [left, right] }) } };
  const rig = new THREE.Group();
  const camera = new THREE.PerspectiveCamera();
  rig.add(camera);
  const adapter = new WebXrInputAdapter(renderer as unknown as THREE.WebGLRenderer, camera);
  return { adapter, camera, rig, left, right, pulse };
}

describe('WebXrInputAdapter', () => {
  it('donne le yaw physique du casque, indépendant de la rotation du rig', () => {
    const { adapter, camera, rig } = setupXr();
    camera.position.set(0.2, 1.7, -0.1);
    camera.rotation.set(0.3, Math.PI / 4, 0, 'YXZ');
    rig.rotation.y = Math.PI / 2;
    rig.updateMatrixWorld(true);
    const frame = adapter.sample(0.016, 1.65);
    expect(frame.yaw).toBeCloseTo(Math.PI / 4, 5);
    expect(frame.headHeight).toBeCloseTo(1.7, 5);
    expect(frame.headLocal).toEqual({ x: 0.2, z: -0.1 });
  });

  it('ne prétend pas suivre la tête avant la première pose réelle', () => {
    const { adapter } = setupXr();
    const frame = adapter.sample(0.016, 1.8);
    expect(frame.headLocal).toBeNull();
    expect(frame.headHeight).toBe(1.8);
  });

  it('distingue gâchette et clic joystick, sur front montant, et fait vibrer', () => {
    const { adapter, right, pulse } = setupXr();
    right.gamepad.buttons[0] = button(true);
    expect(adapter.sample(0.016, 1.65)).toMatchObject({ triggerPressed: true, calibratePressed: false });
    expect(adapter.sample(0.016, 1.65).triggerPressed).toBe(false);
    right.gamepad.buttons[3] = button(true);
    expect(adapter.sample(0.016, 1.65).calibratePressed).toBe(true);
    adapter.pulse(2, 50);
    expect(pulse).toHaveBeenCalledWith(1, 50);
  });

  it('tourne de 30° une seule fois par poussée du stick droit', () => {
    const { adapter, right } = setupXr();
    right.gamepad.axes[2] = 1;
    expect(adapter.sample(0.016, 1.65).snapTurnDelta).toBeCloseTo(-Math.PI / 6, 6);
    expect(adapter.sample(0.016, 1.65).snapTurnDelta).toBe(0);
  });
});

describe('Déplacement physique dans la pièce', () => {
  it('un pas réel déplace la vue d’autant, y compris après une rotation par paliers', () => {
    for (const rigYaw of [0, Math.PI / 6, Math.PI / 2, -2]) {
      const tracker = new RoomScaleTracker();
      const player = { x: 10, z: 10 };
      let head = { x: 0.4, z: 0.1 };
      tracker.update(head, rigYaw);
      const rigBefore = computeRigPosition(player, head, rigYaw);
      for (let i = 0; i < 20; i += 1) {
        head = { x: head.x + 0.02, z: head.z - 0.01 };
        const delta = tracker.update(head, rigYaw);
        player.x += delta.x;
        player.z += delta.z;
      }
      const rigAfter = computeRigPosition(player, head, rigYaw);
      expect(Math.hypot(player.x - 10, player.z - 10)).toBeCloseTo(Math.hypot(0.4, 0.2), 6);
      // Le rig ne bouge pas : la vue suit exactement la tête.
      expect(rigAfter.x).toBeCloseTo(rigBefore.x, 6);
      expect(rigAfter.z).toBeCloseTo(rigBefore.z, 6);
    }
  });

  it('ignore un recentrage du tracking et une perte de suivi', () => {
    const tracker = new RoomScaleTracker();
    tracker.update({ x: 0, z: 0 }, 0);
    expect(tracker.update({ x: 2, z: 0 }, 0)).toEqual({ x: 0, z: 0 });
    expect(tracker.update(null, 0)).toEqual({ x: 0, z: 0 });
    expect(tracker.update({ x: 0.1, z: 0 }, 0)).toEqual({ x: 0, z: 0 });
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
    toast: null,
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
