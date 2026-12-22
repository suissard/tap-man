import type { Vec2 } from '../sim/types.ts';

/** Au-delà (m par frame), le saut vient d'un recentrage du tracking, pas du joueur. */
export const MAX_PHYSICAL_STEP_METERS = 0.5;

/** Convertit un vecteur horizontal du repère local du rig vers le monde. */
export function rotateByYaw(v: Vec2, yaw: number): Vec2 {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return { x: v.x * cos + v.z * sin, z: -v.x * sin + v.z * cos };
}

/** Position du rig plaçant la tête (à `headLocal` dans la pièce) sur `headWorld`. */
export function computeRigPosition(headWorld: Vec2, headLocal: Vec2, rigYaw: number): Vec2 {
  const rotated = rotateByYaw(headLocal, rigYaw);
  return { x: headWorld.x - rotated.x, z: headWorld.z - rotated.z };
}

/**
 * Transforme le déplacement réel du casque dans la pièce en déplacement monde.
 * Le joueur avance de ce delta (avec collisions) ; comme le rig est ensuite placé à
 * `joueur - tête`, il reste immobile et la vue suit exactement le mouvement de la tête.
 */
export class RoomScaleTracker {
  private previous: Vec2 | null = null;

  reset(): void {
    this.previous = null;
  }

  update(headLocal: Vec2 | null, rigYaw: number): Vec2 {
    const previous = this.previous;
    this.previous = headLocal ? { x: headLocal.x, z: headLocal.z } : null;
    if (!headLocal || !previous) return { x: 0, z: 0 };
    const delta = { x: headLocal.x - previous.x, z: headLocal.z - previous.z };
    if (Math.hypot(delta.x, delta.z) > MAX_PHYSICAL_STEP_METERS) return { x: 0, z: 0 };
    return rotateByYaw(delta, rigYaw);
  }
}
