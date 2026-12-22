import { describe, expect, it } from 'vitest';
import { createSimState } from '../src/sim/engine.ts';
import { gridToWorld } from '../src/sim/maze.ts';
import { findShortestPath } from '../src/sim/pathfinding.ts';
import { RemotePoseGate } from '../src/sim/poseGate.ts';
import type { RemotePlayerPose, SimState } from '../src/sim/types.ts';
import { normalizeAngle } from '../src/sim/vision.ts';

function playing(seed = 7): SimState {
  const state = createSimState(seed);
  state.status = 'playing';
  return state;
}

function poseAt(state: SimState, x: number, z: number): RemotePlayerPose {
  return { ...state.player, x, z };
}

/** Points d'un trajet praticable partant du joueur, une cellule (2 m) à la fois. */
function walkPath(state: SimState): { x: number; z: number }[] {
  return findShortestPath(state.maze, state.maze.playerSpawn, state.maze.exitCell).map((c) =>
    gridToWorld(c.col, c.row, state.maze.cellSize),
  );
}

describe('RemotePoseGate — resynchronisation hôte / client', () => {
  it('rattrape sans correction un joueur ayant continué à marcher pendant une coupure', () => {
    const state = playing();
    const gate = new RemotePoseGate();
    const path = walkPath(state);
    expect(gate.submit(state, poseAt(state, state.player.x, state.player.z), 0, 0)).toBe('accepted');
    // 1,6 s de coupure à 3,8 m/s : environ 3 cellules, virages compris.
    const after = path[3] as { x: number; z: number };
    expect(gate.submit(state, poseAt(state, after.x, after.z), 0, 1600)).toBe('accepted');
    expect(state.player.x).toBeCloseTo(after.x, 5);
    expect(state.poseEpoch).toBe(0);
  });

  it('impose la position hôte après des rejets répétés, puis repart de la nouvelle époque', () => {
    const state = playing();
    const gate = new RemotePoseGate();
    const start = { x: state.player.x, z: state.player.z };
    const far = walkPath(state).at(-1) as { x: number; z: number };
    let nowMs = 0;
    let verdict = gate.submit(state, poseAt(state, start.x, start.z), 0, nowMs);
    for (let i = 0; i < 30 && verdict !== 'corrected'; i += 1) {
      nowMs += 33;
      verdict = gate.submit(state, poseAt(state, far.x, far.z), 0, nowMs);
    }
    expect(verdict).toBe('corrected');
    expect(state.poseEpoch).toBe(1);
    expect(state.player.x).toBe(start.x);
    // Les poses encore en vol portent l'ancienne époque : ignorées sans nouvelle correction.
    expect(gate.submit(state, poseAt(state, far.x, far.z), 0, nowMs + 33)).toBe('stale');
    expect(gate.submit(state, poseAt(state, start.x, start.z), 1, nowMs + 66)).toBe('accepted');
  });

  it('refuse un déplacement durablement plus rapide que la marche', () => {
    const state = playing();
    const gate = new RemotePoseGate();
    const path = walkPath(state);
    const verdicts = path
      .slice(0, 12)
      .map((p, i) => gate.submit(state, poseAt(state, p.x, p.z), 0, i * 100));
    expect(verdicts).toContain('rejected');
  });

  it('normalise en temps constant les angles extrêmes ou non finis', () => {
    expect(Math.abs(normalizeAngle(1e300))).toBeLessThanOrEqual(Math.PI);
    expect(normalizeAngle(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 6);
    expect(normalizeAngle(-Math.PI - 0.1)).toBeCloseTo(Math.PI - 0.1, 6);
  });
});
