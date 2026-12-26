import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { decodeProtocolMessage, encodeProtocolMessage, PROTOCOL_VERSION } from '../src/net/protocol.ts';
import { LASER_STUN_SECONDS } from '../src/sim/constants.ts';
import { createSimState, stepSimulation } from '../src/sim/engine.ts';
import { castLaser, fireLaser, type LaserRay } from '../src/sim/laser.ts';
import type { GhostState, SimState } from '../src/sim/types.ts';
import { computeCameraRay, computeControllerRay } from '../src/ingame/aim.ts';
import { WebXrInputAdapter } from '../src/ingame/input/webxr.ts';

/** Arène ouverte de 15×15 cellules, un seul Traqueur 6 m devant le joueur (vers -Z). */
function arena(): { state: SimState; ghost: GhostState; ray: LaserRay } {
  const state = createSimState(7);
  const { maze } = state;
  maze.cells = maze.cells.map((_, i) => {
    const col = i % maze.cols;
    const row = Math.floor(i / maze.cols);
    return col === 0 || row === 0 || col === maze.cols - 1 || row === maze.rows - 1 ? 1 : 0;
  });
  state.status = 'playing';
  state.pellets = [];
  Object.assign(state.player, { x: 15, z: 21, yaw: 0 });
  const ghost: GhostState = { id: 'stalker', kind: 'stalker', x: 15, z: 15, pinned: false, frozen: false };
  state.ghosts = [ghost];
  state.extras.ammo = 5;
  return { state, ghost, ray: computeCameraRay(15, 1.65, 21, 0, 0) };
}

describe('Munitions', () => {
  it('donne une munition par pastille ramassée', () => {
    const { state } = arena();
    state.extras.ammo = 0;
    state.pellets = [
      { x: 15, z: 21, collected: false },
      { x: 15.2, z: 21, collected: false },
      { x: 3, z: 3, collected: false },
    ];
    stepSimulation(state, 1 / 60);
    expect(state.extras.ammo).toBe(2);
  });

  it('consomme une munition même en cas de tir manqué et refuse de tirer à vide', () => {
    const { state, ghost, ray } = arena();
    state.extras.ammo = 1;
    expect(fireLaser(state, { ...ray, dx: 1, dz: 0 })?.ghostId).toBeNull();
    expect(state.extras.ammo).toBe(0);
    expect(fireLaser(state, ray)).toBeNull();
    expect(ghost.stunRemaining ?? 0).toBe(0);
  });

  it('refuse un tir hors partie ou un rayon invalide sans rien consommer', () => {
    const { state, ray } = arena();
    expect(fireLaser(state, { ...ray, dx: Number.NaN })).toBeNull();
    expect(fireLaser(state, { ...ray, dx: 0, dy: 0, dz: 0 })).toBeNull();
    state.status = 'waiting';
    expect(fireLaser(state, ray)).toBeNull();
    expect(state.extras.ammo).toBe(5);
  });
});

describe('Immobilisation', () => {
  it('immobilise 3 s et cumule les tirs enchaînés', () => {
    const { state, ghost, ray } = arena();
    fireLaser(state, ray);
    expect(ghost.stunRemaining).toBe(LASER_STUN_SECONDS);
    fireLaser(state, ray);
    fireLaser(state, ray);
    expect(ghost.stunRemaining).toBe(9);

    for (let i = 0; i < 8.5 * 60; i += 1) stepSimulation(state, 1 / 60);
    expect(ghost.z).toBe(15);
    for (let i = 0; i < 60; i += 1) stepSimulation(state, 1 / 60);
    expect(ghost.z).toBeGreaterThan(15);
  });

  it('ne touche que le premier fantôme et s’arrête aux murs', () => {
    const { state, ghost, ray } = arena();
    const near: GhostState = { ...ghost, id: 'near', z: 18 };
    state.ghosts.push(near);
    expect(castLaser(state.maze, state.player, ray, state.ghosts)?.ghostId).toBe('near');
    // Mur en z = 16..18, entre le joueur et les fantômes.
    near.z = 15;
    state.maze.cells[8 * state.maze.cols + 7] = 1;
    const impact = castLaser(state.maze, state.player, ray, state.ghosts);
    expect(impact?.ghostId).toBeNull();
    expect(impact?.z).toBeCloseTo(18, 1);
  });

  it('tient compte de la hauteur : trop haut manque, et le Rampant demande de viser bas', () => {
    const { state, ghost, ray } = arena();
    const cast = (r: LaserRay) => castLaser(state.maze, state.player, r, state.ghosts)?.ghostId;
    expect(cast(computeCameraRay(15, 1.65, 21, 0, 0.3))).toBeNull();
    ghost.kind = 'crawler';
    expect(cast(ray)).toBeNull();
    expect(cast(computeCameraRay(15, 1.65, 21, 0, -0.2))).toBe('stalker');
  });

  it('ne laisse pas tirer à travers un mur en y enfonçant la manette', () => {
    const { state, ghost } = arena();
    state.maze.cells[9 * state.maze.cols + 7] = 1; // z = 18..20
    ghost.z = 16;
    const through = { x: 15, y: 1.2, z: 17.9, dx: 0, dy: 0, dz: -1 };
    state.player.z = 20.4;
    expect(castLaser(state.maze, state.player, through, state.ghosts)?.ghostId).toBeNull();
  });
});

describe('Visée', () => {
  it('oriente le rayon de la manette comme Three.js, rotation du rig comprise', () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.4, 0.7, 0.2, 'YXZ'));
    const aim = { hand: 'right' as const, x: 0.3, y: 1.2, z: -0.4, qx: q.x, qy: q.y, qz: q.z, qw: q.w };
    const rig = new THREE.Group();
    rig.position.set(5, 0, 8);
    rig.rotation.y = 1.1;
    rig.updateMatrixWorld();
    const origin = rig.localToWorld(new THREE.Vector3(0.3, 1.2, -0.4));
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q).applyQuaternion(rig.quaternion);
    const ray = computeControllerRay(aim, 5, 8, 1.1);
    [origin.x, origin.y, origin.z, dir.x, dir.y, dir.z].forEach((expected, i) => {
      expect([ray.x, ray.y, ray.z, ray.dx, ray.dy, ray.dz][i]).toBeCloseTo(expected, 6);
    });
  });

  it('tire avec la main armée et change de main avec l’autre gâchette', () => {
    const source = (handedness: string) => ({
      handedness,
      targetRaySpace: handedness,
      gamepad: { axes: [0, 0, 0, 0], buttons: [{ pressed: false }] },
    });
    const [left, right] = [source('left'), source('right')];
    const pose = { transform: { position: { x: 0, y: 1, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } };
    const frame = { getViewerPose: () => pose, getPose: () => pose } as unknown as XRFrame;
    const adapter = new WebXrInputAdapter({
      xr: { getSession: () => ({ inputSources: [left, right] }), getReferenceSpace: () => ({}) },
    } as unknown as THREE.WebGLRenderer);
    const press = (s: typeof left, pressed: boolean) => {
      s.gamepad.buttons[0] = { pressed };
      return adapter.sample(0.016, 1.65, frame);
    };
    expect(press(right, true)).toMatchObject({ firePressed: true, aim: { hand: 'right' } });
    expect(press(right, true).firePressed).toBe(false);
    expect(press(left, true)).toMatchObject({ firePressed: false, aim: { hand: 'left' } });
    press(left, false);
    expect(press(left, true).firePressed).toBe(true);
  });
});

describe('Message de tir', () => {
  it('fait l’aller-retour et rejette une valeur manquante', () => {
    const msg = { v: PROTOCOL_VERSION as typeof PROTOCOL_VERSION, t: 'fire' as const, roundId: 1, x: 1, y: 1.6, z: 2, dx: 0, dy: 0, dz: -1 };
    expect(decodeProtocolMessage(encodeProtocolMessage(msg))).toEqual(msg);
    const broken = new TextEncoder().encode(JSON.stringify({ ...msg, dz: null }));
    expect(decodeProtocolMessage(broken)).toBeNull();
  });
});
