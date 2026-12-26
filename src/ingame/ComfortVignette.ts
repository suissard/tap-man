import * as THREE from 'three';
import { computeVignetteOpacity, type ComfortLevel } from './comfort.ts';

/**
 * Quad de vignettage anti-cinétose attaché directement à la caméra.
 * - Rendu noir neutre en dégradé radial (centre totalement dégagé pour préserver le HUD ±12°).
 * - Opacité pilotée exclusivement par la vitesse horizontale, la vitesse angulaire
 *   et le réglage de confort (`off` / `low` / `medium` / `high`).
 * - Totalement distinct des retours `crouching` et `damaged`.
 */
export class ComfortVignette {
  readonly mesh: THREE.Mesh;

  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly texture: THREE.CanvasTexture;
  private currentOpacity = 0;

  constructor(camera: THREE.Camera) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(128, 128, 256 * 0.26, 128, 128, 256 * 0.58);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.55)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 1)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 256, 256);
    }

    this.texture = new THREE.CanvasTexture(canvas);
    this.geometry = new THREE.PlaneGeometry(5.6, 5.6);
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      color: '#000000',
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.position.set(0, 0, -1.5);
    this.mesh.renderOrder = 900;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    camera.add(this.mesh);
  }

  /** Met à jour l'opacité du vignettage de confort et retourne la nouvelle valeur. */
  update(speed: number, angularSpeed: number, level: ComfortLevel, dt: number): number {
    this.currentOpacity = computeVignetteOpacity(speed, angularSpeed, {
      level,
      currentOpacity: this.currentOpacity,
      dt,
    });
    this.material.opacity = this.currentOpacity;
    this.mesh.visible = this.currentOpacity > 0.001;
    return this.currentOpacity;
  }

  reset(): void {
    this.currentOpacity = 0;
    this.material.opacity = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
