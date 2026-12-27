import { describe, expect, it } from 'vitest';
import { FULL_PLAN } from './helpers/levels.ts';
import {
  CRANK_ENERGY_PER_TURN,
  DARK_SECONDS,
  INCIDENT_FIRST_SECONDS,
  INCIDENT_PAUSE_SECONDS,
  MAX_ENERGY,
  SLIDER_ENERGY_COST,
} from '../src/sim/constants.ts';
import { consumeHeldItem } from '../src/sim/extras.ts';
import { createSimState, handleFingerCommand, stepSimulation } from '../src/sim/engine.ts';
import {
  interactWithGadget,
  pressLockKey,
  slideWall,
  startIncident,
  submitVaultCode,
} from '../src/sim/gadgets.ts';
import { applyGadgetCells, getDynamicCells } from '../src/sim/gadgetLayout.ts';
import { planLevel } from '../src/sim/levelPlan.ts';
import { generateMaze, gridToWorld, isMazeConnected, isWallAtCell } from '../src/sim/maze.ts';
import type { GadgetLayout, SimState, Vec2 } from '../src/sim/types.ts';
import { loadSavedGame, saveGame } from '../src/mobile/hostPersistence.ts';
import { findSliderAt } from '../src/mobile/WallSlideGesture.ts';
import {
  GadgetInteraction,
  KEYPAD_KEYS,
  KEYPAD_PITCH,
  KEYPAD_Y,
  keypadKeyAt,
  mountRight,
  type GadgetInteractionInput,
} from '../src/ingame/gadgetInteraction.ts';
import { applyHostSnapshot, buildHostSnapshot, decodeProtocolMessage, encodeProtocolMessage } from '../src/net/protocol.ts';

const DT = 1 / 60;

function game(seed = 3): { state: SimState; layout: GadgetLayout } {
  const state = createSimState(seed, 1, undefined, FULL_PLAN);
  state.status = 'playing';
  state.ghosts = [];
  const layout = state.maze.gadgets;
  if (!layout) throw new Error('Mécanismes absents');
  return { state, layout };
}

function run(state: SimState, seconds: number) {
  const events = [];
  for (let t = 0; t < seconds; t += DT) events.push(...stepSimulation(state, DT));
  return events;
}

function standAt(state: SimState, at: Vec2 & { nx: number; nz: number }): void {
  state.player.x = at.x + at.nx;
  state.player.z = at.z + at.nz;
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Valeur absente');
  return value;
}

describe('Placement', () => {
  it('est identique des deux côtés et présent sur presque toutes les graines', () => {
    let complete = 0;
    for (let seed = 0; seed < 300; seed += 1) {
      const layout = must(generateMaze(seed, FULL_PLAN).gadgets);
      expect(generateMaze(seed, FULL_PLAN).gadgets).toEqual(layout);
      expect(layout.crank).not.toBeNull();
      expect(layout.breakers).toHaveLength(3);
      const { pelletCells } = generateMaze(seed, FULL_PLAN);
      expect(new Set(pelletCells.map((c) => `${c.col}:${c.row}`)).size).toBe(36);
      for (const cell of getDynamicCells(layout)) expect(pelletCells).not.toContainEqual(cell);
      if (layout.vault && layout.gate && layout.sliders.length === 3) complete += 1;
    }
    expect(complete).toBeGreaterThan(240);
  });

  it('aucune position des murs coulissants ne coupe le labyrinthe', () => {
    for (let seed = 0; seed < 150; seed += 1) {
      const maze = generateMaze(seed, FULL_PLAN);
      const { sliders } = must(maze.gadgets);
      for (let mask = 0; mask < 1 << sliders.length; mask += 1) {
        applyGadgetCells(maze, {
          vaultOpen: true,
          gateOpen: true,
          sliders: sliders.map((_, i) => (mask & (1 << i)) !== 0),
        });
        expect(isMazeConnected(maze)).toBe(true);
      }
    }
  });

  it('les portes fermées n’isolent que leur salle', () => {
    for (let seed = 0; seed < 150; seed += 1) {
      const maze = createSimState(seed, 1, undefined, FULL_PLAN).maze;
      const { vault, gate } = must(maze.gadgets);
      for (const door of [vault, gate]) {
        if (door) maze.cells[door.room.row * maze.cols + door.room.col] = 1;
      }
      expect(isMazeConnected(maze)).toBe(true);
    }
  });
});

describe('Manivelle', () => {
  it('recharge 15 par tour, à portée seulement et sans dépasser une vitesse humaine', () => {
    const { state, layout } = game();
    const crank = must(layout.crank);
    state.finger.energy = 0;
    state.player.x = crank.x + 10;
    interactWithGadget(state, 'crank', 1);
    expect(state.finger.energy).toBe(0);
    standAt(state, crank);
    interactWithGadget(state, 'crank', Math.PI * 2);
    expect(state.finger.energy).toBeCloseTo(CRANK_ENERGY_PER_TURN, 5);
    interactWithGadget(state, 'crank', 1000);
    expect(state.finger.energy).toBeCloseTo(CRANK_ENERGY_PER_TURN, 5);
  });
});

describe('Pannes', () => {
  it('la première arrive après 40 s et jamais deux à la fois', () => {
    const { state } = game();
    const events = run(state, INCIDENT_FIRST_SECONDS + 1).filter((e) => e.type === 'incident_started');
    expect(events).toHaveLength(1);
  });

  it('coupure : doigt inutilisable jusqu’au réarmement du bon disjoncteur', () => {
    const { state, layout } = game();
    handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
    startIncident(state, 'blackout');
    expect(state.finger.phase).toBe('idle');
    handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
    expect(state.finger.phase).toBe('idle');

    const wrong = must(layout.breakers[(state.gadgets.breaker + 1) % 3]);
    standAt(state, wrong);
    expect(interactWithGadget(state, 'breaker', 1)).toEqual([]);
    standAt(state, must(layout.breakers[state.gadgets.breaker]));
    expect(interactWithGadget(state, 'breaker', 1)).toEqual([{ type: 'incident_ended', kind: 'blackout' }]);
    expect(state.gadgets.incidentCooldown).toBe(INCIDENT_PAUSE_SECONDS);
    handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
    expect(state.finger.phase).toBe('telegraph');
  });

  it('écran verrouillé : une erreur remet à zéro, la bonne suite débloque', () => {
    const { state } = game();
    startIncident(state, 'lock');
    const lock = must(state.gadgets.lock);
    const keyOf = (digit: number): number => lock.keys.indexOf(digit);
    pressLockKey(state, keyOf(must(lock.code[0])));
    expect(lock.progress).toBe(1);
    pressLockKey(state, keyOf(must(lock.code[0])));
    expect(lock.progress).toBe(0);
    const results = lock.code.map((digit) => pressLockKey(state, keyOf(digit)));
    expect(results.at(-1)).toEqual({ type: 'incident_ended', kind: 'lock' });
    expect(state.gadgets.lock).toBeNull();
  });

  it('panne de lampe : le doigt est gratuit et la lumière revient seule', () => {
    const { state } = game();
    startIncident(state, 'dark');
    handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
    run(state, 5);
    expect(state.finger.energy).toBe(MAX_ENERGY);
    run(state, DARK_SECONDS);
    expect(state.gadgets.incident).toBeNull();
  });
});

describe('Portes', () => {
  // Adapté au changement de règle : seul l'hôte mobile valide le code (`submitVaultCode`) ;
  // l'invité VR lit les chiffres romains et ne peut plus ouvrir via `interactWithGadget('keypad')`.
  it('le bon code ouvre la porte côté hôte et dépose un bonus, un mauvais code laisse l’état inchangé', () => {
    const { state, layout } = game();
    const vault = must(layout.vault);
    const { vaultCode } = state.gadgets;
    const wrongCode = vaultCode.map((digit) => (digit + 1) % 10).join('');

    // Autorité : l'invité VR ne peut pas ouvrir la porte par lui-même.
    standAt(state, vault.front);
    expect(vaultCode.flatMap((digit) => interactWithGadget(state, 'keypad', digit))).toEqual([]);
    expect(state.gadgets.vaultOpen).toBe(false);

    // Code erroné côté mobile : refusé, aucun changement d'état du labyrinthe ni de bonus.
    const rejected = submitVaultCode(state, wrongCode);
    expect(rejected).toEqual({ accepted: false, events: [] });
    expect(state.gadgets).toMatchObject({ vaultOpen: false, vaultCodeError: true });
    expect(isWallAtCell(state.maze, vault.door.col, vault.door.row)).toBe(true);
    expect(state.extras.bonus).toBeNull();

    // Code exact côté mobile : ouvre la porte, émet `door_opened` et dépose un bonus.
    const accepted = submitVaultCode(state, vaultCode.join(''));
    expect(accepted).toEqual({ accepted: true, events: [{ type: 'door_opened', door: 'vault' }] });
    expect(state.gadgets).toMatchObject({ vaultOpen: true, vaultCodeError: false });
    expect(isWallAtCell(state.maze, vault.door.col, vault.door.row)).toBe(false);
    expect(state.extras.bonus).toMatchObject(gridToWorld(vault.room.col, vault.room.row));
  });

  // Adapté au changement de règle : entrer simplement dans la pièce n'ouvre plus la porte ;
  // seule l'entrée effective par téléporteur (`consumeHeldItem`) débloque de l'intérieur.
  it('un joueur téléporté dans la salle fermée n’y reste pas enfermé, mais la proximité seule n’ouvre plus', () => {
    const { state, layout } = game();
    const vault = must(layout.vault);

    // Proximité / présence sans téléporteur : la porte reste verrouillée.
    Object.assign(state.player, gridToWorld(vault.room.col, vault.room.row));
    stepSimulation(state, DT);
    expect(state.gadgets.vaultOpen).toBe(false);

    // Entrée via le téléporteur depuis l'extérieur face à la porte : ouvre de l'intérieur.
    Object.assign(state.player, gridToWorld(vault.front.cell.col, vault.front.cell.row));
    state.extras.heldItem = 'teleporter';
    const dirX = vault.room.col - vault.door.col;
    const dirZ = vault.room.row - vault.door.row;
    const yawIntoVault = Math.atan2(-dirX, -dirZ);
    expect(consumeHeldItem(state, yawIntoVault)).toBe('teleporter');
    const events = stepSimulation(state, DT);
    expect(state.gadgets.vaultOpen).toBe(true);
    expect(events).toContainEqual({ type: 'door_opened', door: 'vault' });
  });

  it('double interrupteur : il faut le levier et la dalle en même temps', () => {
    const { state, layout } = game();
    const gate = must(layout.gate);
    const slab = gridToWorld(gate.slab.col, gate.slab.row);
    standAt(state, gate.lever);
    Object.assign(state.finger, { phase: 'active', ...slab });
    run(state, 2);
    expect(state.gadgets.gateOpen).toBe(false);
    for (let i = 0; i < 10; i += 1) {
      interactWithGadget(state, 'lever', 1);
      run(state, 0.2);
    }
    expect(state.gadgets.gateOpen).toBe(true);
  });

  it('la graine peut se passer du double interrupteur et des murs coulissants', () => {
    const plan = { ...FULL_PLAN, sliderCount: 0, hasGate: false };
    const { gadgets, maze } = createSimState(3, 1, undefined, plan);
    expect(gadgets).toMatchObject({ gateOpen: true, sliders: [], vaultOpen: false });
    expect(maze.gadgets).toMatchObject({ gate: null, sliders: [] });
  });
});

describe('Murs coulissants', () => {
  it('glissent contre de l’énergie, mais jamais sur quelqu’un', () => {
    const { state, layout } = game();
    const slider = must(layout.sliders[0]);
    const goal = gridToWorld(slider.to.col, slider.to.row);
    expect(findSliderAt(state, gridToWorld(slider.from.col, slider.from.row))?.index).toBe(0);
    const { x, z } = state.player;
    Object.assign(state.player, goal);
    expect(slideWall(state, 0)).toBe(false);
    Object.assign(state.player, { x, z });
    expect(slideWall(state, 0)).toBe(true);
    expect(state.finger.energy).toBe(MAX_ENERGY - SLIDER_ENERGY_COST);
    expect(isWallAtCell(state.maze, slider.from.col, slider.from.row)).toBe(false);
    expect(isWallAtCell(state.maze, slider.to.col, slider.to.row)).toBe(true);
    expect(slideWall(state, 0)).toBe(false);
    expect(findSliderAt(state, goal)?.index).toBe(0);
  });
});

describe('Réseau et reprise', () => {
  it('transmet les mécanismes au casque, sans le code de la porte', () => {
    const { state } = game();
    startIncident(state, 'lock');
    slideWall(state, 0);
    const pellet = must(state.pellets[0]);
    pellet.x += 2;
    const packet = buildHostSnapshot(state, 1, false, 0);
    const decoded = decodeProtocolMessage(encodeProtocolMessage(packet));
    expect(decoded).toEqual(packet);
    expect(JSON.stringify(packet)).not.toContain('vaultCode');
    const synced = applyHostSnapshot(packet, state.pellets.length);
    expect(synced.movedPellets).toEqual([[0, pellet.x, pellet.z]]);
    const client = generateMaze(state.seed, FULL_PLAN);
    applyGadgetCells(client, synced.gadgets);
    expect(client.cells).toEqual(state.maze.cells);
  });

  it('restaure portes, murs et pastilles déplacées après un rechargement', () => {
    // Une vraie graine : la reprise recrée la carte à partir de ce seul nombre.
    const seed = must(Array.from({ length: 50 }, (_, i) => i).find((s) => planLevel(s).sliderCount === 3 && must(generateMaze(s).gadgets).sliders.length > 0));
    const state = createSimState(seed);
    state.status = 'playing';
    slideWall(state, 0);
    expect(state.gadgets.sliders[0]).toBe(true);
    must(state.pellets[2]).x += 2;
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    saveGame('ABCD', state, storage, 1000);
    const loaded = must(loadSavedGame(storage, 2000)).state;
    expect(loaded.maze.cells).toEqual(state.maze.cells);
    expect(loaded.pellets).toEqual(state.pellets);
  });
});

describe('Gestes VR', () => {
  function input(state: SimState, extra: Partial<GadgetInteractionInput>): GadgetInteractionInput {
    return {
      maze: state.maze,
      gadgets: state.gadgets,
      player: state.player,
      ray: null,
      fire: false,
      actionHeld: false,
      hands: [],
      xrActive: true,
      dt: DT,
      ...extra,
    };
  }

  // Adapté au changement de règle : la porte verrouillée n'a plus de clavier cliquable en VR
  // (plaque en chiffres romains purement visuelle) ; s'approcher affiche l'indice sans envoyer d'action.
  it('approcher la porte verrouillée en VR signale la plaque romaine sans envoyer de saisie', () => {
    const { state, layout } = game();
    const { front } = must(layout.vault);
    const right = mountRight(front);
    KEYPAD_KEYS.forEach((key, i) => {
      const u = ((i % 3) - 1) * KEYPAD_PITCH;
      const v = (1.5 - Math.floor(i / 3)) * KEYPAD_PITCH;
      const from = { x: front.x + front.nx * 1.2, y: 1.6, z: front.z + front.nz * 1.2 };
      const ray = {
        ...from,
        dx: front.x + right.x * u - from.x,
        dy: KEYPAD_Y + v - from.y,
        dz: front.z + right.z * u - from.z,
      };
      expect(keypadKeyAt(ray, front)).toBe(key);
      expect(keypadKeyAt({ ...ray, dx: -ray.dx, dz: -ray.dz }, front)).toBeNull();
      standAt(state, front);
      const result = new GadgetInteraction().update(input(state, { ray, fire: true }));
      expect(result).toMatchObject({ focus: 'keypad', consumesFire: false, sends: [] });
    });
  });

  it('tourner la main d’un tour envoie un tour de manivelle', () => {
    const { state, layout } = game();
    const crank = must(layout.crank);
    const right = mountRight(crank);
    standAt(state, crank);
    const gestures = new GadgetInteraction();
    let turned = 0;
    for (let i = 0; i <= 90; i += 1) {
      const a = Math.min(1, i / 60) * Math.PI * 2;
      const hand = {
        hand: 'right' as const,
        x: crank.x + crank.nx * 0.2 + right.x * Math.cos(a) * 0.25,
        y: 1.15 + Math.sin(a) * 0.25,
        z: crank.z + crank.nz * 0.2 + right.z * Math.cos(a) * 0.25,
        grip: true,
      };
      for (const send of gestures.update(input(state, { hands: [hand] })).sends) turned += send.value;
    }
    expect(turned).toBeCloseTo(Math.PI * 2, 1);
  });

  it('relever le levier du disjoncteur au grip envoie une seule action', () => {
    const { state, layout } = game();
    startIncident(state, 'blackout');
    const breaker = must(layout.breakers[state.gadgets.breaker]);
    standAt(state, breaker);
    const gestures = new GadgetInteraction();
    const sends = [];
    for (let i = 0; i < 40; i += 1) {
      const hand = {
        hand: 'left' as const,
        x: breaker.x + breaker.nx * 0.2,
        y: 1.2 + i * 0.01,
        z: breaker.z + breaker.nz * 0.2,
        grip: true,
      };
      sends.push(...gestures.update(input(state, { hands: [hand] })).sends);
    }
    expect(sends).toEqual([{ device: 'breaker', value: 1 }]);
  });

  it('simulateur : maintenir E face au levier le tient, relâcher le libère', () => {
    const { state, layout } = game();
    const { lever } = must(layout.gate);
    standAt(state, lever);
    state.player.yaw = Math.atan2(lever.nx, lever.nz);
    const gestures = new GadgetInteraction();
    const sends = [];
    for (let i = 0; i < 30; i += 1) {
      sends.push(...gestures.update(input(state, { xrActive: false, actionHeld: i < 20 })).sends);
    }
    expect(sends[0]).toEqual({ device: 'lever', value: 1 });
    expect(sends.at(-1)).toEqual({ device: 'lever', value: 0 });
  });
});
