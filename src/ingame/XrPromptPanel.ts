import * as THREE from 'three';
import { computeFollowAlpha } from './xrHudModel.ts';
import { wrapText, type XrPrompt, type XrPromptTone } from './xrPrompt.ts';

const CANVAS_WIDTH = 1024;
const CANVAS_HEIGHT = 320;
/** Au-delà, un message passe sur plusieurs lignes plus petites. */
const LINE_CHARS = 46;
const PANEL_WIDTH_M = 1.15;
const PANEL_DISTANCE_M = 1.9;

const BORDER: Record<XrPromptTone, string> = {
  info: '#38bdf8',
  ok: '#22c55e',
  warn: '#f59e0b',
  err: '#f43f5e',
};

/** Panneau de message centré devant le regard, redessiné seulement si le texte change. */
export class XrPromptPanel {
  readonly pivot = new THREE.Group();
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly texture: THREE.CanvasTexture;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private signature = '';

  constructor(rig: THREE.Group) {
    this.canvas.width = CANVAS_WIDTH;
    this.canvas.height = CANVAS_HEIGHT;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.geometry = new THREE.PlaneGeometry(
      PANEL_WIDTH_M,
      (PANEL_WIDTH_M * CANVAS_HEIGHT) / CANVAS_WIDTH,
    );
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.position.set(0, 0.12, -PANEL_DISTANCE_M);
    mesh.renderOrder = 1001;
    mesh.frustumCulled = false;
    this.pivot.add(mesh);
    this.pivot.visible = false;
    rig.add(this.pivot);
  }

  update(prompt: XrPrompt | null, camera: THREE.Camera, dt: number): void {
    if (!prompt) {
      this.pivot.visible = false;
      return;
    }
    this.pivot.position.copy(camera.position);
    if (this.pivot.visible) {
      this.pivot.quaternion.slerp(camera.quaternion, computeFollowAlpha(dt));
    } else {
      this.pivot.quaternion.copy(camera.quaternion);
      this.pivot.visible = true;
    }
    const signature = `${prompt.tone}|${prompt.title}|${prompt.body}`;
    if (signature === this.signature) return;
    this.signature = signature;
    this.draw(prompt);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.pivot.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }

  private draw(prompt: XrPrompt): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    ctx.fillStyle = 'rgba(9, 15, 32, 0.92)';
    ctx.fillRect(6, 6, CANVAS_WIDTH - 12, CANVAS_HEIGHT - 12);
    ctx.lineWidth = 8;
    ctx.strokeStyle = BORDER[prompt.tone];
    ctx.strokeRect(6, 6, CANVAS_WIDTH - 12, CANVAS_HEIGHT - 12);

    const maxWidth = CANVAS_WIDTH - 80;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f8fafc';
    const lines = prompt.body ? wrapText(prompt.body, LINE_CHARS) : [];
    // Un message long réduit le titre pour garder un texte lisible.
    const long = lines.length > 2;
    ctx.font = `700 ${long ? 60 : 84}px system-ui, sans-serif`;
    const titleY = lines.length === 0 ? CANVAS_HEIGHT / 2 : long ? 62 : lines.length === 2 ? 90 : 110;
    ctx.fillText(prompt.title, CANVAS_WIDTH / 2, titleY, maxWidth);
    if (lines.length === 0) return;
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `500 ${long ? 42 : 46}px system-ui, sans-serif`;
    const lineHeight = long ? 54 : 56;
    const middle = long ? 200 : 218;
    lines.forEach((line, i) => {
      const y = middle + (i - (lines.length - 1) / 2) * lineHeight;
      ctx.fillText(line, CANVAS_WIDTH / 2, y, maxWidth);
    });
  }
}
