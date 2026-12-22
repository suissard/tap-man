import * as THREE from 'three';
import { DEFAULT_STANDING_HEIGHT, SIM_CROUCH_HEIGHT_RATIO } from '../sim/constants.ts';
import type { Vec2 } from '../sim/types.ts';
import { normalizeAngle } from '../sim/vision.ts';

export interface VrInputFrame {
  moveForward: number;
  moveRight: number;
  yaw: number;
  pitch: number;
  headHeight: number;
  /** Position physique de la tête dans la pièce (repère du rig), `null` si non suivie. */
  headLocal: Vec2 | null;
  /** Gâchette / touche E : confirme le démarrage, ou utilise l'objet tenu pendant la partie. */
  triggerPressed: boolean;
  /** Clic de joystick / touche K : recalibrage de la taille debout. */
  calibratePressed: boolean;
  /** Touche M (simulateur) : active ou coupe le son. */
  toggleAudioPressed?: boolean;
  /** Front montant du geste de changement de réglage de confort anti-cinétose. */
  comfortCyclePressed: boolean;
  /** Bascule optionnelle d'aperçu du HUD 3D en mode simulateur bureau (`KeyH`). */
  toggleHud3dPressed?: boolean;
  /** Incrément discret de rotation (snap-turn) demandé sur cette frame en radians. */
  snapTurnDelta: number;
  /** Vrai uniquement en mode WebXR (la caméra XR contrôle elle-même position et rotation locale). */
  xrActive: boolean;
}

export interface VrInputSource {
  readonly mode: 'vr' | 'sim';
  sample(dt: number, standingHeight: number): VrInputFrame;
  setStandingHeight(height: number): void;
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
 * - `K` pour recalibrer la hauteur debout, `E` pour utiliser l'objet tenu, `M` pour le son.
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
  private toggleAudioQueued = false;
  private comfortCycleQueued = false;
  private toggleHud3dQueued = false;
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

  sample(dt: number, standingHeight: number): VrInputFrame {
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
    const toggleAudioPressed = this.toggleAudioQueued;
    this.toggleAudioQueued = false;
    const comfortCyclePressed = this.comfortCycleQueued;
    this.comfortCycleQueued = false;
    const toggleHud3dPressed = this.toggleHud3dQueued;
    this.toggleHud3dQueued = false;

    const headHeight = this.crouched
      ? this.standingHeight * SIM_CROUCH_HEIGHT_RATIO
      : this.standingHeight;

    return {
      moveForward,
      moveRight,
      yaw: this.yaw,
      pitch: this.pitch,
      headHeight,
      headLocal: null,
      triggerPressed,
      calibratePressed,
      toggleAudioPressed,
      comfortCyclePressed,
      toggleHud3dPressed,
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
      this.triggerQueued = true;
      return;
    }
    if (e.code === 'KeyM' && !e.repeat) {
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
    this.keys.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    if (document.pointerLockElement !== this.targetEl) {
      try {
        const res = this.targetEl.requestPointerLock?.() as unknown as Promise<void> | undefined;
        res?.catch?.(() => {});
      } catch {
        // PointerLock refusé : le glisser-cliquer prend le relais.
      }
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

/** Sous cette hauteur, le casque n'est pas encore suivi (ou est posé au sol). */
const MIN_TRACKED_HEAD_HEIGHT = 0.25;

/**
 * Adaptateur WebXR natif pour casque VR (Meta Quest Browser, etc.).
 * Lit la pose physique du casque dans le repère du rig : hauteur, position et yaw. La
 * rotation par paliers n'y est PAS incluse ; `VrApp` l'ajoute pour obtenir le yaw monde.
 */
export class WebXrInputAdapter implements VrInputSource {
  readonly mode = 'vr' as const;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.Camera;
  private readonly dirScratch = new THREE.Vector3();
  private lastTriggerDown = false;
  private lastCalibrateDown = false;
  private lastComfortDown = false;
  private snapTurnArmed = true;
  private lastYaw = 0;

  constructor(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    this.renderer = renderer;
    this.camera = camera;
  }

  setStandingHeight(): void {
    // La hauteur vient toujours du casque.
  }

  sample(_dt: number, standingHeight: number): VrInputFrame {
    const session = this.renderer.xr.getSession();
    if (!session) {
      return {
        moveForward: 0,
        moveRight: 0,
        yaw: this.lastYaw,
        pitch: 0,
        headHeight: standingHeight,
        headLocal: null,
        triggerPressed: false,
        calibratePressed: false,
        comfortCyclePressed: false,
        snapTurnDelta: 0,
        xrActive: false,
      };
    }

    // La caméra est enfant du rig : sa pose locale est la pose physique dans la pièce.
    const head = this.camera.position;
    const tracked = head.y > MIN_TRACKED_HEAD_HEIGHT;
    this.dirScratch.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    if (Math.hypot(this.dirScratch.x, this.dirScratch.z) > 0.05) {
      this.lastYaw = normalizeAngle(Math.atan2(-this.dirScratch.x, -this.dirScratch.z));
    }

    let moveRight = 0;
    let moveForward = 0;
    let snapTurnDelta = 0;
    let rightStickX = 0;
    let hasLeftGamepad = false;
    let triggerDown = false;
    let calibrateDown = false;
    let comfortDown = false;
    const deadzone = 0.15;

    for (const source of session.inputSources) {
      if (source.handedness === 'left' && source.gamepad) {
        hasLeftGamepad = true;
        break;
      }
    }

    for (const source of session.inputSources) {
      const gp = source.gamepad;
      if (!gp) continue;
      if (gp.buttons[0]?.pressed) triggerDown = true;
      if (gp.buttons[3]?.pressed) calibrateDown = true;
      if (gp.buttons[1]?.pressed || gp.buttons[4]?.pressed || gp.buttons[5]?.pressed) {
        comfortDown = true;
      }

      // Convention WebXR standard : axes[2] (X) et axes[3] (Y) = thumbstick principal.
      const axX = gp.axes.length >= 4 ? (gp.axes[2] ?? 0) : (gp.axes[0] ?? 0);
      const axY = gp.axes.length >= 4 ? (gp.axes[3] ?? 0) : (gp.axes[1] ?? 0);

      if (hasLeftGamepad && source.handedness === 'right') {
        rightStickX = axX;
        continue;
      }

      if (Math.abs(axX) > deadzone && Math.abs(axX) >= Math.abs(moveRight)) {
        moveRight = axX;
      }
      if (Math.abs(axY) > deadzone && Math.abs(axY) >= Math.abs(moveForward)) {
        moveForward = -axY;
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

    const triggerPressed = triggerDown && !this.lastTriggerDown;
    this.lastTriggerDown = triggerDown;
    const calibratePressed = calibrateDown && !this.lastCalibrateDown;
    this.lastCalibrateDown = calibrateDown;
    const comfortCyclePressed = comfortDown && !this.lastComfortDown;
    this.lastComfortDown = comfortDown;

    return {
      moveForward,
      moveRight,
      yaw: this.lastYaw,
      pitch: 0,
      headHeight: tracked ? head.y : standingHeight,
      headLocal: tracked ? { x: head.x, z: head.z } : null,
      triggerPressed,
      calibratePressed,
      comfortCyclePressed,
      snapTurnDelta,
      xrActive: true,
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
