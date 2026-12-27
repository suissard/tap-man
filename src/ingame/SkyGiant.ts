import * as THREE from 'three';
import type { Vec2 } from '../sim/types.ts';

const WIDTH = 80;
const HEIGHT = 56;
/** Place du géant par rapport au joueur : côté +z, soit le bas de la carte, où se tient le mobile. */
const OFFSET_Y = 24;
const OFFSET_Z = 27;
/** Part du déplacement du joueur suivie par le géant : le reste donne une légère parallaxe. */
const FOLLOW = 0.9;
const BLINK_PERIOD = 4.6;
const BLINK_SECONDS = 0.34;

/** Ouverture [0, 1] des yeux : un battement lent toutes les 4,6 s, doublé une fois sur trois. */
export function getGiantEyeOpen(timeSeconds: number): number {
  const cycle = Math.floor(timeSeconds / BLINK_PERIOD);
  let t = timeSeconds - cycle * BLINK_PERIOD;
  if (cycle % 3 === 2 && t > BLINK_SECONDS + 0.12) t -= BLINK_SECONDS + 0.12;
  return t < BLINK_SECONDS ? Math.abs((t / BLINK_SECONDS) * 2 - 1) : 1;
}

const VERTEX = /* glsl */ `
varying vec2 vPoint;
void main() {
  vPoint = (uv * 2.0 - 1.0) * vec2(${(WIDTH / HEIGHT).toFixed(4)}, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
varying vec2 vPoint;
uniform float uTime;
uniform float uOpen;
uniform float uLight;
uniform float uTalk;
uniform vec2 uLook;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Ellipse aux bords fondus : le flou de la paroi est calculé ici, sans texture ni passe de rendu.
float blob(vec2 p, vec2 center, vec2 radius, float blur) {
  return 1.0 - smoothstep(1.0 - blur, 1.0 + blur, length((p - center) / radius));
}

void main() {
  vec2 p = vPoint;
  // Verre dépoli : la silhouette ondule derrière des irrégularités lentes.
  float grain = noise(p * 5.0 + uTime * 0.03);
  p += (vec2(grain, noise(p * 5.0 + 17.0)) - 0.5) * 0.06;
  p.x += sin(uTime * 0.35) * 0.02;
  p.y += sin(uTime * 0.6) * 0.012;

  float body = blob(p, vec2(0.0, 0.17), vec2(0.37, 0.46), 0.27);
  body = max(body, blob(p, vec2(0.0, -0.36), vec2(0.24, 0.34), 0.45));
  body = max(body, blob(p, vec2(0.0, -0.98), vec2(0.98, 0.68), 0.26));
  body = max(body, blob(p, vec2(-0.36, 0.1), vec2(0.07, 0.12), 0.9));
  body = max(body, blob(p, vec2(0.36, 0.1), vec2(0.07, 0.12), 0.9));

  vec2 q = vec2(abs(p.x), p.y);
  vec2 eyeCenter = vec2(0.175, 0.2);
  float open = max(0.04, uOpen);
  float eye = blob(q, eyeCenter, vec2(0.115, 0.13 * open), 0.36) * smoothstep(0.0, 0.25, uOpen);
  float halo = exp(-dot(q - eyeCenter, q - eyeCenter) * 34.0) * uOpen;
  vec2 side = vec2(p.x < 0.0 ? -eyeCenter.x : eyeCenter.x, eyeCenter.y);
  float pupil = blob(p, side + uLook * vec2(0.05, 0.045), vec2(0.06, 0.066), 0.6);

  // Bouche : n'apparaît que lorsque le joueur mobile parle.
  float syllable = 0.35 + 0.65 * abs(sin(uTime * 9.0) * sin(uTime * 5.3 + 1.0));
  float mouth = blob(p, vec2(0.0, -0.08), vec2(0.11, 0.015 + 0.06 * syllable * uTalk), 0.5) * uTalk;

  float haze = 0.75 + 0.35 * noise(vPoint * 2.2 - uTime * 0.02);
  vec3 color = mix(vec3(0.06, 0.095, 0.27), vec3(0.13, 0.105, 0.32), vPoint.y * 0.5 + 0.5) * haze;
  color = mix(color, vec3(0.006, 0.009, 0.028), body * 0.9);
  color += vec3(0.30, 0.24, 0.10) * halo;
  color = mix(color, vec3(0.85, 0.80, 0.55), eye * 0.85);
  color = mix(color, vec3(0.02, 0.015, 0.04), pupil * eye * 0.92);
  color = mix(color, vec3(0.85, 0.80, 0.55), mouth * 0.8);
  // Voile laiteux par-dessus tout, puis tramage contre les bandes de dégradé.
  color = mix(color, vec3(0.06, 0.075, 0.19), 0.2);
  color += (hash(gl_FragCoord.xy) - 0.5) / 160.0;

  float edge = 1.0 - smoothstep(0.55, 1.0, length(vPoint / vec2(${(WIDTH / HEIGHT).toFixed(4)}, 1.0)));
  gl_FragColor = vec4(color * uLight, edge * 0.92);
  #include <colorspace_fragment>
}`;

/**
 * Le joueur mobile vu d'en bas : silhouette géante aux grands yeux, floue derrière une paroi
 * translucide. Son regard suit le doigt posé sur la carte.
 */
export class SkyGiant {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** Le joueur mobile parle : la bouche du géant bouge. */
  talking = false;
  private readonly look = new THREE.Vector2(0, -0.6);
  private readonly uniforms = {
    uTime: { value: 0 },
    uOpen: { value: 1 },
    uLight: { value: 1 },
    uTalk: { value: 0 },
    uLook: { value: this.look },
  };

  constructor() {
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(WIDTH, HEIGHT),
      new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
  }

  /** `target` : ce que touche le joueur mobile, ou `null`. `darkness` : 1 pendant la panne de lampe. */
  update(
    viewer: Vec2 & { y: number },
    mazeCenter: Vec2,
    target: Vec2 | null,
    darkness: number,
    dt: number,
    nowMs: number,
  ): void {
    const time = nowMs / 1000;
    this.mesh.position.set(
      mazeCenter.x + (viewer.x - mazeCenter.x) * FOLLOW,
      OFFSET_Y,
      mazeCenter.z + (viewer.z - mazeCenter.z) * FOLLOW + OFFSET_Z,
    );
    this.mesh.lookAt(viewer.x, viewer.y, viewer.z);

    // Le géant fait face au joueur : sa droite et celle du monde sont opposées.
    const goalX = target ? (viewer.x - target.x) / 8 : Math.sin(time * 0.4) * 0.35;
    const goalY = target ? (viewer.z - target.z) / 14 - 0.45 : -0.6;
    const ease = 1 - Math.exp(-6 * dt);
    this.look.x += (Math.max(-1, Math.min(1, goalX)) - this.look.x) * ease;
    this.look.y += (Math.max(-1, Math.min(1, goalY)) - this.look.y) * ease;

    this.uniforms.uTalk.value += (Number(this.talking) - this.uniforms.uTalk.value) * ease;
    this.uniforms.uTime.value = time % 3600;
    this.uniforms.uOpen.value = getGiantEyeOpen(time);
    this.uniforms.uLight.value = 1 - 0.65 * darkness;
  }
}
