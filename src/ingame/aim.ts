import type { LaserRay } from '../sim/laser.ts';

/** Pose de visée d'une manette (`targetRaySpace`) dans le repère du rig. */
export interface ControllerAim {
  hand: XRHandedness;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

/** Rayon partant de l'œil vers le centre de l'écran (simulateur bureau). */
export function computeCameraRay(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
): LaserRay {
  return {
    x,
    y,
    z,
    dx: -Math.sin(yaw) * Math.cos(pitch),
    dy: Math.sin(pitch),
    dz: -Math.cos(yaw) * Math.cos(pitch),
  };
}

/** Rayon monde du fusil tenu par la manette, une fois appliqués position et rotation du rig. */
export function computeControllerRay(
  aim: ControllerAim,
  rigX: number,
  rigZ: number,
  rigYaw: number,
): LaserRay {
  const { qx, qy, qz, qw } = aim;
  // Axe -Z local tourné par le quaternion de la manette.
  const lx = -2 * (qx * qz + qw * qy);
  const ly = -2 * (qy * qz - qw * qx);
  const lz = -(1 - 2 * (qx * qx + qy * qy));
  const cos = Math.cos(rigYaw);
  const sin = Math.sin(rigYaw);
  return {
    x: rigX + aim.x * cos + aim.z * sin,
    y: aim.y,
    z: rigZ - aim.x * sin + aim.z * cos,
    dx: lx * cos + lz * sin,
    dy: ly,
    dz: -lx * sin + lz * cos,
  };
}

/** Position du repère du rig (main, manette) ramenée dans le monde. */
export function rigToWorld(
  local: { x: number; z: number },
  rigX: number,
  rigZ: number,
  rigYaw: number,
): { x: number; z: number } {
  const cos = Math.cos(rigYaw);
  const sin = Math.sin(rigYaw);
  return {
    x: rigX + local.x * cos + local.z * sin,
    z: rigZ - local.x * sin + local.z * cos,
  };
}
