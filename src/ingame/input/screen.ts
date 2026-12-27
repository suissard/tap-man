import { DEFAULT_STANDING_HEIGHT, SIM_CROUCH_HEIGHT_RATIO } from '../../sim/constants.ts';
import { normalizeAngle } from '../../sim/vision.ts';
import type { ControlScheme, PlayerInputFrame, PlayerInputSource } from './types.ts';

const MAX_PITCH = 1.15;

/** Ce qu'un appareil d'écran (clavier-souris, tactile) demande pour une frame. */
export interface ScreenControls {
  moveForward: number;
  moveRight: number;
  yawDelta: number;
  pitchDelta: number;
  firePressed: boolean;
  actionPressed: boolean;
  actionHeld: boolean;
  toggleCrouch: boolean;
  calibratePressed: boolean;
  toggleAudioPressed: boolean;
  comfortCyclePressed: boolean;
  recenterPressed: boolean;
  toggleHud3dPressed: boolean;
  toggleSeatedPressed: boolean;
  talkHeld: boolean;
  voiceMenuPressed: boolean;
}

export interface ScreenDevice {
  /** Lit les commandes accumulées depuis l'appel précédent, puis les remet à zéro. */
  poll(dt: number): ScreenControls;
  /** Relâche tout (perte de focus, changement de moyen de contrôle). */
  release(): void;
  dispose(): void;
}

export function neutralControls(): ScreenControls {
  return {
    moveForward: 0,
    moveRight: 0,
    yawDelta: 0,
    pitchDelta: 0,
    firePressed: false,
    actionPressed: false,
    actionHeld: false,
    toggleCrouch: false,
    calibratePressed: false,
    toggleAudioPressed: false,
    comfortCyclePressed: false,
    recenterPressed: false,
    toggleHud3dPressed: false,
    toggleSeatedPressed: false,
    talkHeld: false,
    voiceMenuPressed: false,
  };
}

/**
 * Jeu à l'écran : cumule les commandes de tous les appareils branchés (un PC à écran tactile
 * a les deux) et tient l'orientation et la posture, que le casque mesure en VR.
 */
export class ScreenInput implements PlayerInputSource {
  scheme: Exclude<ControlScheme, 'xr'> = 'keyboard';

  private readonly devices: readonly ScreenDevice[];
  private yaw = 0;
  private pitch = 0;
  private crouched = false;
  private standingHeight = DEFAULT_STANDING_HEIGHT;

  constructor(devices: readonly ScreenDevice[]) {
    this.devices = devices;
  }

  setStandingHeight(height: number): void {
    this.standingHeight = Math.max(0.8, Math.min(2.4, height));
  }

  setYaw(yaw: number): void {
    this.yaw = normalizeAngle(yaw);
    this.pitch = 0;
  }

  release(): void {
    for (const device of this.devices) device.release();
  }

  sample(dt: number, standingHeight: number): PlayerInputFrame {
    this.standingHeight = standingHeight;
    const all = this.devices.map((device) => device.poll(dt));
    const sum = (key: 'moveForward' | 'moveRight' | 'yawDelta' | 'pitchDelta'): number =>
      all.reduce((total, controls) => total + controls[key], 0);
    const any = (key: Exclude<keyof ScreenControls, Parameters<typeof sum>[0]>): boolean =>
      all.some((controls) => controls[key]);
    const axis = (value: number): number => Math.max(-1, Math.min(1, value));

    this.yaw = normalizeAngle(this.yaw + sum('yawDelta'));
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch + sum('pitchDelta')));
    if (any('toggleCrouch')) this.crouched = !this.crouched;
    const actionPressed = any('actionPressed');

    return {
      moveForward: axis(sum('moveForward')),
      moveRight: axis(sum('moveRight')),
      yaw: this.yaw,
      headLocalYaw: this.yaw,
      camLocalX: 0,
      camLocalZ: 0,
      hasValidXrPose: false,
      pitch: this.pitch,
      headHeight: this.standingHeight * (this.crouched ? SIM_CROUCH_HEIGHT_RATIO : 1),
      headsetResting: false,
      confirmPressed: actionPressed,
      firePressed: any('firePressed'),
      actionPressed,
      actionHeld: any('actionHeld'),
      aim: null,
      calibratePressed: any('calibratePressed'),
      toggleAudioPressed: any('toggleAudioPressed'),
      comfortCyclePressed: any('comfortCyclePressed'),
      recenterPressed: any('recenterPressed'),
      toggleHud3dPressed: any('toggleHud3dPressed'),
      toggleSeatedPressed: any('toggleSeatedPressed'),
      talkHeld: any('talkHeld'),
      voiceMenuPressed: any('voiceMenuPressed'),
      snapTurnDelta: 0,
      xrActive: false,
    };
  }

  /** Vibre au tactile ; sans effet au clavier. */
  pulse(_intensity: number, durationMs: number): void {
    if (this.scheme === 'touch') navigator.vibrate?.(durationMs);
  }

  dispose(): void {
    for (const device of this.devices) device.dispose();
  }
}
