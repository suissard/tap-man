import { describe, expect, it } from 'vitest';
import {
  CRUSH_RESPAWN_SECONDS,
  LIGHT_SECONDS,
  MAX_LIGHTS,
  FINGER_RADIUS,
  MAX_ENERGY,
  PLAYER_WALK_SPEED,
  CROUCH_SPEED_MULTIPLIER,
} from '../src/sim/constants.ts';
import { createSimState, handleFingerCommand, stepSimulation } from '../src/sim/engine.ts';
import { consumeHeldItem, findTeleportTarget } from '../src/sim/extras.ts';
import { LEVEL_GHOSTS } from '../src/sim/ghosts.ts';
import { gridToWorld, isWallAtCell, isWallAtWorld, worldToGrid } from '../src/sim/maze.ts';
import { stepPlayerMovement } from '../src/sim/player.ts';
import type { GhostKind, GhostState, SimState } from '../src/sim/types.ts';
import { hasLineOfSight } from '../src/sim/vision.ts';

const DT = 1 / 60;

/** Partie du premier niveau contenant les fantômes demandés, les autres étant retirés. */
function game(kinds: GhostKind[] = [], seed = 11): SimState {
  const level = LEVEL_GHOSTS.findIndex((present) => kinds.every((kind) => present.includes(kind))) + 1;
  const state = createSimState(seed, 1, level);
  state.status = 'playing';
  state.ghosts = state.ghosts.filter((g) => kinds.includes(g.kind));
  return state;
}

function ghost(state: SimState, kind: GhostKind): GhostState {
  const found = state.ghosts.find((g) => g.kind === kind);
  if (!found) throw new Error(`${kind} introuvable`);
  return found;
}

function run(state: SimState, seconds: number) {
  const events = [];
  for (let t = 0; t < seconds; t += DT) events.push(...stepSimulation(state, DT));
  return events;
}

function pressOn(state: SimState, target: { x: number; z: number }): void {
  handleFingerCommand(state, { type: 'down', x: target.x, z: target.z });
}

describe('Niveaux', () => {
  it('ajoute les fantômes par niveau, sur des cellules libres et distinctes', () => {
    for (const [i, kinds] of LEVEL_GHOSTS.entries()) {
      for (let seed = 0; seed < 40; seed += 1) {
        const state = createSimState(seed, 1, i + 1);
        expect(state.ghosts.map((g) => g.kind)).toEqual(kinds);
        expect(new Set(state.ghosts.map((g) => g.id)).size).toBe(kinds.length);
        expect(new Set(state.ghosts.map((g) => `${g.x}:${g.z}`)).size).toBe(kinds.length);
        expect(state.ghosts.some((g) => isWallAtWorld(state.maze, g.x, g.z))).toBe(false);
      }
    }
  });

  it('reste stable : aucun fantôme terrestre ne finit dans un mur en 20 s', () => {
    for (let seed = 0; seed < 10; seed += 1) {
      const state = createSimState(seed, 1, 1 + (seed % 5));
      state.status = 'playing';
      state.player.invincibleRemaining = 1e9;
      run(state, 20);
      for (const g of state.ghosts) {
        expect(Number.isFinite(g.x) && Number.isFinite(g.z)).toBe(true);
        if (g.kind !== 'specter') expect(isWallAtWorld(state.maze, g.x, g.z)).toBe(false);
      }
    }
  });
});

describe('Rampant, Électrique et Spectre', () => {
  it('le doigt barre le passage à tous, Rampant et Électrique compris', () => {
    for (const kind of ['crawler', 'electric'] as const) {
      const state = game([kind]);
      const g = ghost(state, kind);
      state.finger = { ...state.finger, phase: 'active', x: g.x + 1.2, z: g.z };
      stepSimulation(state, DT);
      expect(g.pinned).toBe(true);
    }
  });

  it('tout fantôme sous le doigt meurt et réapparaît à son point de départ', () => {
    const kinds = ['stalker', 'shy', 'crawler', 'electric', 'specter', 'blind', 'mimic', 'thief'] as const;
    for (const kind of kinds) {
      const state = game([kind]);
      const g = ghost(state, kind);
      run(state, 1.5);
      // Même paralysé par le fusil.
      g.stunRemaining = 2;
      Object.assign(state.finger, { phase: 'telegraph', telegraphElapsed: 0.399, x: g.x + 0.5, z: g.z });
      expect(stepSimulation(state, DT)).toContainEqual({ type: 'ghost_popped', ghostId: g.id });
      expect(g).toMatchObject({ mood: 'gone', x: g.homeX, z: g.homeZ });
      // Écraser l'Électrique coûte la décharge.
      expect(state.extras.touchDisabled > 0).toBe(kind === 'electric');
      state.finger.phase = 'idle';
      run(state, CRUSH_RESPAWN_SECONDS + 0.1);
      expect(g.mood).not.toBe('gone');
    }
  });

  it('le doigt déjà posé tue aussi le fantôme sur lequel on le glisse', () => {
    const state = game(['stalker']);
    const g = ghost(state, 'stalker');
    state.finger = { ...state.finger, phase: 'active', x: g.x, z: g.z };
    expect(stepSimulation(state, DT)).toContainEqual({ type: 'ghost_popped', ghostId: 'stalker' });
  });

  it('l’Électrique touché désactive le tactile pendant 3 s', () => {
    const state = game(['electric']);
    const electric = ghost(state, 'electric');
    state.finger = { ...state.finger, phase: 'active', x: electric.x + 1.2, z: electric.z };
    const events = stepSimulation(state, DT);
    expect(events).toContainEqual({ type: 'finger_shock' });
    expect(state.finger.phase).toBe('idle');
    pressOn(state, state.player);
    expect(state.finger.phase).toBe('idle');
    run(state, 3.1);
    pressOn(state, state.player);
    expect(state.finger.phase).toBe('telegraph');
  });

  it('le Spectre traverse les murs en ligne droite mais bute contre le doigt', () => {
    const state = game(['specter']);
    const specter = ghost(state, 'specter');
    const d0 = Math.hypot(specter.x - state.player.x, specter.z - state.player.z);
    run(state, 2);
    const d1 = Math.hypot(specter.x - state.player.x, specter.z - state.player.z);
    expect(d0 - d1).toBeCloseTo(2.6, 1);
    state.finger = { ...state.finger, phase: 'active', x: specter.x + 1.1, z: specter.z };
    const at = { x: specter.x, z: specter.z };
    run(state, 0.5);
    expect({ x: specter.x, z: specter.z }).toEqual(at);
  });
});

describe('Colonnes de lumière et doigt', () => {
  /** Couloir droit d'au moins `count` cases, loin du joueur. */
  function corridor(state: SimState, count: number) {
    const { maze } = state;
    for (let row = 1; row < maze.rows; row += 1) {
      for (let col = 1; col + count < maze.cols; col += 1) {
        const cells = Array.from({ length: count }, (_, i) => col + i);
        if (cells.some((c) => isWallAtCell(maze, c, row))) continue;
        const points = cells.map((c) => gridToWorld(c, row));
        if (points.every((p) => Math.hypot(p.x - state.player.x, p.z - state.player.z) > 4)) return points;
      }
    }
    throw new Error('Couloir introuvable');
  }

  it('poser le doigt éclaire la case, qui s’estompe puis s’éteint ; relâché tôt, rien ne tombe', () => {
    const state = game();
    const [cell] = corridor(state, 1);
    if (!cell) throw new Error('Case absente');
    pressOn(state, { x: cell.x + 0.4, z: cell.z - 0.3 });
    expect(state.extras.lights).toEqual([{ ...cell, remaining: LIGHT_SECONDS }]);
    run(state, 0.1);
    expect(state.finger.energy).toBeLessThan(MAX_ENERGY);
    handleFingerCommand(state, { type: 'up', x: 0, z: 0 });
    expect(state.finger).toMatchObject({ phase: 'idle' });
    expect(state.finger.energy).toBeCloseTo(MAX_ENERGY, 5);
    run(state, LIGHT_SECONDS / 2);
    expect(state.extras.lights[0]?.remaining).toBeCloseTo(LIGHT_SECONDS / 2 - 0.1, 1);
    run(state, LIGHT_SECONDS / 2);
    expect(state.extras.lights).toEqual([]);
  });

  it('glisser avant l’impact trace un chemin sans trou et sans faire tomber le doigt', () => {
    const state = game();
    const path = corridor(state, 4);
    const [start, , , end] = path;
    if (!start || !end) throw new Error('Chemin absent');
    pressOn(state, start);
    run(state, 0.05);
    handleFingerCommand(state, { type: 'move', x: end.x, z: end.z });
    expect(state.finger.phase).toBe('idle');
    expect(state.finger.energy).toBeCloseTo(MAX_ENERGY, 1);
    expect(state.extras.lights.map(({ x, z }) => ({ x, z }))).toEqual(path);
    run(state, 1);
    expect(state.finger.phase).toBe('idle');
  });

  it('éclaire même en surchauffe, mais pas quand le tactile est coupé', () => {
    const state = game();
    const [a, b] = corridor(state, 2);
    if (!a || !b) throw new Error('Cases absentes');
    Object.assign(state.finger, { phase: 'overheated', overheatRemaining: 4 });
    pressOn(state, a);
    expect(state.extras.lights).toHaveLength(1);
    expect(state.finger.phase).toBe('overheated');
    state.extras.touchDisabled = 3;
    pressOn(state, b);
    expect(state.extras.lights).toHaveLength(1);
  });

  it('borne le nombre de colonnes', () => {
    const state = game();
    const { maze } = state;
    for (let row = 1; row < maze.rows - 1; row += 1) {
      for (let col = 1; col < maze.cols - 1; col += 1) {
        pressOn(state, gridToWorld(col, row));
        handleFingerCommand(state, { type: 'up', x: 0, z: 0 });
      }
    }
    expect(state.extras.lights).toHaveLength(MAX_LIGHTS);
  });

  it('glisser le doigt actif par-dessus un mur relance le préavis, qui n’est plus un tracé', () => {
    const state = game();
    const [a] = corridor(state, 1);
    if (!a) throw new Error('Case absente');
    pressOn(state, a);
    run(state, 0.5);
    expect(state.finger.phase).toBe('active');
    handleFingerCommand(state, { type: 'move', x: a.x + 0.1, z: a.z });
    expect(state.finger.phase).toBe('active');
    const exit = state.pellets.find((p) => !hasLineOfSight(state.maze, a, p));
    if (!exit) throw new Error('Case masquée introuvable');
    handleFingerCommand(state, { type: 'move', x: exit.x, z: exit.z });
    expect(state.finger).toMatchObject({ phase: 'telegraph', telegraphElapsed: 0, x: exit.x });
    handleFingerCommand(state, { type: 'move', x: exit.x + 0.05, z: exit.z });
    expect(state.finger.phase).toBe('telegraph');
  });

  it('le doigt attend au-dessus du joueur et ne tombe qu’une fois la place libre', () => {
    const state = game();
    pressOn(state, state.player);
    run(state, 1);
    expect(state.finger.phase).toBe('telegraph');
    state.player.x += 100;
    run(state, 0.05);
    expect(state.finger.phase).toBe('active');
  });

  it('le doigt posé ne peut pas être poussé dans le joueur', () => {
    const state = game();
    state.finger = { ...state.finger, phase: 'active', x: state.player.x, z: state.player.z + 1.3 };
    handleFingerCommand(state, { type: 'move', x: state.player.x, z: state.player.z });
    expect(state.finger).toMatchObject({ phase: 'active', z: state.player.z + 1.3 });
  });

  it('un joueur chevauchant le doigt peut s’en écarter, pas le traverser, et n’est jamais éjecté', () => {
    const state = game();
    const input = { moveForward: 0, moveRight: 0, yaw: 0, headHeight: 1.65 };
    const speeds = [0, Math.PI / 2, Math.PI, -Math.PI / 2].map((yaw) => {
      // Doigt légèrement devant ou derrière le joueur, dans l'axe de sa marche.
      const [ahead, behind] = [0.3, -0.3].map((d) => {
        const finger = {
          ...state.finger,
          phase: 'active' as const,
          x: state.player.x - Math.sin(yaw) * d,
          z: state.player.z - Math.cos(yaw) * d,
        };
        const still = stepPlayerMovement(state.player, input, state.maze, finger, DT);
        expect(still).toMatchObject({ x: state.player.x, z: state.player.z });
        const p = stepPlayerMovement(state.player, { ...input, moveForward: 1, yaw }, state.maze, finger, DT);
        return Math.hypot(p.x - state.player.x, p.z - state.player.z);
      });
      expect(ahead).toBe(0);
      return behind ?? 0;
    });
    expect(Math.max(...speeds)).toBeCloseTo(PLAYER_WALK_SPEED * CROUCH_SPEED_MULTIPLIER * DT, 5);
  });
});

describe('Bonus', () => {
  function giveBonus(state: SimState, kind: 'power' | 'titan' | 'xray' | 'decoy' | 'teleporter') {
    state.extras.bonus = { kind, x: state.player.x, z: state.player.z, remaining: 10 };
    return stepSimulation(state, DT);
  }

  it('apparaît après 12 s sur une cellule libre puis disparaît s’il est ignoré', () => {
    const state = game();
    run(state, 11.5);
    expect(state.extras.bonus).toBeNull();
    run(state, 1);
    const bonus = state.extras.bonus;
    expect(bonus).not.toBeNull();
    if (bonus) expect(isWallAtWorld(state.maze, bonus.x, bonus.z)).toBe(false);
    run(state, 26);
    expect(state.extras.bonus).toBeNull();
  });

  it('Super-Gomme : le fantôme touché rentre chez lui sans coûter de vie', () => {
    const state = game(['stalker']);
    const stalker = ghost(state, 'stalker');
    expect(giveBonus(state, 'power')).toContainEqual({ type: 'bonus_collected', kind: 'power' });
    state.finger.energy = 50;
    stalker.x = state.player.x;
    stalker.z = state.player.z;
    expect(stepSimulation(state, DT)).toContainEqual({ type: 'ghost_eaten', ghostId: 'stalker' });
    expect({ x: stalker.x, z: stalker.z }).toEqual({ x: stalker.homeX, z: stalker.homeZ });
    expect(state.player.lives).toBe(3);
    expect(state.finger.energy).toBeGreaterThan(60);
  });

  it('Doigt Titanesque : rayon doublé et énergie gratuite, puis retour à la normale', () => {
    const state = game();
    giveBonus(state, 'titan');
    pressOn(state, gridToWorld(state.maze.exitCell.col, state.maze.exitCell.row));
    run(state, 5);
    expect(state.finger.radius).toBe(FINGER_RADIUS * 2);
    expect(state.finger.energy).toBe(MAX_ENERGY);
    run(state, 5.1);
    expect(state.finger.radius).toBe(FINGER_RADIUS);
  });

  it('le leurre attire puis aveugle les fantômes proches, inoffensifs pendant ce temps', () => {
    const state = game(['stalker']);
    giveBonus(state, 'decoy');
    expect(state.extras.heldItem).toBe('decoy');
    expect(consumeHeldItem(state, 0)).toBe('decoy');
    const decoy = state.extras.decoy;
    if (!decoy) throw new Error('Leurre absent');
    expect(isWallAtWorld(state.maze, decoy.x, decoy.z)).toBe(false);
    const stalker = ghost(state, 'stalker');
    decoy.remaining = 0.01;
    stalker.x = state.player.x;
    stalker.z = state.player.z;
    decoy.x = state.player.x;
    decoy.z = state.player.z;
    run(state, 1);
    expect(stalker.stunRemaining).toBeGreaterThan(0);
    expect(state.player.lives).toBe(3);
  });

  it('le téléporteur traverse le mur en face, change d’époque, et n’est pas gaspillé', () => {
    let crossed = 0;
    for (let seed = 0; seed < 30; seed += 1) {
      const state = game([], seed);
      for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        state.extras.heldItem = 'teleporter';
        const target = findTeleportTarget(state, yaw);
        const epoch = state.poseEpoch;
        const used = consumeHeldItem(state, yaw);
        if (!target) {
          expect(used).toBeNull();
          expect(state.extras.heldItem).toBe('teleporter');
          continue;
        }
        crossed += 1;
        expect(used).toBe('teleporter');
        expect(state.poseEpoch).toBe(epoch + 1);
        const cell = worldToGrid(state.player.x, state.player.z);
        expect(isWallAtCell(state.maze, cell.col, cell.row)).toBe(false);
      }
    }
    expect(crossed).toBeGreaterThan(5);
  });
});
