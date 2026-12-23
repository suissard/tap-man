import { describe, expect, it } from 'vitest';
import {
  CRAWLER_STUN_SECONDS,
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
  it('le Rampant passe sous un barrage mais un appui direct l’écrase', () => {
    const state = game(['crawler']);
    const crawler = ghost(state, 'crawler');
    state.finger = { ...state.finger, phase: 'active', x: crawler.x + 0.8, z: crawler.z };
    const before = { x: crawler.x, z: crawler.z };
    stepSimulation(state, DT);
    expect(crawler.pinned).toBe(false);
    expect(Math.hypot(crawler.x - before.x, crawler.z - before.z)).toBeGreaterThan(0);

    state.finger.phase = 'telegraph';
    state.finger.telegraphElapsed = 0.399;
    state.finger.x = crawler.x;
    state.finger.z = crawler.z;
    stepSimulation(state, DT);
    expect(crawler.stunRemaining).toBeCloseTo(CRAWLER_STUN_SECONDS, 1);
    const squashed = { x: crawler.x, z: crawler.z };
    run(state, 1);
    expect({ x: crawler.x, z: crawler.z }).toEqual(squashed);
  });

  it('l’Électrique touché désactive le tactile pendant 3 s', () => {
    const state = game(['electric']);
    const electric = ghost(state, 'electric');
    state.finger = { ...state.finger, phase: 'active', x: electric.x, z: electric.z };
    const events = stepSimulation(state, DT);
    expect(events).toContainEqual({ type: 'finger_shock' });
    expect(state.finger.phase).toBe('idle');
    pressOn(state, state.player);
    expect(state.finger.phase).toBe('idle');
    run(state, 3.1);
    pressOn(state, state.player);
    expect(state.finger.phase).toBe('telegraph');
  });

  it('le Spectre traverse les murs en ligne droite et le doigt le cloue', () => {
    const state = game(['specter']);
    const specter = ghost(state, 'specter');
    const d0 = Math.hypot(specter.x - state.player.x, specter.z - state.player.z);
    run(state, 2);
    const d1 = Math.hypot(specter.x - state.player.x, specter.z - state.player.z);
    expect(d0 - d1).toBeCloseTo(2.6, 1);
    state.finger = { ...state.finger, phase: 'active', x: specter.x, z: specter.z };
    const at = { x: specter.x, z: specter.z };
    run(state, 0.5);
    expect({ x: specter.x, z: specter.z }).toEqual(at);
  });
});

describe('Balise et doigt', () => {
  it('un tap bref pose une balise de 3 s et rembourse l’énergie', () => {
    const state = game();
    pressOn(state, state.player);
    run(state, 0.1);
    expect(state.finger.energy).toBeLessThan(MAX_ENERGY);
    handleFingerCommand(state, { type: 'up', x: 0, z: 0 });
    expect(state.finger.energy).toBeCloseTo(MAX_ENERGY, 5);
    expect(state.extras.beacon).toMatchObject({ x: state.player.x, z: state.player.z });
    run(state, 3.1);
    expect(state.extras.beacon).toBeNull();
  });

  it('une annulation ou un appui long ne posent pas de balise', () => {
    const state = game();
    pressOn(state, state.player);
    handleFingerCommand(state, { type: 'cancel', x: 0, z: 0 });
    expect(state.extras.beacon).toBeNull();
    pressOn(state, state.player);
    run(state, 0.6);
    handleFingerCommand(state, { type: 'up', x: 0, z: 0 });
    expect(state.extras.beacon).toBeNull();
  });

  it('glisser le doigt actif par-dessus un mur relance le préavis', () => {
    const state = game();
    state.finger = { ...state.finger, phase: 'active', x: state.player.x, z: state.player.z };
    handleFingerCommand(state, { type: 'move', x: state.player.x + 0.1, z: state.player.z });
    expect(state.finger.phase).toBe('active');
    const exit = gridToWorld(state.maze.exitCell.col, state.maze.exitCell.row);
    handleFingerCommand(state, { type: 'move', x: exit.x, z: exit.z });
    expect(state.finger).toMatchObject({ phase: 'telegraph', telegraphElapsed: 0, x: exit.x });
  });

  it('un doigt posé sur un joueur debout le ralentit sans jamais l’éjecter', () => {
    const state = game();
    const finger = {
      ...state.finger,
      phase: 'active' as const,
      x: state.player.x + 0.3,
      z: state.player.z,
    };
    const input = { moveForward: 0, moveRight: 0, yaw: 0, headHeight: 1.65 };
    const still = stepPlayerMovement(state.player, input, state.maze, finger, DT);
    expect(still.x).toBe(state.player.x);
    expect(still.z).toBe(state.player.z);
    // Cherche une direction dégagée : la vitesse y est celle d'un joueur accroupi.
    const steps = [0, Math.PI / 2, Math.PI, -Math.PI / 2].map((yaw) => {
      const p = stepPlayerMovement(state.player, { ...input, moveForward: 1, yaw }, state.maze, finger, DT);
      return Math.hypot(p.x - state.player.x, p.z - state.player.z);
    });
    expect(Math.max(...steps)).toBeCloseTo(PLAYER_WALK_SPEED * CROUCH_SPEED_MULTIPLIER * DT, 5);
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
    pressOn(state, state.player);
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
