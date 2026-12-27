import * as THREE from 'three';
import { DEFAULT_STANDING_HEIGHT } from '../../sim/constants.ts';
import { isHeadsetResting } from '../../sim/crouch.ts';
import { normalizeAngle } from '../../sim/vision.ts';
import type { ControllerAim } from '../aim.ts';
import {
  createInitialHandGestureState,
  evaluateHandJoints,
  type HandGestureState,
} from '../handTracking.ts';
import type { HandPose, PlayerInputFrame, PlayerInputSource } from './types.ts';

const SNAP_TURN_RAD = Math.PI / 6; // ±30°
const SNAP_TURN_ACTIVATE = 0.7;
const SNAP_TURN_RELEASE = 0.3;
/** Bouche estimée sous et devant le casque, et distance (m) d'une main « devant la bouche ». */
const MOUTH_DOWN = 0.09;
const MOUTH_FORWARD = 0.08;
const MOUTH_ENTER = 0.17;
const MOUTH_LEAVE = 0.23;

/**
 * Adaptateur WebXR natif pour casque VR conforme au standard WebXR (manettes et suivi des mains).
 * Traite trois familles de `XRInputSource` sans détection de casque :
 * - manette (`source.gamepad`) : gâchette, squeeze/prise, joysticks (translation + snap-turn ±30°) ;
 * - suivi des mains (`source.hand`) : pincement avec hystérésis, prise (poing), locomotion main gauche ;
 * - source inconnue : ignorée proprement sans interrompre la boucle.
 */
export class WebXrInputAdapter implements PlayerInputSource {
  readonly scheme = 'xr' as const;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly dirScratch = new THREE.Vector3();
  private readonly quatScratch = new THREE.Quaternion();
  private readonly controllersScratch: XRInputSource[] = [];
  private readonly handSourcesScratch: XRInputSource[] = [];
  private readonly triggerDownByHand = new Map<XRHandedness, boolean>();
  private readonly handGestureByHand = new Map<XRHandedness, HandGestureState>();
  private gunHand: XRHandedness = 'right';
  private handLocomotionEnabled = true;
  private lastItemDown = false;
  private lastCalibrateDown = false;
  private lastComfortDown = false;
  private lastRecenterDown = false;
  private lastVoiceMenuDown = false;
  private handNearMouth = false;
  private snapTurnArmed = true;
  private fallbackYaw = 0;
  private lastHeadLocalYaw = 0;
  private standingHeight = DEFAULT_STANDING_HEIGHT;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
  }

  setStandingHeight(height: number): void {
    this.standingHeight = Math.max(0.8, Math.min(2.4, height));
  }

  setHandLocomotionEnabled(enabled: boolean): void {
    this.handLocomotionEnabled = enabled;
  }

  isHandLocomotionEnabled(): boolean {
    return this.handLocomotionEnabled;
  }

  sample(
    _dt: number,
    standingHeight: number,
    xrFrame?: XRFrame | null,
    rigYawOffset = 0,
  ): PlayerInputFrame {
    this.standingHeight = standingHeight;
    const session = this.renderer.xr.getSession();
    if (!session) {
      this.handGestureByHand.clear();
      return {
        moveForward: 0,
        moveRight: 0,
        yaw: this.fallbackYaw,
        headLocalYaw: normalizeAngle(this.fallbackYaw - rigYawOffset),
        camLocalX: 0,
        camLocalZ: 0,
        hasValidXrPose: false,
        pitch: 0,
        headHeight: this.standingHeight,
        headsetResting: false,
        confirmPressed: false,
        firePressed: false,
        actionPressed: false,
        actionHeld: false,
        aim: null,
        calibratePressed: false,
        comfortCyclePressed: false,
        recenterPressed: false,
        snapTurnDelta: 0,
        xrActive: false,
      };
    }

    const frame = xrFrame ?? (this.renderer.xr.getFrame?.() as XRFrame | null) ?? null;
    const refSpace = this.renderer.xr.getReferenceSpace();
    const viewerPose = frame && refSpace ? frame.getViewerPose(refSpace) : null;

    let camLocalX: number;
    let camLocalZ: number;
    let headLocalYaw: number;
    let yaw: number;
    let headHeight: number;
    let hasValidXrPose = false;

    if (viewerPose) {
      const pos = viewerPose.transform.position;
      const ori = viewerPose.transform.orientation;
      camLocalX = pos.x;
      camLocalZ = pos.z;
      this.quatScratch.set(ori.x, ori.y, ori.z, ori.w);
      this.dirScratch.set(0, 0, -1).applyQuaternion(this.quatScratch);
      // Regard vertical : le cap est indéfini, on garde le dernier connu.
      if (Math.hypot(this.dirScratch.x, this.dirScratch.z) > 0.05) {
        this.lastHeadLocalYaw = normalizeAngle(
          Math.atan2(-this.dirScratch.x, -this.dirScratch.z),
        );
      }
      headLocalYaw = this.lastHeadLocalYaw;
      yaw = normalizeAngle(headLocalYaw + rigYawOffset);
      this.fallbackYaw = yaw;
      headHeight = pos.y;
      hasValidXrPose = true;
    } else {
      const xrCam = this.renderer.xr.getCamera();
      xrCam.getWorldDirection(this.dirScratch);
      yaw = normalizeAngle(Math.atan2(-this.dirScratch.x, -this.dirScratch.z));
      headLocalYaw = normalizeAngle(yaw - rigYawOffset);
      this.fallbackYaw = yaw;
      camLocalX = xrCam.position.x;
      camLocalZ = xrCam.position.z;
      headHeight = xrCam.position.y;
    }
    const headsetResting = isHeadsetResting(headHeight);

    let moveRight = 0;
    let moveForward = 0;
    let snapTurnDelta = 0;
    let rightStickX = 0;
    let hasLeftGamepad = false;
    let hasRightSource = false;
    let confirmPressed = false;
    let firePressed = false;
    let itemDown = false;
    let calibrateDown = false;
    let comfortDown = false;
    let recenterDown = false;
    let talkHeld = false;
    let voiceMenuDown = false;
    const deadzone = 0.15;

    const controllers = this.controllersScratch;
    const handSources = this.handSourcesScratch;
    controllers.length = 0;
    handSources.length = 0;

    for (const source of session.inputSources) {
      if (source.gamepad) {
        controllers.push(source);
        if (source.handedness === 'left') hasLeftGamepad = true;
        if (source.handedness === 'right') hasRightSource = true;
      } else if (source.hand) {
        handSources.push(source);
        if (source.handedness === 'right') hasRightSource = true;
      }
      // Toute autre source (ni gamepad ni hand) est ignorée proprement.
    }

    // Une seule source active (manette ou main) : elle porte forcément la visée.
    const totalSources = controllers.length + handSources.length;
    if (totalSources === 1) {
      const onlyHand = controllers[0]?.handedness ?? handSources[0]?.handedness;
      if (onlyHand && onlyHand !== 'none') this.gunHand = onlyHand;
    }

    const hands: HandPose[] = [];

    // 1. Famille manettes (`source.gamepad`) — comportement identique à l'existant.
    for (const source of controllers) {
      const gp = source.gamepad;
      if (!gp) continue;
      const hand = source.handedness;
      const triggerDown = gp.buttons[0]?.pressed ?? false;
      if (triggerDown && !this.triggerDownByHand.get(hand)) {
        confirmPressed = true;
        if (hand === this.gunHand) firePressed = true;
        else this.gunHand = hand;
      }
      this.triggerDownByHand.set(hand, triggerDown);

      const squeeze = gp.buttons[1]?.pressed ?? false;
      if (squeeze) itemDown = true;
      // Avec deux manettes, la gauche est dédiée à la voix : X pour parler, clic du stick
      // pour les réglages. Une manette seule garde confort et recentrage.
      const isVoiceHand = hand === 'left' && controllers.length > 1;
      if (gp.buttons[4]?.pressed) {
        if (isVoiceHand) talkHeld = true;
        else comfortDown = true;
      }
      if (gp.buttons[5]?.pressed) calibrateDown = true;
      if (gp.buttons[3]?.pressed) {
        if (isVoiceHand) voiceMenuDown = true;
        else recenterDown = true;
      }

      // Convention WebXR standard : axes[2] (X) et axes[3] (Y) = thumbstick principal.
      const axX = gp.axes.length >= 4 ? (gp.axes[2] ?? 0) : (gp.axes[0] ?? 0);
      const axY = gp.axes.length >= 4 ? (gp.axes[3] ?? 0) : (gp.axes[1] ?? 0);

      if (hasLeftGamepad && source.handedness === 'right') {
        rightStickX = axX;
      } else {
        if (Math.abs(axX) > deadzone && Math.abs(axX) >= Math.abs(moveRight)) {
          moveRight = axX;
        }
        if (Math.abs(axY) > deadzone && Math.abs(axY) >= Math.abs(moveForward)) {
          moveForward = -axY;
        }
      }

      const space = source.gripSpace ?? source.targetRaySpace;
      const pose = space && frame && refSpace ? frame.getPose?.(space, refSpace) : null;
      if (pose) {
        const { x, y, z } = pose.transform.position;
        hands.push({
          hand,
          x,
          y,
          z,
          grip: squeeze,
          grab: squeeze,
          pinch: false,
          sourceKind: 'controller',
        });
      }
    }

    if (hasLeftGamepad) {
      if (this.snapTurnArmed && Math.abs(rightStickX) >= SNAP_TURN_ACTIVATE) {
        snapTurnDelta = rightStickX > 0 ? -SNAP_TURN_RAD : SNAP_TURN_RAD;
        this.snapTurnArmed = false;
      } else if (!this.snapTurnArmed && Math.abs(rightStickX) < SNAP_TURN_RELEASE) {
        this.snapTurnArmed = true;
      }
    } else {
      this.snapTurnArmed = true;
    }

    // 2. Famille suivi des mains (`source.hand`) — géométrie des articulations WebXR.
    for (const source of handSources) {
      const xrHand = source.hand;
      if (!xrHand) continue;
      const hand = source.handedness;
      const prevState = this.handGestureByHand.get(hand) ?? createInitialHandGestureState();
      const jointSample = evaluateHandJoints(xrHand, frame, refSpace, prevState);
      this.handGestureByHand.set(hand, jointSample.state);

      const pinchRising = jointSample.pinch && !prevState.pinching;
      if (jointSample.grab) itemDown = true;

      if (hand === 'left') {
        // Locomotion sans manette : pincement main gauche maintenu = avance dans la direction du regard.
        if (
          this.handLocomotionEnabled &&
          jointSample.pinch &&
          moveForward === 0 &&
          moveRight === 0
        ) {
          moveForward = 1;
        }
        if (pinchRising && !hasRightSource) {
          confirmPressed = true;
        }
      } else if (pinchRising) {
        confirmPressed = true;
        if (hand === this.gunHand || controllers.length === 0) {
          this.gunHand = hand;
          firePressed = true;
        } else {
          this.gunHand = hand;
        }
      }

      let pos = jointSample.position;
      if (!pos && source.targetRaySpace && frame && refSpace) {
        const rayPose = frame.getPose?.(source.targetRaySpace, refSpace);
        if (rayPose) {
          const p = rayPose.transform.position;
          pos = { x: p.x, y: p.y, z: p.z };
        }
      }
      if (pos) {
        hands.push({
          hand,
          x: pos.x,
          y: pos.y,
          z: pos.z,
          grip: jointSample.grab,
          grab: jointSample.grab,
          pinch: jointSample.pinch,
          sourceKind: 'hand',
        });
      }
    }

    // Nettoie l'état d'hystérésis des mains disparues de la session.
    if (this.handGestureByHand.size > 0) {
      for (const trackedHand of this.handGestureByHand.keys()) {
        if (!handSources.some((source) => source.handedness === trackedHand)) {
          this.handGestureByHand.delete(trackedHand);
        }
      }
    }

    const gunSource =
      controllers.find((source) => source.handedness === this.gunHand) ??
      handSources.find((source) => source.handedness === this.gunHand);
    const aim = gunSource && frame && refSpace ? this.readAim(gunSource, frame, refSpace) : null;

    const actionPressed = itemDown && !this.lastItemDown;
    this.lastItemDown = itemDown;
    const calibratePressed = calibrateDown && !this.lastCalibrateDown;
    this.lastCalibrateDown = calibrateDown;
    const comfortCyclePressed = comfortDown && !this.lastComfortDown;
    this.lastComfortDown = comfortDown;
    const recenterPressed = recenterDown && !this.lastRecenterDown;
    this.lastRecenterDown = recenterDown;
    const voiceMenuPressed = voiceMenuDown && !this.lastVoiceMenuDown;
    this.lastVoiceMenuDown = voiceMenuDown;
    if (viewerPose) {
      const head = viewerPose.transform.position;
      const mouthX = head.x - Math.sin(headLocalYaw) * MOUTH_FORWARD;
      const mouthY = head.y - MOUTH_DOWN;
      const mouthZ = head.z - Math.cos(headLocalYaw) * MOUTH_FORWARD;
      const reach = this.handNearMouth ? MOUTH_LEAVE : MOUTH_ENTER;
      this.handNearMouth = hands.some(
        ({ x, y, z }) => Math.hypot(x - mouthX, y - mouthY, z - mouthZ) < reach,
      );
    } else {
      this.handNearMouth = false;
    }

    return {
      moveForward,
      moveRight,
      yaw,
      headLocalYaw,
      camLocalX,
      camLocalZ,
      hasValidXrPose,
      pitch: 0,
      headHeight,
      headsetResting,
      confirmPressed,
      firePressed,
      actionPressed,
      actionHeld: itemDown,
      hands,
      aim,
      calibratePressed,
      comfortCyclePressed,
      recenterPressed,
      talkHeld,
      handNearMouth: this.handNearMouth,
      voiceMenuPressed,
      snapTurnDelta,
      xrActive: true,
    };
  }

  private readAim(
    source: XRInputSource,
    frame: XRFrame,
    refSpace: XRReferenceSpace,
  ): ControllerAim | null {
    const pose = source.targetRaySpace ? frame.getPose?.(source.targetRaySpace, refSpace) : null;
    if (!pose) return null;
    const { position, orientation } = pose.transform;
    return {
      hand: source.handedness,
      x: position.x,
      y: position.y,
      z: position.z,
      qx: orientation.x,
      qy: orientation.y,
      qz: orientation.z,
      qw: orientation.w,
    };
  }

  pulse(intensity: number, durationMs: number): void {
    for (const source of this.renderer.xr.getSession()?.inputSources ?? []) {
      const actuators = (
        source.gamepad as unknown as {
          hapticActuators?: { pulse?: (value: number, ms: number) => Promise<unknown> }[];
        } | null
      )?.hapticActuators;
      void actuators?.[0]?.pulse?.(Math.max(0, Math.min(1, intensity)), durationMs)?.catch(() => {});
    }
  }

  dispose(): void {
    // Aucun écouteur DOM à nettoyer.
  }
}
