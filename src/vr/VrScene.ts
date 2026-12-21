import * as THREE from 'three';
import {
  FINGER_CLEARANCE_Y,
  FINGER_RADIUS,
  FINGER_TELEGRAPH_SECONDS,
  GHOST_RADIUS,
  WALL_HEIGHT,
} from '../sim/constants.ts';
import { gridToWorld, isWallAtCell } from '../sim/maze.ts';
import type { MazeData } from '../sim/types.ts';
import { ComfortVignette } from './ComfortVignette.ts';
import type { ComfortLevel } from './comfort.ts';
import { XrHudOverlay } from './XrHudOverlay.ts';
import type { XrHudRenderData } from './xrHudModel.ts';
import type { ClientSyncedState } from '../net/protocol.ts';

interface GhostVisual {
  group: THREE.Group;
  body: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  targetX: number;
  targetZ: number;
}

/**
 * Scène Three.js low-poly optimisée pour WebXR (72–90 FPS) et le simulateur bureau.
 * - Murs regroupés en un seul `InstancedMesh`.
 * - Ombre projective circulaire au sol pour le préavis du doigt géant (0,4 s).
 * - Doigt géant s'arrêtant à `FINGER_CLEARANCE_Y` pour laisser passer le joueur accroupi.
 */
export class VrScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly rig: THREE.Group;

  private mazeGroup: THREE.Group | null = null;
  private pelletMeshes: THREE.Mesh[] = [];
  private exitRingMesh: THREE.Mesh | null = null;
  private exitMat: THREE.MeshStandardMaterial | null = null;
  private readonly ghostVisuals = new Map<string, GhostVisual>();

  private readonly fingerGroup: THREE.Group;
  private readonly fingerShadowMesh: THREE.Mesh;
  private readonly fingerShadowMat: THREE.MeshBasicMaterial;
  private readonly fingerMeshGroup: THREE.Group;
  private readonly xrHud: XrHudOverlay;
  private readonly comfortVignette: ComfortVignette;
  private readonly statusTintMesh: THREE.Mesh;
  private readonly statusTintGeo: THREE.PlaneGeometry;
  private readonly statusTintMat: THREE.MeshBasicMaterial;
  private readonly statusTintTexture: THREE.CanvasTexture;
  private fingerY = 8.0;

  private readonly onResizeBound = () => this.handleResize();

  constructor(hostEl: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(hostEl.clientWidth || window.innerWidth, hostEl.clientHeight || window.innerHeight);
    this.renderer.xr.enabled = true;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    hostEl.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#090f20');
    this.scene.fog = new THREE.Fog('#090f20', 6, 22);

    this.camera = new THREE.PerspectiveCamera(
      75,
      (hostEl.clientWidth || window.innerWidth) / Math.max(1, hostEl.clientHeight || window.innerHeight),
      0.08,
      60,
    );
    this.camera.rotation.order = 'YXZ';

    this.rig = new THREE.Group();
    this.rig.add(this.camera);
    this.scene.add(this.rig);

    this.xrHud = new XrHudOverlay(this.rig);
    this.comfortVignette = new ComfortVignette(this.camera);

    // Quad de retour d'état (accroupissement / dégâts) attaché à la caméra,
    // strictement séparé du vignettage anti-cinétose de confort.
    const tintCanvas = document.createElement('canvas');
    tintCanvas.width = 256;
    tintCanvas.height = 256;
    const tintCtx = tintCanvas.getContext('2d');
    if (tintCtx) {
      const grad = tintCtx.createRadialGradient(128, 128, 56, 128, 128, 128);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      grad.addColorStop(0.65, 'rgba(255, 255, 255, 0.25)');
      grad.addColorStop(1, 'rgba(255, 255, 255, 1)');
      tintCtx.fillStyle = grad;
      tintCtx.fillRect(0, 0, 256, 256);
    }
    this.statusTintTexture = new THREE.CanvasTexture(tintCanvas);
    this.statusTintGeo = new THREE.PlaneGeometry(5.6, 5.6);
    this.statusTintMat = new THREE.MeshBasicMaterial({
      map: this.statusTintTexture,
      color: '#38bdf8',
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.statusTintMesh = new THREE.Mesh(this.statusTintGeo, this.statusTintMat);
    this.statusTintMesh.position.set(0, 0, -1.4);
    this.statusTintMesh.renderOrder = 950;
    this.statusTintMesh.frustumCulled = false;
    this.statusTintMesh.visible = false;
    this.camera.add(this.statusTintMesh);

    // Éclairage léger compatible WebXR mobile.
    const hemi = new THREE.HemisphereLight('#c7d2fe', '#1e293b', 0.9);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight('#fef9c3', 1.1);
    dir.position.set(12, 24, 10);
    this.scene.add(dir);

    // Doigt géant + ombre circulaire de préavis (0,4 s).
    this.fingerGroup = new THREE.Group();
    this.fingerGroup.visible = false;

    const shadowGeo = new THREE.CircleGeometry(FINGER_RADIUS, 32);
    shadowGeo.rotateX(-Math.PI / 2);
    this.fingerShadowMat = new THREE.MeshBasicMaterial({
      color: '#020617',
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.fingerShadowMesh = new THREE.Mesh(shadowGeo, this.fingerShadowMat);
    this.fingerShadowMesh.position.y = 0.025;
    this.fingerGroup.add(this.fingerShadowMesh);

    this.fingerMeshGroup = new THREE.Group();
    const skinMat = new THREE.MeshStandardMaterial({
      color: '#f2b89a',
      roughness: 0.65,
      metalness: 0.05,
    });
    const shaftHeight = 7.5;
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(FINGER_RADIUS * 0.92, FINGER_RADIUS * 0.95, shaftHeight, 20),
      skinMat,
    );
    shaft.position.y = FINGER_RADIUS * 0.8 + shaftHeight * 0.5;
    this.fingerMeshGroup.add(shaft);

    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(FINGER_RADIUS * 0.95, 20, 14),
      skinMat,
    );
    tip.scale.set(1, 0.85, 1);
    tip.position.y = FINGER_RADIUS * 0.8;
    this.fingerMeshGroup.add(tip);

    const nail = new THREE.Mesh(
      new THREE.BoxGeometry(FINGER_RADIUS * 0.95, FINGER_RADIUS * 0.72, 0.12),
      new THREE.MeshStandardMaterial({ color: '#fde6dc', roughness: 0.28, metalness: 0.1 }),
    );
    nail.position.set(0, FINGER_RADIUS * 1.15, FINGER_RADIUS * 0.88);
    this.fingerMeshGroup.add(nail);

    this.fingerMeshGroup.position.y = this.fingerY;
    this.fingerGroup.add(this.fingerMeshGroup);
    this.scene.add(this.fingerGroup);

    window.addEventListener('resize', this.onResizeBound);
  }

  buildMaze(maze: MazeData): void {
    if (this.mazeGroup) {
      this.scene.remove(this.mazeGroup);
    }
    this.pelletMeshes = [];
    this.ghostVisuals.clear();

    const group = new THREE.Group();
    const cs = maze.cellSize;
    const worldW = maze.cols * cs;
    const worldH = maze.rows * cs;

    // Sol.
    const floorGeo = new THREE.PlaneGeometry(worldW, worldH);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#131d36',
      roughness: 0.92,
      metalness: 0.05,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.set(worldW * 0.5, 0, worldH * 0.5);
    group.add(floor);

    const grid = new THREE.GridHelper(Math.max(worldW, worldH), Math.max(maze.cols, maze.rows), '#1e3a8a', '#1e293b');
    grid.position.set(worldW * 0.5, 0.006, worldH * 0.5);
    group.add(grid);

    // Murs hauts via un seul InstancedMesh.
    const wallCoords: Array<{ c: number; r: number }> = [];
    for (let r = 0; r < maze.rows; r += 1) {
      for (let c = 0; c < maze.cols; c += 1) {
        if (isWallAtCell(maze, c, r)) wallCoords.push({ c, r });
      }
    }

    const wallGeo = new THREE.BoxGeometry(cs, WALL_HEIGHT, cs);
    const wallMat = new THREE.MeshStandardMaterial({
      color: '#223564',
      roughness: 0.72,
      metalness: 0.12,
    });
    const walls = new THREE.InstancedMesh(wallGeo, wallMat, wallCoords.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < wallCoords.length; i += 1) {
      const cell = wallCoords[i] as { c: number; r: number };
      const pos = gridToWorld(cell.c, cell.r, cs);
      dummy.position.set(pos.x, WALL_HEIGHT * 0.5, pos.z);
      dummy.updateMatrix();
      walls.setMatrixAt(i, dummy.matrix);
    }
    walls.instanceMatrix.needsUpdate = true;
    group.add(walls);

    // Pastilles.
    const pelletGeo = new THREE.SphereGeometry(0.18, 12, 10);
    const pelletMat = new THREE.MeshStandardMaterial({
      color: '#facc15',
      emissive: '#ca8a04',
      emissiveIntensity: 0.75,
      roughness: 0.3,
    });
    for (const cell of maze.pelletCells) {
      const pos = gridToWorld(cell.col, cell.row, cs);
      const mesh = new THREE.Mesh(pelletGeo, pelletMat);
      mesh.position.set(pos.x, 0.85, pos.z);
      group.add(mesh);
      this.pelletMeshes.push(mesh);
    }

    // Portail de sortie.
    const exitWorld = gridToWorld(maze.exitCell.col, maze.exitCell.row, cs);
    this.exitMat = new THREE.MeshStandardMaterial({
      color: '#64748b',
      emissive: '#334155',
      emissiveIntensity: 0.5,
      transparent: true,
      opacity: 0.82,
    });
    const torus = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.11, 10, 24), this.exitMat);
    torus.position.set(exitWorld.x, 1.35, exitWorld.z);
    group.add(torus);
    this.exitRingMesh = torus;

    // Fantômes (Traqueur rouge, Timide blanc/glacé).
    const stalkerPos = gridToWorld(maze.ghostSpawns.stalker.col, maze.ghostSpawns.stalker.row, cs);
    const shyPos = gridToWorld(maze.ghostSpawns.shy.col, maze.ghostSpawns.shy.row, cs);
    this.createGhostVisual(group, 'stalker', '#ef4444', stalkerPos.x, stalkerPos.z);
    this.createGhostVisual(group, 'shy', '#f8fafc', shyPos.x, shyPos.z);

    this.mazeGroup = group;
    this.scene.add(group);
  }

  private createGhostVisual(
    parent: THREE.Group,
    id: string,
    colorHex: string,
    x: number,
    z: number,
  ): void {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      emissive: colorHex,
      emissiveIntensity: 0.25,
      roughness: 0.4,
    });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(GHOST_RADIUS * 0.9, 0.65, 8, 16), mat);
    body.position.y = 0.95;
    group.add(body);

    const eyeGeo = new THREE.SphereGeometry(0.08, 8, 8);
    const eyeMat = new THREE.MeshBasicMaterial({ color: '#0f172a' });
    const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    leftEye.position.set(-0.14, 1.22, -GHOST_RADIUS * 0.8);
    const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
    rightEye.position.set(0.14, 1.22, -GHOST_RADIUS * 0.8);
    group.add(leftEye, rightEye);

    group.position.set(x, 0, z);
    parent.add(group);
    this.ghostVisuals.set(id, { group, body, material: mat, targetX: x, targetZ: z });
  }

  applySyncedState(synced: ClientSyncedState, dt: number, nowMs: number): void {
    // Pastilles.
    for (let i = 0; i < this.pelletMeshes.length; i += 1) {
      const mesh = this.pelletMeshes[i];
      if (!mesh) continue;
      mesh.visible = !synced.pelletsCollected[i];
      if (mesh.visible) {
        mesh.position.y = 0.82 + Math.sin(nowMs * 0.004 + i) * 0.09;
      }
    }

    // Sortie.
    if (this.exitMat && this.exitRingMesh) {
      if (synced.exitUnlocked) {
        this.exitMat.color.set('#22c55e');
        this.exitMat.emissive.set('#16a34a');
        this.exitMat.emissiveIntensity = 1.2 + Math.sin(nowMs * 0.008) * 0.4;
      } else {
        this.exitMat.color.set('#64748b');
        this.exitMat.emissive.set('#334155');
        this.exitMat.emissiveIntensity = 0.35;
      }
      this.exitRingMesh.rotation.y += dt * (synced.exitUnlocked ? 1.8 : 0.4);
    }

    // Fantômes (interpolation douce).
    const lerpAlpha = Math.min(1, dt * 14);
    for (const g of synced.ghosts) {
      const vis = this.ghostVisuals.get(g.id);
      if (!vis) continue;
      vis.targetX = g.x;
      vis.targetZ = g.z;
      vis.group.position.x += (vis.targetX - vis.group.position.x) * lerpAlpha;
      vis.group.position.z += (vis.targetZ - vis.group.position.z) * lerpAlpha;

      if (g.kind === 'stalker') {
        vis.body.scale.y = g.pinned ? 0.48 : 1.0;
        vis.material.color.set(g.pinned ? '#991b1b' : '#ef4444');
      } else {
        vis.body.scale.y = 1.0;
        vis.material.color.set(g.frozen ? '#93c5fd' : '#f8fafc');
        vis.material.emissive.set(g.frozen ? '#38bdf8' : '#cbd5e1');
        vis.material.emissiveIntensity = g.frozen ? 0.65 : 0.25;
      }
    }

    // Doigt géant.
    const f = synced.finger;
    if (f.phase === 'telegraph' || f.phase === 'active') {
      this.fingerGroup.visible = true;
      this.fingerGroup.position.set(f.x, 0, f.z);
      if (f.phase === 'telegraph') {
        const progress = Math.min(1, f.telegraphElapsed / FINGER_TELEGRAPH_SECONDS);
        const s = Math.max(0.15, progress);
        this.fingerShadowMesh.scale.set(s, s, s);
        this.fingerShadowMat.opacity = 0.25 + progress * 0.5;
        const targetY = 7.5 - progress * (7.5 - FINGER_CLEARANCE_Y - 1.5);
        this.fingerY += (targetY - this.fingerY) * Math.min(1, dt * 18);
      } else {
        this.fingerShadowMesh.scale.set(1, 1, 1);
        this.fingerShadowMat.opacity = 0.72;
        this.fingerY += (FINGER_CLEARANCE_Y - this.fingerY) * Math.min(1, dt * 20);
      }
      this.fingerMeshGroup.position.y = this.fingerY;
    } else {
      this.fingerGroup.visible = false;
      this.fingerY = 8.0;
    }
  }

  updateCameraPose(
    x: number,
    z: number,
    y: number,
    yaw: number,
    pitch: number,
    xrActive: boolean,
    snapYawOffset = 0,
  ): void {
    if (xrActive) {
      // En WebXR, la caméra porte le tracking physique local : on pivote et décale le rig.
      this.rig.rotation.y = snapYawOffset;
      const camPos = this.camera.position;
      const cos = Math.cos(snapYawOffset);
      const sin = Math.sin(snapYawOffset);
      const rotatedX = camPos.x * cos + camPos.z * sin;
      const rotatedZ = -camPos.x * sin + camPos.z * cos;
      this.rig.position.set(x - rotatedX, 0, z - rotatedZ);
      return;
    }
    this.rig.rotation.y = 0;
    this.rig.position.set(0, 0, 0);
    this.camera.position.set(x, y, z);
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
  }

  updateComfortVignette(
    speed: number,
    angularSpeed: number,
    level: ComfortLevel,
    dt: number,
  ): number {
    return this.comfortVignette.update(speed, angularSpeed, level, dt);
  }

  setXrHudVisible(visible: boolean): void {
    this.xrHud.setVisible(visible);
  }

  updateXrHud(data: XrHudRenderData): boolean {
    if (!this.xrHud.isVisible()) return false;
    return this.xrHud.update(data);
  }

  updateXrHudPose(dt: number): void {
    if (!this.xrHud.isVisible()) return;
    this.xrHud.updatePose(this.camera, dt);
  }

  /**
   * Rendu en scène XR des retours d'état (teinte cyan accroupi, pulsation rouge dégâts).
   * Ne pas fusionner avec le vignettage de confort anti-cinétose.
   */
  updateStatusTint(
    crouching: boolean,
    damageFlashRemaining: number,
    xrActive: boolean,
    nowMs: number,
  ): void {
    if (!xrActive) {
      this.statusTintMesh.visible = false;
      this.statusTintMat.opacity = 0;
      return;
    }

    if (damageFlashRemaining > 0) {
      const pulse = 0.72 + 0.28 * Math.sin(nowMs * 0.028);
      const strength = Math.min(1, damageFlashRemaining / 0.55);
      this.statusTintMat.color.set('#f43f5e');
      this.statusTintMat.opacity = 0.55 * strength * pulse;
      this.statusTintMesh.visible = true;
      return;
    }

    if (crouching) {
      this.statusTintMat.color.set('#38bdf8');
      this.statusTintMat.opacity = 0.24;
      this.statusTintMesh.visible = true;
      return;
    }

    this.statusTintMesh.visible = false;
    this.statusTintMat.opacity = 0;
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResizeBound);
    this.xrHud.dispose();
    this.comfortVignette.dispose();
    this.statusTintMesh.removeFromParent();
    this.statusTintGeo.dispose();
    this.statusTintMat.dispose();
    this.statusTintTexture.dispose();
    this.renderer.setAnimationLoop(null);
    this.renderer.dispose();
  }

  private handleResize(): void {
    const parent = this.renderer.domElement.parentElement;
    const w = parent?.clientWidth || window.innerWidth;
    const h = Math.max(1, parent?.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
