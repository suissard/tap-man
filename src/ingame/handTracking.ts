import type { KeyValueStorage } from './comfort.ts';

/** Distance pouce/index (m) sous laquelle le pincement se ferme (2,5 cm). */
export const PINCH_CLOSE_THRESHOLD_M = 0.025;
/** Distance pouce/index (m) au-dessus de laquelle un pincement actif s'ouvre (4,0 cm). */
export const PINCH_OPEN_THRESHOLD_M = 0.04;

/** Distance bout de doigt → métacarpe majeur (m) sous laquelle un doigt est replié (8,0 cm ≈ une paume). */
export const GRAB_CLOSE_THRESHOLD_M = 0.08;
/** Distance d'ouverture avec hystérésis pour relâcher le poing (9,5 cm). */
export const GRAB_OPEN_THRESHOLD_M = 0.095;
/** Nombre minimal de bouts de doigts repliés vers la paume pour détecter un poing. */
export const GRAB_MIN_FINGERTIPS = 3;

/** Articulations des quatre bouts de doigts (hors pouce) utilisées pour détecter le poing. */
export const FINGERTIP_JOINTS: readonly XRHandJoint[] = [
  'index-finger-tip',
  'middle-finger-tip',
  'ring-finger-tip',
  'pinky-finger-tip',
];

/** Clé `localStorage` locale activant ou coupant la locomotion par pincement main gauche. */
export const HAND_LOCOMOTION_STORAGE_KEY = 'tapman.vr.handLocomotion';
/** Clé `localStorage` locale affichant ou masquant la représentation 3D des mains. */
export const HANDS_VISIBLE_STORAGE_KEY = 'tapman.vr.handsVisible';

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface HandGestureState {
  pinching: boolean;
  grabbing: boolean;
}

export interface HandJointSample {
  /** Position de la main dans l'espace de référence XR (paume, ou poignet en repli). */
  position: { x: number; y: number; z: number } | null;
  pinch: boolean;
  grab: boolean;
  state: HandGestureState;
}

export function createInitialHandGestureState(): HandGestureState {
  return { pinching: false, grabbing: false };
}

/** Distance euclidienne 3D dans l'espace de référence XR local (en mètres). */
export function computeJointDistance(a: Vec3Like, b: Vec3Like): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Applique l'hystérésis du pincement pouce/index :
 * - non pincé → devient `true` si `distance <= 2,5 cm` ;
 * - déjà pincé → reste `true` tant que `distance < 4,0 cm` ;
 * - distance absente ou non finie → `false`.
 */
export function updatePinchWithHysteresis(
  distanceM: number | null,
  wasPinching: boolean,
): boolean {
  if (distanceM === null || !Number.isFinite(distanceM) || distanceM < 0) {
    return false;
  }
  if (wasPinching) {
    return distanceM < PINCH_OPEN_THRESHOLD_M;
  }
  return distanceM <= PINCH_CLOSE_THRESHOLD_M;
}

function readJointPosition(
  hand: XRHand,
  jointName: XRHandJoint,
  frame: XRFrame,
  refSpace: XRReferenceSpace,
): Vec3Like | null {
  if (typeof frame.getJointPose !== 'function') return null;
  const jointSpace = hand.get(jointName);
  if (!jointSpace) return null;
  const pose = frame.getJointPose(jointSpace, refSpace);
  if (!pose) return null;
  const { x, y, z } = pose.transform.position;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { x, y, z };
}

/**
 * Évalue les gestes d'une main WebXR (`XRHand`) à partir des poses d'articulations
 * dans l'espace de référence local (`referenceSpace`) :
 * - pincement = distance `thumb-tip` / `index-finger-tip` avec hystérésis (2,5 cm / 4,0 cm) ;
 * - prise (poing) = au moins 3 bouts de doigts à moins d'une paume de `middle-finger-metacarpal`.
 *
 * Une articulation non suivie (`getJointPose` renvoie `null` / `undefined`) n'est jamais une erreur :
 * elle est traitée comme « pas de pincement » / doigt non replié.
 */
export function evaluateHandJoints(
  hand: XRHand,
  frame: XRFrame | null,
  refSpace: XRReferenceSpace | null,
  prevState: HandGestureState,
): HandJointSample {
  if (!frame || !refSpace || typeof frame.getJointPose !== 'function') {
    return {
      position: null,
      pinch: false,
      grab: false,
      state: { pinching: false, grabbing: false },
    };
  }

  const thumbTip = readJointPosition(hand, 'thumb-tip', frame, refSpace);
  const indexTip = readJointPosition(hand, 'index-finger-tip', frame, refSpace);
  const pinchDist = thumbTip && indexTip ? computeJointDistance(thumbTip, indexTip) : null;
  const pinch = updatePinchWithHysteresis(pinchDist, prevState.pinching);

  const palm = readJointPosition(hand, 'middle-finger-metacarpal', frame, refSpace);
  let grab = false;
  if (palm) {
    const grabThreshold = prevState.grabbing ? GRAB_OPEN_THRESHOLD_M : GRAB_CLOSE_THRESHOLD_M;
    let curledCount = 0;
    for (const tipJoint of FINGERTIP_JOINTS) {
      const tipPos =
        tipJoint === 'index-finger-tip'
          ? indexTip
          : readJointPosition(hand, tipJoint, frame, refSpace);
      if (tipPos && computeJointDistance(tipPos, palm) <= grabThreshold) {
        curledCount += 1;
      }
    }
    grab = curledCount >= GRAB_MIN_FINGERTIPS;
  }

  const anchor = palm ?? readJointPosition(hand, 'wrist', frame, refSpace);
  const position = anchor ? { x: anchor.x, y: anchor.y, z: anchor.z } : null;

  return {
    position,
    pinch,
    grab,
    state: { pinching: pinch, grabbing: grab },
  };
}

/** Charge la préférence locale de locomotion par pincement (défaut : `true`). */
export function loadHandLocomotionEnabled(storage?: KeyValueStorage | null): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(HAND_LOCOMOTION_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

/** Persiste la préférence locale de locomotion par pincement sans jamais lever. */
export function saveHandLocomotionEnabled(
  enabled: boolean,
  storage?: KeyValueStorage | null,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(HAND_LOCOMOTION_STORAGE_KEY, enabled ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}

/** Charge la préférence locale d'affichage des mains VR (défaut : `true`). */
export function loadHandsVisible(storage?: KeyValueStorage | null): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(HANDS_VISIBLE_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

/** Persiste la préférence locale d'affichage des mains VR sans jamais lever. */
export function saveHandsVisible(
  visible: boolean,
  storage?: KeyValueStorage | null,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(HANDS_VISIBLE_STORAGE_KEY, visible ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}
