import type {
  FingerCommandType,
  FingerPhase,
  GameStatus,
  GhostKind,
  SimState,
} from '../sim/types.ts';

export const PROTOCOL_VERSION = 1;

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
}

export interface SnapshotGhost {
  id: string;
  kind: GhostKind;
  x: number;
  z: number;
  pinned: boolean;
  frozen: boolean;
}

/** Paquet non fiable 30 Hz : Hôte mobile -> Client VR. */
export interface HostSnapshotPacket {
  v: typeof PROTOCOL_VERSION;
  t: 's';
  seq: number;
  tick: number;
  status: GameStatus;
  paused: boolean;
  finger: {
    phase: FingerPhase;
    x: number;
    z: number;
    telegraphElapsed: number;
    overheatRemaining: number;
    energy: number;
  };
  ghosts: SnapshotGhost[];
  /** Bitmask hexadécimal compact des pastilles collectées (bit i = 1 si collectée). */
  pelletsMask: string;
  pelletsTotal: number;
  exitUnlocked: boolean;
  lives: number;
  invincibleRemaining: number;
  hostTimeMs: number;
}

export type RealtimeMessage = VrPosePacket | HostSnapshotPacket;

/** Messages critiques échangés sur le canal fiable. */
export type ReliableMessage =
  | { v: typeof PROTOCOL_VERSION; t: 'hello'; role: 'vr' | 'sim'; code: string }
  | { v: typeof PROTOCOL_VERSION; t: 'welcome'; seed: number; code: string; paused: boolean }
  | { v: typeof PROTOCOL_VERSION; t: 'finger_evt'; cmd: FingerCommandType; phase: FingerPhase; x: number; z: number }
  | { v: typeof PROTOCOL_VERSION; t: 'pellet_evt'; pelletIndex: number; collectedCount: number; totalCount: number; energy: number }
  | {
      v: typeof PROTOCOL_VERSION;
      t: 'damage_evt';
      lives: number;
      knockbackVx: number;
      knockbackVz: number;
      duration: number;
      invincibleSeconds: number;
    }
  | { v: typeof PROTOCOL_VERSION; t: 'exit_evt' }
  | { v: typeof PROTOCOL_VERSION; t: 'gameover_evt'; status: 'victory' | 'defeat' }
  | { v: typeof PROTOCOL_VERSION; t: 'host_status'; paused: boolean; reason?: 'background' | 'manual' }
  | { v: typeof PROTOCOL_VERSION; t: 'restart_evt'; seed: number }
  | { v: typeof PROTOCOL_VERSION; t: 'ping'; id: number; sentAtMs: number }
  | { v: typeof PROTOCOL_VERSION; t: 'pong'; id: number; sentAtMs: number };

export type ProtocolMessage = RealtimeMessage | ReliableMessage;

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
  const result = new Array<boolean>(Math.max(0, count)).fill(false);
  for (let n = 0; n < mask.length; n += 1) {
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
    tick: state.tick,
    status: state.status,
    paused,
    finger: {
      phase: state.finger.phase,
      x: round3(state.finger.x),
      z: round3(state.finger.z),
      telegraphElapsed: round3(state.finger.telegraphElapsed),
      overheatRemaining: round3(state.finger.overheatRemaining),
      energy: round3(state.finger.energy),
    },
    ghosts: state.ghosts.map((g) => ({
      id: g.id,
      kind: g.kind,
      x: round3(g.x),
      z: round3(g.z),
      pinned: g.pinned,
      frozen: g.frozen,
    })),
    pelletsMask: encodePelletsMask(state.pellets.map((p) => p.collected)),
    pelletsTotal: state.pellets.length,
    exitUnlocked: state.exitUnlocked,
    lives: state.player.lives,
    invincibleRemaining: round3(state.player.invincibleRemaining),
    hostTimeMs,
  };
}

export interface ClientSyncedState {
  tick: number;
  status: GameStatus;
  paused: boolean;
  finger: HostSnapshotPacket['finger'];
  ghosts: SnapshotGhost[];
  pelletsCollected: boolean[];
  exitUnlocked: boolean;
  lives: number;
  invincibleRemaining: number;
  hostTimeMs: number;
}

/** Convertit un snapshot autoritaire en état directement exploitable par le rendu VR. */
export function applyHostSnapshot(
  snapshot: HostSnapshotPacket,
  totalPellets: number,
): ClientSyncedState {
  const safeTotal = Math.max(0, totalPellets);
  return {
    tick: snapshot.tick,
    status: snapshot.status,
    paused: snapshot.paused,
    finger: { ...snapshot.finger },
    ghosts: snapshot.ghosts.map((g) => ({ ...g })),
    pelletsCollected: decodePelletsMask(snapshot.pelletsMask, safeTotal),
    exitUnlocked: snapshot.exitUnlocked,
    lives: snapshot.lives,
    invincibleRemaining: snapshot.invincibleRemaining,
    hostTimeMs: snapshot.hostTimeMs,
  };
}

/** Sérialise un message du protocole en UTF-8 (Uint8Array). */
export function encodeProtocolMessage(msg: ProtocolMessage): Uint8Array {
  return textEncoder.encode(JSON.stringify(msg));
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isValidFingerPhase(v: unknown): v is FingerPhase {
  return v === 'idle' || v === 'telegraph' || v === 'active' || v === 'overheated';
}

function isValidGameStatus(v: unknown): v is GameStatus {
  return v === 'lobby' || v === 'playing' || v === 'victory' || v === 'defeat';
}

/** Désérialise et valide strictement un paquet réseau. Retourne `null` si invalide. */
export function decodeProtocolMessage(data: Uint8Array | ArrayBuffer): ProtocolMessage | null {
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes));
    if (!isObjectRecord(parsed)) return null;
    if (parsed.v !== PROTOCOL_VERSION || typeof parsed.t !== 'string') return null;

    switch (parsed.t) {
      case 'p': {
        if (
          !isFiniteNumber(parsed.seq) ||
          !isFiniteNumber(parsed.x) ||
          !isFiniteNumber(parsed.z) ||
          !isFiniteNumber(parsed.y) ||
          !isFiniteNumber(parsed.yaw) ||
          !isFiniteNumber(parsed.standingHeight) ||
          typeof parsed.crouching !== 'boolean'
        ) {
          return null;
        }
        return parsed as unknown as VrPosePacket;
      }
      case 's': {
        if (
          !isFiniteNumber(parsed.seq) ||
          !isFiniteNumber(parsed.tick) ||
          !isValidGameStatus(parsed.status) ||
          typeof parsed.paused !== 'boolean' ||
          !isObjectRecord(parsed.finger) ||
          !isValidFingerPhase(parsed.finger.phase) ||
          !isFiniteNumber(parsed.finger.x) ||
          !isFiniteNumber(parsed.finger.z) ||
          !isFiniteNumber(parsed.finger.telegraphElapsed) ||
          !isFiniteNumber(parsed.finger.overheatRemaining) ||
          !isFiniteNumber(parsed.finger.energy) ||
          !Array.isArray(parsed.ghosts) ||
          typeof parsed.pelletsMask !== 'string' ||
          !isFiniteNumber(parsed.pelletsTotal) ||
          typeof parsed.exitUnlocked !== 'boolean' ||
          !isFiniteNumber(parsed.lives) ||
          !isFiniteNumber(parsed.invincibleRemaining) ||
          !isFiniteNumber(parsed.hostTimeMs)
        ) {
          return null;
        }
        for (const g of parsed.ghosts) {
          if (
            !isObjectRecord(g) ||
            typeof g.id !== 'string' ||
            (g.kind !== 'stalker' && g.kind !== 'shy') ||
            !isFiniteNumber(g.x) ||
            !isFiniteNumber(g.z) ||
            typeof g.pinned !== 'boolean' ||
            typeof g.frozen !== 'boolean'
          ) {
            return null;
          }
        }
        return parsed as unknown as HostSnapshotPacket;
      }
      case 'hello': {
        if ((parsed.role !== 'vr' && parsed.role !== 'sim') || typeof parsed.code !== 'string') {
          return null;
        }
        return parsed as unknown as ReliableMessage;
      }
      case 'welcome': {
        if (
          !isFiniteNumber(parsed.seed) ||
          typeof parsed.code !== 'string' ||
          typeof parsed.paused !== 'boolean'
        ) {
          return null;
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
      case 'pellet_evt': {
        if (
          !isFiniteNumber(parsed.pelletIndex) ||
          !isFiniteNumber(parsed.collectedCount) ||
          !isFiniteNumber(parsed.totalCount) ||
          !isFiniteNumber(parsed.energy)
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
        if (parsed.status !== 'victory' && parsed.status !== 'defeat') return null;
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
        if (!isFiniteNumber(parsed.seed)) return null;
        return parsed as unknown as ReliableMessage;
      }
      case 'ping':
      case 'pong': {
        if (!isFiniteNumber(parsed.id) || !isFiniteNumber(parsed.sentAtMs)) return null;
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
