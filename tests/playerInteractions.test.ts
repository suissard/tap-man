import { describe, expect, it } from 'vitest';
import { FULL_PLAN } from './helpers/levels.ts';
import { PlayerInteractions, type InteractionWorld } from '../src/ingame/PlayerInteractions.ts';
import { actionButtonLabel, gadgetHint } from '../src/ingame/controlHints.ts';
import { verticalFov } from '../src/ingame/InGameScene.ts';
import type { PlayerInputFrame } from '../src/ingame/input/types.ts';
import { applyHostSnapshot, buildHostSnapshot } from '../src/net/protocol.ts';
import { createSimState } from '../src/sim/engine.ts';
import type { SimState } from '../src/sim/types.ts';

function frame(patch: Partial<PlayerInputFrame> = {}): PlayerInputFrame {
  return {
    moveForward: 0,
    moveRight: 0,
    yaw: 0,
    headLocalYaw: 0,
    camLocalX: 0,
    camLocalZ: 0,
    hasValidXrPose: false,
    pitch: 0,
    headHeight: 1.65,
    headsetResting: false,
    confirmPressed: false,
    firePressed: false,
    actionPressed: false,
    actionHeld: false,
    aim: null,
    calibratePressed: false,
    comfortCyclePressed: false,
    recenterPressed: false,
    snapTurnDelta: 0,
    xrActive: false,
    ...patch,
  };
}

function game(): SimState {
  const state = createSimState(3, 1, undefined, FULL_PLAN);
  state.status = 'playing';
  state.ghosts = [];
  return state;
}

function worldOf(state: SimState, playing = true): InteractionWorld {
  const snapshot = applyHostSnapshot(
    buildHostSnapshot(state, 1, false, 1),
    state.maze.pelletCells.length,
  );
  return { maze: state.maze, player: state.player, snapshot, playing, rig: { x: 0, z: 0, yaw: 0 } };
}

/** Place le joueur face à la manivelle. */
function faceCrank(state: SimState): void {
  const crank = state.maze.gadgets?.crank;
  if (!crank) throw new Error('Manivelle absente');
  state.player.x = crank.x + crank.nx;
  state.player.z = crank.z + crank.nz;
  state.player.yaw = Math.atan2(crank.nx, crank.nz);
}

describe('Règles d’interaction communes', () => {
  it('l’action va au mécanisme regardé plutôt qu’à l’objet tenu', () => {
    const state = game();
    state.extras.heldItem = 'decoy';
    faceCrank(state);
    const rules = new PlayerInteractions();
    let sent = 0;
    for (let i = 0; i < 30; i += 1) {
      const input = frame({ actionPressed: i === 0, actionHeld: true });
      const action = rules.resolveAction(input, worldOf(state), 1 / 60);
      expect(action.useItem).toBe(false);
      expect(action.target).toEqual({ kind: 'gadget', device: 'crank' });
      sent += action.gestures.length;
    }
    expect(sent).toBeGreaterThan(0);
  });

  it('dos au mécanisme, l’action utilise l’objet tenu ; sans objet, rien', () => {
    const state = game();
    faceCrank(state);
    state.player.yaw += Math.PI;
    const rules = new PlayerInteractions();
    const input = frame({ actionPressed: true });
    expect(rules.resolveAction(input, worldOf(state), 1 / 60)).toMatchObject({
      useItem: false,
      target: null,
    });
    state.extras.heldItem = 'teleporter';
    const action = rules.resolveAction(input, worldOf(state), 1 / 60);
    expect(action.useItem).toBe(true);
    expect(actionButtonLabel(action.target)).toBe('Téléporteur');
    // Pendant le calibrage du casque ou hors partie, la commande ne joue pas.
    expect(rules.resolveAction(input, worldOf(state), 1 / 60, true).useItem).toBe(false);
    expect(rules.resolveAction(input, worldOf(state, false), 1 / 60).useItem).toBe(false);
  });

  it('le tir exige une munition et une partie en cours', () => {
    const state = game();
    const rules = new PlayerInteractions();
    const shot = (playing = true) =>
      rules.resolveShot(frame({ firePressed: true }), worldOf(state, playing), true).outcome;
    state.extras.ammo = 0;
    expect(shot()).toBe('empty');
    state.extras.ammo = 1;
    expect(shot()).toBe('fired');
    expect(shot(false)).toBe('none');
    expect(rules.resolveShot(frame(), worldOf(state), false).outcome).toBe('none');
  });
});

describe('Adaptation à l’appareil', () => {
  it('nomme la commande du moyen de contrôle utilisé', () => {
    expect(gadgetHint('crank', 'keyboard')).toContain('clic droit');
    expect(gadgetHint('crank', 'touch')).toContain('bouton');
    expect(gadgetHint('crank', 'xr')).toContain('grip');
  });

  it('élargit le champ de vision en portrait seulement', () => {
    expect(verticalFov(16 / 9)).toBe(75);
    expect(verticalFov(390 / 844)).toBe(95);
  });
});
