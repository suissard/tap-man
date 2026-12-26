import * as THREE from 'three';

const MAX_PARTICLES = 72;
const GRAVITY = 9;
const RING_SECONDS = 0.45;

interface Particle {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  life: number;
  size: number;
}

/** Poussière du doigt qui frappe le sol et éclats des fantômes tués. Jamais de secousse de caméra. */
export class ImpactEffects {
  readonly group = new THREE.Group();
  private readonly particles: Particle[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();
  private next = 0;
  private ringAge = RING_SECONDS;
  private ringRadius = 1;

  constructor() {
    this.mesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1),
      new THREE.MeshBasicMaterial(),
      MAX_PARTICLES,
    );
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      this.particles.push({
        position: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        age: 1,
        life: 1,
        size: 0,
      });
      this.mesh.setColorAt(i, this.color.set('#ffffff'));
    }

    const ringGeometry = new THREE.RingGeometry(0.82, 1, 40);
    ringGeometry.rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(
      ringGeometry,
      new THREE.MeshBasicMaterial({
        color: '#fed7aa',
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.ring.position.y = 0.05;
    this.ring.visible = false;
    this.group.add(this.mesh, this.ring);
  }

  fingerImpact(x: number, z: number, radius: number): void {
    this.ring.position.set(x, 0.05, z);
    this.ringAge = 0;
    this.ringRadius = radius;
    this.burst(x, 0.15, z, '#cbd5e1', 22, radius, 2.4);
  }

  ghostDeath(x: number, z: number, color: string): void {
    this.burst(x, 0.7, z, color, 26, 0.3, 3.4);
  }

  update(dt: number): void {
    this.ringAge = Math.min(RING_SECONDS, this.ringAge + dt);
    const t = this.ringAge / RING_SECONDS;
    this.ring.visible = t < 1;
    this.ring.scale.setScalar(this.ringRadius * (1 + 1.6 * t));
    this.ring.material.opacity = 0.8 * (1 - t);

    let alive = false;
    this.particles.forEach((p, i) => {
      p.age += dt;
      const left = Math.max(0, 1 - p.age / p.life);
      if (left > 0) {
        alive = true;
        p.velocity.y -= GRAVITY * dt;
        p.position.addScaledVector(p.velocity, dt);
        if (p.position.y < 0.05) {
          p.position.y = 0.05;
          p.velocity.y *= -0.4;
        }
      }
      this.dummy.position.copy(p.position);
      this.dummy.scale.setScalar(p.size * left);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.mesh.visible = alive;
    if (alive) this.mesh.instanceMatrix.needsUpdate = true;
  }

  private burst(
    x: number, y: number, z: number, color: string, count: number, radius: number, speed: number,
  ): void {
    this.color.set(color);
    for (let i = 0; i < count; i += 1) {
      const p = this.particles[this.next];
      if (!p) return;
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const v = speed * (0.5 + Math.random() * 0.7);
      p.position.set(x + Math.cos(angle) * radius, y, z + Math.sin(angle) * radius);
      p.velocity.set(Math.cos(angle) * v, 1.2 + Math.random() * v, Math.sin(angle) * v);
      p.age = 0;
      p.life = 0.5 + Math.random() * 0.4;
      p.size = 0.05 + Math.random() * 0.06;
      this.mesh.setColorAt(this.next, this.color);
      this.next = (this.next + 1) % MAX_PARTICLES;
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
