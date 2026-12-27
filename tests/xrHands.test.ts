// @vitest-environment happy-dom
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { FULL_PLAN } from './helpers/levels.ts';
import { DEFAULT_STANDING_HEIGHT } from '../src/sim/constants.ts';
import { createSimState } from '../src/sim/engine.ts';
import { startIncident } from '../src/sim/gadgets.ts';
import {
  GadgetInteraction,
  dispatchGrabUseAction,
} from '../src/ingame/gadgetInteraction.ts';
import {
  GRAB_CLOSE_THRESHOLD_M,
  PINCH_CLOSE_THRESHOLD_M,
  PINCH_OPEN_THRESHOLD_M,
  createInitialHandGestureState,
  evaluateHandJoints,
  loadHandLocomotionEnabled,
  loadHandsVisible,
  saveHandLocomotionEnabled,
  saveHandsVisible,
} from '../src/ingame/handTracking.ts';
import { WebXrInputAdapter } from '../src/ingame/input/webxr.ts';
import { XrHands, type HandModelFactoryLike } from '../src/ingame/XrHands.ts';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface FakeJointSpace {
  jointName: XRHandJoint;
}

interface FakeInputSource {
  handedness: XRHandedness;
  gamepad?: {
    axes: number[];
    buttons: Array<{ pressed: boolean }>;
  } | null;
  hand?: XRHand | null;
  gripSpace?: XRSpace;
  targetRaySpace?: XRSpace;
}

function makeFakeHand(jointNames: readonly XRHandJoint[]): {
  hand: XRHand;
  spaces: Map<XRHandJoint, FakeJointSpace>;
} {
  const spaces = new Map<XRHandJoint, FakeJointSpace>();
  for (const name of jointNames) {
    spaces.set(name, { jointName: name });
  }
  const hand = {
    get: (jointName: XRHandJoint) => spaces.get(jointName),
    size: spaces.size,
    values: () => spaces.values(),
  } as unknown as XRHand;
  return { hand, spaces };
}

function makeViewerPose(x = 0, y = 1.65, z = 0, yawRad = 0): XRViewerPose {
  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
  return {
    transform: {
      position: { x, y, z, w: 1 } as DOMPointReadOnly,
      orientation: { x: quat.x, y: quat.y, z: quat.z, w: quat.w } as DOMPointReadOnly,
    },
  } as unknown as XRViewerPose;
}

function makePose(pos: Vec3): XRPose {
  return {
    transform: {
      position: { x: pos.x, y: pos.y, z: pos.z, w: 1 } as DOMPointReadOnly,
      orientation: { x: 0, y: 0, z: 0, w: 1 } as DOMPointReadOnly,
    },
  } as unknown as XRPose;
}

function makeFakeFrame(options: {
  viewerPose?: XRViewerPose | null;
  jointPoses?: Map<FakeJointSpace, Vec3 | null>;
  spacePoses?: Map<XRSpace, Vec3 | null>;
  omitGetJointPose?: boolean;
}): XRFrame {
  const frame: Record<string, unknown> = {
    getViewerPose: () => (options.viewerPose === undefined ? makeViewerPose() : options.viewerPose),
    getPose: (space: XRSpace) => {
      const pos = options.spacePoses?.get(space);
      return pos ? makePose(pos) : null;
    },
  };
  if (!options.omitGetJointPose) {
    frame.getJointPose = (jointSpace: FakeJointSpace) => {
      const pos = options.jointPoses?.get(jointSpace);
      return pos ? makePose(pos) : null;
    };
  }
  return frame as unknown as XRFrame;
}

function makeButtons(pressedIndices: readonly number[] = []): Array<{ pressed: boolean }> {
  const set = new Set(pressedIndices);
  return Array.from({ length: 6 }, (_, i) => ({ pressed: set.has(i) }));
}

function createMockXrRig() {
  const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 50);
  const rig = {
    session: null as { inputSources: FakeInputSource[] } | null,
    referenceSpace: {} as XRReferenceSpace,
    frame: null as XRFrame | null,
    camera,
    renderer: null as unknown as THREE.WebGLRenderer,
  };
  rig.renderer = {
    xr: {
      getSession: () => rig.session as unknown as XRSession | null,
      getReferenceSpace: () => rig.referenceSpace,
      getFrame: () => rig.frame,
      getCamera: () => rig.camera,
    },
  } as unknown as THREE.WebGLRenderer;
  return rig;
}

const ALL_USED_JOINTS: readonly XRHandJoint[] = [
  'wrist',
  'thumb-tip',
  'index-finger-tip',
  'middle-finger-metacarpal',
  'middle-finger-tip',
  'ring-finger-tip',
  'pinky-finger-tip',
];

function setHandPoseJoints(
  spaces: Map<XRHandJoint, FakeJointSpace>,
  jointPoses: Map<FakeJointSpace, Vec3 | null>,
  options: {
    palm: Vec3;
    pinchDistanceM: number;
    fingerDistancesM: readonly [number, number, number, number];
  },
): void {
  const { palm, pinchDistanceM, fingerDistancesM } = options;
  const set = (joint: XRHandJoint, pos: Vec3 | null) => {
    const space = spaces.get(joint);
    if (space) jointPoses.set(space, pos);
  };
  set('wrist', { x: palm.x, y: palm.y - 0.05, z: palm.z + 0.06 });
  set('middle-finger-metacarpal', palm);
  // Les 4 bouts de doigts sont placés à leur distance exacte de la paume.
  set('index-finger-tip', {
    x: palm.x,
    y: palm.y,
    z: palm.z - fingerDistancesM[0],
  });
  // Pouce placé à la distance exacte demandée de `index-finger-tip`.
  set('thumb-tip', {
    x: palm.x,
    y: palm.y + pinchDistanceM,
    z: palm.z - fingerDistancesM[0],
  });
  set('middle-finger-tip', { x: palm.x, y: palm.y, z: palm.z - fingerDistancesM[1] });
  set('ring-finger-tip', { x: palm.x, y: palm.y, z: palm.z - fingerDistancesM[2] });
  set('pinky-finger-tip', { x: palm.x, y: palm.y, z: palm.z - fingerDistancesM[3] });
}

function createFakeHandsRenderer() {
  const handSpaces: [THREE.XRHandSpace, THREE.XRHandSpace] = [
    Object.assign(new THREE.Group(), { joints: {}, inputState: { pinching: false } }) as unknown as THREE.XRHandSpace,
    Object.assign(new THREE.Group(), { joints: {}, inputState: { pinching: false } }) as unknown as THREE.XRHandSpace,
  ];
  const gripSpaces: [THREE.XRGripSpace, THREE.XRGripSpace] = [
    new THREE.Group() as unknown as THREE.XRGripSpace,
    new THREE.Group() as unknown as THREE.XRGripSpace,
  ];
  const renderer = {
    xr: {
      getHand: (index: number) => handSpaces[index as 0 | 1],
      getControllerGrip: (index: number) => gripSpaces[index as 0 | 1],
    },
  } as unknown as THREE.WebGLRenderer;
  return { renderer, handSpaces, gripSpaces };
}

describe('1. Pincement WebXR avec hystérésis (double XRFrame)', () => {
  it('ferme à 2 cm, ouvre à 6 cm, maintient à 3 cm après pincement et reste faux à 3 cm sans pincement', () => {
    expect(PINCH_CLOSE_THRESHOLD_M).toBeCloseTo(0.025, 4);
    expect(PINCH_OPEN_THRESHOLD_M).toBeCloseTo(0.04, 4);

    const { hand, spaces } = makeFakeHand(ALL_USED_JOINTS);
    const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
    const refSpace = {} as XRReferenceSpace;
    const palm = { x: 0.25, y: 1.2, z: -0.35 };

    // À 3 cm SANS pincement préalable -> false.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.03,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.11],
    });
    let state = createInitialHandGestureState();
    const s3Before = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, state);
    expect(s3Before.pinch).toBe(false);
    state = s3Before.state;

    // Pincement fermé à 2 cm -> true.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.02,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.11],
    });
    const s2 = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, state);
    expect(s2.pinch).toBe(true);
    state = s2.state;

    // À 3 cm APRÈS un pincement -> reste true (hystérésis).
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.03,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.11],
    });
    const s3After = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, state);
    expect(s3After.pinch).toBe(true);
    state = s3After.state;

    // Ouvert à 6 cm -> false.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.06,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.11],
    });
    const s6 = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, state);
    expect(s6.pinch).toBe(false);
    state = s6.state;

    // Retour à 3 cm après ouverture -> false (repart sous le seuil de fermeture).
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.03,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.11],
    });
    const s3AfterOpen = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, state);
    expect(s3AfterOpen.pinch).toBe(false);
  });

  it('traite une articulation non suivie (getJointPose = null ou absent) comme pas de pincement sans erreur', () => {
    const { hand, spaces } = makeFakeHand(ALL_USED_JOINTS);
    const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
    const refSpace = {} as XRReferenceSpace;
    setHandPoseJoints(spaces, jointPoses, {
      palm: { x: 0, y: 1.2, z: -0.3 },
      pinchDistanceM: 0.015,
      fingerDistancesM: [0.05, 0.05, 0.05, 0.05],
    });
    const thumbSpace = spaces.get('thumb-tip');
    if (thumbSpace) jointPoses.set(thumbSpace, null);

    const resNullThumb = evaluateHandJoints(
      hand,
      makeFakeFrame({ jointPoses }),
      refSpace,
      { pinching: true, grabbing: false },
    );
    expect(resNullThumb.pinch).toBe(false);

    const resNoApi = evaluateHandJoints(
      hand,
      makeFakeFrame({ omitGetJointPose: true }),
      refSpace,
      { pinching: true, grabbing: true },
    );
    expect(resNoApi.pinch).toBe(false);
    expect(resNoApi.grab).toBe(false);
    expect(resNoApi.position).toBeNull();
  });
});

describe('2. Détection de prise (poing vs main ouverte)', () => {
  it('détecte grab = true quand au moins 3 bouts de doigts sont proches de la paume, et false main ouverte', () => {
    expect(GRAB_CLOSE_THRESHOLD_M).toBeCloseTo(0.08, 4);

    const { hand, spaces } = makeFakeHand(ALL_USED_JOINTS);
    const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
    const refSpace = {} as XRReferenceSpace;
    const palm = { x: -0.2, y: 1.15, z: -0.3 };

    // Poing : 3 doigts à 4,5–5,5 cm de middle-finger-metacarpal, auriculaire étendu à 12 cm.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.06,
      fingerDistancesM: [0.05, 0.045, 0.055, 0.12],
    });
    const fist = evaluateHandJoints(
      hand,
      makeFakeFrame({ jointPoses }),
      refSpace,
      createInitialHandGestureState(),
    );
    expect(fist.grab).toBe(true);

    // Main ouverte : tous les doigts entre 12 et 15 cm de la paume.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.08,
      fingerDistancesM: [0.13, 0.15, 0.14, 0.12],
    });
    const open = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, fist.state);
    expect(open.grab).toBe(false);

    // Simple pincement (seul l'index est proche, 3 autres doigts ouverts) -> pas de poing.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.015,
      fingerDistancesM: [0.06, 0.14, 0.13, 0.12],
    });
    const pinchOnly = evaluateHandJoints(hand, makeFakeFrame({ jointPoses }), refSpace, open.state);
    expect(pinchOnly.pinch).toBe(true);
    expect(pinchOnly.grab).toBe(false);
  });
});

describe('3. Source inconnue ignorée proprement', () => {
  it('ignore sans exception toute XRInputSource sans gamepad ni hand', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);
    rig.session = {
      inputSources: [
        { handedness: 'none', gamepad: null, hand: null },
        { handedness: 'right', gamepad: null },
      ],
    };

    const sample = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({}), 0);
    expect(sample.xrActive).toBe(true);
    expect(sample.hands).toEqual([]);
    expect(sample.confirmPressed).toBe(false);
    expect(sample.firePressed).toBe(false);
    expect(sample.actionPressed).toBe(false);
    expect(sample.moveForward).toBe(0);
    expect(sample.moveRight).toBe(0);
  });
});

describe('4. Session mixte manette + main suivie', () => {
  it('produit deux HandPose cohérentes sans écrasement lorsqu’une manette coexiste avec une main', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);

    const controllerGrip = {} as XRSpace;
    const rightRay = {} as XRSpace;
    const { hand: rightHand, spaces } = makeFakeHand(ALL_USED_JOINTS);
    const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
    const spacePoses = new Map<XRSpace, Vec3 | null>([
      [controllerGrip, { x: -0.35, y: 1.1, z: -0.4 }],
      [rightRay, { x: 0.3, y: 1.25, z: -0.35 }],
    ]);

    setHandPoseJoints(spaces, jointPoses, {
      palm: { x: 0.3, y: 1.25, z: -0.35 },
      pinchDistanceM: 0.018,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.12],
    });

    rig.session = {
      inputSources: [
        {
          handedness: 'left',
          gamepad: { axes: [0, 0, 0.25, -0.5], buttons: makeButtons([1]) },
          gripSpace: controllerGrip,
        },
        {
          handedness: 'right',
          gamepad: null,
          hand: rightHand,
          targetRaySpace: rightRay,
        },
      ],
    };

    const sample = adapter.sample(
      1 / 60,
      DEFAULT_STANDING_HEIGHT,
      makeFakeFrame({ jointPoses, spacePoses }),
      0,
    );

    expect(sample.hands).toHaveLength(2);
    const leftPose = sample.hands?.find((h) => h.hand === 'left');
    const rightPose = sample.hands?.find((h) => h.hand === 'right');

    expect(leftPose).toMatchObject({
      hand: 'left',
      x: -0.35,
      y: 1.1,
      z: -0.4,
      grip: true,
      grab: true,
      pinch: false,
      sourceKind: 'controller',
    });
    expect(rightPose).toMatchObject({
      hand: 'right',
      x: 0.3,
      y: 1.25,
      z: -0.35,
      grip: false,
      grab: false,
      pinch: true,
      sourceKind: 'hand',
    });
    // Manette gauche contrôle toujours le stick ; pincement main droite tire sans conflit.
    expect(sample.moveRight).toBeCloseTo(0.25, 5);
    expect(sample.moveForward).toBeCloseTo(0.5, 5);
    expect(sample.firePressed).toBe(true);
    expect(sample.aim?.hand).toBe('right');
  });
});

describe('5. Modèles 3D de mains, repli XRHandModelFactory et main manette en primitives', () => {
  it('se replie de mesh vers spheres si XRHandModelFactory lève, puis vers none sans jamais casser le jeu', () => {
    const rigA = new THREE.Group();
    const { renderer: rendererA } = createFakeHandsRenderer();
    const callsA: string[] = [];
    const fallbackToSpheresFactory: HandModelFactoryLike = {
      createHandModel: (_controller, profile) => {
        callsA.push(profile ?? 'default');
        if (profile === 'mesh') throw new Error('maillage GLB indisponible');
        return new THREE.Group();
      },
    };

    const handsA = new XrHands(rendererA, rigA, { handModelFactory: fallbackToSpheresFactory });
    expect(handsA.getHandProfile(0)).toBe('spheres');
    expect(handsA.getHandProfile(1)).toBe('spheres');
    expect(callsA).toEqual(['mesh', 'spheres', 'mesh', 'spheres']);
    handsA.dispose();

    // Échec asynchrone de chargement du maillage (hors ligne / CDN) -> bascule en spheres.
    const rigAsync = new THREE.Group();
    const { renderer: rendererAsync, handSpaces: asyncSpaces } = createFakeHandsRenderer();
    const meshErrorHolder: { fn: ((handedness: XRHandedness) => void) | null } = { fn: null };
    const handsAsync = new XrHands(rendererAsync, rigAsync, {
      createFactory: (onMeshLoadError) => {
        meshErrorHolder.fn = onMeshLoadError;
        return {
          createHandModel: () => new THREE.Group(),
        };
      },
    });
    expect(handsAsync.getHandProfile(0)).toBe('mesh');
    const fakeLeftSource = { handedness: 'left', hand: {} } as unknown as XRInputSource;
    (asyncSpaces[0] as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent({
      type: 'connected',
      data: fakeLeftSource,
    });
    expect(meshErrorHolder.fn).not.toBeNull();
    meshErrorHolder.fn?.('left');
    expect(handsAsync.getHandProfile(0)).toBe('spheres');
    handsAsync.dispose();

    // Échec total (mesh ET spheres lèvent) -> repli 'none' sans exception, jeu jouable.
    const rigB = new THREE.Group();
    const { renderer: rendererB } = createFakeHandsRenderer();
    const alwaysFailFactory: HandModelFactoryLike = {
      createHandModel: () => {
        throw new Error('WebXR hand model factory KO');
      },
    };
    const handsB = new XrHands(rendererB, rigB, { handModelFactory: alwaysFailFactory });
    expect(handsB.getHandProfile(0)).toBe('none');
    expect(handsB.getHandProfile(1)).toBe('none');
    expect(() => handsB.update([], 1 / 72)).not.toThrow();
    handsB.dispose();
  });

  it('partage les géométries entre les deux mains manettes, anime le grip, se masque et ne couvre pas le HUD', () => {
    const rig = new THREE.Group();
    const { renderer, gripSpaces } = createFakeHandsRenderer();
    const hands = new XrHands(renderer, rig, {
      handModelFactory: { createHandModel: () => new THREE.Group() },
    });

    const leftHand = hands.getControllerHand(0);
    const rightHand = hands.getControllerHand(1);

    // Géométries et matériau strictement partagés entre les deux mains.
    expect(leftHand.palm.geometry).toBe(rightHand.palm.geometry);
    expect(leftHand.fingers[0]?.geometry).toBe(rightHand.fingers[0]?.geometry);
    expect(leftHand.thumb.geometry).toBe(rightHand.thumb.geometry);
    expect(leftHand.palm.material).toBe(rightHand.palm.material);

    // Budget low-poly : quelques dizaines de triangles (6 boîtes × 12 = 72 triangles).
    let triangles = 0;
    leftHand.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const index = obj.geometry.getIndex();
        triangles += index ? index.count / 3 : obj.geometry.attributes.position.count / 3;
        expect(obj.renderOrder).toBeLessThan(900);
      }
    });
    expect(triangles).toBe(72);

    // Connexion d'une manette droite : visible, puis fermeture au grip et ouverture au relâchement.
    (gripSpaces[1] as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent({
      type: 'connected',
      data: { handedness: 'right', gamepad: { axes: [], buttons: [] } },
    });
    expect(rightHand.group.visible).toBe(true);
    expect(rightHand.getCurl()).toBe(0);

    hands.update(
      [{ hand: 'right', x: 0, y: 1, z: 0, grip: true, grab: true, pinch: false, sourceKind: 'controller' }],
      0.5,
    );
    expect(rightHand.getCurl()).toBeGreaterThan(0.9);

    hands.update(
      [{ hand: 'right', x: 0, y: 1, z: 0, grip: false, grab: false, pinch: false, sourceKind: 'controller' }],
      0.5,
    );
    expect(rightHand.getCurl()).toBeLessThan(0.1);

    // Option de visibilité désactivable.
    hands.setVisible(false);
    expect(hands.isVisible()).toBe(false);
    expect(rightHand.group.visible).toBe(false);
    hands.setVisible(true);
    expect(rightHand.group.visible).toBe(true);

    hands.dispose();
  });
});

describe('6. Prise unifiée : poing (suivi des mains) === squeeze (manette)', () => {
  it('appelle exactement la même fonction d’action pour squeeze et pour le poing', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);
    const onUseHeldItem = vi.fn();

    // 1. Prise par manette (`buttons[1]` = squeeze).
    rig.session = {
      inputSources: [
        {
          handedness: 'right',
          gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons([1]) },
        },
      ],
    };
    const fController = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({}), 0);
    expect(fController.actionPressed).toBe(true);
    dispatchGrabUseAction(fController.actionPressed, false, onUseHeldItem);
    expect(onUseHeldItem).toHaveBeenCalledTimes(1);

    // Relâchement.
    rig.session = { inputSources: [] };
    adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({}), 0);

    // 2. Prise par poing en suivi des mains -> même fonction `onUseHeldItem` appelée.
    const { hand, spaces } = makeFakeHand(ALL_USED_JOINTS);
    const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
    setHandPoseJoints(spaces, jointPoses, {
      palm: { x: 0.2, y: 1.2, z: -0.3 },
      pinchDistanceM: 0.06,
      fingerDistancesM: [0.05, 0.04, 0.05, 0.05],
    });
    rig.session = {
      inputSources: [{ handedness: 'right', gamepad: null, hand }],
    };
    const fHand = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({ jointPoses }), 0);
    expect(fHand.actionPressed).toBe(true);
    expect(fHand.hands?.[0]?.grab).toBe(true);
    expect(fHand.hands?.[0]?.grip).toBe(true);
    dispatchGrabUseAction(fHand.actionPressed, false, onUseHeldItem);
    expect(onUseHeldItem).toHaveBeenCalledTimes(2);
  });

  it('saisit et relève le disjoncteur à l’identique au poing et au squeeze via GadgetInteraction', () => {
    const runBreakerWith = (mode: 'controller' | 'hand') => {
      const state = createSimState(3, 1, undefined, FULL_PLAN);
      state.status = 'playing';
      state.ghosts = [];
      startIncident(state, 'blackout');
      const breaker = state.maze.gadgets?.breakers[state.gadgets.breaker];
      if (!breaker) throw new Error('Disjoncteur absent');
      state.player.x = breaker.x + breaker.nx;
      state.player.z = breaker.z + breaker.nz;

      const rig = createMockXrRig();
      const adapter = new WebXrInputAdapter(rig.renderer);
      const gestures = new GadgetInteraction();
      const sends: Array<{ device: string; value: number }> = [];
      const gripSpace = {} as XRSpace;
      const { hand, spaces } = makeFakeHand(ALL_USED_JOINTS);

      for (let i = 0; i < 30; i += 1) {
        const handPos = {
          x: breaker.x + breaker.nx * 0.2,
          y: 1.2 + i * 0.01,
          z: breaker.z + breaker.nz * 0.2,
        };
        const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
        const spacePoses = new Map<XRSpace, Vec3 | null>();
        if (mode === 'controller') {
          spacePoses.set(gripSpace, handPos);
          rig.session = {
            inputSources: [
              {
                handedness: 'right',
                gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons([1]) },
                gripSpace,
              },
            ],
          };
        } else {
          setHandPoseJoints(spaces, jointPoses, {
            palm: handPos,
            pinchDistanceM: 0.06,
            fingerDistancesM: [0.04, 0.04, 0.05, 0.05],
          });
          rig.session = {
            inputSources: [{ handedness: 'right', gamepad: null, hand }],
          };
        }

        const input = adapter.sample(
          1 / 60,
          DEFAULT_STANDING_HEIGHT,
          makeFakeFrame({ jointPoses, spacePoses }),
          0,
        );
        const res = gestures.update({
          maze: state.maze,
          gadgets: state.gadgets,
          player: state.player,
          ray: null,
          fire: false,
          actionHeld: false,
          hands: input.hands ?? [],
          xrActive: true,
          dt: 1 / 60,
        });
        sends.push(...res.sends);
      }
      return sends;
    };

    expect(runBreakerWith('controller')).toEqual([{ device: 'breaker', value: 1 }]);
    expect(runBreakerWith('hand')).toEqual([{ device: 'breaker', value: 1 }]);
  });
});

describe('7. Locomotion par pincement main gauche et préférences de confort', () => {
  it('avance au pincement main gauche maintenu, s’arrête au relâchement et respecte la désactivation', () => {
    const rig = createMockXrRig();
    const adapter = new WebXrInputAdapter(rig.renderer);
    const { hand, spaces } = makeFakeHand(ALL_USED_JOINTS);
    const jointPoses = new Map<FakeJointSpace, Vec3 | null>();
    const palm = { x: -0.25, y: 1.2, z: -0.35 };
    rig.session = {
      inputSources: [{ handedness: 'left', gamepad: null, hand }],
    };

    // Pincement main gauche maintenu -> avance dans la direction du regard.
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.015,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.12],
    });
    const moving = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({ jointPoses }), 0);
    expect(moving.moveForward).toBe(1);
    expect(moving.moveRight).toBe(0);

    // Désactivation via le réglage de confort -> plus d'avance artificielle.
    adapter.setHandLocomotionEnabled(false);
    const disabled = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({ jointPoses }), 0);
    expect(disabled.moveForward).toBe(0);

    // Réactivation puis relâchement -> arrêt immédiat.
    adapter.setHandLocomotionEnabled(true);
    setHandPoseJoints(spaces, jointPoses, {
      palm,
      pinchDistanceM: 0.06,
      fingerDistancesM: [0.13, 0.14, 0.13, 0.12],
    });
    const stopped = adapter.sample(1 / 60, DEFAULT_STANDING_HEIGHT, makeFakeFrame({ jointPoses }), 0);
    expect(stopped.moveForward).toBe(0);
  });

  it('persiste les préférences locales de mains et locomotion sans lever si le stockage est bloqué', () => {
    const store = new Map<string, string>();
    const okStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    const brokenStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };

    expect(loadHandsVisible(okStorage)).toBe(true);
    expect(saveHandsVisible(false, okStorage)).toBe(true);
    expect(loadHandsVisible(okStorage)).toBe(false);
    expect(loadHandsVisible(brokenStorage)).toBe(true);
    expect(saveHandsVisible(false, brokenStorage)).toBe(false);

    expect(loadHandLocomotionEnabled(okStorage)).toBe(true);
    expect(saveHandLocomotionEnabled(false, okStorage)).toBe(true);
    expect(loadHandLocomotionEnabled(okStorage)).toBe(false);
    expect(loadHandLocomotionEnabled(brokenStorage)).toBe(true);
    expect(saveHandLocomotionEnabled(false, brokenStorage)).toBe(false);
  });
});
