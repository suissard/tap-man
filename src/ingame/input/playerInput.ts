import type * as THREE from 'three';
import { KeyboardMouseDevice } from './keyboardMouse.ts';
import { ScreenInput } from './screen.ts';
import { TouchDevice, type TouchElements } from './touch.ts';
import type { ControlScheme, PlayerInputFrame, PlayerInputSource } from './types.ts';
import { WebXrInputAdapter } from './webxr.ts';

/**
 * Point d'entrée unique des commandes : le casque pendant une session immersive, l'écran
 * (clavier-souris et tactile) le reste du temps. On peut passer de l'un à l'autre en jeu.
 */
export class PlayerInput implements PlayerInputSource {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly xr: WebXrInputAdapter;
  private readonly keyboard: KeyboardMouseDevice;
  private readonly screen: ScreenInput;
  private wasImmersive = false;
  private lastXrYaw = 0;

  constructor(renderer: THREE.WebGLRenderer, touch: TouchElements) {
    this.renderer = renderer;
    this.xr = new WebXrInputAdapter(renderer);
    this.keyboard = new KeyboardMouseDevice(renderer.domElement);
    this.screen = new ScreenInput([this.keyboard, new TouchDevice(touch)]);
  }

  get scheme(): ControlScheme {
    return this.wasImmersive ? 'xr' : this.screen.scheme;
  }

  /** Dernier appareil d'écran touché par le joueur ; retourne vrai si cela change. */
  useScreenScheme(scheme: ScreenInput['scheme']): boolean {
    if (this.screen.scheme === scheme) return false;
    this.screen.scheme = scheme;
    this.screen.release();
    return true;
  }

  sample(
    dt: number,
    standingHeight: number,
    xrFrame?: XRFrame | null,
    rigYawOffset = 0,
  ): PlayerInputFrame {
    const immersive = this.renderer.xr.getSession() !== null;
    if (immersive !== this.wasImmersive) {
      this.wasImmersive = immersive;
      this.screen.release();
      // En quittant le casque, l'écran reprend dans la direction du regard.
      if (!immersive) this.screen.setYaw(this.lastXrYaw);
    }
    if (!immersive) return this.screen.sample(dt, standingHeight);
    const frame = this.xr.sample(dt, standingHeight, xrFrame, rigYawOffset);
    this.lastXrYaw = frame.yaw;
    return frame;
  }

  setStandingHeight(height: number): void {
    this.xr.setStandingHeight(height);
    this.screen.setStandingHeight(height);
  }

  setYaw(yaw: number): void {
    this.screen.setYaw(yaw);
  }

  setHandLocomotionEnabled(enabled: boolean): void {
    this.xr.setHandLocomotionEnabled(enabled);
  }

  pulse(intensity: number, durationMs: number): void {
    if (this.wasImmersive) this.xr.pulse(intensity, durationMs);
    else this.screen.pulse(intensity, durationMs);
  }

  capturePointer(): void {
    if (this.scheme === 'keyboard') this.keyboard.capturePointer();
  }

  dispose(): void {
    this.xr.dispose();
    this.screen.dispose();
  }
}
