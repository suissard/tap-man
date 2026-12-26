import * as THREE from 'three';
import type { SnapshotLight } from '../net/protocol.ts';
import { LIGHT_SECONDS, MAX_LIGHTS } from '../sim/constants.ts';
import type { Vec2 } from '../sim/types.ts';

const COLUMN_HEIGHT = 15;
const COLOR = '#38bdf8';

/** Intensité [0, 1] d'une colonne : elle s'estompe avec l'âge, et s'efface quand on la traverse. */
export function getColumnIntensity(remaining: number, distanceToViewer: number): number {
  const age = Math.max(0, Math.min(1, remaining / LIGHT_SECONDS));
  const near = Math.max(0, Math.min(1, (distanceToViewer - 0.5) / 1.5));
  return age * (0.15 + 0.85 * near);
}

/** Chemin tracé par le joueur mobile : une colonne de lumière par case, dépassant des murs. */
export class LightColumns {
  readonly group = new THREE.Group();
  private readonly columns: THREE.InstancedMesh;
  private readonly tiles: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor() {
    const column = new THREE.CylinderGeometry(0.62, 0.62, COLUMN_HEIGHT, 20, 1, true);
    column.translate(0, COLUMN_HEIGHT / 2, 0);
    // Dégradé vertical : dense au sol, évanoui au sommet.
    const position = column.getAttribute('position');
    const shades = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i += 1) {
      shades.fill(position.getY(i) > COLUMN_HEIGHT / 2 ? 0.08 : 1, i * 3, i * 3 + 3);
    }
    column.setAttribute('color', new THREE.BufferAttribute(shades, 3));
    this.columns = this.createLayer(column, 0.2, true);

    const tile = new THREE.CircleGeometry(0.85, 24);
    tile.rotateX(-Math.PI / 2);
    tile.translate(0, 0.03, 0);
    this.tiles = this.createLayer(tile, 0.4, false);
    this.group.add(this.columns, this.tiles);
  }

  update(lights: readonly SnapshotLight[], viewer: Vec2, nowMs: number): void {
    const count = Math.min(MAX_LIGHTS, lights.length);
    lights.slice(0, count).forEach(([x, z, remaining], i) => {
      const intensity = getColumnIntensity(remaining, Math.hypot(x - viewer.x, z - viewer.z));
      const width = 0.85 + 0.15 * Math.sin(nowMs * 0.004 - i * 0.7);
      this.dummy.position.set(x, 0, z);
      this.dummy.scale.set(width, 1, width);
      this.dummy.updateMatrix();
      // Mélange additif : assombrir la couleur revient à estomper la colonne.
      this.color.set(COLOR).multiplyScalar(intensity);
      for (const mesh of [this.columns, this.tiles]) {
        mesh.setMatrixAt(i, this.dummy.matrix);
        mesh.setColorAt(i, this.color);
      }
    });
    for (const mesh of [this.columns, this.tiles]) {
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private createLayer(
    geometry: THREE.BufferGeometry,
    opacity: number,
    vertexColors: boolean,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(
      geometry,
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity,
        vertexColors,
        side: THREE.DoubleSide,
        depthWrite: false,
        fog: false,
        blending: THREE.AdditiveBlending,
      }),
      MAX_LIGHTS,
    );
    // Créée d'emblée : l'ajouter en jeu recompilerait le shader.
    mesh.setColorAt(0, this.color.set(COLOR));
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.visible = false;
    return mesh;
  }
}
