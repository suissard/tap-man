// @vitest-environment happy-dom
import type * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlayerInput } from '../src/ingame/input/playerInput.ts';
import { ScreenInput } from '../src/ingame/input/screen.ts';
import { TouchDevice, stickVector, type TouchElements } from '../src/ingame/input/touch.ts';

function createElements(): TouchElements {
  const layer = document.createElement('div');
  const child = (): HTMLElement => layer.appendChild(document.createElement('button'));
  document.body.appendChild(layer);
  return {
    layer,
    moveStick: child(),
    cameraStick: child(),
    fireButton: child(),
    actionButton: child(),
    crouchButton: child(),
    talkButton: child(),
  };
}

function touch(target: HTMLElement, type: string, pointerId: number, clientX = 0, clientY = 0): void {
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, clientX, clientY }),
  );
}

describe('Écran tactile', () => {
  let el: TouchElements;
  let input: ScreenInput;

  beforeEach(() => {
    el = createElements();
    input = new ScreenInput([new TouchDevice(el)]);
  });
  afterEach(() => {
    input.dispose();
    el.layer.remove();
  });

  it('ignore la zone morte du manche et borne sa course', () => {
    expect(stickVector(3, 0)).toEqual({ x: 0, y: 0 });
    expect(stickVector(0, -500).y).toBeCloseTo(1, 6);
    expect(Math.hypot(...Object.values(stickVector(300, 300)))).toBeCloseTo(1, 6);
  });

  it('marche, tourne la caméra et tire en même temps, chaque doigt gardant son rôle', () => {
    touch(el.moveStick, 'pointerdown', 1, 50, 50);
    touch(el.layer, 'pointermove', 1, 50, -50);
    touch(el.cameraStick, 'pointerdown', 2, 300, 50);
    touch(el.layer, 'pointermove', 2, 400, 50);
    touch(el.fireButton, 'pointerdown', 3, 300, 10);
    const frame = input.sample(0.1, 1.7);
    expect(frame.moveForward).toBeCloseTo(1, 6);
    expect(frame.moveRight).toBeCloseTo(0, 6);
    expect(frame.yaw).toBeCloseTo(-0.26, 6);
    expect(frame.firePressed).toBe(true);
    expect(frame.xrActive).toBe(false);

    // Un appui = un tir ; le manche relâché arrête le joueur, la caméra continue.
    touch(el.layer, 'pointerup', 1);
    const next = input.sample(0.1, 1.7);
    expect(next.firePressed).toBe(false);
    expect(next.moveForward).toBe(0);
    expect(next.yaw).toBeLessThan(frame.yaw);
  });

  it('garde le micro ouvert tant que le bouton « parler » est tenu, même en marchant', () => {
    touch(el.talkButton, 'pointerdown', 1);
    touch(el.moveStick, 'pointerdown', 2, 50, 50);
    expect(input.sample(0.1, 1.7).talkHeld).toBe(true);
    expect(input.sample(0.1, 1.7).talkHeld).toBe(true);
    touch(el.layer, 'pointerup', 1);
    expect(input.sample(0.1, 1.7).talkHeld).toBe(false);
  });

  it('glisser sur l’écran vise, vers la droite et vers le haut', () => {
    touch(el.layer, 'pointerdown', 1, 200, 200);
    touch(el.layer, 'pointermove', 1, 220, 180);
    const frame = input.sample(0.016, 1.7);
    expect(frame.yaw).toBeLessThan(0);
    expect(frame.pitch).toBeGreaterThan(0);
    expect(input.sample(0.016, 1.7).yaw).toBe(frame.yaw);
  });

  it('maintient l’action, bascule la posture et relâche tout à la perte de focus', () => {
    touch(el.crouchButton, 'pointerdown', 1);
    touch(el.actionButton, 'pointerdown', 2);
    touch(el.moveStick, 'pointerdown', 3, 0, 0);
    touch(el.layer, 'pointermove', 3, 90, 0);
    const frame = input.sample(0.016, 1.7);
    expect(frame.actionPressed).toBe(true);
    expect(frame.headHeight).toBeLessThan(1.2);
    expect(input.sample(0.016, 1.7)).toMatchObject({ actionPressed: false, actionHeld: true });

    window.dispatchEvent(new Event('blur'));
    expect(input.sample(0.016, 1.7)).toMatchObject({ actionHeld: false, moveRight: 0 });
  });
});

describe('Point d’entrée unique des commandes', () => {
  it('le casque prend la main pendant la session immersive, puis la rend à l’écran', () => {
    const el = createElements();
    let session: { inputSources: never[] } | null = null;
    const camera = {
      position: { x: 0, y: 1.6, z: 0 },
      getWorldDirection: (v: THREE.Vector3) => v.set(-1, 0, 0),
    };
    const renderer = {
      domElement: document.createElement('canvas'),
      xr: { getSession: () => session, getReferenceSpace: () => null, getCamera: () => camera },
    } as unknown as THREE.WebGLRenderer;
    const input = new PlayerInput(renderer, el);

    expect(input.sample(0.016, 1.7).xrActive).toBe(false);
    expect(input.scheme).toBe('keyboard');
    expect(input.useScreenScheme('touch')).toBe(true);
    expect(input.useScreenScheme('touch')).toBe(false);
    touch(el.moveStick, 'pointerdown', 1, 0, 0);
    touch(el.layer, 'pointermove', 1, 0, -90);

    session = { inputSources: [] };
    const immersive = input.sample(0.016, 1.7);
    expect(immersive).toMatchObject({ xrActive: true, moveForward: 0 });
    expect(input.scheme).toBe('xr');

    session = null;
    const back = input.sample(0.016, 1.7);
    expect(back).toMatchObject({ xrActive: false, moveForward: 0 });
    expect(back.yaw).toBeCloseTo(immersive.yaw, 6);
    expect(input.scheme).toBe('touch');
    input.dispose();
    el.layer.remove();
  });
});
