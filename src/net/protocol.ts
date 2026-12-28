import type {
  BonusKind,
  FingerCommandType,
  FingerPhase,
  GadgetsPublicState,
  GameStatus,
  GhostKind,
  GhostMood,
  HeldItemKind,
  InteractDevice,
  SimState,
  TimedMarker,
} from '../sim/types.ts';
import { MAX_LIGHTS } from '../sim/constants.ts';
import { getFingerRadius } from '../sim/finger.ts';
import { gridToWorld } from '../sim/maze.ts';
import type { LaserRay } from '../sim/laser.ts';
import { tryParseLevel, type LevelFile } from '../sim/levelFormat.ts';
import { cloneTuning, getSimTuning, isValidTuning, type Tuning } from '../sim/tuning.ts';
import { LESSONS } from '../sim/tutorial.ts';

/** À incrémenter aussi quand le générateur change : une graine doit donner la même carte partout. */
export const PROTOCOL_VERSION = 8;

/**
 * Bornes sémantiques du décodeur réseau.
 * Chaque constante couvre ce que la simulation peut réellement produire avec une marge explicite,
 * afin de rejeter sans exception les paquets hors bornes ou abusifs.
 */
/** Nombre maximal de fantômes dans un snapshot (marge sur les 7 au plus de `planLevel`). */
export const MAX_PROTOCOL_GHOSTS = 16;
/** Nombre maximal de pastilles dans un snapshot ou événement (le générateur en produit 48 au plus). */
export const MAX_PROTOCOL_PELLETS = 4096;
/** Numéro de séquence, d'époque ou de tick maximal accepté (entier dans `[0, 2^31 - 1]`). */
export const MAX_PROTOCOL_SEQ = 0x7fff_ffff;
/** Borne absolue sur les angles `yaw` en radians (marge sur `[-π, π]` arrondi). */
export const MAX_PROTOCOL_ABS_YAW = 2 * Math.PI;
/** Longueur maximale d'un code de salle transmis (le jeu utilise 4 caractères). */
export const MAX_PROTOCOL_CODE_LENGTH = 16;
/** Longueur maximale d'un identifiant de fantôme dans un snapshot. */
export const MAX_PROTOCOL_GHOST_ID_LENGTH = 64;
/** Nombre maximal de murs coulissants dans `gadgets.sliders` (le jeu en utilise 3). */
export const MAX_PROTOCOL_SLIDERS = 16;
/** Taille maximale en octets d'un message brut avant `JSON.parse` (un snapshot réel fait ~1,5 Ko). */
export const MAX_PROTOCOL_MESSAGE_BYTES = 64 * 1024;

const HEX_MASK_RE = /^[0-9a-fA-F]*$/;

/**
 * Événements hôte retirés de l'émission (conservés au décodeur pour compatibilité filaire) :
 * leur état complet et idempotent est transporté directement par les snapshots temps réel `s`.
 */
export const RETIRED_HOST_EVENT_TYPES = ['finger_evt', 'exit_evt'] as const;

/** Paquet non fiable 30 Hz : Client VR -> Hôte mobile. */
export interface VrPosePacket {
  v: typeof PROTOCOL_VERSION;
  t: 'p';
  seq: number;
  x: number;
  z: number;
  y: number;
  yaw: number;
  standingHeight: number;
  crouching: boolean;
  /** Dernière époque de position reçue de l'hôte (voir `SimState.poseEpoch`). */
  epoch: number;
}

export interface SnapshotGhost {
  id: string;
  kind: GhostKind;
  x: number;
  z: number;
  pinned: boolean;
  frozen: boolean;
  stunned: boolean;
  mood: GhostMood;
}

/** Pastille déplacée par le Voleur : indice et nouvelle position. */
export type MovedPellet = [index: number, x: number, z: number];

/** Case éclairée par le doigt du mobile. */
export type SnapshotLight = [x: number, z: number, remaining: number];

/** Bonus, lumières et effets actifs transmis au casque. */
export interface SnapshotExtras {
  lights: SnapshotLight[];
  decoy: TimedMarker | null;
  bonus: (TimedMarker & { kind: BonusKind }) | null;
  heldItem: HeldItemKind | null;
  power: number;
  titan: number;
  xray: number;
  ammo: number;
}

/** Étape du tutoriel, commune aux deux écrans. */
export interface SnapshotTutorial {
  step: number;
  /** Vrai pendant les félicitations, avant l'étape suivante. */
  done: boolean;
}

export interface SnapshotPlayer {
  x: number;
  z: number;
  y: number;
  yaw: number;
  standingHeight: number;
  crouching: boolean;
}

/** Paquet non fiable 30 Hz : Hôte mobile -> Client VR. */
export interface HostSnapshotPacket {
  v: typeof PROTOCOL_VERSION;
  t: 's';
  seq: number;
  roundId: number;
  level: number;
  poseEpoch: number;
  tick: number;
  status: GameStatus;
  paused: boolean;
  player: SnapshotPlayer;
  finger: {
    phase: FingerPhase;
    x: number;
    z: number;
    telegraphElapsed: number;
    overheatRemaining: number;
    energy: number;
    radius: number;
  };
  extras: SnapshotExtras;
  gadgets: GadgetsPublicState;
  ghosts: SnapshotGhost[];
  movedPellets: MovedPellet[];
  /** Bitmask hexadécimal compact des pastilles collectées (bit i = 1 si collectée). */
  pelletsMask: string;
  pelletsTotal: number;
  exitUnlocked: boolean;
  lives: number;
  invincibleRemaining: number;
  hostTimeMs: number;
  tuning: Tuning;
  /** `null` dans une partie normale. */
  tutorial: SnapshotTutorial | null;
}

export type RealtimeMessage = VrPosePacket | HostSnapshotPacket;

/** Messages critiques échangés sur le canal fiable. */
export type VrReadyTrigger = 'enter_vr' | 'calibrate' | 'manual';
export type VrInactiveReason = 'hidden' | 'pagehide' | 'xr_ended' | 'xr_hidden';

export interface WelcomeMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'welcome';
  seed: number;
  /** Niveau personnalisé : la graine ne suffit alors plus à recréer la carte. */
  custom?: LevelFile;
  code: string;
  roundId: number;
  paused: boolean;
  snapshot: HostSnapshotPacket;
}

export type FingerCueKind = 'appear' | 'retract';

export interface FingerCueEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'finger_cue';
  kind: FingerCueKind;
  x: number;
  z: number;
}

export interface FingerEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'finger_evt';
  cmd: FingerCommandType;
  phase: FingerPhase;
  x: number;
  z: number;
}

export interface PelletEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'pellet_evt';
  pelletIndex: number;
  collectedCount: number;
  totalCount: number;
  energy: number;
}

export interface DamageEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'damage_evt';
  lives: number;
  knockbackVx: number;
  knockbackVz: number;
  duration: number;
  invincibleSeconds: number;
}

export interface ExitEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'exit_evt';
}

export interface GameOverEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'gameover_evt';
  roundId: number;
  status: 'victory' | 'defeat';
  lives: number;
}

export interface HostStatusMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'host_status';
  paused: boolean;
  reason?: 'background' | 'manual';
}

/** Micro d'un joueur, dans les deux sens : sert à montrer à l'autre qui parle. */
export interface VoiceStateMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'voice';
  /** Le micro est ouvert, même si le joueur se tait. */
  on: boolean;
  talking: boolean;
}

export interface RestartEventMessage {
  v: typeof PROTOCOL_VERSION;
  t: 'restart_evt';
  seed: number;
  custom?: LevelFile;
  roundId: number;
  snapshot: HostSnapshotPacket;
}

export type ReliableMessage =
  | { v: typeof PROTOCOL_VERSION; t: 'hello'; role: 'vr' | 'sim'; code: string }
  | WelcomeMessage
  | { v: typeof PROTOCOL_VERSION; t: 'vr_ready'; roundId: number; trigger: VrReadyTrigger }
  | { v: typeof PROTOCOL_VERSION; t: 'vr_inactive'; roundId: number; reason: VrInactiveReason }
  | { v: typeof PROTOCOL_VERSION; t: 'use_item'; roundId: number; yaw: number }
  | ({ v: typeof PROTOCOL_VERSION; t: 'fire'; roundId: number } & LaserRay)
  | {
      v: typeof PROTOCOL_VERSION;
      t: 'interact';
      roundId: number;
      device: InteractDevice;
      value: number;
    }
  | FingerEventMessage
  | FingerCueEventMessage
  | PelletEventMessage
  | DamageEventMessage
  | ExitEventMessage
  | GameOverEventMessage
  | HostStatusMessage
  | RestartEventMessage
  | VoiceStateMessage
  | { v: typeof PROTOCOL_VERSION; t: 'ping'; id: number; sentAtMs: number }
  | { v: typeof PROTOCOL_VERSION; t: 'pong'; id: number; sentAtMs: number };

export type ProtocolMessage = RealtimeMessage | ReliableMessage;

/** Fabriques typées uniques pour les messages fiables émis par l'hôte mobile. */
export function createWelcomeMessage(params: Omit<WelcomeMessage, 'v' | 't'>): WelcomeMessage {
  return { v: PROTOCOL_VERSION, t: 'welcome', ...params };
}

export function createRestartEvent(
  params: Omit<RestartEventMessage, 'v' | 't'>,
): RestartEventMessage {
  return { v: PROTOCOL_VERSION, t: 'restart_evt', ...params };
}

export function createPelletEvent(
  params: Omit<PelletEventMessage, 'v' | 't'>,
): PelletEventMessage {
  return { v: PROTOCOL_VERSION, t: 'pellet_evt', ...params };
}

export function createDamageEvent(
  params: Omit<DamageEventMessage, 'v' | 't'>,
): DamageEventMessage {
  return { v: PROTOCOL_VERSION, t: 'damage_evt', ...params };
}

export function createFingerEvent(
  params: Omit<FingerEventMessage, 'v' | 't'>,
): FingerEventMessage {
  return { v: PROTOCOL_VERSION, t: 'finger_evt', ...params };
}

export function createFingerCueEvent(
  params: Omit<FingerCueEventMessage, 'v' | 't'>,
): FingerCueEventMessage {
  return {
    v: PROTOCOL_VERSION,
    t: 'finger_cue',
    kind: params.kind,
    x: round3(params.x),
    z: round3(params.z),
  };
}

export function createHostStatus(
  paused: boolean,
  reason?: HostStatusMessage['reason'],
): HostStatusMessage {
  return reason !== undefined
    ? { v: PROTOCOL_VERSION, t: 'host_status', paused, reason }
    : { v: PROTOCOL_VERSION, t: 'host_status', paused };
}

export function createVoiceState(
  params: Omit<VoiceStateMessage, 'v' | 't'>,
): VoiceStateMessage {
  return { v: PROTOCOL_VERSION, t: 'voice', ...params };
}

export function createGameOverEvent(
  params: Omit<GameOverEventMessage, 'v' | 't'>,
): GameOverEventMessage {
  return { v: PROTOCOL_VERSION, t: 'gameover_evt', ...params };
}

export function createExitEvent(): ExitEventMessage {
  return { v: PROTOCOL_VERSION, t: 'exit_evt' };
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Encode un tableau booléen de pastilles en bitmask hexadécimal compact. */
export function encodePelletsMask(collected: readonly boolean[]): string {
  const nibbleCount = Math.ceil(collected.length / 4);
  if (nibbleCount === 0) return '';
  let out = '';
  for (let n = 0; n < nibbleCount; n += 1) {
    let nibble = 0;
    for (let b = 0; b < 4; b += 1) {
      const idx = n * 4 + b;
      if (idx < collected.length && collected[idx]) {
        nibble |= 1 << b;
      }
    }
    out += nibble.toString(16);
  }
  return out;
}

/** Décode un bitmask hexadécimal vers un tableau booléen de longueur `count`. */
export function decodePelletsMask(mask: string, count: number): boolean[] {
  const safeCount = Math.min(MAX_PROTOCOL_PELLETS, Math.max(0, Math.floor(count)));
  const maxChars = Math.ceil(safeCount / 4);
  const len = Math.min(mask.length, maxChars);
  const result = new Array<boolean>(safeCount).fill(false);
  for (let n = 0; n < len; n += 1) {
    const ch = mask.charAt(n);
    const nibble = Number.parseInt(ch, 16);
    if (Number.isNaN(nibble)) continue;
    for (let b = 0; b < 4; b += 1) {
      const idx = n * 4 + b;
      if (idx < result.length) {
        result[idx] = (nibble & (1 << b)) !== 0;
      }
    }
  }
  return result;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundMarker<T extends TimedMarker>(marker: T | null): T | null {
  return marker
    ? { ...marker, x: round3(marker.x), z: round3(marker.z), remaining: round3(marker.remaining) }
    : null;
}

/** N'envoie que les champs utiles au casque : le code de la porte reste sur le mobile. */
function publicGadgets(state: SimState): GadgetsPublicState {
  const g = state.gadgets;
  return {
    incident: g.incident,
    incidentRemaining: round3(g.incidentRemaining),
    breaker: g.breaker,
    lock: g.lock ? { ...g.lock, tapAge: round3(g.lock.tapAge) } : null,
    vaultOpen: g.vaultOpen,
    entry: g.entry,
    gateOpen: g.gateOpen,
    gateProgress: round3(g.gateProgress),
    leverHeld: g.leverHeld,
    sliders: g.sliders,
    crankAngle: round3(g.crankAngle),
  };
}

function listMovedPellets(state: SimState): MovedPellet[] {
  const { pelletCells, cellSize } = state.maze;
  return state.pellets.flatMap((pellet, i): MovedPellet[] => {
    const cell = pelletCells[i];
    if (!cell || pellet.collected) return [];
    const origin = gridToWorld(cell.col, cell.row, cellSize);
    return origin.x === pellet.x && origin.z === pellet.z ? [] : [[i, pellet.x, pellet.z]];
  });
}

/** Construit un snapshot autoritaire compact à diffuser à 30 Hz. */
export function buildHostSnapshot(
  state: SimState,
  seq: number,
  paused: boolean,
  hostTimeMs: number,
): HostSnapshotPacket {
  return {
    v: PROTOCOL_VERSION,
    t: 's',
    seq,
    roundId: state.roundId,
    level: state.level,
    poseEpoch: state.poseEpoch,
    tick: state.tick,
    status: state.status,
    paused,
    player: {
      x: round3(state.player.x),
      z: round3(state.player.z),
      y: round3(state.player.y),
      yaw: round3(state.player.yaw),
      standingHeight: round3(state.player.standingHeight),
      crouching: state.player.crouching,
    },
    finger: {
      phase: state.finger.phase,
      x: round3(state.finger.x),
      z: round3(state.finger.z),
      telegraphElapsed: round3(state.finger.telegraphElapsed),
      overheatRemaining: round3(state.finger.overheatRemaining),
      energy: round3(state.finger.energy),
      radius: round3(getFingerRadius(state.finger)),
    },
    extras: {
      lights: state.extras.lights.map((l): SnapshotLight => [round3(l.x), round3(l.z), round3(l.remaining)]),
      decoy: roundMarker(state.extras.decoy),
      bonus: roundMarker(state.extras.bonus),
      heldItem: state.extras.heldItem,
      power: round3(state.extras.power),
      titan: round3(state.extras.titan),
      xray: round3(state.extras.xray),
      ammo: state.extras.ammo,
    },
    ghosts: state.ghosts.map((g) => ({
      id: g.id,
      kind: g.kind,
      x: round3(g.x),
      z: round3(g.z),
      pinned: g.pinned,
      frozen: g.frozen,
      stunned: (g.stunRemaining ?? 0) > 0,
      mood: g.mood ?? 'calm',
    })),
    gadgets: publicGadgets(state),
    movedPellets: listMovedPellets(state),
    pelletsMask: encodePelletsMask(state.pellets.map((p) => p.collected)),
    pelletsTotal: state.pellets.length,
    exitUnlocked: state.exitUnlocked,
    lives: state.player.lives,
    invincibleRemaining: round3(state.player.invincibleRemaining),
    hostTimeMs,
    tuning: cloneTuning(getSimTuning(state)),
    tutorial: state.tutorial
      ? { step: state.tutorial.step, done: state.tutorial.praise > 0 }
      : null,
  };
}

export interface ClientSyncedState {
  roundId: number;
  level: number;
  poseEpoch: number;
  tick: number;
  status: GameStatus;
  paused: boolean;
  player: SnapshotPlayer;
  finger: HostSnapshotPacket['finger'];
  extras: SnapshotExtras;
  gadgets: GadgetsPublicState;
  ghosts: SnapshotGhost[];
  movedPellets: MovedPellet[];
  pelletsCollected: boolean[];
  exitUnlocked: boolean;
  lives: number;
  invincibleRemaining: number;
  hostTimeMs: number;
  tuning: Tuning;
  tutorial: SnapshotTutorial | null;
}

/** Convertit un snapshot autoritaire en état directement exploitable par le rendu VR. */
export function applyHostSnapshot(
  snapshot: HostSnapshotPacket,
  totalPellets: number,
): ClientSyncedState {
  const safeTotal = Math.max(0, totalPellets);
  return {
    roundId: snapshot.roundId,
    level: snapshot.level,
    poseEpoch: snapshot.poseEpoch,
    tick: snapshot.tick,
    status: snapshot.status,
    paused: snapshot.paused,
    player: { ...snapshot.player },
    finger: { ...snapshot.finger },
    extras: { ...snapshot.extras },
    gadgets: { ...snapshot.gadgets },
    ghosts: snapshot.ghosts.map((g) => ({ ...g })),
    movedPellets: snapshot.movedPellets,
    pelletsCollected: decodePelletsMask(snapshot.pelletsMask, safeTotal),
    exitUnlocked: snapshot.exitUnlocked,
    lives: snapshot.lives,
    invincibleRemaining: snapshot.invincibleRemaining,
    hostTimeMs: snapshot.hostTimeMs,
    tuning: cloneTuning(snapshot.tuning),
    tutorial: snapshot.tutorial,
  };
}

/** Sérialise un message du protocole en UTF-8 (Uint8Array). */
export function encodeProtocolMessage(msg: ProtocolMessage): Uint8Array {
  return textEncoder.encode(JSON.stringify(msg));
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function isValidSeq(v: unknown): v is number {
  return isIntInRange(v, 0, MAX_PROTOCOL_SEQ);
}

function isValidRoundId(v: unknown): v is number {
  return isIntInRange(v, 1, MAX_PROTOCOL_SEQ);
}

function isValidYaw(v: unknown): v is number {
  return isFiniteNumber(v) && Math.abs(v) <= MAX_PROTOCOL_ABS_YAW;
}

function isObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isValidFingerPhase(v: unknown): v is FingerPhase {
  return v === 'idle' || v === 'telegraph' || v === 'active' || v === 'overheated';
}

function isValidGameStatus(v: unknown): v is GameStatus {
  return (
    v === 'waiting' ||
    v === 'ready' ||
    v === 'playing' ||
    v === 'victory' ||
    v === 'defeat'
  );
}

function isValidVrReadyTrigger(v: unknown): v is VrReadyTrigger {
  return v === 'enter_vr' || v === 'calibrate' || v === 'manual';
}

function isValidVrInactiveReason(v: unknown): v is VrInactiveReason {
  return v === 'hidden' || v === 'pagehide' || v === 'xr_ended' || v === 'xr_hidden';
}

const GHOST_KINDS: readonly unknown[] = [
  'stalker', 'shy', 'crawler', 'electric', 'specter',
  'balloon', 'blind', 'mimic', 'thief', 'twin',
];
const GHOST_MOODS: readonly unknown[] = [
  'calm', 'alert', 'inflated', 'peek', 'disguised', 'hidden', 'carry', 'gone',
];
const INTERACT_DEVICES: readonly unknown[] = ['crank', 'breaker', 'keypad', 'lever'];
const BONUS_KIND_VALUES: readonly unknown[] = ['power', 'titan', 'xray', 'decoy', 'teleporter'];

function isValidMarker(v: unknown): v is Record<string, unknown> {
  return isObjectRecord(v) && isFiniteNumber(v.x) && isFiniteNumber(v.z) && isFiniteNumber(v.remaining);
}

function isValidExtras(v: unknown): v is SnapshotExtras {
  return (
    isObjectRecord(v) &&
    Array.isArray(v.lights) &&
    v.lights.length <= MAX_LIGHTS &&
    v.lights.every((l) => isNumberArray(l, 3) && l.length === 3) &&
    (v.decoy === null || isValidMarker(v.decoy)) &&
    (v.bonus === null || (isValidMarker(v.bonus) && BONUS_KIND_VALUES.includes(v.bonus.kind))) &&
    (v.heldItem === null || v.heldItem === 'decoy' || v.heldItem === 'teleporter') &&
    isFiniteNumber(v.power) &&
    isFiniteNumber(v.titan) &&
    isFiniteNumber(v.xray) &&
    isFiniteNumber(v.ammo)
  );
}

function isNumberArray(v: unknown, maxLength: number): v is number[] {
  return Array.isArray(v) && v.length <= maxLength && v.every(isFiniteNumber);
}

function isValidGadgets(v: unknown): v is GadgetsPublicState {
  return (
    isObjectRecord(v) &&
    (v.incident === null ||
      v.incident === 'blackout' ||
      v.incident === 'lock' ||
      v.incident === 'dark') &&
    isFiniteNumber(v.incidentRemaining) &&
    isFiniteNumber(v.breaker) &&
    (v.lock === null ||
      (isObjectRecord(v.lock) &&
        isNumberArray(v.lock.keys, 9) &&
        isNumberArray(v.lock.code, 9) &&
        isFiniteNumber(v.lock.progress) &&
        isFiniteNumber(v.lock.tapKey) &&
        isFiniteNumber(v.lock.tapAge))) &&
    typeof v.vaultOpen === 'boolean' &&
    isNumberArray(v.entry, 9) &&
    typeof v.gateOpen === 'boolean' &&
    isFiniteNumber(v.gateProgress) &&
    typeof v.leverHeld === 'boolean' &&
    Array.isArray(v.sliders) &&
    v.sliders.length <= MAX_PROTOCOL_SLIDERS &&
    v.sliders.every((s) => typeof s === 'boolean') &&
    isFiniteNumber(v.crankAngle)
  );
}

function isValidTutorial(v: unknown): v is SnapshotTutorial | null {
  return (
    v === null ||
    (isObjectRecord(v) &&
      isIntInRange(v.step, 0, LESSONS.length - 1) &&
      typeof v.done === 'boolean')
  );
}

/** Remplace le niveau reçu par sa version relue ; faux s'il est illisible. */
function readCustomLevel(message: Record<string, unknown>): boolean {
  if (message.custom === undefined) return true;
  const custom = tryParseLevel(message.custom);
  if (!custom || custom.seed !== message.seed) return false;
  message.custom = custom;
  return true;
}

function isValidHostSnapshot(parsed: unknown): parsed is HostSnapshotPacket {
  if (!isObjectRecord(parsed)) return false;
  if (parsed.v !== PROTOCOL_VERSION || parsed.t !== 's') return false;
  if (
    !isValidSeq(parsed.seq) ||
    !isValidRoundId(parsed.roundId) ||
    !isFiniteNumber(parsed.level) ||
    !isValidSeq(parsed.poseEpoch) ||
    !isValidSeq(parsed.tick) ||
    !isValidGameStatus(parsed.status) ||
    typeof parsed.paused !== 'boolean' ||
    !isObjectRecord(parsed.player) ||
    !isFiniteNumber(parsed.player.x) ||
    !isFiniteNumber(parsed.player.z) ||
    !isFiniteNumber(parsed.player.y) ||
    !isValidYaw(parsed.player.yaw) ||
    !isFiniteNumber(parsed.player.standingHeight) ||
    typeof parsed.player.crouching !== 'boolean' ||
    !isObjectRecord(parsed.finger) ||
    !isValidFingerPhase(parsed.finger.phase) ||
    !isFiniteNumber(parsed.finger.x) ||
    !isFiniteNumber(parsed.finger.z) ||
    !isFiniteNumber(parsed.finger.telegraphElapsed) ||
    !isFiniteNumber(parsed.finger.overheatRemaining) ||
    !isFiniteNumber(parsed.finger.energy) ||
    !isFiniteNumber(parsed.finger.radius) ||
    !isValidExtras(parsed.extras) ||
    !isValidGadgets(parsed.gadgets) ||
    !isIntInRange(parsed.pelletsTotal, 0, MAX_PROTOCOL_PELLETS) ||
    typeof parsed.pelletsMask !== 'string' ||
    parsed.pelletsMask.length > Math.ceil(parsed.pelletsTotal / 4) ||
    !HEX_MASK_RE.test(parsed.pelletsMask) ||
    !Array.isArray(parsed.movedPellets) ||
    parsed.movedPellets.length > parsed.pelletsTotal ||
    !Array.isArray(parsed.ghosts) ||
    parsed.ghosts.length > MAX_PROTOCOL_GHOSTS ||
    typeof parsed.exitUnlocked !== 'boolean' ||
    !isFiniteNumber(parsed.lives) ||
    !isFiniteNumber(parsed.invincibleRemaining) ||
    !isFiniteNumber(parsed.hostTimeMs) ||
    !isValidTuning(parsed.tuning) ||
    !isValidTutorial(parsed.tutorial)
  ) {
    return false;
  }
  for (const m of parsed.movedPellets) {
    if (
      !isNumberArray(m, 3) ||
      m.length !== 3 ||
      !isIntInRange(m[0], 0, parsed.pelletsTotal - 1)
    ) {
      return false;
    }
  }
  for (const g of parsed.ghosts) {
    if (
      !isObjectRecord(g) ||
      typeof g.id !== 'string' ||
      g.id.length > MAX_PROTOCOL_GHOST_ID_LENGTH ||
      !GHOST_KINDS.includes(g.kind) ||
      !isFiniteNumber(g.x) ||
      !isFiniteNumber(g.z) ||
      typeof g.pinned !== 'boolean' ||
      typeof g.frozen !== 'boolean' ||
      typeof g.stunned !== 'boolean' ||
      !GHOST_MOODS.includes(g.mood)
    ) {
      return false;
    }
  }
  return true;
}

/** Désérialise et valide strictement un paquet réseau. Retourne `null` si invalide. */
export function decodeProtocolMessage(data: Uint8Array | ArrayBuffer): ProtocolMessage | null {
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength > MAX_PROTOCOL_MESSAGE_BYTES) return null;
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes));
    if (!isObjectRecord(parsed)) return null;
    if (parsed.v !== PROTOCOL_VERSION || typeof parsed.t !== 'string') return null;

    switch (parsed.t) {
      case 'p': {
        if (
          !isValidSeq(parsed.seq) ||
          !isFiniteNumber(parsed.x) ||
          !isFiniteNumber(parsed.z) ||
          !isFiniteNumber(parsed.y) ||
          !isValidYaw(parsed.yaw) ||
          !isFiniteNumber(parsed.standingHeight) ||
          !isValidSeq(parsed.epoch) ||
          typeof parsed.crouching !== 'boolean'
        ) {
          return null;
        }
        return parsed as unknown as VrPosePacket;
      }
      case 's': {
        if (!isValidHostSnapshot(parsed)) return null;
        return parsed;
      }
      case 'hello': {
        if (
          (parsed.role !== 'vr' && parsed.role !== 'sim') ||
          typeof parsed.code !== 'string' ||
          parsed.code.length > MAX_PROTOCOL_CODE_LENGTH
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'welcome': {
        if (
          !isFiniteNumber(parsed.seed) ||
          typeof parsed.code !== 'string' ||
          parsed.code.length > MAX_PROTOCOL_CODE_LENGTH ||
          !isValidRoundId(parsed.roundId) ||
          typeof parsed.paused !== 'boolean' ||
          !isValidHostSnapshot(parsed.snapshot) ||
          !readCustomLevel(parsed)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'vr_ready': {
        if (!isValidRoundId(parsed.roundId) || !isValidVrReadyTrigger(parsed.trigger)) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'vr_inactive': {
        if (!isValidRoundId(parsed.roundId) || !isValidVrInactiveReason(parsed.reason)) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'use_item': {
        if (!isValidRoundId(parsed.roundId) || !isValidYaw(parsed.yaw)) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'interact': {
        if (
          !isValidRoundId(parsed.roundId) ||
          !INTERACT_DEVICES.includes(parsed.device) ||
          !isFiniteNumber(parsed.value)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'fire': {
        if (!isValidRoundId(parsed.roundId)) return null;
        for (const key of ['x', 'y', 'z', 'dx', 'dy', 'dz']) {
          if (!isFiniteNumber(parsed[key])) return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'finger_evt': {
        if (
          (parsed.cmd !== 'down' && parsed.cmd !== 'move' && parsed.cmd !== 'up') ||
          !isValidFingerPhase(parsed.phase) ||
          !isFiniteNumber(parsed.x) ||
          !isFiniteNumber(parsed.z)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'finger_cue': {
        if (
          (parsed.kind !== 'appear' && parsed.kind !== 'retract') ||
          !isFiniteNumber(parsed.x) ||
          !isFiniteNumber(parsed.z)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'pellet_evt': {
        if (
          !isIntInRange(parsed.totalCount, 1, MAX_PROTOCOL_PELLETS) ||
          !isIntInRange(parsed.pelletIndex, 0, parsed.totalCount - 1) ||
          !isIntInRange(parsed.collectedCount, 0, parsed.totalCount) ||
          !isFiniteNumber(parsed.energy) ||
          parsed.energy < 0
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'damage_evt': {
        if (
          !isFiniteNumber(parsed.lives) ||
          !isFiniteNumber(parsed.knockbackVx) ||
          !isFiniteNumber(parsed.knockbackVz) ||
          !isFiniteNumber(parsed.duration) ||
          !isFiniteNumber(parsed.invincibleSeconds)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'exit_evt':
        return parsed as unknown as ReliableMessage;
      case 'gameover_evt': {
        if (
          !isValidRoundId(parsed.roundId) ||
          (parsed.status !== 'victory' && parsed.status !== 'defeat') ||
          !isFiniteNumber(parsed.lives)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'host_status': {
        if (typeof parsed.paused !== 'boolean') return null;
        if (
          parsed.reason !== undefined &&
          parsed.reason !== 'background' &&
          parsed.reason !== 'manual'
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'restart_evt': {
        if (
          !isFiniteNumber(parsed.seed) ||
          !isValidRoundId(parsed.roundId) ||
          !isValidHostSnapshot(parsed.snapshot) ||
          !readCustomLevel(parsed)
        ) {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'voice': {
        if (typeof parsed.on !== 'boolean' || typeof parsed.talking !== 'boolean') return null;
        return parsed as unknown as ReliableMessage;
      }
      case 'ping':
      case 'pong': {
        if (!isValidSeq(parsed.id) || !isFiniteNumber(parsed.sentAtMs)) return null;
        return parsed as unknown as ReliableMessage;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Filtre de séquence pour le canal non ordonné / non fiable.
 * Rejette les paquets en double ou plus anciens que le dernier reçu,
 * tout en estimant le nombre de paquets perdus.
 */
export class SequenceGuard {
  private lastSeq = -1;
  received = 0;
  droppedOutOfOrder = 0;
  estimatedLost = 0;

  reset(): void {
    this.lastSeq = -1;
    this.received = 0;
    this.droppedOutOfOrder = 0;
    this.estimatedLost = 0;
  }

  accept(seq: number): boolean {
    if (!Number.isInteger(seq) || seq < 0) return false;
    if (seq <= this.lastSeq) {
      this.droppedOutOfOrder += 1;
      return false;
    }
    if (this.lastSeq >= 0 && seq > this.lastSeq + 1) {
      this.estimatedLost += seq - this.lastSeq - 1;
    }
    this.lastSeq = seq;
    this.received += 1;
    return true;
  }

  getLastSeq(): number {
    return this.lastSeq;
  }
}
