import * as THREE from 'three';
import { DEFAULT_STANDING_HEIGHT, SIM_CROUCH_HEIGHT_RATIO } from '../sim/constants.ts';
import { isHeadsetResting } from '../sim/crouch.ts';
import { normalizeAngle } from '../sim/vision.ts';
import type { ControllerAim } from './aim.ts';
import {
  createInitialHandGestureState,
  evaluateHandJoints,
  type HandGestureState,
} from './handTracking.ts';

export type HandInputKind = 'controller' | 'hand';

export interface HandPose {
  hand: XRHandedness;
  x: number;
  y: number;
  z: number;
  /** Vrai quand la main agrippe (`squeeze` sur manette, poing en suivi des mains). */
  grip: boolean;
  /** Alias explicite de la prise (identique à `grip`). */
  grab?: boolean;
  /** Pincement pouce/index (suivi des mains ; `false` sur manette). */
  pinch?: boolean;
  /** Famille de la source XR ayant produit cette pose. */
  sourceKind?: HandInputKind;
}

export interface VrInputFrame {
  moveForward: number;
  moveRight: number;
  yaw: number;
  /** Orientation locale horizontale de la tête dans le repère du rig (rad). */
  headLocalYaw: number;
  /** Position locale X de la caméra dans le repère du rig (m). */
  camLocalX: number;
  /** Position locale Z de la caméra dans le repère du rig (m). */
  camLocalZ: number;
  /** Vrai si `XRViewerPose` a été lue sur la frame XR courante. */
  hasValidXrPose: boolean;
  pitch: number;
  /** Hauteur réelle mesurée du casque (sans repli silencieux vers `standingHeight`). */
  headHeight: number;
  /** Vrai si la hauteur mesurée indique un casque posé (<= 0,60 m ou invalide). */
  headsetResting: boolean;
  /** Gâchette / touche E : confirme le démarrage ou la reprise. */
  triggerPressed: boolean;
  /** Gâchette de la main armée / clic gauche ou touche F : tir laser. */
  firePressed: boolean;
  /** Grip / touche E : utilise l'objet tenu. */
  useItemPressed: boolean;
  /** Touche E maintenue (simulateur) : actionne le mécanisme regardé. */
  useHeld?: boolean;
  /** Mains suivies et état de leur grip, dans le repère du rig. */
  hands?: HandPose[];
  /** Visée de la manette armée, ou `null` (simulateur, manette non suivie). */
  aim: ControllerAim | null;
  /** Bouton B/Y / touche K : calibrage. */
  calibratePressed: boolean;
  /** Touche N (simulateur) : active ou coupe le son. */
  toggleAudioPressed?: boolean;
  /** Front montant du geste de changement de réglage de confort anti-cinétose. */
  comfortCyclePressed: boolean;
  /** Front montant de la commande de recentrage (clic stick en XR, touche `R` en sim). */
  recenterPressed: boolean;
  /** Bascule optionnelle d'aperçu du HUD 3D en mode simulateur bureau (`KeyH`). */
  toggleHud3dPressed?: boolean;
  /** Bascule du mode assis en simulateur bureau (`KeyM`). */
  toggleSeatedPressed?: boolean;
  /** Incrément discret de rotation (snap-turn) demandé sur cette frame en radians. */
  snapTurnDelta: number;
  /** Vrai uniquement en mode WebXR (la caméra XR contrôle elle-même position et rotation locale). */
  xrActive: boolean;
}

export interface VrInputSource {
  readonly mode: 'vr' | 'sim';
  sample(
    dt: number,
    standingHeight: number,
    xrFrame?: XRFrame | null,
    rigYawOffset?: number,
  ): VrInputFrame;
  setStandingHeight(height: number): void;
  setYaw?(yaw: number): void;
  /** Active ou désactive la locomotion par pincement en suivi des mains (sans effet hors WebXR). */
  setHandLocomotionEnabled?(enabled: boolean): void;
  /** Retour haptique (sans effet hors manettes VR). */
  pulse(intensity: number, durationMs: number): void;
  dispose(): void;
}

/**
 * Adaptateur bureau pour `?mode=sim`.
 * Utilise le même moteur de mouvement (`stepPlayerMovement`) et le même réseau que WebXR :
 * - `KeyW`/`KeyA`/`KeyS`/`KeyD` (couvre à la fois WASD QWERTY et ZQSD AZERTY via `event.code`).
 * - Flèches haut/bas pour avancer/reculer, gauche/droite pour pivoter (secours sans souris).
 * - Souris (PointerLock au clic sur la scène ou glisser-cliquer) pour regarder.
 * - `C` pour basculer debout / accroupi.
 * - Clic gauche (souris capturée) ou `F` pour tirer au centre de l'écran.
 * - `K` pour recalibrer la hauteur debout.
 */
export class SimInputAdapter implements VrInputSource {
  readonly mode = 'sim' as const;

  private readonly targetEl: HTMLElement;
  private readonly keys = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private crouched = false;
  private calibrateQueued = false;
  private triggerQueued = false;
  private fireQueued = false;
  private toggleAudioQueued = false;
  private comfortCycleQueued = false;
  private recenterQueued = false;
  private toggleHud3dQueued = false;
  private toggleSeatedQueued = false;
  private standingHeight = DEFAULT_STANDING_HEIGHT;
  private dragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private readonly onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
  private readonly onKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
  private readonly onMouseMoveBound = (e: MouseEvent) => this.handleMouseMove(e);
  private readonly onPointerDownBound = (e: PointerEvent) => this.handlePointerDown(e);
  private readonly onPointerUpBound = () => {
    this.dragging = false;
  };
  private readonly onBlurBound = () => {
    this.keys.clear();
    this.dragging = false;
  };

  constructor(targetEl: HTMLElement) {
    this.targetEl = targetEl;
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    window.addEventListener('blur', this.onBlurBound);
    this.targetEl.addEventListener('pointerdown', this.onPointerDownBound);
  }

  setStandingHeight(height: number): void {
    this.standingHeight = Math.max(0.8, Math.min(2.4, height));
  }

  setYaw(yaw: number): void {
    this.yaw = normalizeAngle(yaw);
    this.pitch = 0;
  }

  sample(
    dt: number,
    standingHeight: number,
    _xrFrame?: XRFrame | null,
    _rigYawOffset = 0,
  ): VrInputFrame {
    this.standingHeight = standingHeight;

    let moveForward = 0;
    let moveRight = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveForward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveForward -= 1;
    if (this.keys.has('KeyD')) moveRight += 1;
    if (this.keys.has('KeyA')) moveRight -= 1;

    // Rotation clavier de secours (utile sur pavé tactile ou sans PointerLock).
    const turnSpeed = 2.0;
    if (this.keys.has('ArrowLeft')) this.yaw = normalizeAngle(this.yaw + turnSpeed * dt);
    if (this.keys.has('ArrowRight')) this.yaw = normalizeAngle(this.yaw - turnSpeed * dt);

    const calibratePressed = this.calibrateQueued;
    this.calibrateQueued = false;
    const triggerPressed = this.triggerQueued;
    this.triggerQueued = false;
    const firePressed = this.fireQueued;
    this.fireQueued = false;
    const toggleAudioPressed = this.toggleAudioQueued;
    this.toggleAudioQueued = false;
    const comfortCyclePressed = this.comfortCycleQueued;
    this.comfortCycleQueued = false;
    const recenterPressed = this.recenterQueued;
    this.recenterQueued = false;
    const toggleHud3dPressed = this.toggleHud3dQueued;
    this.toggleHud3dQueued = false;
    const toggleSeatedPressed = this.toggleSeatedQueued;
    this.toggleSeatedQueued = false;

    const headHeight = this.crouched
      ? this.standingHeight * SIM_CROUCH_HEIGHT_RATIO
      : this.standingHeight;

    return {
      moveForward,
      moveRight,
      yaw: this.yaw,
      headLocalYaw: this.yaw,
      camLocalX: 0,
      camLocalZ: 0,
      hasValidXrPose: false,
      pitch: this.pitch,
      headHeight,
      headsetResting: false,
      triggerPressed,
      firePressed,
      useItemPressed: triggerPressed,
      useHeld: this.keys.has('KeyE'),
      aim: null,
      calibratePressed,
      toggleAudioPressed,
      comfortCyclePressed,
      recenterPressed,
      toggleHud3dPressed,
      toggleSeatedPressed,
      snapTurnDelta: 0,
      xrActive: false,
    };
  }

  pulse(): void {
    // Pas de manette en simulateur.
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.targetEl.removeEventListener('pointerdown', this.onPointerDownBound);
    if (document.pointerLockElement === this.targetEl) {
      document.exitPointerLock?.();
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'KeyC' && !e.repeat) {
      this.crouched = !this.crouched;
      return;
    }
    if (e.code === 'KeyK' && !e.repeat) {
      this.calibrateQueued = true;
      return;
    }
    if (e.code === 'KeyE' && !e.repeat) {
      this.keys.add(e.code);
      this.triggerQueued = true;
      return;
    }
    if (e.code === 'KeyF' && !e.repeat) {
      this.fireQueued = true;
      return;
    }
    if (e.code === 'KeyN' && !e.repeat) {
      this.toggleAudioQueued = true;
      return;
    }
    if (e.code === 'KeyV' && !e.repeat) {
      this.comfortCycleQueued = true;
      return;
    }
    if (e.code === 'KeyH' && !e.repeat) {
      this.toggleHud3dQueued = true;
      return;
    }
    if (e.code === 'KeyM' && !e.repeat) {
      this.toggleSeatedQueued = true;
      return;
    }
    if (e.code === 'KeyR' && !e.repeat) {
      this.recenterQueued = true;
      return;
    }
    this.keys.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    // Le premier clic capture la souris ; les suivants tirent.
    if (document.pointerLockElement === this.targetEl) {
      this.fireQueued = true;
      return;
    }
    this.dragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    try {
      const res = this.targetEl.requestPointerLock?.() as unknown as Promise<void> | undefined;
      res?.catch?.(() => {});
    } catch {
      // PointerLock refusé : le glisser-cliquer prend le relais.
    }
  }

  private handleMouseMove(e: MouseEvent): void {
    let dx: number;
    let dy: number;
    if (document.pointerLockElement === this.targetEl) {
      dx = e.movementX;
      dy = e.movementY;
    } else if (this.dragging) {
      dx = e.clientX - this.lastPointerX;
      dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    } else {
      return;
    }

    const sensitivity = 0.0028;
    this.yaw = normalizeAngle(this.yaw - dx * sensitivity);
    this.pitch = Math.max(-1.15, Math.min(1.15, this.pitch - dy * sensitivity));
  }
}

const SNAP_TURN_RAD = Math.PI / 6; // ±30°
const SNAP_TURN_ACTIVATE = 0.7;
const SNAP_TURN_RELEASE = 0.3;

/**
 * Adaptateur WebXR natif pour casque VR conforme au standard WebXR (manettes et suivi des mains).
 * Traite trois familles de `XRInputSource` sans détection de casque :
 * - manette (`source.gamepad`) : gâchette, squeeze/prise, joysticks (translation + snap-turn ±30°) ;
 * - suivi des mains (`source.hand`) : pincement avec hystérésis, prise (poing), locomotion main gauche ;
 * - source inconnue : ignorée proprement sans interrompre la boucle.
 */
export class WebXrInputAdapter implements VrInputSource {
  readonly mode = 'vr' as const;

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
  ): VrInputFrame {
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
        triggerPressed: false,
        firePressed: false,
        useItemPressed: false,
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
    let triggerPressed = false;
    let firePressed = false;
    let itemDown = false;
    let calibrateDown = false;
    let comfortDown = false;
    let recenterDown = false;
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
        triggerPressed = true;
        if (hand === this.gunHand) firePressed = true;
        else this.gunHand = hand;
      }
      this.triggerDownByHand.set(hand, triggerDown);

      const squeeze = gp.buttons[1]?.pressed ?? false;
      if (squeeze) itemDown = true;
      if (gp.buttons[4]?.pressed) comfortDown = true;
      if (gp.buttons[5]?.pressed) calibrateDown = true;
      if (gp.buttons[3]?.pressed) recenterDown = true;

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
          triggerPressed = true;
        }
      } else if (pinchRising) {
        triggerPressed = true;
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

    const useItemPressed = itemDown && !this.lastItemDown;
    this.lastItemDown = itemDown;
    const calibratePressed = calibrateDown && !this.lastCalibrateDown;
    this.lastCalibrateDown = calibrateDown;
    const comfortCyclePressed = comfortDown && !this.lastComfortDown;
    this.lastComfortDown = comfortDown;
    const recenterPressed = recenterDown && !this.lastRecenterDown;
    this.lastRecenterDown = recenterDown;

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
      triggerPressed,
      firePressed,
      useItemPressed,
      hands,
      aim,
      calibratePressed,
      comfortCyclePressed,
      recenterPressed,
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
