import * as THREE from 'three';
import { VAULT_CODE_LENGTH, WALL_HEIGHT } from '../sim/constants.ts';
import { deriveVaultCode, formatRomanDigits } from '../sim/doorCode.ts';
import { KEYPAD_CLEAR } from '../sim/gadgets.ts';
import type { LaserRay } from '../sim/laser.ts';
import { gridToWorld } from '../sim/maze.ts';
import { computeTwinRope } from '../sim/rope.ts';
import { isVaultPlayable } from '../sim/tutorial.ts';
import type { GadgetLayout, GridCell, MazeData, ScreenLock, Vec2, WallMount } from '../sim/types.ts';
import { getForwardVector } from '../sim/vision.ts';
import type { ClientSyncedState } from '../net/protocol.ts';
import {
  BREAKER_Y,
  CRANK_Y,
  KEYPAD_KEYS,
  KEYPAD_PITCH,
  KEYPAD_Y,
  LEVER_Y,
} from './gadgetInteraction.ts';

/** Dimensions et typographie de la plaque de chiffres romains sur la porte verrouillée. */
export const VAULT_PLAQUE_CONFIG = {
  pxWidth: 768,
  pxHeight: 256,
  widthM: 1.48,
  heightM: 0.48,
  centerY: 2.05,
  fontPx: 96,
  headerFontPx: 30,
} as const;

const SKY_WIDTH_PX = 768;
const SKY_HEIGHT_PX = 960;
const SKY_KEY_PX = 230;
const SKY_KEYS_LEFT_PX = (SKY_WIDTH_PX - SKY_KEY_PX * 3) / 2;
const SKY_KEYS_TOP_PX = 230;
/** Clavier de la porte : une ligne d'afficheur, puis quatre lignes de touches. */
const KEYPAD_KEY_PX = 128;
const KEYPAD_ROWS = 5;
const ROPE_MAX_SEGMENTS = 80;
const TAP_FLASH_SECONDS = 0.6;

/** Le coureur dicte à une main IA en visant les chiffres : `aimed` est à surligner. */
export interface DictationView {
  aimed: number | null;
}

interface CanvasPanel {
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  signature: string;
}

function createPanel(pxWidth: number, pxHeight: number, width: number, height: number): CanvasPanel {
  const canvas = document.createElement('canvas');
  canvas.width = pxWidth;
  canvas.height = pxHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Impossible de créer le contexte 2D des mécanismes.');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false, fog: false, transparent: true }),
  );
  return { ctx, texture, mesh, signature: '' };
}

/**
 * Dessine la plaque en chiffres romains lisible sur la porte verrouillée côté VR.
 * Indice purement visuel : taille de police 96 px sur un panneau
 * de 1,48 m × 0,48 m (glyphes ~18 cm de haut, lisibles à plus de 8 m dans le couloir).
 */
export function drawVaultPlaque(ctx: CanvasRenderingContext2D, romanCode: string): void {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = '#18120c';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 10;
  ctx.strokeRect(6, 6, width - 12, height - 12);
  ctx.strokeStyle = '#92400e';
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, width - 36, height - 36);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f59e0b';
  ctx.font = `700 ${VAULT_PLAQUE_CONFIG.headerFontPx}px system-ui, sans-serif`;
  ctx.fillText('CODE PORTE', width / 2, 56);

  ctx.fillStyle = '#fef3c7';
  ctx.font = `700 ${VAULT_PLAQUE_CONFIG.fontPx}px Georgia, "Times New Roman", serif`;
  ctx.fillText(romanCode, width / 2, Math.round(height * 0.63), width - 48);
}

/** Clavier sous la plaque, pour dicter le code à une main IA ; l'afficheur montre ce qu'elle a tapé. */
export function drawVaultKeypad(
  ctx: CanvasRenderingContext2D,
  entry: readonly number[],
  aimed: number | null,
  outage: boolean,
): void {
  const { width, height } = ctx.canvas;
  const size = KEYPAD_KEY_PX;
  const refused = entry.length >= VAULT_CODE_LENGTH;
  ctx.fillStyle = '#18120c';
  ctx.fillRect(0, 0, width, height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = refused ? '#7f1d1d' : '#052e16';
  ctx.fillRect(8, 8, width - 16, size - 16);
  ctx.fillStyle = refused ? '#fecaca' : '#4ade80';
  ctx.font = `800 ${outage ? 40 : 84}px system-ui, sans-serif`;
  const slots = Array.from({ length: VAULT_CODE_LENGTH }, (_, i) => entry[i] ?? '–');
  ctx.fillText(outage ? 'Panne de courant' : slots.join(' '), width / 2, size / 2 + 4, width - 32);

  KEYPAD_KEYS.forEach((key, i) => {
    if (key === null) return;
    const x = (i % 3) * size;
    const y = (Math.floor(i / 3) + 1) * size;
    ctx.fillStyle = outage ? '#292524' : key === aimed ? '#f59e0b' : '#57534e';
    ctx.fillRect(x + 6, y + 6, size - 12, size - 12);
    ctx.fillStyle = outage ? '#78716c' : key === aimed ? '#1c1917' : '#fef3c7';
    if (key === KEYPAD_CLEAR) {
      ctx.font = '700 32px system-ui, sans-serif';
      ctx.fillText('Effacer', x + size / 2, y + size / 2, size - 20);
      return;
    }
    ctx.font = '800 80px system-ui, sans-serif';
    ctx.fillText(String(key), x + size / 2, y + size / 2 + 4);
    if (key !== 0) return;
    // Les Romains n'avaient pas de zéro : sans partenaire, rien d'autre n'explique le « N ».
    ctx.font = '700 32px Georgia, "Times New Roman", serif';
    ctx.fillText('N', x + size - 24, y + 28);
  });
}

/** Case de l'écran verrouillé sous ce point de la texture du ciel, ou -1. */
export function skyKeyIndexAt(px: number, py: number): number {
  const col = Math.floor((px - SKY_KEYS_LEFT_PX) / SKY_KEY_PX);
  const row = Math.floor((py - SKY_KEYS_TOP_PX) / SKY_KEY_PX);
  if (col < 0 || col > 2 || row < 0 || row > 2) return -1;
  return row * 3 + (2 - col);
}

/**
 * L'écran du mobile vu de derrière : les colonnes sont inversées, les chiffres restent lisibles.
 * Les pastilles numérotées donnent l'ordre à dicter ; l'appui du mobile s'allume en direct.
 */
function drawSkyLock(
  ctx: CanvasRenderingContext2D,
  lock: ScreenLock,
  dictation: DictationView | null,
): void {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = 'rgba(8, 47, 73, 0.72)';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, width - 10, height - 10);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e0f2fe';
  ctx.font = '700 44px system-ui, sans-serif';
  ctx.fillText(dictation ? 'Visez les chiffres dans l’ordre' : 'Code à dicter', width / 2, 48);
  lock.code.forEach((digit, i) => {
    ctx.fillStyle = i < lock.progress ? '#4ade80' : i === lock.progress ? '#fde047' : '#e0f2fe';
    ctx.font = `800 ${i === lock.progress ? 110 : 84}px system-ui, sans-serif`;
    ctx.fillText(String(digit), width / 2 + (i - (lock.code.length - 1) / 2) * 130, 140);
  });

  const size = SKY_KEY_PX;
  lock.keys.forEach((digit, i) => {
    const x = SKY_KEYS_LEFT_PX + (2 - (i % 3)) * size;
    const y = SKY_KEYS_TOP_PX + Math.floor(i / 3) * size;
    const order = lock.code.indexOf(digit);
    const tapped = i === lock.tapKey && lock.tapAge < TAP_FLASH_SECONDS;
    const done = order >= 0 && order < lock.progress;
    ctx.fillStyle = tapped
      ? lock.progress > 0
        ? '#22c55e'
        : '#e11d48'
      : done
        ? '#166534'
        : order === lock.progress
          ? '#a16207'
          : order >= 0
            ? '#1d4ed8'
            : '#1e293b';
    ctx.fillRect(x + 10, y + 10, size - 20, size - 20);
    if (digit === dictation?.aimed) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 14;
      ctx.strokeRect(x + 10, y + 10, size - 20, size - 20);
    }
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 120px system-ui, sans-serif';
    ctx.fillText(String(digit), x + size / 2, y + size / 2 + 8);
    if (order >= 0) {
      ctx.beginPath();
      ctx.arc(x + size - 42, y + 42, 28, 0, Math.PI * 2);
      ctx.fillStyle = '#fde047';
      ctx.fill();
      ctx.fillStyle = '#1c1917';
      ctx.font = '800 38px system-ui, sans-serif';
      ctx.fillText(String(order + 1), x + size - 42, y + 45);
    }
  });
}

/** Rendu VR des mécanismes : portes, murs coulissants, manivelle, disjoncteurs, levier, ciel, fil. */
export class GadgetView {
  readonly group = new THREE.Group();
  private readonly maze: MazeData;
  private readonly layout: GadgetLayout | null;
  private readonly vaultPlaque: CanvasPanel | null = null;
  private readonly vaultRomanCode: string = '';
  private readonly vaultKeypad: CanvasPanel | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private skyKeys: readonly number[] = [];
  private readonly sky: CanvasPanel;
  private readonly vaultDoor: THREE.Mesh | null = null;
  private readonly gateDoor: THREE.Mesh | null = null;
  private readonly sliders: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>[] = [];
  private crankArm: THREE.Group | null = null;
  private readonly breakers: { lever: THREE.Object3D; sparks: THREE.Object3D }[] = [];
  private leverRoot: THREE.Group | null = null;
  private leverArm: THREE.Object3D | null = null;
  private slab: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial> | null = null;
  private readonly rope: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private skyYaw: number | null = null;
  private settled = false;

  constructor(maze: MazeData) {
    this.maze = maze;
    this.layout = maze.gadgets ?? null;
    const cs = maze.cellSize;
    const layout = this.layout;

    this.sky = createPanel(SKY_WIDTH_PX, SKY_HEIGHT_PX, 7.2, 9);
    this.sky.mesh.material.depthTest = false;
    this.sky.mesh.renderOrder = 400;
    this.sky.mesh.visible = false;
    this.group.add(this.sky.mesh);

    this.rope = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.035, 0.035, 1),
      new THREE.MeshBasicMaterial({ color: '#f472b6' }),
      ROPE_MAX_SEGMENTS,
    );
    this.rope.frustumCulled = false;
    this.rope.count = 0;
    this.group.add(this.rope);

    if (!layout) return;
    const blockGeo = (): THREE.BoxGeometry => new THREE.BoxGeometry(cs, WALL_HEIGHT, cs);
    for (const { from } of layout.sliders) {
      const mesh = new THREE.Mesh(
        blockGeo(),
        new THREE.MeshStandardMaterial({ color: '#223564', roughness: 0.6, metalness: 0.15 }),
      );
      // Légèrement plus étroit : il disparaît dans le pilier qu'il traverse.
      mesh.scale.set(0.985, 0.995, 0.985);
      this.placeBlock(mesh, from);
      this.sliders.push(mesh);
      this.group.add(mesh);
    }
    if (layout.vault) {
      this.vaultDoor = this.addDoor(layout.vault.door, '#92400e');
      this.vaultRomanCode = formatRomanDigits(deriveVaultCode(maze.seed));
      const panel = createPanel(
        VAULT_PLAQUE_CONFIG.pxWidth,
        VAULT_PLAQUE_CONFIG.pxHeight,
        VAULT_PLAQUE_CONFIG.widthM,
        VAULT_PLAQUE_CONFIG.heightM,
      );
      const { front } = layout.vault;
      panel.mesh.position.set(
        front.x + front.nx * 0.03,
        VAULT_PLAQUE_CONFIG.centerY,
        front.z + front.nz * 0.03,
      );
      panel.mesh.rotation.y = Math.atan2(front.nx, front.nz);
      drawVaultPlaque(panel.ctx, this.vaultRomanCode);
      panel.signature = this.vaultRomanCode;
      panel.texture.needsUpdate = true;
      this.vaultPlaque = panel;
      this.group.add(panel.mesh);

      const keypad = createPanel(
        KEYPAD_KEY_PX * 3,
        KEYPAD_KEY_PX * KEYPAD_ROWS,
        KEYPAD_PITCH * 3,
        KEYPAD_PITCH * KEYPAD_ROWS,
      );
      keypad.mesh.position.copy(panel.mesh.position).setY(KEYPAD_Y + KEYPAD_PITCH / 2);
      keypad.mesh.rotation.copy(panel.mesh.rotation);
      keypad.mesh.visible = false;
      this.vaultKeypad = keypad;
      this.group.add(keypad.mesh);
    }
    if (layout.gate) {
      this.gateDoor = this.addDoor(layout.gate.door, '#155e75');
      this.addLever(layout.gate.lever);
      const center = gridToWorld(layout.gate.slab.col, layout.gate.slab.row, cs);
      this.slab = new THREE.Mesh(
        new THREE.CylinderGeometry(cs * 0.4, cs * 0.4, 0.05, 28),
        new THREE.MeshStandardMaterial({ color: '#0891b2', emissive: '#0891b2' }),
      );
      this.slab.position.set(center.x, 0.03, center.z);
      this.group.add(this.slab);
    }
    if (layout.crank) this.addCrank(layout.crank);
    for (const mount of layout.breakers) this.addBreaker(mount);
  }

  private placeBlock(mesh: THREE.Mesh, cell: GridCell): void {
    const { x, z } = gridToWorld(cell.col, cell.row, this.maze.cellSize);
    mesh.position.set(x, WALL_HEIGHT / 2, z);
  }

  private addDoor(cell: GridCell, color: string): THREE.Mesh {
    const cs = this.maze.cellSize;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(cs, WALL_HEIGHT, cs),
      new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.5 }),
    );
    this.placeBlock(mesh, cell);
    this.group.add(mesh);
    return mesh;
  }

  /** Groupe posé sur un mur : +Z vers le couloir, +X vers la droite de qui lui fait face. */
  private addMount(mount: WallMount, y: number): THREE.Group {
    const root = new THREE.Group();
    root.position.set(mount.x, y, mount.z);
    root.rotation.y = Math.atan2(mount.nx, mount.nz);
    this.group.add(root);
    return root;
  }

  private addCrank(mount: WallMount): void {
    const root = this.addMount(mount, CRANK_Y);
    const metal = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.35, metalness: 0.7 });
    const accent = new THREE.MeshStandardMaterial({
      color: '#f59e0b',
      emissive: '#f59e0b',
      emissiveIntensity: 0.45,
    });
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.08, 24), metal);
    plate.rotation.x = Math.PI / 2;
    plate.position.z = 0.04;
    const arm = new THREE.Group();
    arm.position.z = 0.14;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.06, 0.04), metal);
    bar.position.x = 0.14;
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.18, 12), accent);
    handle.rotation.x = Math.PI / 2;
    handle.position.set(0.28, 0, 0.09);
    arm.add(bar, handle);
    root.add(plate, arm);
    this.crankArm = arm;
  }

  private addBreaker(mount: WallMount): void {
    const root = this.addMount(mount, BREAKER_Y);
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.62, 0.14),
      new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.5, metalness: 0.5 }),
    );
    box.position.z = 0.07;
    const lever = new THREE.Group();
    lever.position.z = 0.15;
    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(0.07, 0.06, 0.24),
      new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#ef4444', emissiveIntensity: 0.4 }),
    );
    bar.position.z = 0.1;
    lever.add(bar);
    const sparks = new THREE.Group();
    const sparkGeo = new THREE.OctahedronGeometry(0.02);
    const sparkMat = new THREE.MeshBasicMaterial({ color: '#fef08a', fog: false });
    for (let i = 0; i < 14; i += 1) sparks.add(new THREE.Mesh(sparkGeo, sparkMat));
    sparks.position.z = 0.2;
    root.add(box, lever, sparks);
    this.breakers.push({ lever, sparks });
  }

  private addLever(mount: WallMount): void {
    const root = this.addMount(mount, LEVER_Y);
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(0.26, 0.46, 0.08),
      new THREE.MeshStandardMaterial({ color: '#164e63', roughness: 0.5, metalness: 0.4 }),
    );
    plate.position.z = 0.04;
    const arm = new THREE.Group();
    arm.position.z = 0.08;
    const bar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, 0.3, 10),
      new THREE.MeshStandardMaterial({ color: '#22d3ee', emissive: '#22d3ee', emissiveIntensity: 0.5 }),
    );
    bar.rotation.x = Math.PI / 2;
    bar.position.z = 0.15;
    arm.add(bar);
    root.add(plate, arm);
    this.leverRoot = root;
    this.leverArm = arm;
  }

  update(
    synced: ClientSyncedState,
    viewer: Vec2 & { y: number; yaw: number },
    crankHandAngle: number | null,
    dt: number,
    nowMs: number,
    dictation: DictationView | null = null,
  ): void {
    this.updateRope(synced);
    this.updateSky(synced.gadgets.lock, viewer, dictation);
    this.updateKeypad(synced, dictation);
    const { layout } = this;
    if (!layout) return;
    const { gadgets } = synced;
    // Première image : tout est posé directement à sa place.
    const ease = this.settled ? Math.min(1, dt * 5) : 1;
    this.settled = true;

    this.sliders.forEach((mesh, i) => {
      const slider = layout.sliders[i];
      if (!slider) return;
      const moved = gadgets.sliders[i] === true;
      const goal = gridToWorld(
        moved ? slider.to.col : slider.from.col,
        moved ? slider.to.row : slider.from.row,
        this.maze.cellSize,
      );
      mesh.position.x += (goal.x - mesh.position.x) * ease;
      mesh.position.z += (goal.z - mesh.position.z) * ease;
    });

    const moveDoor = (door: THREE.Mesh | null, open: boolean): void => {
      if (!door) return;
      const goal = open ? -WALL_HEIGHT / 2 - 0.1 : WALL_HEIGHT / 2;
      door.position.y += (goal - door.position.y) * ease;
      door.visible = !open || door.position.y > -WALL_HEIGHT / 2 + 0.02;
    };
    moveDoor(this.vaultDoor, gadgets.vaultOpen);
    moveDoor(this.gateDoor, gadgets.gateOpen);

    if (this.vaultPlaque) {
      this.vaultPlaque.mesh.visible = !gadgets.vaultOpen;
    }

    if (this.crankArm) this.crankArm.rotation.z = crankHandAngle ?? gadgets.crankAngle;

    this.breakers.forEach(({ lever, sparks }, i) => {
      const tripped = gadgets.incident === 'blackout' && gadgets.breaker === i;
      lever.rotation.x += ((tripped ? 0.8 : -0.8) - lever.rotation.x) * ease;
      sparks.visible = tripped;
      if (!tripped) return;
      sparks.children.forEach((spark, k) => {
        const phase = nowMs * 0.013 + k * 2.1;
        spark.position.set(Math.sin(phase * 1.7 + k) * 0.32, Math.cos(phase * 1.3 + k * k) * 0.4, 0);
        spark.scale.setScalar(0.4 + Math.abs(Math.sin(phase * 3)) * 1.2);
      });
    });

    if (this.leverRoot && this.leverArm) {
      const goal = gadgets.leverHeld || gadgets.gateOpen ? 0.7 : -0.7;
      this.leverArm.rotation.x += (goal - this.leverArm.rotation.x) * ease;
    }
    if (this.slab) {
      this.slab.visible = !gadgets.gateOpen;
      this.slab.material.emissiveIntensity = 0.3 + gadgets.gateProgress * 1.5;
    }
  }

  private updateKeypad(synced: ClientSyncedState, dictation: DictationView | null): void {
    const panel = this.vaultKeypad;
    if (!panel) return;
    const { gadgets } = synced;
    panel.mesh.visible = dictation !== null && !gadgets.vaultOpen && isVaultPlayable(synced);
    if (!panel.mesh.visible) return;
    const aimed = gadgets.lock ? null : (dictation?.aimed ?? null);
    const outage = gadgets.incident === 'blackout';
    const signature = [gadgets.entry.join(''), aimed, outage].join('|');
    if (signature === panel.signature) return;
    panel.signature = signature;
    drawVaultKeypad(panel.ctx, gadgets.entry, aimed, outage);
    panel.texture.needsUpdate = true;
  }

  /** Chiffre visé sur l'écran verrouillé affiché dans le ciel, ou `null`. */
  pickSkyDigit(ray: LaserRay): number | null {
    const { mesh } = this.sky;
    if (!mesh.visible) return null;
    mesh.updateWorldMatrix(true, false);
    this.raycaster.ray.origin.set(ray.x, ray.y, ray.z);
    this.raycaster.ray.direction.set(ray.dx, ray.dy, ray.dz).normalize();
    const uv = this.raycaster.intersectObject(mesh, false)[0]?.uv;
    if (!uv) return null;
    return this.skyKeys[skyKeyIndexAt(uv.x * SKY_WIDTH_PX, (1 - uv.y) * SKY_HEIGHT_PX)] ?? null;
  }

  private updateSky(
    lock: ScreenLock | null,
    viewer: Vec2 & { y: number; yaw: number },
    dictation: DictationView | null,
  ): void {
    const { mesh, ctx, texture } = this.sky;
    mesh.visible = lock !== null;
    if (!lock) {
      this.skyYaw = null;
      return;
    }
    this.skyKeys = lock.keys;
    // Apparaît dans le ciel face au joueur, puis garde son cap et le suit.
    this.skyYaw ??= viewer.yaw;
    const forward = getForwardVector(this.skyYaw);
    mesh.position.set(viewer.x + forward.x * 9, viewer.y + 11, viewer.z + forward.z * 9);
    mesh.lookAt(viewer.x, viewer.y, viewer.z);
    const flash = lock.tapAge < TAP_FLASH_SECONDS;
    const signature = [lock.code.join(''), lock.progress, lock.tapKey, flash, dictation?.aimed].join('|');
    if (signature === this.sky.signature) return;
    this.sky.signature = signature;
    drawSkyLock(ctx, lock, dictation);
    texture.needsUpdate = true;
  }

  private updateRope(synced: ClientSyncedState): void {
    const points = computeTwinRope(this.maze, synced.ghosts);
    const count = Math.min(ROPE_MAX_SEGMENTS, Math.max(0, points.length - 1));
    for (let i = 0; i < count; i += 1) {
      const a = points[i] as Vec2;
      const b = points[i + 1] as Vec2;
      this.dummy.position.set((a.x + b.x) / 2, 0.9, (a.z + b.z) / 2);
      this.dummy.lookAt(b.x, 0.9, b.z);
      this.dummy.scale.set(1, 1, Math.max(0.01, Math.hypot(b.x - a.x, b.z - a.z)));
      this.dummy.updateMatrix();
      this.rope.setMatrixAt(i, this.dummy.matrix);
    }
    this.rope.count = count;
    this.rope.instanceMatrix.needsUpdate = true;
  }

  /** Textures à libérer ; géométries et matériaux partent avec le labyrinthe. */
  dispose(): void {
    this.vaultPlaque?.texture.dispose();
    this.vaultKeypad?.texture.dispose();
    this.sky.texture.dispose();
  }
}
