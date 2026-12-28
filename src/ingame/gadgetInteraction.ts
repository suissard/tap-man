import { KEYPAD_CLEAR } from '../sim/gadgets.ts';
import type { LaserRay } from '../sim/laser.ts';
import type { GadgetsPublicState, InteractDevice, MazeData, Vec2, WallMount } from '../sim/types.ts';
import { getForwardVector, normalizeAngle } from '../sim/vision.ts';

/** Hauteur des mécanismes (m). */
export const CRANK_Y = 1.15;
export const BREAKER_Y = 1.3;
export const LEVER_Y = 1.2;
/** Centre des touches du clavier de porte, sous la plaque et l'afficheur. */
export const KEYPAD_Y = 1.09;
/** Pas entre deux touches du clavier de porte (m). */
export const KEYPAD_PITCH = 0.24;
/** Touches de haut en bas et de gauche à droite (`null` : emplacement vide). */
export const KEYPAD_KEYS: readonly (number | null)[] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, KEYPAD_CLEAR, 0, null,
];

const FOCUS_RANGE = 2.2;
const FOCUS_MIN_DOT = 0.6;
const KEYPAD_REACH = 3;
const GRAB_RADIUS = 0.5;
const RELEASE_RADIUS = 0.95;
const HANDLE_DEPTH = 0.22;
const BREAKER_LIFT = 0.18;
const BREAKER_HOLD_SECONDS = 0.6;
const SEND_INTERVAL = 0.12;
/** Hors casque : tours de manivelle par seconde, action maintenue. */
const HELD_CRANK_TURNS_PER_SEC = 1;

/** Main suivie, en repère monde (manette ou suivi des mains). */
export interface WorldHand extends Vec2 {
  hand: XRHandedness;
  y: number;
  /** Prise active (`squeeze` sur manette ou poing fermé en suivi des mains). */
  grip: boolean;
  /** Alias optionnel exposé par `HandPose`. */
  grab?: boolean;
}

/** Source unique de lecture de l'état de prise d'une main (manette ou suivi des mains). */
export function isHandGrabbing(hand: Pick<WorldHand, 'grip' | 'grab'>): boolean {
  return Boolean(hand.grip || hand.grab);
}

/**
 * Point d'entrée unique de l'action de prise d'objet tenu (`heldItem`).
 * Alimenté indifféremment par `squeeze` (manette), poing fermé (suivi des mains)
 * ou action (clic droit, `E`, bouton tactile), sauf si la prise vient d'être consommée par un mécanisme au contact.
 */
export function dispatchGrabUseAction(
  actionPressed: boolean,
  useConsumedByGadget: boolean,
  onUseHeldItem: () => void,
): boolean {
  if (!actionPressed || useConsumedByGadget) return false;
  onUseHeldItem();
  return true;
}

export interface GadgetInteractionInput {
  maze: MazeData;
  gadgets: GadgetsPublicState;
  player: Vec2 & { yaw: number };
  ray: LaserRay | null;
  fire: boolean;
  /** Action maintenue (hors casque). */
  actionHeld: boolean;
  hands: readonly WorldHand[];
  xrActive: boolean;
  dt: number;
  /** Partenaire IA : le coureur dicte en visant les chiffres. `null` à deux, où il parle. */
  dictation?: DictationTargets | null;
}

export interface DictationTargets {
  /** Chiffre visé sur l'écran verrouillé, dans le ciel. */
  skyDigit: number | null;
  /** La porte à code accepte une saisie. */
  vaultPlayable: boolean;
}

export interface GadgetInteractionResult {
  sends: { device: InteractDevice; value: number }[];
  /** Mécanisme à portée, pour l'aide à l'écran. */
  focus: InteractDevice | null;
  consumesFire: boolean;
  consumesUse: boolean;
  /** Angle de la main sur la manivelle, pour que la poignée la suive exactement. */
  crankHandAngle: number | null;
  /** Chiffre visé (ou `KEYPAD_CLEAR`), à surligner. */
  aimedDigit: number | null;
}

interface Target {
  device: 'crank' | 'breaker' | 'lever';
  mount: WallMount;
  y: number;
}

/** Axe horizontal du mur, vers la droite de qui lui fait face. */
export function mountRight(mount: WallMount): Vec2 {
  return { x: mount.nz, z: -mount.nx };
}

/** Touche visée sur la porte à code, ou `null` si le rayon passe à côté. */
export function keypadKeyAt(ray: LaserRay, front: WallMount): number | null {
  const facing = ray.dx * front.nx + ray.dz * front.nz;
  if (facing > -1e-6) return null;
  const length = Math.hypot(ray.dx, ray.dy, ray.dz);
  const t = ((front.x - ray.x) * front.nx + (front.z - ray.z) * front.nz) / facing;
  if (t <= 0 || t * length > KEYPAD_REACH) return null;
  const right = mountRight(front);
  const u = (ray.x + ray.dx * t - front.x) * right.x + (ray.z + ray.dz * t - front.z) * right.z;
  const v = ray.y + ray.dy * t - KEYPAD_Y;
  const col = Math.floor(u / KEYPAD_PITCH + 1.5);
  const row = Math.floor(2 - v / KEYPAD_PITCH);
  if (col < 0 || col > 2 || row < 0 || row > 3) return null;
  return KEYPAD_KEYS[row * 3 + col] ?? null;
}

/**
 * Traduit gestes VR et action maintenue en commandes sur les mécanismes.
 * Manette : saisir au grip puis tourner, lever ou tenir. À l'écran : regarder et maintenir l'action.
 */
export class GadgetInteraction {
  private grab: {
    hand: XRHandedness;
    device: Target['device'];
    startY: number;
    angle: number | null;
  } | null = null;
  private readonly gripDown = new Map<XRHandedness, boolean>();
  private turned = 0;
  private sendTimer = 0;
  private holdTime = 0;
  private leverWasHeld = false;

  update(input: GadgetInteractionInput): GadgetInteractionResult {
    const { maze, gadgets, player, dt } = input;
    const result: GadgetInteractionResult = {
      sends: [],
      focus: null,
      consumesFire: false,
      consumesUse: false,
      crankHandAngle: null,
      aimedDigit: this.findAimedDigit(input),
    };
    if (result.aimedDigit !== null && input.fire) {
      result.consumesFire = true;
      result.sends.push({ device: 'keypad', value: result.aimedDigit });
    }
    const layout = maze.gadgets;
    if (!layout) return result;

    if (layout.vault && !gadgets.vaultOpen) {
      // À deux, la plaque se lit seulement : le code se saisit sur le mobile.
      const { front } = layout.vault;
      if (Math.hypot(player.x - front.x, player.z - front.z) <= FOCUS_RANGE) result.focus = 'keypad';
    }

    const targets: Target[] = [];
    if (layout.crank) targets.push({ device: 'crank', mount: layout.crank, y: CRANK_Y });
    const breaker = layout.breakers[gadgets.breaker];
    if (gadgets.incident === 'blackout' && breaker) {
      targets.push({ device: 'breaker', mount: breaker, y: BREAKER_Y });
    }
    if (layout.gate && !gadgets.gateOpen) {
      targets.push({ device: 'lever', mount: layout.gate.lever, y: LEVER_Y });
    }
    const near = targets.filter(
      ({ mount }) => Math.hypot(player.x - mount.x, player.z - mount.z) <= FOCUS_RANGE,
    );

    const held = input.xrActive
      ? this.updateHands(input, near, result)
      : this.updateHeldAction(input, near, result);

    this.sendTimer += dt;
    if (this.sendTimer >= SEND_INTERVAL) {
      this.sendTimer = 0;
      if (Math.abs(this.turned) > 0.02) {
        result.sends.push({ device: 'crank', value: Math.abs(this.turned) });
        this.turned = 0;
      }
      if (held === 'lever') result.sends.push({ device: 'lever', value: 1 });
    }
    if (this.leverWasHeld && held !== 'lever') result.sends.push({ device: 'lever', value: 0 });
    this.leverWasHeld = held === 'lever';
    return result;
  }

  /** Chiffre visé par le fusil, là où un code est attendu. */
  private findAimedDigit({ maze, gadgets, player, ray, dictation }: GadgetInteractionInput): number | null {
    if (!dictation) return null;
    if (gadgets.lock) return dictation.skyDigit;
    const front = maze.gadgets?.vault?.front;
    if (!front || !ray || gadgets.vaultOpen || gadgets.incident === 'blackout') return null;
    if (!dictation.vaultPlayable) return null;
    if (Math.hypot(player.x - front.x, player.z - front.z) > FOCUS_RANGE) return null;
    return keypadKeyAt(ray, front);
  }

  private updateHeldAction(
    input: GadgetInteractionInput,
    near: readonly Target[],
    result: GadgetInteractionResult,
  ): Target['device'] | null {
    const { player, dt } = input;
    const forward = getForwardVector(player.yaw);
    const target = near.find(({ mount }) => {
      const dx = mount.x - player.x;
      const dz = mount.z - player.z;
      const dist = Math.max(0.01, Math.hypot(dx, dz));
      return (dx * forward.x + dz * forward.z) / dist >= FOCUS_MIN_DOT;
    });
    if (!target) {
      this.holdTime = 0;
      return null;
    }
    result.focus = target.device;
    result.consumesUse = true;
    if (!input.actionHeld) {
      this.holdTime = 0;
      return null;
    }
    if (target.device === 'crank') this.turned += HELD_CRANK_TURNS_PER_SEC * Math.PI * 2 * dt;
    if (target.device === 'breaker') {
      const before = this.holdTime;
      this.holdTime += dt;
      if (before < BREAKER_HOLD_SECONDS && this.holdTime >= BREAKER_HOLD_SECONDS) {
        result.sends.push({ device: 'breaker', value: 1 });
      }
    }
    return target.device;
  }

  private updateHands(
    input: GadgetInteractionInput,
    near: readonly Target[],
    result: GadgetInteractionResult,
  ): Target['device'] | null {
    const handle = ({ mount, y }: Target): Vec2 & { y: number } => ({
      x: mount.x + mount.nx * HANDLE_DEPTH,
      y,
      z: mount.z + mount.nz * HANDLE_DEPTH,
    });
    const distance = (hand: WorldHand, target: Target): number => {
      const p = handle(target);
      return Math.hypot(hand.x - p.x, hand.y - p.y, hand.z - p.z);
    };
    result.focus = near[0]?.device ?? result.focus;

    for (const hand of input.hands) {
      const grabbing = isHandGrabbing(hand);
      const pressed = grabbing && !this.gripDown.get(hand.hand);
      this.gripDown.set(hand.hand, grabbing);
      if (!pressed || this.grab) continue;
      const target = near.find((t) => distance(hand, t) <= GRAB_RADIUS);
      if (!target) continue;
      this.grab = { hand: hand.hand, device: target.device, startY: hand.y, angle: null };
      result.consumesUse = true;
    }

    const { grab } = this;
    if (!grab) return null;
    const hand = input.hands.find((h) => h.hand === grab.hand);
    const target = near.find((t) => t.device === grab.device);
    if (!hand || !isHandGrabbing(hand) || !target || distance(hand, target) > RELEASE_RADIUS) {
      this.grab = null;
      return null;
    }
    if (grab.device === 'crank') {
      const right = mountRight(target.mount);
      const u = (hand.x - target.mount.x) * right.x + (hand.z - target.mount.z) * right.z;
      const v = hand.y - target.y;
      // Trop près de l'axe, l'angle n'a plus de sens.
      if (Math.hypot(u, v) > 0.05) {
        const angle = Math.atan2(v, u);
        if (grab.angle !== null) this.turned += normalizeAngle(angle - grab.angle);
        grab.angle = angle;
      }
      result.crankHandAngle = grab.angle;
    }
    if (grab.device === 'breaker' && hand.y - grab.startY >= BREAKER_LIFT) {
      result.sends.push({ device: 'breaker', value: 1 });
      this.grab = null;
    }
    return grab.device;
  }
}
