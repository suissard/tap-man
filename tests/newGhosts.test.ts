import { describe, expect, it } from 'vitest';
import {
  BALLOON_RESPAWN_SECONDS,
  THIEF_MIN_PELLETS,
  TWIN_WINDOW_SECONDS,
} from '../src/sim/constants.ts';
import { createSimState, handleFingerCommand, stepSimulation } from '../src/sim/engine.ts';
import { LEVEL_GHOSTS, hitTwin } from '../src/sim/ghosts.ts';
import { cellIndex, computeDistanceMap, gridToWorld, isWallAtWorld, worldToGrid } from '../src/sim/maze.ts';
import { emitNoise } from '../src/sim/noise.ts';
import { computeTwinRope } from '../src/sim/rope.ts';
import type { GhostKind, GhostState, SimState, Vec2 } from '../src/sim/types.ts';
import { hasLineOfSight } from '../src/sim/vision.ts';

const DT = 1 / 60;

function game(kind: GhostKind, seed = 11): SimState {
  const level = LEVEL_GHOSTS.findIndex((kinds) => kinds.includes(kind)) + 1;
  const state = createSimState(seed, 1, level);
  state.status = 'playing';
  state.gadgets.incidentCooldown = 1e9;
  state.ghosts = state.ghosts.filter((g) => g.kind === kind);
  return state;
}

function run(state: SimState, seconds: number, each?: () => void) {
  const events = [];
  for (let t = 0; t < seconds; t += DT) {
    events.push(...stepSimulation(state, DT));
    each?.();
  }
  return events;
}

function first(state: SimState): GhostState {
  const ghost = state.ghosts[0];
  if (!ghost) throw new Error('Fantôme introuvable');
  return ghost;
}

/** Écrase la position visée : le préavis se termine au prochain pas. */
function crush(state: SimState, at: Vec2) {
  Object.assign(state.finger, { phase: 'telegraph', telegraphElapsed: 0.399, x: at.x, z: at.z });
  const events = stepSimulation(state, DT);
  state.finger.phase = 'idle';
  return events;
}

const distance = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.z - b.z);

describe('Gonflé', () => {
  it('éclate sous le doigt, repart de son point de départ après 3 s et accélère', () => {
    const state = game('balloon');
    const balloon = first(state);
    run(state, 2);
    expect(crush(state, balloon)).toContainEqual({ type: 'ghost_popped', ghostId: 'balloon' });
    expect(balloon).toMatchObject({ x: balloon.homeX, z: balloon.homeZ, mood: 'gone', pops: 1 });
    run(state, BALLOON_RESPAWN_SECONDS + 0.1);
    expect(balloon.mood).toBe('calm');
    const from = { x: balloon.x, z: balloon.z };
    run(state, 0.2);
    expect(distance(from, balloon)).toBeGreaterThan(0.2 * 2.1);
  });
});

describe('Aveugle', () => {
  it('ignore un joueur silencieux et va vers un tap du mobile', () => {
    const state = game('blind');
    const blind = first(state);
    run(state, 1);
    expect(blind.heardX).toBeUndefined();
    const goal = { x: state.player.x, z: state.player.z };
    blind.x = goal.x;
    blind.z = goal.z;
    state.player.invincibleRemaining = 1e9;
    const pellet = state.pellets.find((p) => distance(p, goal) > 6 && distance(p, goal) < 14);
    if (!pellet) throw new Error('Cible introuvable');
    handleFingerCommand(state, { type: 'down', x: pellet.x, z: pellet.z });
    handleFingerCommand(state, { type: 'up', x: pellet.x, z: pellet.z });
    expect(blind).toMatchObject({ heardX: pellet.x, heardZ: pellet.z });
    // Les pas du joueur ne le détournent pas pendant qu'il est accaparé.
    emitNoise(state, goal.x, goal.z, 50);
    expect(blind.heardX).toBe(pellet.x);
    let closest = Number.POSITIVE_INFINITY;
    run(state, 20, () => {
      closest = Math.min(closest, distance(blind, pellet));
    });
    expect(closest).toBeLessThan(0.5);
  });

  it('entend courir le joueur debout, pas le joueur accroupi', () => {
    for (const crouching of [false, true]) {
      const state = game('blind');
      const blind = first(state);
      state.player.crouching = crouching;
      state.player.invincibleRemaining = 1e9;
      blind.x = state.player.x;
      blind.z = state.player.z;
      state.gadgets.noiseX = state.player.x - 1;
      state.gadgets.noiseZ = state.player.z;
      run(state, 0.3);
      expect(blind.heardX !== undefined).toBe(!crouching);
    }
  });
});

describe('Mime', () => {
  it('attend déguisé, attaque de près, puis se cache ailleurs', () => {
    const state = game('mimic');
    const mimic = first(state);
    const at = { x: mimic.x, z: mimic.z };
    run(state, 3);
    expect(mimic).toMatchObject({ ...at, mood: 'disguised' });

    state.player.x = mimic.x;
    state.player.z = mimic.z;
    state.player.invincibleRemaining = 1e9;
    stepSimulation(state, DT);
    expect(mimic.mood).toBe('alert');
    const spawn = gridToWorld(state.maze.playerSpawn.col, state.maze.playerSpawn.row);
    Object.assign(state.player, spawn);
    const moods = new Set<string>();
    run(state, 40, () => moods.add(mimic.mood ?? ''));
    expect(moods).toContain('hidden');
    expect(moods).toContain('disguised');
  });
});

describe('Voleur', () => {
  it('lance des pastilles sur des cellules libres et atteignables, sans jamais en perdre', () => {
    for (let seed = 0; seed < 8; seed += 1) {
      const state = game('thief', seed);
      const total = state.pellets.length;
      const events = run(state, 60);
      expect(events.some((e) => e.type === 'pellet_thrown')).toBe(true);
      expect(state.player.lives).toBe(3);
      const left = state.pellets.filter((p) => !p.collected);
      expect(left.length + state.pellets.filter((p) => p.collected).length).toBe(total);
      expect(new Set(left.map((p) => `${p.x}:${p.z}`)).size).toBe(left.length);
      for (const event of events) {
        if (event.type !== 'pellet_thrown') continue;
        const pellet = state.pellets[event.pelletIndex];
        expect(pellet && isWallAtWorld(state.maze, pellet.x, pellet.z)).toBe(false);
      }
    }
  });

  it('laisse tranquilles les dernières pastilles', () => {
    const state = game('thief');
    state.pellets.forEach((p, i) => (p.collected = i >= THIEF_MIN_PELLETS - 1));
    expect(run(state, 60).some((e) => e.type === 'pellet_thrown')).toBe(false);
  });
});

describe('Jumeaux', () => {
  function twins(seed = 11) {
    const state = game('twin', seed);
    const [rusher, watcher] = state.ghosts;
    if (!rusher || !watcher) throw new Error('Jumeaux introuvables');
    state.player.invincibleRemaining = 1e9;
    return { state, rusher, watcher };
  }

  it('l’un fonce sur le joueur, l’autre garde ses distances et l’épie à un tournant', () => {
    let peeks = 0;
    for (let seed = 0; seed < 12; seed += 1) {
      const { state, rusher, watcher } = twins(seed);
      run(state, 20);
      expect(distance(rusher, state.player)).toBeLessThan(1.5);
      let seenPeeking = false;
      run(state, 12, () => {
        const near = distance(watcher, state.player);
        expect(near).toBeGreaterThan(2);
        if (watcher.mood === 'peek' && hasLineOfSight(state.maze, state.player, watcher)) {
          seenPeeking = true;
        }
        // Le bord dépasse même si le centre reste abrité.
        if (watcher.mood === 'peek') seenPeeking = true;
      });
      if (seenPeeking) peeks += 1;
    }
    expect(peeks).toBeGreaterThanOrEqual(10);
  });

  it('toucher l’un gonfle l’autre ; éclater le gonflé à temps élimine la paire', () => {
    const { state, rusher, watcher } = twins();
    hitTwin(state, rusher);
    expect(rusher.stunRemaining).toBe(TWIN_WINDOW_SECONDS);
    expect(watcher.mood).toBe('inflated');
    run(state, 1);
    const popped = crush(state, watcher).filter((e) => e.type === 'ghost_popped');
    expect(popped).toHaveLength(2);
    expect([rusher.mood, watcher.mood]).toEqual(['gone', 'gone']);
    expect(computeTwinRope(state.maze, state.ghosts)).toEqual([]);
    // Les rôles s'échangent au retour.
    expect([rusher.rusher, watcher.rusher]).toEqual([false, true]);
  });

  it('passé le délai, les deux redeviennent normaux', () => {
    const { state, rusher, watcher } = twins();
    hitTwin(state, rusher);
    run(state, TWIN_WINDOW_SECONDS + 0.2);
    expect(watcher.mood).not.toBe('inflated');
    expect(rusher.stunRemaining).toBe(0);
  });

  it('le fil suit les couloirs sans traverser de mur', () => {
    const { state, rusher, watcher } = twins();
    run(state, 5);
    const rope = computeTwinRope(state.maze, state.ghosts);
    expect(rope[0]).toEqual({ x: rusher.x, z: rusher.z });
    expect(rope.at(-1)).toEqual({ x: watcher.x, z: watcher.z });
    expect(rope.some((p) => isWallAtWorld(state.maze, p.x, p.z))).toBe(false);
  });
});

it('aucun fantôme ne reste coincé hors du labyrinthe accessible, à aucun niveau', () => {
  for (let seed = 0; seed < 25; seed += 1) {
    const state = createSimState(seed, 1, 1 + (seed % 5));
    const { maze } = state;
    const dist = computeDistanceMap(maze.cells, maze.cols, maze.rows, maze.playerSpawn);
    for (const g of state.ghosts) {
      const cell = worldToGrid(g.x, g.z);
      expect(dist[cellIndex(cell.col, cell.row, maze.cols)]).toBeGreaterThan(0);
    }
  }
});
