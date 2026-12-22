import * as THREE from 'three';
import type { Vec2 } from '../sim/types.ts';
import type { ControllerAim } from './aim.ts';

export interface LaserView {
  /** Manette qui tient le fusil ; `null` sur ordinateur (viseur au centre de l'écran). */
  aim: ControllerAim | null;
  /** Point visé en repère monde, ou `null` hors partie. */
  target: (Vec2 & { y: number }) | null;
  onGhost: boolean;
  ammo: number;
}

const BEAM_SECONDS = 0.18;
/** Bouche du canon, sous la ligne de visée (repère du fusil). */
const MUZZLE = new THREE.Vector3(0, -0.06, -0.46);
/** Départ du faisceau sur ordinateur : bas droite de l'écran, comme une arme hors champ. */
const DESKTOP_MUZZLE = new THREE.Vector3(0.16, -0.16, -0.4);
/** Taille apparente constante de la mire, quelle que soit la distance. */
const RETICLE_SCALE_PER_METER = 0.045;

function makeCanvas(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Impossible de créer le contexte 2D du fusil laser.');
  return ctx;
}

function drawReticle(ctx: CanvasRenderingContext2D): void {
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(64, 64, 40, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(64, 64, 7, 0, Math.PI * 2);
  ctx.fill();
  for (const [x, y, w, h] of [[60, 4, 8, 22], [60, 102, 8, 22], [4, 60, 22, 8], [102, 60, 22, 8]] as const) {
    ctx.fillRect(x, y, w, h);
  }
}

/**
 * Fusil laser : modèle tenu par la manette (organes de visée alignés sur le rayon de tir),
 * compteur de munitions sur la culasse, mire au point d'impact et faisceau.
 */
export class LaserGun {
  private readonly gun = new THREE.Group();
  private readonly reticle: THREE.Sprite;
  private readonly beam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly ammoCtx = makeCanvas(128, 96);
  private readonly ammoTexture: THREE.CanvasTexture;
  private readonly reticleTexture: THREE.CanvasTexture;
  private readonly camera: THREE.Camera;
  private readonly fromScratch = new THREE.Vector3();
  private readonly toScratch = new THREE.Vector3();
  private lastAmmo = -1;
  private beamRemaining = 0;

  constructor(scene: THREE.Scene, rig: THREE.Group, camera: THREE.Camera) {
    this.camera = camera;
    this.ammoTexture = new THREE.CanvasTexture(this.ammoCtx.canvas);
    this.ammoTexture.colorSpace = THREE.SRGBColorSpace;

    const metal = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.4, metalness: 0.6 });
    const glow = new THREE.MeshBasicMaterial({ color: '#22d3ee', fog: false });
    const add = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      x: number,
      y: number,
      z: number,
      rotationX = 0,
    ): void => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.rotation.x = rotationX;
      this.gun.add(mesh);
    };
    add(new THREE.BoxGeometry(0.055, 0.07, 0.3), metal, 0, -0.075, 0);
    add(new THREE.CylinderGeometry(0.014, 0.018, 0.31, 12), metal, 0, -0.06, -0.305, -Math.PI / 2);
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.02, 12), glow, 0, -0.06, -0.45, -Math.PI / 2);
    add(new THREE.BoxGeometry(0.036, 0.12, 0.05), metal, 0, -0.16, 0.09, 0.3);
    // Œilleton arrière et guidon avant, centrés sur la ligne de visée (y = 0).
    add(new THREE.TorusGeometry(0.022, 0.003, 8, 24), metal, 0, 0, 0.1);
    add(new THREE.BoxGeometry(0.006, 0.02, 0.006), metal, 0, -0.032, 0.1);
    add(new THREE.TorusGeometry(0.015, 0.0025, 8, 24), glow, 0, 0, -0.4);
    add(new THREE.BoxGeometry(0.005, 0.032, 0.005), metal, 0, -0.031, -0.4);
    add(
      new THREE.PlaneGeometry(0.052, 0.039),
      new THREE.MeshBasicMaterial({ map: this.ammoTexture, toneMapped: false, fog: false }),
      0,
      -0.075,
      0.152,
    );
    this.gun.visible = false;
    rig.add(this.gun);

    const reticleCtx = makeCanvas(128, 128);
    drawReticle(reticleCtx);
    this.reticleTexture = new THREE.CanvasTexture(reticleCtx.canvas);
    this.reticle = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.reticleTexture,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        fog: false,
      }),
    );
    this.reticle.renderOrder = 900;
    this.reticle.visible = false;

    const beamGeometry = new THREE.CylinderGeometry(0.018, 0.018, 1, 8, 1, true);
    beamGeometry.rotateX(Math.PI / 2);
    this.beam = new THREE.Mesh(
      beamGeometry,
      new THREE.MeshBasicMaterial({
        color: '#22d3ee',
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        fog: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.beam.visible = false;
    scene.add(this.reticle, this.beam);
  }

  update(view: LaserView, dt: number): void {
    this.beamRemaining = Math.max(0, this.beamRemaining - dt);
    this.beam.visible = this.beamRemaining > 0;
    this.beam.material.opacity = this.beamRemaining / BEAM_SECONDS;

    const { aim, target } = view;
    this.gun.visible = aim !== null;
    this.reticle.visible = aim !== null && target !== null;
    if (!aim) return;
    this.gun.position.set(aim.x, aim.y, aim.z);
    this.gun.quaternion.set(aim.qx, aim.qy, aim.qz, aim.qw);
    this.drawAmmo(view.ammo);
    if (target) {
      this.reticle.position.set(target.x, target.y, target.z);
      const distance = this.camera.getWorldPosition(this.fromScratch).distanceTo(this.reticle.position);
      this.reticle.scale.setScalar(Math.max(0.02, distance * RETICLE_SCALE_PER_METER));
      this.reticle.material.color.set(
        view.ammo <= 0 ? '#94a3b8' : view.onGhost ? '#f43f5e' : '#67e8f9',
      );
    }
  }

  /** Affiche le faisceau, de la bouche du canon au point d'impact. */
  showBeam(to: Vec2 & { y: number }, onGhost: boolean): void {
    const from = this.gun.visible
      ? this.gun.localToWorld(this.fromScratch.copy(MUZZLE))
      : this.camera.localToWorld(this.fromScratch.copy(DESKTOP_MUZZLE));
    this.toScratch.set(to.x, to.y, to.z);
    this.beam.position.copy(from).lerp(this.toScratch, 0.5);
    this.beam.lookAt(this.toScratch);
    this.beam.scale.set(1, 1, Math.max(0.01, from.distanceTo(this.toScratch)));
    this.beam.material.color.set(onGhost ? '#f43f5e' : '#22d3ee');
    this.beam.material.opacity = 1;
    this.beam.visible = true;
    this.beamRemaining = BEAM_SECONDS;
  }

  /** Objets à libérer avec la scène. */
  dispose(disposeTree: (root: THREE.Object3D) => void): void {
    for (const object of [this.gun, this.reticle, this.beam]) {
      object.removeFromParent();
      disposeTree(object);
    }
    this.ammoTexture.dispose();
    this.reticleTexture.dispose();
  }

  private drawAmmo(ammo: number): void {
    if (ammo === this.lastAmmo) return;
    this.lastAmmo = ammo;
    const ctx = this.ammoCtx;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, 128, 96);
    ctx.fillStyle = ammo > 0 ? '#67e8f9' : '#f43f5e';
    ctx.font = '800 80px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(ammo), 64, 52, 120);
    this.ammoTexture.needsUpdate = true;
  }
}
