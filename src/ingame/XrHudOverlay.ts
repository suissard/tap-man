import * as THREE from 'three';
import {
  HUD_DEFAULT_DISTANCE_M,
  computeFollowAlpha,
  computeHudPanelMetrics,
  computeXrHudSignature,
  drawXrHudCanvas,
  type HudPanelMetrics,
  type XrHudRenderData,
} from './xrHudModel.ts';

/**
 * Panneau HUD 3D ancré au `rig` (même parent que la caméra, jamais dans le repère monde).
 * - Utilise une `CanvasTexture` redessinée uniquement lorsque la signature des données change.
 * - Suit l'orientation de la tête avec un lissage exponentiel pour éviter l'effet « collé à la figure ».
 * - Rendu après la scène (`depthTest: false`, `depthWrite: false`, `toneMapped: false`).
 */
export class XrHudOverlay {
  readonly pivot: THREE.Group;
  readonly mesh: THREE.Mesh;
  readonly metrics: HudPanelMetrics;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private lastSignature = '';
  private initialized = false;

  constructor(rig: THREE.Group, distanceMeters = HUD_DEFAULT_DISTANCE_M) {
    this.metrics = computeHudPanelMetrics(distanceMeters);

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.metrics.canvasWidth;
    this.canvas.height = this.metrics.canvasHeight;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Impossible de créer le contexte 2D pour XrHudOverlay.');
    }
    this.ctx = ctx;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;

    this.geometry = new THREE.PlaneGeometry(this.metrics.widthMeters, this.metrics.heightMeters);
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.position.set(0, this.metrics.offsetY, this.metrics.offsetZ);
    this.mesh.rotation.x = this.metrics.tiltXRad;
    this.mesh.renderOrder = 1000;
    this.mesh.frustumCulled = false;

    this.pivot = new THREE.Group();
    this.pivot.visible = false;
    this.pivot.add(this.mesh);
    rig.add(this.pivot);
  }

  /**
   * Met à jour le contenu du panneau uniquement si la signature change.
   * Retourne `true` si un redessin du canvas a eu lieu.
   */
  update(data: XrHudRenderData): boolean {
    const signature = computeXrHudSignature(data);
    if (signature === this.lastSignature) {
      return false;
    }
    this.lastSignature = signature;
    drawXrHudCanvas(this.ctx, data);
    this.texture.needsUpdate = true;
    return true;
  }

  /** Suit la tête dans le repère local du rig avec un lissage borné. */
  updatePose(camera: THREE.Camera, dt: number): void {
    this.pivot.position.copy(camera.position);
    if (!this.initialized) {
      this.pivot.quaternion.copy(camera.quaternion);
      this.initialized = true;
      return;
    }
    const alpha = computeFollowAlpha(dt);
    if (alpha > 0) {
      this.pivot.quaternion.slerp(camera.quaternion, alpha);
    }
  }

  setVisible(visible: boolean): void {
    if (visible && !this.pivot.visible) {
      this.initialized = false;
    }
    this.pivot.visible = visible;
  }

  isVisible(): boolean {
    return this.pivot.visible;
  }

  resetFollow(): void {
    this.initialized = false;
  }

  dispose(): void {
    this.pivot.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
