import * as THREE from 'three';

type Point = Readonly<{ x: number; y: number; z: number }>;

/** Écart maximal (m) d'un éclair par rapport à la ligne droite. */
const MAX_JAG = 0.42;
const MAX_SEGMENTS = 360;
const VERTICES_PER_SEGMENT = 8;
/** L'éclair part fin et droit du canon, tout près de l'œil, et prend sa pleine ampleur à cette distance. */
const TAPER_METERS = 3.5;

/**
 * Ligne brisée de `from` à `to` par subdivisions successives : chaque milieu est décalé
 * au hasard, de moins en moins loin. Les extrémités restent exactes.
 */
export function buildBoltPath(
  from: Point,
  to: Point,
  random: () => number = Math.random,
  subdivisions = 4,
): THREE.Vector3[] {
  const start = new THREE.Vector3(from.x, from.y, from.z);
  const end = new THREE.Vector3(to.x, to.y, to.z);
  let points = [start, end];
  let jag = Math.min(MAX_JAG, start.distanceTo(end) * 0.16);
  for (let i = 0; i < subdivisions; i += 1) {
    const next: THREE.Vector3[] = [];
    points.forEach((point, index) => {
      next.push(point);
      const after = points[index + 1];
      if (!after) return;
      const middle = point.clone().lerp(after, 0.5);
      middle.x += (random() * 2 - 1) * jag;
      middle.y += (random() * 2 - 1) * jag;
      middle.z += (random() * 2 - 1) * jag;
      next.push(middle);
    });
    points = next;
    jag *= 0.55;
  }
  return points;
}

/** Ampleur ]0, 1] de l'éclair à `distance` mètres du canon. */
function getTaper(distance: number): number {
  return Math.max(0.06, Math.min(1, distance / TAPER_METERS));
}

/** Éclair principal et ramifications qui s'en échappent. */
export function buildForkedBolt(
  from: Point,
  to: Point,
  branches: number,
  random: () => number = Math.random,
): THREE.Vector3[][] {
  const trunk = buildBoltPath(from, to, random);
  const start = new THREE.Vector3(from.x, from.y, from.z);
  const end = new THREE.Vector3(to.x, to.y, to.z);
  trunk.forEach((point, i) => {
    const straight = start.clone().lerp(end, i / (trunk.length - 1));
    point.lerp(straight, 1 - getTaper(straight.distanceTo(start)));
  });
  const paths = [trunk];
  const reach = Math.min(1.4, Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) * 0.3);
  for (let i = 0; i < branches; i += 1) {
    // Jamais dans le premier tiers : une branche à bout portant masquerait la vue.
    const first = Math.ceil(trunk.length / 3);
    const root = trunk[first + Math.floor(random() * (trunk.length - 1 - first))];
    if (!root) break;
    const tip = root.clone();
    const spread = reach * getTaper(root.distanceTo(start));
    tip.x += (random() * 2 - 1) * spread;
    tip.y += (random() * 2 - 1) * spread * 0.6;
    tip.z += (random() * 2 - 1) * spread;
    paths.push(buildBoltPath(root, tip, random, 2));
  }
  return paths;
}

/**
 * Rubans lumineux suivant des lignes brisées : halo coloré et cœur blanc.
 * Chaque segment est fait de deux bandes croisées, visibles sous tous les angles sans
 * orientation vers la caméra (indispensable en stéréo). Tampons alloués une seule fois.
 */
export class LightningBolt {
  readonly group = new THREE.Group();
  private readonly layers: Array<{
    geometry: THREE.BufferGeometry;
    positions: THREE.BufferAttribute;
    material: THREE.MeshBasicMaterial;
    halfWidth: number;
    opacity: number;
  }> = [];
  private readonly dir = new THREE.Vector3();
  private readonly sideA = new THREE.Vector3();
  private readonly sideB = new THREE.Vector3();

  constructor(width: number, color: string) {
    const index: number[] = [];
    for (let i = 0; i < MAX_SEGMENTS * 2; i += 1) {
      const v = i * 4;
      index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
    for (const layer of [
      { halfWidth: width * 2.6, color, opacity: 0.38 },
      { halfWidth: width * 0.5, color: '#f0fdff', opacity: 1 },
    ]) {
      const geometry = new THREE.BufferGeometry();
      const positions = new THREE.BufferAttribute(
        new Float32Array(MAX_SEGMENTS * VERTICES_PER_SEGMENT * 3),
        3,
      );
      positions.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('position', positions);
      geometry.setIndex(index);
      geometry.setDrawRange(0, 0);
      const material = new THREE.MeshBasicMaterial({
        color: layer.color,
        transparent: true,
        opacity: layer.opacity,
        depthWrite: false,
        toneMapped: false,
        fog: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.layers.push({ geometry, positions, material, halfWidth: layer.halfWidth, opacity: layer.opacity });
    }
    this.group.visible = false;
  }

  /** `muzzle` : point à partir duquel l'éclair s'élargit ; sans lui, la largeur est constante. */
  setPaths(paths: readonly (readonly THREE.Vector3[])[], muzzle?: THREE.Vector3): void {
    for (const { geometry, positions, halfWidth } of this.layers) {
      let segment = 0;
      for (const path of paths) {
        for (let i = 0; i + 1 < path.length && segment < MAX_SEGMENTS; i += 1) {
          const a = path[i];
          const b = path[i + 1];
          if (!a || !b) break;
          this.dir.subVectors(b, a).normalize();
          this.sideA.set(-this.dir.z, 0, this.dir.x);
          if (this.sideA.lengthSq() < 1e-6) this.sideA.set(1, 0, 0);
          this.sideA.normalize().multiplyScalar(halfWidth * (muzzle ? getTaper(a.distanceTo(muzzle)) : 1));
          // `dir` est unitaire et perpendiculaire : même largeur que `sideA`.
          this.sideB.crossVectors(this.dir, this.sideA);
          let v = segment * VERTICES_PER_SEGMENT;
          for (const side of [this.sideA, this.sideB]) {
            positions.setXYZ(v, a.x + side.x, a.y + side.y, a.z + side.z);
            positions.setXYZ(v + 1, a.x - side.x, a.y - side.y, a.z - side.z);
            positions.setXYZ(v + 2, b.x + side.x, b.y + side.y, b.z + side.z);
            positions.setXYZ(v + 3, b.x - side.x, b.y - side.y, b.z - side.z);
            v += 4;
          }
          segment += 1;
        }
      }
      positions.needsUpdate = true;
      geometry.setDrawRange(0, segment * 12);
    }
  }

  setIntensity(intensity: number): void {
    this.group.visible = intensity > 0;
    for (const layer of this.layers) layer.material.opacity = layer.opacity * intensity;
  }
}
