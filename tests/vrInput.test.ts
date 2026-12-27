// @vitest-environment happy-dom
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_STANDING_HEIGHT, SIM_CROUCH_HEIGHT_RATIO } from '../src/sim/constants.ts';
import { KeyboardMouseDevice } from '../src/ingame/input/keyboardMouse.ts';
import { ScreenInput } from '../src/ingame/input/screen.ts';
import { WebXrInputAdapter } from '../src/ingame/input/webxr.ts';

interface MockInputSource {
  handedness: XRHandedness;
  gamepad: {
    axes: number[];
    buttons: Array<{ pressed: boolean }>;
  } | null;
}

interface MockXrRig {
  session: { inputSources: MockInputSource[] } | null;
  referenceSpace: XRReferenceSpace | null;
  frame: XRFrame | null;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
}

function createMockXrRig(): MockXrRig {
  const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 50);
  const rig: MockXrRig = {
    session: null,
    referenceSpace: {} as XRReferenceSpace,
    frame: null,
    camera,
    renderer: null as unknown as THREE.WebGLRenderer,
  };
  rig.renderer = {
    xr: {
      getSession: () => rig.session as unknown as XRSession | null,
      getReferenceSpace: () => rig.referenceSpace,
      getFrame: () => rig.frame as unknown as XRFrame,
      getCamera: () => rig.camera,
    },
  } as unknown as THREE.WebGLRenderer;
  return rig;
}

function makeViewerPose(
  x: number,
  y: number,
  z: number,
  yawRad = 0,
): XRViewerPose {
  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
  return {
    transform: {
      position: { x, y, z, w: 1 } as DOMPointReadOnly,
      orientation: { x: quat.x, y: quat.y, z: quat.z, w: quat.w } as DOMPointReadOnly,
    },
  } as unknown as XRViewerPose;
}

function makeFrame(pose: XRViewerPose | null): XRFrame {
  return {
    getViewerPose: () => pose,
  } as unknown as XRFrame;
}

function makeButtons(pressedIndices: readonly number[] = []): Array<{ pressed: boolean }> {
  const set = new Set(pressedIndices);
  return Array.from({ length: 6 }, (_, i) => ({ pressed: set.has(i) }));
}

describe('WebXrInputAdapter (sans WebGL)', () => {
  it('retourne un état neutre hors session WebXR', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);

    const frame = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, null, 0.25);
    expect(frame.xrActive).toBe(false);
    expect(frame.hasValidXrPose).toBe(false);
    expect(frame.recenterPressed).toBe(false);
    expect(frame.calibratePressed).toBe(false);
    expect(frame.comfortCyclePressed).toBe(false);
    expect(frame.headsetResting).toBe(false);
    expect(frame.headHeight).toBe(DEFAULT_STANDING_HEIGHT);
  });

  it('extrait la pose XRViewerPose courante et applique rigYawOffset', () => {
    const rig = createMockXrRig();
    rig.session = { inputSources: [] };
    const adapter = new WebXrInputAdapter(rig.renderer);

    const xrFrame = makeFrame(makeViewerPose(0.4, 1.65, -0.8, 0.3));
    const sample = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, xrFrame, 0.5);

    expect(sample.xrActive).toBe(true);
    expect(sample.hasValidXrPose).toBe(true);
    expect(sample.camLocalX).toBeCloseTo(0.4, 6);
    expect(sample.camLocalZ).toBeCloseTo(-0.8, 6);
    expect(sample.headHeight).toBeCloseTo(1.65, 6);
    expect(sample.headLocalYaw).toBeCloseTo(0.3, 5);
    expect(sample.yaw).toBeCloseTo(0.8, 5);
    expect(sample.headsetResting).toBe(false);
  });

  it('expose la vraie hauteur sans repli silencieux et détecte le casque posé', () => {
    const rig = createMockXrRig();
    rig.session = { inputSources: [] };
    const adapter = new WebXrInputAdapter(rig.renderer);
    adapter.setStandingHeight(1.75);

    // Casque posé sur une table (0,45 m).
    const onTable = adapter.sample(1 / 60, 1.75, makeFrame(makeViewerPose(0, 0.45, 0)), 0);
    expect(onTable.headHeight).toBeCloseTo(0.45, 6);
    expect(onTable.headsetResting).toBe(true);

    // Casque sous l'ancien seuil magique 0,25 m (sol : 0,10 m) — aucun repli vers standingHeight.
    const onFloor = adapter.sample(1 / 60, 1.75, makeFrame(makeViewerPose(0, 0.1, 0)), 0);
    expect(onFloor.headHeight).toBeCloseTo(0.1, 6);
    expect(onFloor.headsetResting).toBe(true);

    // Casque porté (1,65 m).
    const worn = adapter.sample(1 / 60, 1.75, makeFrame(makeViewerPose(0, 1.65, 0)), 0);
    expect(worn.headHeight).toBeCloseTo(1.65, 6);
    expect(worn.headsetResting).toBe(false);
  });

  it('se replie proprement sur xr.getCamera() quand viewerPose est null', () => {
    const rig = createMockXrRig();
    rig.session = { inputSources: [] };
    rig.camera.position.set(0.25, 0.15, -0.35);
    rig.camera.rotation.set(0, 0.4, 0, 'YXZ');
    rig.camera.updateMatrixWorld(true);
    const adapter = new WebXrInputAdapter(rig.renderer);

    const sample = adapter.sample(1 / 60, 1.65, makeFrame(null), 0.1);
    expect(sample.xrActive).toBe(true);
    expect(sample.hasValidXrPose).toBe(false);
    expect(sample.camLocalX).toBeCloseTo(0.25, 5);
    expect(sample.camLocalZ).toBeCloseTo(-0.35, 5);
    expect(sample.headHeight).toBeCloseTo(0.15, 5);
    expect(sample.headsetResting).toBe(true);
  });

  it('réserve la manette gauche à la voix, et reconnaît une main devant la bouche', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);
    const head = makeFrame(makeViewerPose(0, 1.65, 0, 0));
    const pad = (handedness: string, pressed: number[]) => ({
      handedness,
      gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons(pressed) },
      gripSpace: handedness,
    });
    const handAt = (y: number, z: number) =>
      ({
        ...head,
        getPose: () => ({
          transform: { position: { x: 0, y, z }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
        }),
      }) as unknown as XRFrame;

    rig.session = { inputSources: [pad('left', [3, 4]), pad('right', [])] } as never;
    const first = adapter.sample(1 / 60, 1.65, handAt(1, -0.3), 0);
    expect(first).toMatchObject({
      talkHeld: true, voiceMenuPressed: true, handNearMouth: false,
      comfortCyclePressed: false, recenterPressed: false,
    });
    const held = adapter.sample(1 / 60, 1.65, handAt(1.5, -0.12), 0);
    expect(held).toMatchObject({ talkHeld: true, voiceMenuPressed: false, handNearMouth: true });

    // Une manette seule garde le confort et le recentrage.
    rig.session = { inputSources: [pad('left', [3, 4])] } as never;
    const single = adapter.sample(1 / 60, 1.65, handAt(1, -0.3), 0);
    expect(single).toMatchObject({
      talkHeld: false, voiceMenuPressed: false, handNearMouth: false,
      comfortCyclePressed: true, recenterPressed: true,
    });
  });

  it('détecte les fronts montants des boutons, le stick gauche et le snap-turn droit', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);
    const xrFrame = makeFrame(makeViewerPose(0, 1.65, 0, 0));

    // Frame 1 : deux manettes, gâchette + confort + recentrage pressés, stick gauche actif, stick droit > 0.7.
    rig.session = {
      inputSources: [
        {
          handedness: 'left',
          gamepad: { axes: [0, 0, 0.5, -0.8], buttons: makeButtons([0, 1, 5]) },
        },
        {
          handedness: 'right',
          gamepad: { axes: [0, 0, 0.9, 0], buttons: makeButtons([3, 4]) },
        },
      ],
    };
    const f1 = adapter.sample(1 / 60, 1.65, xrFrame, 0);
    expect(f1.confirmPressed).toBe(true);
    expect(f1.actionPressed).toBe(true);
    expect(f1.calibratePressed).toBe(true);
    expect(f1.comfortCyclePressed).toBe(true);
    expect(f1.recenterPressed).toBe(true);
    expect(f1.moveRight).toBeCloseTo(0.5, 5);
    expect(f1.moveForward).toBeCloseTo(0.8, 5);
    expect(f1.snapTurnDelta).toBeCloseTo(-Math.PI / 6, 6);

    // Frame 2 : mêmes entrées maintenues => pas de nouveau front montant ni second snap-turn.
    const f2 = adapter.sample(1 / 60, 1.65, xrFrame, 0);
    expect(f2.calibratePressed).toBe(false);
    expect(f2.comfortCyclePressed).toBe(false);
    expect(f2.recenterPressed).toBe(false);
    expect(f2.snapTurnDelta).toBe(0);

    // Frame 3 : tous les boutons relâchés et stick droit revenu sous 0.3 => réarmement.
    rig.session = {
      inputSources: [
        {
          handedness: 'left',
          gamepad: { axes: [0, 0, 0.05, 0.05], buttons: makeButtons([]) },
        },
        {
          handedness: 'right',
          gamepad: { axes: [0, 0, 0.1, 0], buttons: makeButtons([]) },
        },
      ],
    };
    const f3 = adapter.sample(1 / 60, 1.65, xrFrame, 0);
    expect(f3.moveRight).toBe(0);
    expect(f3.moveForward).toBe(0);
    expect(f3.comfortCyclePressed).toBe(false);
    expect(f3.snapTurnDelta).toBe(0);

    // Frame 4 : stick droit à gauche (<= -0.7) => snap-turn positif (+30°) + front montant bouton 4.
    rig.session = {
      inputSources: [
        {
          handedness: 'left',
          gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons([]) },
        },
        {
          handedness: 'right',
          gamepad: { axes: [0, 0, -0.85, 0], buttons: makeButtons([4]) },
        },
      ],
    };
    const f4 = adapter.sample(1 / 60, 1.65, xrFrame, 0);
    expect(f4.snapTurnDelta).toBeCloseTo(Math.PI / 6, 6);
    expect(f4.comfortCyclePressed).toBe(true);

    // Relâchement rapide avant de tester le bouton 5 en mode une seule manette.
    rig.session = { inputSources: [] };
    adapter.sample(1 / 60, 1.65, xrFrame, 0);

    // Une seule manette (sans main gauche) : réarme le snap-turn et accepte axes[0..1].
    rig.session = {
      inputSources: [
        {
          handedness: 'right',
          gamepad: { axes: [-0.6, -0.4], buttons: makeButtons([5]) },
        },
      ],
    };
    const f5 = adapter.sample(1 / 60, 1.65, xrFrame, 0);
    expect(f5.moveRight).toBeCloseTo(-0.6, 5);
    expect(f5.moveForward).toBeCloseTo(0.4, 5);
    expect(f5.calibratePressed).toBe(true);
    expect(f5.snapTurnDelta).toBe(0);

    adapter.dispose();
  });
});

describe('Clavier et souris (happy-dom)', () => {
  let adapter: ScreenInput | null = null;
  let host: HTMLElement | null = null;

  afterEach(() => {
    adapter?.dispose();
    adapter = null;
    host?.remove();
    host = null;
  });

  it('gère les déplacements clavier, les bascules d’actions, setYaw, la souris et blur', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    adapter = new ScreenInput([new KeyboardMouseDevice(host)]);
    adapter.setStandingHeight(1.7);

    // Touches de mouvement et rotation de secours.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowLeft' }));
    const move = adapter.sample(0.1, 1.7);
    expect(move.xrActive).toBe(false);
    expect(move.moveForward).toBe(1);
    expect(move.moveRight).toBe(1);
    expect(move.yaw).toBeCloseTo(0.2, 5);
    expect(move.headHeight).toBe(1.7);

    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowLeft' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight' }));
    const move2 = adapter.sample(0.1, 1.7);
    expect(move2.moveForward).toBe(-1);
    expect(move2.moveRight).toBe(-1);
    expect(move2.yaw).toBeCloseTo(0, 5);

    // Touches d'actions ponctuelles.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyK' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH' }));
    const actions = adapter.sample(0.016, 1.7);
    expect(actions.headHeight).toBeCloseTo(1.7 * SIM_CROUCH_HEIGHT_RATIO, 6);
    expect(actions.calibratePressed).toBe(true);
    expect(actions.recenterPressed).toBe(true);
    expect(actions.toggleSeatedPressed).toBe(true);
    expect(actions.comfortCyclePressed).toBe(true);
    expect(actions.toggleHud3dPressed).toBe(true);

    // Les flags ponctuels ne persistent pas à la frame suivante.
    const next = adapter.sample(0.016, 1.7);
    expect(next.calibratePressed).toBe(false);
    expect(next.recenterPressed).toBe(false);
    expect(next.toggleSeatedPressed).toBe(false);
    expect(next.comfortCyclePressed).toBe(false);
    expect(next.toggleHud3dPressed).toBe(false);

    // Glisser-cliquer souris + setYaw qui remet yaw et pitch à la cible.
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight' }));
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 150, clientY: 120 }));
    window.dispatchEvent(new MouseEvent('mouseup'));
    const looked = adapter.sample(0.016, 1.7);
    expect(looked.yaw).not.toBe(0);
    expect(looked.pitch).not.toBe(0);

    adapter.setYaw(-Math.PI / 2);
    const recentered = adapter.sample(0.016, 1.7);
    expect(recentered.yaw).toBeCloseTo(-Math.PI / 2, 6);
    expect(recentered.pitch).toBe(0);

    // Blur efface toutes les touches maintenues.
    window.dispatchEvent(new Event('blur'));
    const afterBlur = adapter.sample(0.016, 1.7);
    expect(afterBlur.moveForward).toBe(0);
    expect(afterBlur.moveRight).toBe(0);
  });

  it('tire avec F, ou au clic une fois la souris capturée (le premier clic ne tire pas)', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    adapter = new ScreenInput([new KeyboardMouseDevice(host)]);
    let locked: Element | null = null;
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
    const click = () => host?.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));

    click();
    expect(adapter.sample(0.016, 1.7).firePressed).toBe(false);
    locked = host;
    click();
    expect(adapter.sample(0.016, 1.7).firePressed).toBe(true);
    expect(adapter.sample(0.016, 1.7).firePressed).toBe(false);
    locked = null;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF' }));
    expect(adapter.sample(0.016, 1.7).firePressed).toBe(true);
    Reflect.deleteProperty(document, 'pointerLockElement');
  });

  it('le clic droit déclenche puis maintient l’action, sans empêcher de tirer ni ouvrir de menu', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    adapter = new ScreenInput([new KeyboardMouseDevice(host)]);
    const target = host;
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => target });

    target.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
    expect(adapter.sample(0.016, 1.7)).toMatchObject({
      actionPressed: true,
      confirmPressed: true,
      actionHeld: true,
      firePressed: false,
    });
    target.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
    expect(adapter.sample(0.016, 1.7)).toMatchObject({
      actionPressed: false,
      actionHeld: true,
      firePressed: true,
    });
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    expect(adapter.sample(0.016, 1.7).actionHeld).toBe(true);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    expect(adapter.sample(0.016, 1.7).actionHeld).toBe(false);

    const menu = new MouseEvent('contextmenu', { cancelable: true });
    target.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    Reflect.deleteProperty(document, 'pointerLockElement');
  });
});
