import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { XRHandModelFactory } from 'three/examples/jsm/webxr/XRHandModelFactory.js';
import type { HandPose } from './input/types.ts';

/** Profil effectif d'un modèle de main en suivi des mains WebXR. */
export type HandModelProfile = 'mesh' | 'spheres' | 'none';

/** Contrat minimal satisfait par `XRHandModelFactory` (injectable en test sans réseau). */
export interface HandModelFactoryLike {
  createHandModel(
    controller: THREE.Group,
    profile?: 'spheres' | 'boxes' | 'mesh',
  ): THREE.Object3D;
}

export interface XrHandsOptions {
  visible?: boolean;
  /** Fabrique injectée (tests sans réseau). */
  handModelFactory?: HandModelFactoryLike;
  /** Constructeur de fabrique personnalisé recevant le rappel d'erreur asynchrone GLB. */
  createFactory?: (onMeshLoadError: (handedness: XRHandedness) => void) => HandModelFactoryLike;
}

/** Chemin standard utilisé par `XRHandMeshModel` de Three.js pour les profils génériques. */
const DEFAULT_HAND_PROFILE_PATH =
  'https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0/dist/profiles/generic-hand/';

const OPEN_FINGER_X = -0.12;
const CLOSED_FINGER_X = -1.48;
const OPEN_THUMB_X = -0.15;
const CLOSED_THUMB_X = -0.95;
const OPEN_THUMB_Y = 0.42;
const CLOSED_THUMB_Y = 1.05;
const CURL_SPEED = 16;

const FINGER_X_OFFSETS = [-0.028, -0.009, 0.01, 0.028] as const;
const FINGER_LENGTH_SCALES = [0.95, 1.05, 0.96, 0.78] as const;

/** Géométries et matériau partagés entre les deux mains manette (3 géométries, 1 matériau). */
export class SharedHandPrimitives {
  readonly palmGeo: THREE.BoxGeometry;
  readonly fingerGeo: THREE.BoxGeometry;
  readonly thumbGeo: THREE.BoxGeometry;
  readonly material: THREE.MeshStandardMaterial;

  constructor() {
    this.palmGeo = new THREE.BoxGeometry(0.08, 0.026, 0.095);
    this.fingerGeo = new THREE.BoxGeometry(0.015, 0.015, 0.068);
    // Pivot déplacé à la phalange proximale pour fermer les doigts vers la paume.
    this.fingerGeo.translate(0, 0, -0.034);
    this.thumbGeo = new THREE.BoxGeometry(0.017, 0.016, 0.052);
    this.thumbGeo.translate(0, 0, -0.026);
    this.material = new THREE.MeshStandardMaterial({
      color: '#cbd5e1',
      roughness: 0.6,
      metalness: 0.08,
    });
  }

  dispose(): void {
    this.palmGeo.dispose();
    this.fingerGeo.dispose();
    this.thumbGeo.dispose();
    this.material.dispose();
  }
}

/**
 * Main générique low-poly construite en primitives partagées (paume + 4 doigts + pouce = 72 triangles).
 * Attachée au `gripSpace` des manettes : se referme quand `squeeze`/grab est actif et s'ouvre au relâchement.
 * Aucune allocation par frame.
 */
export class ProceduralControllerHand {
  readonly group = new THREE.Group();
  readonly palm: THREE.Mesh;
  readonly fingers: readonly THREE.Mesh[];
  readonly thumb: THREE.Mesh;

  private handedness: XRHandedness = 'right';
  private curl = 0;

  constructor(shared: SharedHandPrimitives, handedness: XRHandedness = 'right') {
    this.palm = new THREE.Mesh(shared.palmGeo, shared.material);
    this.palm.position.set(0, 0, 0.015);
    this.group.add(this.palm);

    const fingerMeshes: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i += 1) {
      const finger = new THREE.Mesh(shared.fingerGeo, shared.material);
      const scaleZ = FINGER_LENGTH_SCALES[i] ?? 1;
      finger.scale.set(1, 1, scaleZ);
      this.group.add(finger);
      fingerMeshes.push(finger);
    }
    this.fingers = fingerMeshes;

    this.thumb = new THREE.Mesh(shared.thumbGeo, shared.material);
    this.group.add(this.thumb);

    this.group.visible = false;
    this.setHandedness(handedness);
    this.applyPose();
  }

  setHandedness(handedness: XRHandedness): void {
    this.handedness = handedness;
    // Symétrie anatomique : pouce côté interne de la paume.
    const side = handedness === 'left' ? -1 : 1;
    for (let i = 0; i < this.fingers.length; i += 1) {
      const finger = this.fingers[i];
      const baseOffset = FINGER_X_OFFSETS[i] ?? 0;
      if (finger) {
        finger.position.set(baseOffset * side, 0.004, -0.032);
      }
    }
    this.thumb.position.set(-0.044 * side, -0.004, 0.004);
    this.applyPose();
  }

  /** Met à jour la fermeture des doigts sans aucune allocation mémoire. */
  setGrip(gripping: boolean, dt: number): void {
    const target = gripping ? 1 : 0;
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const alpha = safeDt > 0 ? Math.min(1, safeDt * CURL_SPEED) : 1;
    this.curl += (target - this.curl) * alpha;
    if (Math.abs(target - this.curl) < 0.001) this.curl = target;
    this.applyPose();
  }

  getCurl(): number {
    return this.curl;
  }

  reset(): void {
    this.curl = 0;
    this.applyPose();
  }

  private applyPose(): void {
    const fingerX = OPEN_FINGER_X + this.curl * (CLOSED_FINGER_X - OPEN_FINGER_X);
    for (let i = 0; i < this.fingers.length; i += 1) {
      const finger = this.fingers[i];
      if (finger) finger.rotation.x = fingerX;
    }
    const side = this.handedness === 'left' ? -1 : 1;
    this.thumb.rotation.x = OPEN_THUMB_X + this.curl * (CLOSED_THUMB_X - OPEN_THUMB_X);
    this.thumb.rotation.y = side * (OPEN_THUMB_Y + this.curl * (CLOSED_THUMB_Y - OPEN_THUMB_Y));
  }
}

interface HandEventData {
  data?: XRInputSource;
}

/** Proxy léger transmettant les articulations d'un `handSpace` vers un modèle de repli `'spheres'`. */
interface HandSpaceProxy extends THREE.Group {
  joints: Record<string, THREE.Object3D | undefined>;
}

interface HandSlot {
  index: 0 | 1;
  handSpace: THREE.XRHandSpace;
  gripSpace: THREE.XRGripSpace;
  handModelHolder: THREE.Group;
  handModel: THREE.Object3D | null;
  sphereProxy: HandSpaceProxy | null;
  profile: HandModelProfile;
  connectedHandSource: XRInputSource | null;
  controllerHand: ProceduralControllerHand;
  controllerHandedness: XRHandedness | null;
  onHandConnected: (event: HandEventData) => void;
  onHandDisconnected: (event: HandEventData) => void;
  onGripConnected: (event: HandEventData) => void;
  onGripDisconnected: () => void;
}

/**
 * Enveloppe `GLTFLoader` pour intercepter les échecs asynchrones de chargement
 * du profil `'mesh'` (hors ligne, CDN inaccessible, GLB manquant) et basculer en `'spheres'`.
 */
function createFallbackGltfLoader(
  onMeshLoadError: (handedness: XRHandedness) => void,
): GLTFLoader {
  const loader = new GLTFLoader();
  loader.setPath(DEFAULT_HAND_PROFILE_PATH);
  const originalLoad = loader.load.bind(loader);
  loader.load = (
    url: string,
    onLoad: (data: GLTF) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void,
  ): void => {
    originalLoad(url, onLoad, onProgress, (err) => {
      onError?.(err);
      const handedness: XRHandedness = url.includes('left') ? 'left' : 'right';
      onMeshLoadError(handedness);
    });
  };
  return loader;
}

function disposeChildren(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    const mesh = obj as Partial<THREE.Mesh>;
    mesh.geometry?.dispose();
    if (mesh.material) {
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        mat?.dispose();
      }
    }
  });
}

function createHandSpaceProxy(handSpace: THREE.XRHandSpace): HandSpaceProxy {
  const proxy = new THREE.Group() as HandSpaceProxy;
  Object.defineProperty(proxy, 'joints', {
    get: () => handSpace.joints,
    configurable: true,
  });
  return proxy;
}

/**
 * Gère la représentation 3D des mains du joueur VR :
 * - Suivi des mains (`handSpace`) : `XRHandModelFactory`, profil `'mesh'` avec repli `'spheres'`,
 *   puis `'none'` sans exception si la création échoue.
 * - Manettes (`gripSpace`) : main générique en primitives partagées (72 triangles) qui se referme
 *   à la prise (`squeeze`/grab) et s'ouvre au relâchement.
 * - Les deux représentations sont désactivables (`setVisible`) et conservent `renderOrder = 0`
 *   et `depthTest = true` pour ne jamais masquer le HUD 3D (`renderOrder = 1000`, `depthTest = false`).
 */
export class XrHands {
  private readonly sharedPrimitives = new SharedHandPrimitives();
  private readonly factory: HandModelFactoryLike | null;
  private readonly slots: readonly [HandSlot, HandSlot];
  private visible: boolean;

  constructor(
    renderer: THREE.WebGLRenderer,
    rig: THREE.Group,
    options: XrHandsOptions = {},
  ) {
    this.visible = options.visible ?? true;

    const onMeshLoadError = (handedness: XRHandedness): void => {
      this.handleAsyncMeshError(handedness);
    };

    let factory: HandModelFactoryLike | null;
    if (options.handModelFactory) {
      factory = options.handModelFactory;
    } else if (options.createFactory) {
      try {
        factory = options.createFactory(onMeshLoadError);
      } catch {
        factory = null;
      }
    } else {
      try {
        const loader = createFallbackGltfLoader(onMeshLoadError);
        factory = new XRHandModelFactory(loader);
      } catch {
        factory = null;
      }
    }
    this.factory = factory;

    this.slots = [
      this.createSlot(0, renderer, rig),
      this.createSlot(1, renderer, rig),
    ];
  }

  private createSlot(
    index: 0 | 1,
    renderer: THREE.WebGLRenderer,
    rig: THREE.Group,
  ): HandSlot {
    const handSpace = renderer.xr.getHand(index);
    const gripSpace = renderer.xr.getControllerGrip(index);
    rig.add(handSpace);
    rig.add(gripSpace);

    const handModelHolder = new THREE.Group();
    handModelHolder.visible = this.visible;
    handSpace.add(handModelHolder);

    const controllerHand = new ProceduralControllerHand(
      this.sharedPrimitives,
      index === 0 ? 'left' : 'right',
    );
    gripSpace.add(controllerHand.group);

    const slot: HandSlot = {
      index,
      handSpace,
      gripSpace,
      handModelHolder,
      handModel: null,
      sphereProxy: null,
      profile: 'none',
      connectedHandSource: null,
      controllerHand,
      controllerHandedness: null,
      onHandConnected: () => {},
      onHandDisconnected: () => {},
      onGripConnected: () => {},
      onGripDisconnected: () => {},
    };

    this.attachInitialHandModel(slot);

    slot.onHandConnected = (event: HandEventData) => {
      const source = event.data;
      if (source?.hand) {
        slot.connectedHandSource = source;
        if (slot.sphereProxy) {
          (
            slot.sphereProxy as unknown as {
              dispatchEvent: (evt: { type: string; data: XRInputSource }) => void;
            }
          ).dispatchEvent({ type: 'connected', data: source });
        }
      }
    };
    slot.onHandDisconnected = (event: HandEventData) => {
      slot.connectedHandSource = null;
      if (slot.sphereProxy) {
        (
          slot.sphereProxy as unknown as {
            dispatchEvent: (evt: { type: string; data?: XRInputSource }) => void;
          }
        ).dispatchEvent({ type: 'disconnected', data: event.data });
      }
    };

    slot.onGripConnected = (event: HandEventData) => {
      const source = event.data;
      if (source?.gamepad) {
        slot.controllerHandedness = source.handedness;
        slot.controllerHand.setHandedness(source.handedness);
        slot.controllerHand.reset();
        slot.controllerHand.group.visible = this.visible;
      } else {
        slot.controllerHandedness = null;
        slot.controllerHand.group.visible = false;
      }
    };
    slot.onGripDisconnected = () => {
      slot.controllerHandedness = null;
      slot.controllerHand.reset();
      slot.controllerHand.group.visible = false;
    };

    handSpace.addEventListener('connected', slot.onHandConnected as never);
    handSpace.addEventListener('disconnected', slot.onHandDisconnected as never);
    gripSpace.addEventListener('connected', slot.onGripConnected as never);
    gripSpace.addEventListener('disconnected', slot.onGripDisconnected as never);

    return slot;
  }

  private attachInitialHandModel(slot: HandSlot): void {
    if (!this.factory) {
      slot.profile = 'none';
      return;
    }
    try {
      const meshModel = this.factory.createHandModel(slot.handSpace, 'mesh');
      slot.handModel = meshModel;
      slot.handModelHolder.add(meshModel);
      slot.profile = 'mesh';
      return;
    } catch {
      // Repli silencieux vers le profil primitif `'spheres'`.
    }
    this.attachSpheresModel(slot, false);
  }

  private attachSpheresModel(slot: HandSlot, useProxy: boolean): void {
    if (!this.factory) {
      slot.profile = 'none';
      return;
    }
    if (slot.handModel) {
      slot.handModel.removeFromParent();
      disposeChildren(slot.handModel);
      slot.handModel = null;
    }
    try {
      const target = useProxy ? createHandSpaceProxy(slot.handSpace) : slot.handSpace;
      const spheresModel = this.factory.createHandModel(target, 'spheres');
      slot.sphereProxy = useProxy ? (target as HandSpaceProxy) : null;
      slot.handModel = spheresModel;
      slot.handModelHolder.add(spheresModel);
      slot.profile = 'spheres';
      if (useProxy && slot.sphereProxy && slot.connectedHandSource) {
        (
          slot.sphereProxy as unknown as {
            dispatchEvent: (evt: { type: string; data: XRInputSource }) => void;
          }
        ).dispatchEvent({ type: 'connected', data: slot.connectedHandSource });
      }
    } catch {
      slot.sphereProxy = null;
      slot.handModel = null;
      slot.profile = 'none';
    }
  }

  private handleAsyncMeshError(handedness: XRHandedness): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (!slot || slot.profile !== 'mesh') continue;
      if (!slot.connectedHandSource || slot.connectedHandSource.handedness === handedness) {
        this.attachSpheresModel(slot, true);
      }
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (!slot) continue;
      slot.handModelHolder.visible = visible;
      slot.controllerHand.group.visible = visible && slot.controllerHandedness !== null;
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  getHandProfile(index: 0 | 1): HandModelProfile {
    return this.slots[index].profile;
  }

  getControllerHand(index: 0 | 1): ProceduralControllerHand {
    return this.slots[index].controllerHand;
  }

  /**
   * Anime la fermeture/ouverture des mains manettes selon `HandPose.grip`.
   * Aucune allocation par frame.
   */
  update(hands: readonly HandPose[], dt: number): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (!slot || slot.controllerHandedness === null) continue;
      let gripping = false;
      for (let j = 0; j < hands.length; j += 1) {
        const pose = hands[j];
        if (pose && pose.hand === slot.controllerHandedness) {
          gripping = pose.grip;
          break;
        }
      }
      slot.controllerHand.setGrip(gripping, dt);
    }
  }

  dispose(): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (!slot) continue;
      slot.handSpace.removeEventListener('connected', slot.onHandConnected as never);
      slot.handSpace.removeEventListener('disconnected', slot.onHandDisconnected as never);
      slot.gripSpace.removeEventListener('connected', slot.onGripConnected as never);
      slot.gripSpace.removeEventListener('disconnected', slot.onGripDisconnected as never);
      if (slot.handModel) {
        slot.handModel.removeFromParent();
        disposeChildren(slot.handModel);
        slot.handModel = null;
      }
      slot.handModelHolder.removeFromParent();
      slot.controllerHand.group.removeFromParent();
      slot.handSpace.removeFromParent();
      slot.gripSpace.removeFromParent();
    }
    this.sharedPrimitives.dispose();
  }
}
