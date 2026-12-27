import { describe, expect, it } from 'vitest';
import { HandBot } from '../src/ai/HandBot.ts';
import { AiRunner } from '../src/ai/RunnerBot.ts';
import { AI_SKILLS } from '../src/ai/skill.ts';
import { computeInitialCorridorYaw } from '../src/ingame/locomotion.ts';
import { loadSavedGame, saveGame } from '../src/mobile/hostPersistence.ts';
import {
  buildHostSnapshot,
  decodeProtocolMessage,
  encodeProtocolMessage,
  type HostSnapshotPacket,
} from '../src/net/protocol.ts';
import { FIXED_DT, MAX_LIVES } from '../src/sim/constants.ts';
import { listSeeds, nextMap } from '../src/sim/difficulty.ts';
import {
  createSimState,
  createTutorialSimState,
  handleFingerCommand,
  markVrReady,
  stepSimulation,
} from '../src/sim/engine.ts';
import { interactWithGadget, slideWall, submitVaultCode } from '../src/sim/gadgets.ts';
import { generateMaze, gridToWorld } from '../src/sim/maze.ts';
import { LESSONS, TUTORIAL_SEED, getLesson, getLessonMarks, skipLesson, type LessonId } from '../src/sim/tutorial.ts';
import type { SimEvent, SimState } from '../src/sim/types.ts';

function start(): SimState {
  const state = createTutorialSimState();
  markVrReady(state);
  return state;
}

function run(state: SimState, seconds: number, each?: () => void): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < Math.round(seconds / FIXED_DT); i += 1) {
    each?.();
    events.push(...stepSimulation(state, FIXED_DT));
  }
  return events;
}

/** Saute les étapes jusqu'à celle demandée. */
function goTo(id: LessonId): SimState {
  const state = start();
  while (getLesson(state)?.id !== id) skipLesson(state);
  return state;
}

const isDone = (state: SimState): boolean => (state.tutorial?.praise ?? 0) > 0;
const only = (state: SimState) => {
  const ghost = state.ghosts[0];
  if (!ghost) throw new Error('Fantôme introuvable');
  return ghost;
};

describe('Carte du tutoriel', () => {
  it('contient tous les mécanismes, et le coureur la recrée depuis la graine seule', () => {
    const { maze } = createTutorialSimState();
    expect(maze.gadgets?.crank).toBeTruthy();
    expect(maze.gadgets?.vault).toBeTruthy();
    expect(maze.gadgets?.gate).toBeTruthy();
    expect(maze.gadgets?.sliders.length).toBeGreaterThan(0);
    expect(maze.gadgets?.breakers.length).toBeGreaterThan(0);
    const client = generateMaze(TUTORIAL_SEED);
    expect(client.gadgets).toEqual(maze.gadgets);
    expect(client.pelletCells).toEqual(maze.pelletCells);
    expect(start().tutorial?.step).toBe(0);
  });

  it('donne à chaque étape une consigne par joueur, assez courte pour le casque', () => {
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(LESSONS.length);
    for (const { hand, runner } of LESSONS) {
      expect(hand).not.toBe(runner);
      expect(Math.max(hand.length, runner.length)).toBeLessThanOrEqual(110);
    }
  });
});

describe('Étapes', () => {
  it('lumière : le coureur doit rejoindre le bout d’un chemin assez long', () => {
    const state = start();
    const { player, maze } = state;
    const far = state.pellets.map((p) => ({ p, d: Math.hypot(p.x - player.x, p.z - player.z) }))
      .sort((a, b) => b.d - a.d)[0]?.p;
    if (!far) throw new Error('Pastille introuvable');
    handleFingerCommand(state, { type: 'down', x: player.x, z: player.z });
    handleFingerCommand(state, { type: 'up', x: player.x, z: player.z });
    run(state, 0.5);
    expect(isDone(state)).toBe(false);

    handleFingerCommand(state, { type: 'down', x: far.x, z: far.z });
    handleFingerCommand(state, { type: 'up', x: far.x, z: far.z });
    // La case visée reste éclairée au-delà des 5 s habituelles.
    run(state, 8);
    expect(state.tutorial?.goal).toEqual({ x: far.x, z: far.z });
    expect(state.extras.lights).toHaveLength(1);
    Object.assign(player, gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize));
    expect(isDone(state)).toBe(false);
    Object.assign(state.player, { x: far.x, z: far.z });
    const events = run(state, FIXED_DT);
    expect(events).toContainEqual({ type: 'tutorial_step', step: 0, done: true });
    run(state, 3);
    expect(getLesson(state)?.id).toBe('crush');
  });

  it('doigt : le fantôme n’est là que pour cette étape', () => {
    const state = start();
    run(state, 5);
    expect(only(state).mood).toBe('gone');
    skipLesson(state);
    run(state, 1);
    const ghost = only(state);
    expect(ghost.mood).not.toBe('gone');
    handleFingerCommand(state, { type: 'down', x: ghost.x, z: ghost.z });
    run(state, 0.6);
    expect(isDone(state)).toBe(true);
    handleFingerCommand(state, { type: 'up', x: 0, z: 0 });
    run(state, 8);
    expect(getLesson(state)?.id).toBe('pellets');
    expect(only(state).mood).toBe('gone');
  });

  it('pastilles : trois suffisent et rechargent le doigt', () => {
    const state = goTo('pellets');
    const before = state.finger.energy;
    for (const pellet of state.pellets.slice(0, 3)) {
      expect(isDone(state)).toBe(false);
      Object.assign(state.player, { x: pellet.x, z: pellet.z });
      run(state, 2 * FIXED_DT);
    }
    expect(isDone(state)).toBe(true);
    expect(state.finger.energy).toBeGreaterThan(before + 40);
  });

  it('éclair puis doigt : écraser un fantôme non paralysé ne compte pas', () => {
    const state = goTo('combo');
    run(state, 0.5);
    expect(state.extras.ammo).toBeGreaterThan(0);
    const crush = (): void => {
      const { x, z } = only(state);
      handleFingerCommand(state, { type: 'down', x, z });
      run(state, 0.4);
      handleFingerCommand(state, { type: 'up', x, z });
    };
    crush();
    expect(only(state).mood).toBe('gone');
    run(state, 1);
    expect(isDone(state)).toBe(false);
    run(state, 4);
    expect(only(state).mood).not.toBe('gone');
    only(state).stunRemaining = 3;
    run(state, 0.1);
    crush();
    expect(isDone(state)).toBe(true);
  });

  it('manivelle, porte, double interrupteur et mur : un geste réel valide chaque étape', () => {
    const state = goTo('crank');
    const layout = state.maze.gadgets;
    if (!layout?.crank || !layout.vault || !layout.gate) throw new Error('Mécanisme absent');
    const { crank, vault, gate } = layout;
    const stand = (cell: { col: number; row: number }): void => {
      Object.assign(state.player, gridToWorld(cell.col, cell.row, state.maze.cellSize));
    };
    stand(crank.cell);
    run(state, 0.9, () => interactWithGadget(state, 'crank', 0.1));
    expect(isDone(state)).toBe(false);
    run(state, 0.3, () => interactWithGadget(state, 'crank', 0.1));
    expect(isDone(state)).toBe(true);

    run(state, 3);
    expect(getLesson(state)?.id).toBe('vault');
    stand(vault.front.cell);
    submitVaultCode(state, state.gadgets.vaultCode.join(''));
    run(state, 3);
    expect(getLesson(state)?.id).toBe('gate');
    stand(gate.lever.cell);
    handleFingerCommand(state, { type: 'down', ...gridToWorld(gate.slab.col, gate.slab.row, state.maze.cellSize) });
    run(state, 2.2, () => interactWithGadget(state, 'lever', 1));
    expect(isDone(state)).toBe(true);
    handleFingerCommand(state, { type: 'up', x: 0, z: 0 });

    run(state, 3);
    expect(getLesson(state)?.id).toBe('slider');
    expect(layout.sliders.some((_, i) => slideWall(state, i))).toBe(true);
    run(state, 0.1);
    expect(isDone(state)).toBe(true);
  });

  it('pannes : chacune démarre avec son étape et cesse quand elle est réussie', () => {
    const state = goTo('blackout');
    expect(state.gadgets.incident).toBe('blackout');
    const breaker = state.maze.gadgets?.breakers[state.gadgets.breaker];
    if (!breaker) throw new Error('Disjoncteur absent');
    Object.assign(state.player, gridToWorld(breaker.cell.col, breaker.cell.row, state.maze.cellSize));
    interactWithGadget(state, 'breaker', 1);
    run(state, 0.1);
    expect(isDone(state)).toBe(true);

    run(state, 3);
    expect(state.gadgets.incident).toBe('lock');
    // Passer une étape de panne répare la panne.
    skipLesson(state);
    expect(state.gadgets).toMatchObject({ incident: 'dark', lock: null });

    // La lampe reste en panne tant que le doigt n'a pas éclairé le coureur.
    run(state, 30);
    expect(state.gadgets.incident).toBe('dark');
    const { player } = state;
    const near = getNeighbour(state);
    handleFingerCommand(state, { type: 'down', ...near });
    run(state, 1.5);
    expect(Math.hypot(near.x - player.x, near.z - player.z)).toBeLessThan(6);
    expect(isDone(state)).toBe(true);
    expect(state.gadgets.incident).toBeNull();
  });

  it('se termine à la sortie, puis mène au niveau 1', () => {
    const state = goTo('exit');
    expect(skipLesson(state)).toEqual([]);
    expect(state.exitUnlocked).toBe(true);
    const [mark] = getLessonMarks(state);
    if (!mark) throw new Error('Sortie non signalée');
    Object.assign(state.player, { x: mark.x, z: mark.z });
    run(state, 0.1);
    expect(state.status).toBe('victory');
    if (listSeeds(1).length > 0) expect(listSeeds(1)).toContain(nextMap(state, true, false, 3).seed);
  });
});

/** Case libre à deux cellules au plus du coureur, en ligne droite. */
function getNeighbour(state: SimState): { x: number; z: number } {
  const { maze, player } = state;
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]] as const) {
    const at = { x: player.x + dx, z: player.z + dz };
    if (maze.cells[Math.floor(at.z / maze.cellSize) * maze.cols + Math.floor(at.x / maze.cellSize)] === 0) return at;
  }
  throw new Error('Aucune case voisine');
}

describe('Tutoriel sans risque', () => {
  it('rend les vies, sans panne ni bonus au hasard, même si toutes les pastilles sont prises', () => {
    const state = goTo('crush');
    let hits = 0;
    let lowest = MAX_LIVES;
    for (const pellet of state.pellets) pellet.collected = true;
    for (let i = 0; i < 90 / FIXED_DT; i += 1) {
      for (const event of stepSimulation(state, FIXED_DT)) {
        if (event.type === 'player_damaged') hits += 1;
        expect(event.type).not.toBe('incident_started');
      }
      lowest = Math.min(lowest, state.player.lives);
    }
    expect(hits).toBeGreaterThan(MAX_LIVES);
    expect(lowest).toBe(MAX_LIVES - 1);
    expect(state).toMatchObject({ status: 'playing', exitUnlocked: false });
    expect(state.extras.bonus).toBeNull();
  });

  it('ne change rien à une partie normale', () => {
    const state = createSimState(12);
    markVrReady(state);
    run(state, 1);
    expect(state.tutorial).toBeUndefined();
    expect(skipLesson(state)).toEqual([]);
    expect(getLessonMarks(state)).toEqual([]);
  });
});

describe('Tutoriel : réseau et reprise', () => {
  it('transmet l’étape au coureur et refuse une étape inconnue', () => {
    const state = goTo('vault');
    const packet = buildHostSnapshot(state, 1, false, 0);
    const step = LESSONS.findIndex((l) => l.id === 'vault');
    expect(decodeProtocolMessage(encodeProtocolMessage(packet))).toMatchObject({ tutorial: { step, done: false } });
    const refused = (tutorial: unknown): unknown =>
      decodeProtocolMessage(encodeProtocolMessage({ ...packet, tutorial } as HostSnapshotPacket));
    expect(refused({ step: LESSONS.length, done: false })).toBeNull();
    expect(refused({ step: 0 })).toBeNull();
    expect(refused(undefined)).toBeNull();
    expect(refused(null)).not.toBeNull();
  });

  it('reprend à la même étape après un rechargement', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const state = goTo('lock');
    saveGame('ABCD', state, storage, 1000);
    const restored = loadSavedGame(storage, 2000)?.state;
    expect(restored).toMatchObject({ level: 0, status: 'waiting', tutorial: { step: state.tutorial?.step } });
    expect(restored?.gadgets.lock?.code).toEqual(state.gadgets.lock?.code);
  });
});

describe('Tutoriel avec des IA', () => {
  it.each(['novice', 'normal', 'expert'] as const)('se joue en entier, sans passer d’étape (%s)', (name) => {
    for (let seed = 1; seed <= 3; seed += 1) {
      const state = start();
      const runner = new AiRunner(AI_SKILLS[name], seed);
      const hand = new HandBot(AI_SKILLS[name], seed, { guide: true });
      const reached: number[] = [];
      while (state.status === 'playing' && state.elapsedTime < 600) {
        for (const event of [...hand.step(state, FIXED_DT), ...runner.step(state, FIXED_DT)]) {
          if (event.type === 'tutorial_step' && event.done) reached.push(event.step);
        }
      }
      expect(state.status, `graine ${seed}, étape ${getLesson(state)?.id}`).toBe('victory');
      expect(reached).toEqual(LESSONS.slice(0, -1).map((_, i) => i));
    }
  });

  it('trace le premier chemin sous les yeux d’un coureur qui n’a pas encore bougé', () => {
    const state = start();
    const { player } = state;
    player.yaw = computeInitialCorridorYaw(state.maze);
    const hand = new HandBot(AI_SKILLS.normal, 1, { guide: true });
    while (!state.tutorial?.goal && state.elapsedTime < 20) {
      hand.step(state, FIXED_DT);
      stepSimulation(state, FIXED_DT);
    }
    const goal = state.tutorial?.goal;
    if (!goal) throw new Error('Aucun chemin tracé');
    const [dx, dz] = [goal.x - player.x, goal.z - player.z];
    const ahead = -dx * Math.sin(player.yaw) - dz * Math.cos(player.yaw);
    expect(ahead / Math.hypot(dx, dz)).toBeGreaterThan(0.9);
  });
});
