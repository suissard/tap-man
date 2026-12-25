import * as THREE from 'three';
import {
  FINGER_CLEARANCE_Y,
  FINGER_RADIUS,
  GHOST_RADIUS,
  WALL_HEIGHT,
} from '../sim/constants.ts';
import { getDynamicCells, sameCell } from '../sim/gadgetLayout.ts';
import { gridToWorld, isWallAtCell } from '../sim/maze.ts';
import type { BonusKind, GhostKind, MazeData, Vec2 } from '../sim/types.ts';
import { normalizeAngle } from '../sim/vision.ts';
import { ComfortVignette } from './ComfortVignette.ts';
import type { ComfortLevel } from './comfort.ts';
import { GadgetView } from './GadgetView.ts';
import { LaserGun, type LaserView } from './LaserGun.ts';
import type { HandPose } from './input.ts';
import { XrHands } from './XrHands.ts';
import { XrHudOverlay } from './XrHudOverlay.ts';
import type { XrHudRenderData } from './xrHudModel.ts';
import { XrPromptPanel } from './XrPromptPanel.ts';
import type { XrPrompt } from './xrPrompt.ts';
import type { ClientSyncedState, SnapshotGhost } from '../net/protocol.ts';

interface GhostVisual {
  group: THREE.Group;
  body: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  /** Pastille brandie par le Voleur. */
  loot: THREE.Object3D | null;
}

const GHOST_COLORS: Readonly<Record<GhostKind, string>> = {
  stalker: '#ef4444',
  shy: '#f8fafc',
  crawler: '#22c55e',
  electric: '#facc15',
  specter: '#a855f7',
  balloon: '#fb7185',
  blind: '#94a3b8',
  mimic: '#f97316',
  thief: '#0f766e',
  twin: '#ec4899',
};

export const BONUS_COLORS: Readonly<Record<BonusKind, string>> = {
  power: '#3b82f6',
  titan: '#fb923c',
  xray: '#22d3ee',
  decoy: '#f472b6',
  teleporter: '#a3e635',
};

/** Au-delà, un fantôme a été déplacé d'un bloc (renvoyé au départ) : pas d'interpolation. */
const GHOST_SNAP_DISTANCE = 3;

/** Libère géométries, matériaux et tampons d'instances d'un sous-arbre retiré de la scène. */
export function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (object instanceof THREE.InstancedMesh) object.dispose();
    const { geometry, material } = object as Partial<THREE.Mesh>;
    geometry?.dispose();
    for (const mat of Array.isArray(material) ? material : [material]) mat?.dispose();
  });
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
  private pelletMesh: THREE.InstancedMesh | null = null;
  private pelletPositions: Vec2[] = [];
  /** Position affichée, qui rejoint en cloche la position réelle quand le Voleur la lance. */
  private pelletShown: Vec2[] = [];
  private gadgetView: GadgetView | null = null;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fingerLamp: THREE.PointLight;
  private darkness = 0;
  private readonly instanceDummy = new THREE.Object3D();
  private exitRingMesh: THREE.Mesh | null = null;
  private exitMat: THREE.MeshStandardMaterial | null = null;
  private readonly ghostVisuals = new Map<string, GhostVisual>();

  private readonly fingerGroup: THREE.Group;
  private readonly fingerShadowMesh: THREE.Mesh;
  private readonly fingerShadowMat: THREE.MeshBasicMaterial;
  private readonly fingerMeshGroup: THREE.Group;
  private readonly xrHud: XrHudOverlay;
  private readonly promptPanel: XrPromptPanel;
  private readonly beaconMesh: THREE.Mesh;
  private readonly bonusMesh: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshStandardMaterial>;
  private readonly decoyMesh: THREE.Mesh;
  private readonly laserGun: LaserGun;
  private readonly xrHands: XrHands;
  private xrayActive = false;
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

    this.laserGun = new LaserGun(this.scene, this.rig, this.camera);
    this.xrHands = new XrHands(this.renderer, this.rig);
    this.xrHud = new XrHudOverlay(this.rig);
    this.promptPanel = new XrPromptPanel(this.rig);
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
    const hemi = new THREE.HemisphereLight('#c7d2fe', '#334155', 1.8);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight('#fef9c3', 1.1);
    dir.position.set(12, 24, 10);
    this.scene.add(dir);
    this.hemiLight = hemi;
    this.sunLight = dir;

    // Toujours présente (intensité nulle) : l'ajouter en jeu recompilerait les shaders.
    this.fingerLamp = new THREE.PointLight('#ffe4b5', 0, 11, 1.6);
    this.scene.add(this.fingerLamp);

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

    // Balise de guidage : colonne lumineuse dépassant largement des murs.
    this.beaconMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.3, 0.3, 16, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
        fog: false,
      }),
    );
    this.beaconMesh.position.y = 8;
    this.beaconMesh.visible = false;

    this.bonusMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.32),
      new THREE.MeshStandardMaterial({ emissiveIntensity: 0.8, roughness: 0.3 }),
    );
    this.bonusMesh.visible = false;

    this.decoyMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.24),
      new THREE.MeshBasicMaterial({ color: BONUS_COLORS.decoy }),
    );
    this.decoyMesh.visible = false;
    this.scene.add(this.beaconMesh, this.bonusMesh, this.decoyMesh);

    window.addEventListener('resize', this.onResizeBound);
  }

  buildMaze(maze: MazeData, ghosts: readonly SnapshotGhost[]): void {
    this.clearMaze();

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
    const dynamic = getDynamicCells(maze.gadgets);
    const wallCoords: Array<{ c: number; r: number }> = [];
    for (let r = 0; r < maze.rows; r += 1) {
      for (let c = 0; c < maze.cols; c += 1) {
        if (dynamic.some((d) => sameCell(d, { col: c, row: r }))) continue;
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
    this.pelletPositions = maze.pelletCells.map((cell) => gridToWorld(cell.col, cell.row, cs));
    this.pelletShown = this.pelletPositions.map((p) => ({ ...p }));
    this.pelletMesh = new THREE.InstancedMesh(pelletGeo, pelletMat, this.pelletPositions.length);
    this.pelletMesh.frustumCulled = false;
    group.add(this.pelletMesh);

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

    for (const ghost of ghosts) this.createGhostVisual(group, ghost);

    this.gadgetView = new GadgetView(maze);
    group.add(this.gadgetView.group);

    this.mazeGroup = group;
    this.scene.add(group);
  }

  private clearMaze(): void {
    if (this.mazeGroup) {
      this.scene.remove(this.mazeGroup);
      disposeObjectTree(this.mazeGroup);
    }
    this.gadgetView?.dispose();
    this.gadgetView = null;
    this.mazeGroup = null;
    this.pelletMesh = null;
    this.pelletPositions = [];
    this.ghostVisuals.clear();
    this.xrayActive = false;
  }

  private createGhostVisual(parent: THREE.Group, ghost: SnapshotGhost): void {
    const group = new THREE.Group();
    const color = GHOST_COLORS[ghost.kind];
    const mat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.25,
      roughness: 0.4,
      transparent: ghost.kind === 'specter',
      opacity: ghost.kind === 'specter' ? 0.55 : 1,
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

    if (ghost.kind === 'electric') {
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(0.62, 0.035, 6, 9),
        new THREE.MeshBasicMaterial({ color: '#fef08a' }),
      );
      arc.position.y = 1;
      arc.rotation.x = Math.PI / 2;
      group.add(arc);
    }
    if (ghost.kind === 'balloon') {
      body.scale.set(1.35, 1, 1.35);
      const knot = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.18, 8), mat);
      knot.position.y = 0.3;
      group.add(knot);
    }
    if (ghost.kind === 'blind') {
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(GHOST_RADIUS * 0.95, GHOST_RADIUS * 0.95, 0.2, 16),
        new THREE.MeshStandardMaterial({ color: '#1e293b' }),
      );
      band.position.y = 1.22;
      group.add(band);
    }
    if (ghost.kind === 'mimic') {
      const teeth = new THREE.Mesh(
        new THREE.ConeGeometry(0.2, 0.3, 4),
        new THREE.MeshBasicMaterial({ color: '#fef9c3' }),
      );
      teeth.position.set(0, 0.95, -GHOST_RADIUS * 0.85);
      teeth.rotation.x = Math.PI;
      group.add(teeth);
    }
    let loot: THREE.Mesh | null = null;
    if (ghost.kind === 'thief') {
      const mask = new THREE.Mesh(
        new THREE.CylinderGeometry(GHOST_RADIUS * 0.93, GHOST_RADIUS * 0.93, 0.16, 16, 1, false, 0.6, 5),
        new THREE.MeshStandardMaterial({ color: '#020617' }),
      );
      mask.position.y = 1.38;
      loot = new THREE.Mesh(
        new THREE.SphereGeometry(0.18, 10, 8),
        new THREE.MeshBasicMaterial({ color: '#facc15' }),
      );
      loot.position.y = 1.95;
      loot.visible = false;
      group.add(mask, loot);
    }
    // Le Rampant glisse au ras du sol, sous le doigt géant.
    if (ghost.kind === 'crawler') group.scale.set(1.1, 0.5, 1.1);

    group.position.set(ghost.x, 0, ghost.z);
    parent.add(group);
    this.ghostVisuals.set(ghost.id, { group, body, material: mat, loot });
  }

  /** Vision Rayon-X : fantômes et bonus dessinés par-dessus les murs et sans brouillard. */
  private setXray(active: boolean): void {
    if (active === this.xrayActive) return;
    this.xrayActive = active;
    const apply = (object: THREE.Object3D, material: THREE.Material & { fog: boolean }): void => {
      material.depthTest = !active;
      material.fog = !active;
      material.needsUpdate = true;
      object.renderOrder = active ? 500 : 0;
    };
    for (const vis of this.ghostVisuals.values()) apply(vis.body, vis.material);
    apply(this.bonusMesh, this.bonusMesh.material);
  }

  private updateExtras(synced: ClientSyncedState, dt: number, nowMs: number): void {
    const { beacon, bonus, decoy, xray } = synced.extras;
    this.beaconMesh.visible = beacon !== null;
    if (beacon) {
      this.beaconMesh.position.set(beacon.x, 8, beacon.z);
      const pulse = 1 + Math.sin(nowMs * 0.01) * 0.15;
      this.beaconMesh.scale.set(pulse, 1, pulse);
    }
    this.bonusMesh.visible = bonus !== null;
    if (bonus) {
      this.bonusMesh.position.set(bonus.x, 1.05 + Math.sin(nowMs * 0.003) * 0.1, bonus.z);
      this.bonusMesh.rotation.y += dt * 2;
      this.bonusMesh.material.color.set(BONUS_COLORS[bonus.kind]);
      this.bonusMesh.material.emissive.set(BONUS_COLORS[bonus.kind]);
    }
    this.decoyMesh.visible = decoy !== null;
    if (decoy) {
      this.decoyMesh.position.set(decoy.x, 0.4, decoy.z);
      this.decoyMesh.scale.setScalar(1 + Math.abs(Math.sin(nowMs * 0.012)) * 0.6);
    }
    this.setXray(xray > 0);
  }

  /** Panne de lampe : tout s'éteint, seul le doigt géant éclaire autour de lui. */
  private updateDarkness(synced: ClientSyncedState, dt: number): void {
    const dark = synced.gadgets.incident === 'dark';
    this.darkness += ((dark ? 1 : 0) - this.darkness) * Math.min(1, dt * 3);
    const light = 1 - this.darkness * 0.97;
    this.hemiLight.intensity = 1.8 * light;
    this.sunLight.intensity = 1.1 * light;
    const { phase, x, z } = synced.finger;
    const lit = phase === 'telegraph' || phase === 'active';
    this.fingerLamp.position.set(x, 2.4, z);
    this.fingerLamp.intensity = dark && lit ? 45 : 0;
  }

  private updateGhosts(synced: ClientSyncedState, dt: number, nowMs: number, viewer: Vec2): void {
    const lerpAlpha = Math.min(1, dt * 14);
    for (const g of synced.ghosts) {
      const vis = this.ghostVisuals.get(g.id);
      if (!vis) continue;
      const { group } = vis;
      group.visible = g.mood !== 'gone';
      const dx = g.x - group.position.x;
      const dz = g.z - group.position.z;
      const alpha =
        !group.visible || Math.hypot(dx, dz) > GHOST_SNAP_DISTANCE ? 1 : lerpAlpha;
      group.position.x += dx * alpha;
      group.position.z += dz * alpha;

      // Tous font face au joueur, sauf ceux qui ne le regardent pas : l'Aveugle et le Voleur.
      const facesPath = g.kind === 'blind' || g.kind === 'thief';
      const lookX = facesPath ? dx : viewer.x - group.position.x;
      const lookZ = facesPath ? dz : viewer.z - group.position.z;
      if (Math.hypot(lookX, lookZ) > 0.02) {
        const turn = normalizeAngle(Math.atan2(-lookX, -lookZ) - group.rotation.y);
        group.rotation.y += turn * Math.min(1, dt * 8);
      }
      // Le jumeau qui épie se penche hors de l'angle du mur.
      const lean = g.mood === 'peek' ? 0.38 : 0;
      vis.body.rotation.z += (lean - vis.body.rotation.z) * Math.min(1, dt * 6);
      if (g.kind === 'twin') {
        const swell = g.mood === 'inflated' ? 1.45 + Math.sin(nowMs * 0.02) * 0.1 : 1;
        group.scale.setScalar(group.scale.x + (swell - group.scale.x) * Math.min(1, dt * 10));
      }
      if (vis.loot) vis.loot.visible = g.mood === 'carry';

      const flattened = g.pinned || g.stunned;
      vis.body.scale.y = flattened ? 0.48 : 1;
      let color = GHOST_COLORS[g.kind];
      let glow = 0.25;
      if (synced.extras.power > 0) {
        color = '#2563eb';
        glow = 0.7;
      } else if (g.frozen) {
        color = '#93c5fd';
        glow = 0.65;
      } else if (flattened) {
        glow = 0.05;
      } else if (g.mood === 'alert' || g.mood === 'inflated') {
        glow = 0.8;
      }
      vis.material.color.set(color);
      vis.material.emissive.set(color);
      vis.material.emissiveIntensity = glow;
    }
  }

  private updatePellets(synced: ClientSyncedState, dt: number, nowMs: number): void {
    if (!this.pelletMesh) return;
    const moved = new Map(synced.movedPellets.map(([i, x, z]) => [i, { x, z }]));
    const dummy = this.instanceDummy;
    this.pelletPositions.forEach((origin, i) => {
      const goal = moved.get(i) ?? origin;
      const shown = this.pelletShown[i] ?? goal;
      const dx = goal.x - shown.x;
      const dz = goal.z - shown.z;
      const left = Math.hypot(dx, dz);
      const step = left < 0.05 ? 1 : Math.min(1, Math.max(dt * 3, (dt * 4) / left));
      shown.x += dx * step;
      shown.z += dz * step;
      // Vol au-dessus des murs, d'autant plus haut que l'arrivée est loin.
      const arc = left < 0.05 ? 0 : Math.min(5, 0.6 + left * 0.6);
      dummy.position.set(shown.x, 0.82 + Math.sin(nowMs * 0.004 + i) * 0.09 + arc, shown.z);
      dummy.scale.setScalar(synced.pelletsCollected[i] ? 0 : 1);
      dummy.updateMatrix();
      this.pelletMesh?.setMatrixAt(i, dummy.matrix);
    });
    this.pelletMesh.instanceMatrix.needsUpdate = true;
  }

  applySyncedState(
    synced: ClientSyncedState,
    dt: number,
    nowMs: number,
    viewer: Vec2 & { y: number; yaw: number } = synced.player,
    crankHandAngle: number | null = null,
  ): void {
    this.updatePellets(synced, dt, nowMs);
    this.updateExtras(synced, dt, nowMs);
    this.updateDarkness(synced, dt);
    this.gadgetView?.update(synced, viewer, crankHandAngle, dt, nowMs);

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

    this.updateGhosts(synced, dt, nowMs, viewer);

    // Doigt géant.
    const f = synced.finger;
    if (f.phase === 'telegraph' || f.phase === 'active') {
      this.fingerGroup.visible = true;
      this.fingerGroup.position.set(f.x, 0, f.z);
      const widen = f.radius / FINGER_RADIUS;
      this.fingerGroup.scale.set(widen, 1, widen);
      if (f.phase === 'telegraph') {
        const telegraphSeconds = synced.tuning.fingerTelegraphSeconds;
        const progress = Math.min(1, f.telegraphElapsed / telegraphSeconds);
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

  /**
   * Place la vue sur `(x, z)`. En WebXR la caméra porte déjà la pose physique du casque :
   * seul le rig bouge, de façon que la tête se trouve exactement sur la position demandée.
   */
  updateCameraPose(
    x: number,
    z: number,
    y: number,
    yaw: number,
    pitch: number,
    xrActive: boolean,
    rigYawOffset = 0,
    rigPosX?: number,
    rigPosZ?: number,
  ): void {
    if (xrActive) {
      // En WebXR, la caméra porte le tracking physique local : le rig est positionné
      // par l'intégration room-scale (pas de compensation absolue qui annulerait les pas).
      this.rig.rotation.y = rigYawOffset;
      if (rigPosX !== undefined && rigPosZ !== undefined) {
        this.rig.position.set(rigPosX, 0, rigPosZ);
      }
      return;
    }
    this.rig.rotation.y = 0;
    this.rig.position.set(0, 0, 0);
    this.camera.position.set(x, y, z);
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
  }

  /** Rafraîchit la pose locale du casque pour la frame courante (sinon en retard d'une frame). */
  refreshXrCamera(): void {
    if (this.renderer.xr.isPresenting) this.renderer.xr.updateCamera(this.camera);
  }

  updateLaser(view: LaserView, dt: number): void {
    this.laserGun.update(view, dt);
  }

  setHandsVisible(visible: boolean): void {
    this.xrHands.setVisible(visible);
  }

  updateHands(hands: readonly HandPose[], dt: number): void {
    this.xrHands.update(hands, dt);
  }

  showLaserBeam(to: Vec2 & { y: number }, onGhost: boolean): void {
    this.laserGun.showBeam(to, onGhost);
  }

  updateXrPrompt(prompt: XrPrompt | null, dt: number): void {
    this.promptPanel.update(prompt, this.camera, dt);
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
    this.clearMaze();
    disposeObjectTree(this.fingerGroup);
    for (const mesh of [this.beaconMesh, this.bonusMesh, this.decoyMesh]) disposeObjectTree(mesh);
    this.laserGun.dispose(disposeObjectTree);
    this.xrHands.dispose();
    this.promptPanel.dispose();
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
