import * as THREE from 'three';
import {
  FINGER_RADIUS,
  GHOST_RADIUS,
  WALL_HEIGHT,
} from '../sim/constants.ts';
import { getDynamicCells, sameCell } from '../sim/gadgetLayout.ts';
import { gridToWorld, isWallAtCell } from '../sim/maze.ts';
import type { LaserRay } from '../sim/laser.ts';
import type { BonusKind, GhostKind, MazeData, Vec2 } from '../sim/types.ts';
import { normalizeAngle } from '../sim/vision.ts';
import { ComfortVignette } from './ComfortVignette.ts';
import type { ComfortLevel } from './comfort.ts';
import { GadgetView, type DictationView } from './GadgetView.ts';
import { ImpactEffects } from './ImpactEffects.ts';
import { LaserGun, type LaserView } from './LaserGun.ts';
import { LightColumns } from './LightColumns.ts';
import { LightningBolt, buildBoltPath } from './LightningBolt.ts';
import { SkyGiant } from './SkyGiant.ts';
import type { HandPose } from './input/types.ts';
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

/** Hauteur du doigt pendant le préavis : au-dessus des murs, puis posé, pulpe enfoncée dans le sol. */
const FINGER_START_Y = 8;
const FINGER_HOVER_Y = 3.6;
const FINGER_PRESSED_Y = -0.22;
/** Le doigt remonte jusque-là avant de disparaître. */
const FINGER_GONE_Y = 13;
/** Durée minimale de l'électrocution : couvre l'aller-retour réseau avant l'état `stunned`. */
const SHOCK_MIN_SECONDS = 0.6;
const ARC_RESHAPE_SECONDS = 0.07;
const ARCS_PER_GHOST = 4;

/** Libère géométries, matériaux et tampons d'instances d'un sous-arbre retiré de la scène. */
export function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (object instanceof THREE.InstancedMesh) object.dispose();
    const { geometry, material } = object as Partial<THREE.Mesh>;
    geometry?.dispose();
    for (const mat of Array.isArray(material) ? material : [material]) mat?.dispose();
  });
}

const BASE_FOV_DEG = 75;
const MIN_HORIZONTAL_FOV_DEG = 58;
const MAX_VERTICAL_FOV_DEG = 95;

/** Champ vertical (degrés), élargi en portrait pour garder assez de vision latérale. */
export function verticalFov(aspect: number): number {
  const halfWidth = Math.tan((MIN_HORIZONTAL_FOV_DEG * Math.PI) / 360);
  const needed = (Math.atan(halfWidth / Math.max(0.1, aspect)) * 360) / Math.PI;
  return Math.min(MAX_VERTICAL_FOV_DEG, Math.max(BASE_FOV_DEG, needed));
}

/**
 * Scène Three.js low-poly optimisée pour WebXR (72–90 FPS) et le jeu à l'écran.
 * - Murs regroupés en un seul `InstancedMesh`.
 * - Ombre projective circulaire au sol pour le préavis du doigt géant.
 * - Doigt géant écrasé jusqu'au sol, poussière à l'impact et éclats des fantômes tués.
 */
export class InGameScene {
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
  private readonly lightColumns = new LightColumns();
  private readonly skyGiant = new SkyGiant();
  private readonly impacts = new ImpactEffects();
  /** Arcs parcourant les fantômes électrocutés, et temps écoulé depuis chaque tir au but. */
  private readonly ghostArcs = new LightningBolt(0.014, '#22d3ee');
  private readonly shocked = new Map<string, number>();
  private arcReshapeIn = 0;
  private mazeCenter: Vec2 = { x: 0, z: 0 };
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
  private fingerY = FINGER_START_Y;
  private fingerLanded = false;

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
      BASE_FOV_DEG,
      (hostEl.clientWidth || window.innerWidth) / Math.max(1, hostEl.clientHeight || window.innerHeight),
      0.08,
      60,
    );
    this.camera.fov = verticalFov(this.camera.aspect);
    this.camera.updateProjectionMatrix();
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

    // Doigt géant + ombre circulaire de préavis.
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
    // Assez long pour sortir du brouillard, même posé au sol.
    const shaftHeight = 22;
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
      new THREE.SphereGeometry(1, 20, 14),
      new THREE.MeshStandardMaterial({ color: '#ffe4da', emissive: '#5b3a34', roughness: 0.28 }),
    );
    nail.scale.set(FINGER_RADIUS * 0.52, FINGER_RADIUS * 0.72, 0.16);
    // Ongle au nord : la main vient du bas de la carte, côté géant.
    nail.position.set(0, FINGER_RADIUS * 1.5, -FINGER_RADIUS * 0.88);
    this.fingerMeshGroup.add(nail);
    // Plis de la phalange.
    const crease = new THREE.MeshStandardMaterial({ color: '#c98a6c', roughness: 0.8 });
    for (const y of [3.7, 3.95]) {
      const fold = new THREE.Mesh(new THREE.TorusGeometry(FINGER_RADIUS * 0.935, 0.035, 6, 32), crease);
      fold.rotation.x = Math.PI / 2;
      fold.position.y = y;
      this.fingerMeshGroup.add(fold);
    }

    this.fingerMeshGroup.position.y = this.fingerY;
    this.fingerGroup.add(this.fingerMeshGroup);
    this.scene.add(this.fingerGroup);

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
    this.scene.add(
      this.bonusMesh,
      this.decoyMesh,
      this.lightColumns.group,
      this.skyGiant.mesh,
      this.impacts.group,
      this.ghostArcs.group,
    );

    window.addEventListener('resize', this.onResizeBound);
  }

  buildMaze(maze: MazeData, ghosts: readonly SnapshotGhost[]): void {
    this.clearMaze();

    const group = new THREE.Group();
    const cs = maze.cellSize;
    const worldW = maze.cols * cs;
    const worldH = maze.rows * cs;
    this.mazeCenter = { x: worldW / 2, z: worldH / 2 };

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
    this.shocked.clear();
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
    // Le Rampant glisse au ras du sol.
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

  private updateExtras(synced: ClientSyncedState, dt: number, nowMs: number, viewer: Vec2): void {
    const { lights, bonus, decoy, xray } = synced.extras;
    this.lightColumns.update(lights, viewer, nowMs);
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
      if (g.mood === 'gone' && group.visible) {
        this.impacts.ghostDeath(group.position.x, group.position.z, GHOST_COLORS[g.kind]);
      }
      const wasGone = !group.visible;
      group.visible = g.mood !== 'gone';
      const dx = g.x - group.position.x;
      const dz = g.z - group.position.z;
      const alpha =
        wasGone || Math.hypot(dx, dz) > GHOST_SNAP_DISTANCE ? 1 : lerpAlpha;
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

      const shocked = this.stepShock(g, dt);
      const flattened = g.stunned && !shocked;
      // Électrocuté, il tremble sur place ; contre le doigt, il se tasse.
      vis.body.position.x = shocked ? Math.sin(nowMs * 0.09) * 0.045 : 0;
      vis.body.scale.y = shocked ? 1.08 + Math.sin(nowMs * 0.05) * 0.06 : flattened ? 0.48 : g.pinned ? 0.8 : 1;
      let color = GHOST_COLORS[g.kind];
      let glow = 0.25;
      if (shocked) {
        color = '#67e8f9';
        glow = 0.75;
      } else if (synced.extras.power > 0) {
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
    this.updateGhostArcs(dt);
  }

  /** Vrai tant que le fantôme touché par l'éclair reste électrocuté. */
  private stepShock(ghost: SnapshotGhost, dt: number): boolean {
    const elapsed = this.shocked.get(ghost.id);
    if (elapsed === undefined) return false;
    const over = ghost.mood === 'gone' || (!ghost.stunned && elapsed > SHOCK_MIN_SECONDS);
    if (over) this.shocked.delete(ghost.id);
    else this.shocked.set(ghost.id, elapsed + dt);
    return !over;
  }

  /** Petits arcs courant à la surface des fantômes électrocutés. */
  private updateGhostArcs(dt: number): void {
    this.ghostArcs.setIntensity(this.shocked.size > 0 ? 1 : 0);
    this.arcReshapeIn -= dt;
    if (this.shocked.size === 0 || this.arcReshapeIn > 0) return;
    this.arcReshapeIn = ARC_RESHAPE_SECONDS;
    const paths: THREE.Vector3[][] = [];
    for (const id of this.shocked.keys()) {
      const group = this.ghostVisuals.get(id)?.group;
      if (!group) continue;
      const point = (angle: number): THREE.Vector3 =>
        new THREE.Vector3(
          group.position.x + Math.cos(angle) * GHOST_RADIUS * 1.15 * group.scale.x,
          (0.35 + Math.random() * 1.3) * group.scale.y,
          group.position.z + Math.sin(angle) * GHOST_RADIUS * 1.15 * group.scale.z,
        );
      for (let i = 0; i < ARCS_PER_GHOST; i += 1) {
        const angle = Math.random() * Math.PI * 2;
        paths.push(buildBoltPath(point(angle), point(angle + 0.9 + Math.random()), Math.random, 3));
      }
    }
    this.ghostArcs.setPaths(paths);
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

  /** Chiffre visé sur l'écran verrouillé affiché dans le ciel, ou `null`. */
  pickSkyDigit(ray: LaserRay): number | null {
    return this.gadgetView?.pickSkyDigit(ray) ?? null;
  }

  applySyncedState(
    synced: ClientSyncedState,
    dt: number,
    nowMs: number,
    viewer: Vec2 & { y: number; yaw: number } = synced.player,
    crankHandAngle: number | null = null,
    dictation: DictationView | null = null,
  ): void {
    this.updatePellets(synced, dt, nowMs);
    this.updateExtras(synced, dt, nowMs, viewer);
    this.updateDarkness(synced, dt);
    this.gadgetView?.update(synced, viewer, crankHandAngle, dt, nowMs, dictation);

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

    this.updateFinger(synced, dt);
    this.impacts.update(dt);

    const { finger, extras } = synced;
    const light = extras.lights[extras.lights.length - 1];
    const touching = finger.phase === 'telegraph' || finger.phase === 'active';
    const watched = touching ? finger : light ? { x: light[0], z: light[1] } : null;
    this.skyGiant.update(viewer, this.mazeCenter, watched, this.darkness, dt, nowMs);
  }

  /** Doigt géant : plane pendant le préavis, s'écrase au sol, puis remonte dans le ciel. */
  private updateFinger(synced: ClientSyncedState, dt: number): void {
    const f = synced.finger;
    const touching = f.phase === 'telegraph' || f.phase === 'active';
    this.fingerShadowMesh.visible = touching;
    if (!touching) {
      this.fingerLanded = false;
      this.fingerY += dt * 32;
      if (this.fingerY > FINGER_GONE_Y) {
        this.fingerGroup.visible = false;
        this.fingerY = FINGER_START_Y;
      }
      this.fingerMeshGroup.position.y = this.fingerY;
      return;
    }

    this.fingerGroup.visible = true;
    this.fingerGroup.position.set(f.x, 0, f.z);
    const widen = f.radius / FINGER_RADIUS;
    this.fingerGroup.scale.set(widen, 1, widen);
    if (f.phase === 'telegraph') {
      this.fingerLanded = false;
      const progress = Math.min(1, f.telegraphElapsed / synced.tuning.fingerTelegraphSeconds);
      this.fingerShadowMesh.scale.setScalar(Math.max(0.15, progress));
      this.fingerShadowMat.opacity = 0.25 + progress * 0.5;
      const targetY = FINGER_START_Y - progress * (FINGER_START_Y - FINGER_HOVER_Y);
      this.fingerY += (targetY - this.fingerY) * Math.min(1, dt * 18);
    } else {
      this.fingerShadowMesh.scale.setScalar(1.12);
      this.fingerShadowMat.opacity = 0.72;
      this.fingerY += (FINGER_PRESSED_Y - this.fingerY) * Math.min(1, dt * 24);
      if (!this.fingerLanded && this.fingerY < 0.25) {
        this.fingerLanded = true;
        this.impacts.fingerImpact(f.x, f.z, f.radius);
      }
    }
    this.fingerMeshGroup.position.y = this.fingerY;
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

  setGiantTalking(talking: boolean): void {
    this.skyGiant.talking = talking;
  }

  setHandsVisible(visible: boolean): void {
    this.xrHands.setVisible(visible);
  }

  updateHands(hands: readonly HandPose[], dt: number): void {
    this.xrHands.update(hands, dt);
  }

  /** Éclair du fusil ; le fantôme touché est électrocuté sans attendre l'hôte. */
  showLightning(to: Vec2 & { y: number }, ghostId: string | null): void {
    this.laserGun.showBolt(to);
    if (ghostId !== null) this.shocked.set(ghostId, 0);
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
    for (const mesh of [
      this.bonusMesh,
      this.decoyMesh,
      this.lightColumns.group,
      this.skyGiant.mesh,
      this.impacts.group,
      this.ghostArcs.group,
    ]) {
      disposeObjectTree(mesh);
    }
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
    this.camera.fov = verticalFov(this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
