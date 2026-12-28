import {
  CRANK_ENERGY_PER_TURN,
  CRANK_MAX_TURNS_PER_SEC,
  DARK_SECONDS,
  GATE_HOLD_SECONDS,
  GHOST_RADIUS,
  INCIDENT_FIRST_SECONDS,
  INCIDENT_MAX_SECONDS,
  INCIDENT_PAUSE_SECONDS,
  INTERACT_RANGE,
  LEVER_HOLD_TIMEOUT_SECONDS,
  LOCK_CODE_LENGTH,
  NOISE_CRANK_RANGE,
  NOISE_SAMPLE_SECONDS,
  NOISE_STEP_MIN_SPEED,
  NOISE_STEP_RANGE,
  PLAYER_RADIUS,
  SLIDER_COOLDOWN_SECONDS,
  SLIDER_ENERGY_COST,
  VAULT_BONUS_SECONDS,
} from './constants.ts';
import { checkDoorCode, deriveVaultCode } from './doorCode.ts';
import { BONUS_KINDS } from './extras.ts';
import { addFingerEnergy, getFingerRadius } from './finger.ts';
import { applyGadgetCells, sameCell } from './gadgetLayout.ts';
import { planLevel } from './levelPlan.ts';
import { gridToWorld, worldToGrid } from './maze.ts';
import { emitNoise } from './noise.ts';
import { createRng } from './rng.ts';
import type {
  DoorLayout,
  GadgetsState,
  GridCell,
  IncidentKind,
  InteractDevice,
  MazeData,
  ScreenLock,
  SimEvent,
  SimState,
  Vec2,
} from './types.ts';

export const INCIDENT_LABELS: Readonly<Record<IncidentKind, string>> = {
  blackout: 'Panne de courant',
  lock: 'Écran verrouillé',
  dark: 'Panne de lampe',
};

/** Valeur de `interact` sur le clavier qui efface la saisie. */
export const KEYPAD_CLEAR = 10;

const TURN = Math.PI * 2;

export function createGadgetsState(maze: MazeData): GadgetsState {
  const layout = maze.gadgets;
  return {
    incident: null,
    incidentRemaining: 0,
    breaker: 0,
    lock: null,
    vaultOpen: !layout?.vault,
    entry: [],
    gateOpen: !layout?.gate,
    gateProgress: 0,
    leverHeld: false,
    sliders: layout?.sliders.map(() => false) ?? [],
    crankAngle: 0,
    vaultCode: deriveVaultCode(maze.seed),
    vaultTeleportRescue: false,
    vaultUnlockedAttempts: 0,
    vaultCodeError: false,
    leverRemaining: 0,
    sliderCooldown: 0,
    crankBudget: TURN,
    incidentCooldown: INCIDENT_FIRST_SECONDS,
    incidentCount: 0,
    noiseTimer: 0,
    noiseX: 0,
    noiseZ: 0,
  };
}

/** Vrai si une panne empêche le joueur mobile d'utiliser son doigt. */
export function isTouchBlocked(state: SimState): boolean {
  const { incident } = state.gadgets;
  return incident === 'blackout' || incident === 'lock';
}

function releaseFinger(state: SimState): void {
  const { finger } = state;
  if (finger.phase !== 'telegraph' && finger.phase !== 'active') return;
  finger.phase = 'idle';
  finger.telegraphElapsed = 0;
}

function createScreenLock(seed: number): ScreenLock {
  const rng = createRng(seed);
  const keys = rng.shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const code = rng.shuffle([...keys]).slice(0, LOCK_CODE_LENGTH);
  return { keys, code, progress: 0, tapKey: -1, tapAge: 0 };
}

export function startIncident(state: SimState, kind: IncidentKind): SimEvent {
  const { gadgets, maze } = state;
  gadgets.incidentCount += 1;
  gadgets.incident = kind;
  gadgets.incidentRemaining = kind === 'dark' ? DARK_SECONDS : INCIDENT_MAX_SECONDS;
  if (kind === 'lock') {
    gadgets.lock = createScreenLock((state.seed + gadgets.incidentCount * 104729) >>> 0);
  }
  if (kind === 'blackout') {
    gadgets.breaker = gadgets.incidentCount % Math.max(1, maze.gadgets?.breakers.length ?? 1);
  }
  if (kind !== 'dark') releaseFinger(state);
  return { type: 'incident_started', kind };
}

export function endIncident(state: SimState): SimEvent | null {
  const { gadgets } = state;
  const kind = gadgets.incident;
  if (!kind) return null;
  gadgets.incident = null;
  gadgets.incidentRemaining = 0;
  gadgets.lock = null;
  gadgets.incidentCooldown = INCIDENT_PAUSE_SECONDS;
  return { type: 'incident_ended', kind };
}

function stepIncident(state: SimState, dt: number): SimEvent | null {
  const { gadgets, maze } = state;
  if (gadgets.incident) {
    if (gadgets.lock) gadgets.lock.tapAge += dt;
    gadgets.incidentRemaining = Math.max(0, gadgets.incidentRemaining - dt);
    return gadgets.incidentRemaining <= 0 ? endIncident(state) : null;
  }
  gadgets.incidentCooldown -= dt;
  if (gadgets.incidentCooldown > 0) return null;
  const pool = (state.incidents ?? planLevel(state.seed).incidents).filter(
    (kind) => kind !== 'blackout' || (maze.gadgets?.breakers.length ?? 0) > 0,
  );
  const rng = createRng((state.seed + (gadgets.incidentCount + 1) * 15485863) >>> 0);
  const kind = pool[rng.nextInt(pool.length)];
  if (kind) return startIncident(state, kind);
  gadgets.incidentCooldown = INCIDENT_PAUSE_SECONDS;
  return null;
}

/** Ouvre une salle et y dépose un bonus. */
function openDoor(state: SimState, door: 'vault' | 'gate', layout: DoorLayout): SimEvent {
  const { gadgets, extras, maze } = state;
  if (door === 'vault') gadgets.vaultOpen = true;
  else gadgets.gateOpen = true;
  applyGadgetCells(maze, gadgets);
  const rng = createRng((state.seed + (door === 'vault' ? 31 : 67)) >>> 0);
  extras.bonus = {
    ...gridToWorld(layout.room.col, layout.room.row, maze.cellSize),
    kind: BONUS_KINDS[rng.nextInt(BONUS_KINDS.length)] ?? 'power',
    remaining: VAULT_BONUS_SECONDS,
  };
  return { type: 'door_opened', door };
}

function stepDoors(state: SimState, dt: number): SimEvent[] {
  const { gadgets, finger, maze, player } = state;
  const events: SimEvent[] = [];
  gadgets.leverRemaining = Math.max(0, gadgets.leverRemaining - dt);
  gadgets.leverHeld = gadgets.leverRemaining > 0;

  const { vault, gate } = maze.gadgets ?? { vault: null, gate: null };
  const playerCell = worldToGrid(player.x, player.z, maze.cellSize);
  // Plus d'ouverture par proximité : seule l'entrée par téléporteur ouvre la salle forte
  // de l'intérieur afin qu'un joueur ne reste jamais enfermé.
  if (vault && !gadgets.vaultOpen) {
    if (gadgets.vaultTeleportRescue && sameCell(vault.room, playerCell)) {
      gadgets.vaultTeleportRescue = false;
      gadgets.vaultCodeError = false;
      events.push(openDoor(state, 'vault', vault));
    } else if (!sameCell(vault.room, playerCell)) {
      gadgets.vaultTeleportRescue = false;
    }
  }
  if (gate && !gadgets.gateOpen) {
    const slab = gridToWorld(gate.slab.col, gate.slab.row, maze.cellSize);
    const pressed =
      finger.phase === 'active' &&
      Math.hypot(finger.x - slab.x, finger.z - slab.z) <= getFingerRadius(finger);
    gadgets.gateProgress =
      pressed && gadgets.leverHeld
        ? Math.min(1, gadgets.gateProgress + dt / GATE_HOLD_SECONDS)
        : Math.max(0, gadgets.gateProgress - dt);
    if (gadgets.gateProgress >= 1 || sameCell(gate.room, playerCell)) {
      events.push(openDoor(state, 'gate', gate));
    }
  }
  return events;
}

/** Bruit de pas : seul un joueur debout et en mouvement se fait entendre. */
function stepFootsteps(state: SimState, dt: number): void {
  const { gadgets, player } = state;
  gadgets.noiseTimer += dt;
  if (gadgets.noiseTimer < NOISE_SAMPLE_SECONDS) return;
  const speed =
    Math.hypot(player.x - gadgets.noiseX, player.z - gadgets.noiseZ) / gadgets.noiseTimer;
  gadgets.noiseTimer = 0;
  gadgets.noiseX = player.x;
  gadgets.noiseZ = player.z;
  if (speed >= NOISE_STEP_MIN_SPEED && !player.crouching) {
    emitNoise(state, player.x, player.z, NOISE_STEP_RANGE);
  }
}

/** Fait avancer pannes, portes, murs coulissants et bruits de pas. */
export function stepGadgets(state: SimState, dt: number): SimEvent[] {
  const { gadgets } = state;
  gadgets.sliderCooldown = Math.max(0, gadgets.sliderCooldown - dt);
  gadgets.crankBudget = Math.min(TURN, gadgets.crankBudget + CRANK_MAX_TURNS_PER_SEC * TURN * dt);
  stepFootsteps(state, dt);
  const events = stepDoors(state, dt);
  const incident = stepIncident(state, dt);
  if (incident) events.push(incident);
  return events;
}

function isPlayerNear(state: SimState, target: Vec2 | null | undefined): boolean {
  return (
    !!target &&
    Math.hypot(state.player.x - target.x, state.player.z - target.z) <= INTERACT_RANGE
  );
}

/**
 * Action du joueur VR sur un mécanisme, arbitrée par l'hôte. `value` dépend du mécanisme :
 * angle tourné (manivelle, rad), chiffre ou `KEYPAD_CLEAR` (clavier), 1 (levier, disjoncteur).
 */
export function interactWithGadget(
  state: SimState,
  device: InteractDevice,
  value: number,
): SimEvent[] {
  const { gadgets, maze, player } = state;
  const layout = maze.gadgets;
  if (state.status !== 'playing' || !layout || !Number.isFinite(value)) return [];

  switch (device) {
    case 'crank': {
      if (!isPlayerNear(state, layout.crank)) return [];
      const turned = Math.min(Math.abs(value), gadgets.crankBudget);
      gadgets.crankBudget -= turned;
      gadgets.crankAngle = (gadgets.crankAngle + turned) % TURN;
      addFingerEnergy(state.finger, (turned / TURN) * CRANK_ENERGY_PER_TURN);
      emitNoise(state, player.x, player.z, NOISE_CRANK_RANGE);
      return [];
    }
    case 'breaker': {
      if (gadgets.incident !== 'blackout') return [];
      if (!isPlayerNear(state, layout.breakers[gadgets.breaker])) return [];
      const ended = endIncident(state);
      return ended ? [ended] : [];
    }
    case 'lever': {
      if (gadgets.gateOpen || !isPlayerNear(state, layout.gate?.lever)) return [];
      gadgets.leverRemaining = value > 0 ? LEVER_HOLD_TIMEOUT_SECONDS : 0;
      return [];
    }
    case 'keypad': {
      // Autorité exclusive de l'hôte mobile : l'invité VR lit les chiffres romains sur la porte
      // mais ne peut plus ouvrir la salle forte par lui-même (`submitVaultCode` côté mobile).
      return [];
    }
  }
}

/**
 * Validation autoritaire côté hôte mobile d'un code saisi pour ouvrir la salle forte.
 * - Code exact : ouvre la porte (`vaultOpen = true`), dépose le bonus, émet `door_opened`.
 * - Code erroné : incrémente les tentatives, marque l'erreur, aucun changement d'état du monde.
 */
export function submitVaultCode(
  state: SimState,
  input: string,
): { accepted: boolean; events: SimEvent[] } {
  const { gadgets, maze } = state;
  const vault = maze.gadgets?.vault;
  if (state.status !== 'playing' || !vault || gadgets.vaultOpen) {
    return { accepted: false, events: [] };
  }
  gadgets.vaultUnlockedAttempts += 1;
  if (!checkDoorCode(input, gadgets.vaultCode)) {
    gadgets.vaultCodeError = true;
    return { accepted: false, events: [] };
  }
  gadgets.vaultCodeError = false;
  gadgets.vaultTeleportRescue = false;
  gadgets.entry = [];
  return { accepted: true, events: [openDoor(state, 'vault', vault)] };
}

/** Ajoute un chiffre dicté (ou `KEYPAD_CLEAR`) et valide le code dès qu'il est complet. */
export function typeVaultDigit(state: SimState, digit: number): SimEvent[] {
  const { gadgets } = state;
  if (digit === KEYPAD_CLEAR) {
    gadgets.entry = [];
    return [];
  }
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) return [];
  const typed = gadgets.entry.length >= gadgets.vaultCode.length ? [] : gadgets.entry;
  gadgets.entry = [...typed, digit];
  if (gadgets.entry.length < gadgets.vaultCode.length) return [];
  return submitVaultCode(state, gadgets.entry.join('')).events;
}

/** Le mobile touche une case de l'écran verrouillé ; une erreur remet la saisie à zéro. */
export function pressLockKey(state: SimState, key: number): SimEvent | null {
  const { lock } = state.gadgets;
  const digit = lock?.keys[key];
  if (state.status !== 'playing' || !lock || digit === undefined) return null;
  lock.tapKey = key;
  lock.tapAge = 0;
  lock.progress = digit === lock.code[lock.progress] ? lock.progress + 1 : 0;
  return lock.progress >= lock.code.length ? endIncident(state) : null;
}

function occupies(entity: Vec2, radius: number, cell: GridCell, cellSize: number): boolean {
  const center = gridToWorld(cell.col, cell.row, cellSize);
  const reach = cellSize * 0.5 + radius;
  return Math.abs(entity.x - center.x) < reach && Math.abs(entity.z - center.z) < reach;
}

/** Glisse un mur vers son autre emplacement, sauf si quelqu'un s'y trouve. */
export function slideWall(state: SimState, index: number): boolean {
  const { gadgets, maze, finger, player } = state;
  const slider = maze.gadgets?.sliders[index];
  const moved = gadgets.sliders[index];
  if (state.status !== 'playing' || !slider || moved === undefined) return false;
  if (gadgets.sliderCooldown > 0 || isTouchBlocked(state) || state.extras.touchDisabled > 0) return false;
  if (finger.phase === 'overheated' || finger.energy < SLIDER_ENERGY_COST) return false;
  const target = moved ? slider.from : slider.to;
  if (occupies(player, PLAYER_RADIUS, target, maze.cellSize)) return false;
  const ghostInTheWay = state.ghosts.some(
    (g) => g.kind !== 'specter' && occupies(g, GHOST_RADIUS, target, maze.cellSize),
  );
  if (ghostInTheWay) return false;
  finger.energy -= SLIDER_ENERGY_COST;
  gadgets.sliders[index] = !moved;
  gadgets.sliderCooldown = SLIDER_COOLDOWN_SECONDS;
  applyGadgetCells(maze, gadgets);
  return true;
}
