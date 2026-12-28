import {
  SequenceGuard,
  buildHostSnapshot,
  createDamageEvent,
  createFingerCueEvent,
  createGameOverEvent,
  createPelletEvent,
  createRestartEvent,
  createWelcomeMessage,
  decodeProtocolMessage,
  encodeProtocolMessage,
  type HostSnapshotPacket,
  type ProtocolMessage,
  type RealtimeMessage,
  type ReliableMessage,
} from '../net/protocol.ts';
import type { PeerSessionCallbacks } from '../net/peerSession.ts';
import { NETWORK_SYNC_INTERVAL } from '../sim/constants.ts';
import { nextMap, pickSeed } from '../sim/difficulty.ts';
import {
  FixedStepRunner,
  createLevelSimState,
  createSimState,
  createTutorialSimState,
  handleFingerCommand,
  markVrConnected,
  markVrReady,
  pauseSimForVrDisconnect,
  stepSimulation,
} from '../sim/engine.ts';
import { consumeHeldItem } from '../sim/extras.ts';
import { interactWithGadget } from '../sim/gadgets.ts';
import { fireLaser } from '../sim/laser.ts';
import { RemotePoseGate } from '../sim/poseGate.ts';
import type { LevelFile } from '../sim/levelFormat.ts';
import { generateRoomCodeFromSeed } from '../sim/rng.ts';
import type { Tuning } from '../sim/tuning.ts';
import { skipLesson } from '../sim/tutorial.ts';
import type { SimEvent, SimState } from '../sim/types.ts';
import { HandBot } from './HandBot.ts';
import { AI_SKILLS, type AiSkillName } from './skill.ts';

const HOST_PEER_ID = 'ia';
const TICK_MS = 1000 / 60;

export interface AiHostOptions {
  skill: AiSkillName;
  /** Niveau de départ, quand aucune carte n'est imposée. */
  level: number;
  /** Carte imposée, rejouée jusqu'à la victoire ; sinon une carte du niveau. */
  seed: number | null;
  /** Niveau personnalisé, rejoué à chaque manche ; il l'emporte sur la graine. */
  custom?: LevelFile | null;
  tuning: Tuning;
  /** Commence par le tutoriel ; la manche suivante est une vraie partie. */
  tutorial?: boolean;
}

function randomInt(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 1;
}

/**
 * Hôte local tenu par une IA : remplace le téléphone et le réseau quand le coureur joue seul.
 * Même surface que `PeerSession` et mêmes messages, encodés et validés comme sur le réseau :
 * la vue du coureur ne fait pas la différence.
 */
export class AiHost {
  private readonly options: AiHostOptions;
  private readonly callbacks: PeerSessionCallbacks;
  private readonly poseGate = new RemotePoseGate();
  private readonly poseSeqGuard = new SequenceGuard();
  private readonly runner = new FixedStepRunner();
  private readonly inbox: ProtocolMessage[] = [];
  private state: SimState;
  /** Vrai tant que la carte imposée n'est pas gagnée. */
  private pinned: boolean;
  private hand: HandBot;
  private snapshotSeq = 0;
  private syncAccumulator = 0;
  private lastTickMs = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: AiHostOptions, callbacks: PeerSessionCallbacks) {
    this.options = options;
    this.callbacks = callbacks;
    this.pinned = options.seed !== null;
    this.state = options.tutorial
      ? createTutorialSimState()
      : options.custom
        ? createLevelSimState(options.custom, 1, options.tuning)
        : createSimState(options.seed ?? pickSeed(options.level, randomInt()), 1, options.tuning);
    this.hand = this.createHand();
  }

  connect(): void {
    if (this.timer !== null) return;
    this.lastTickMs = performance.now();
    this.timer = setInterval(() => this.tick(performance.now()), TICK_MS);
    this.callbacks.onPeerConnected?.(HOST_PEER_ID);
  }

  leave(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.inbox.length = 0;
  }

  sendReliable(msg: ReliableMessage): void {
    this.receive(msg);
  }

  sendRealtime(msg: RealtimeMessage): void {
    this.receive(msg);
  }

  /** Nouvelle manche : niveau suivant après une victoire, même niveau sinon ou s'il est personnalisé. */
  nextRound(): void {
    const { state } = this;
    if (state.custom) {
      this.state = createLevelSimState(state.custom, state.roundId + 1, this.options.tuning);
    } else {
      const next = nextMap(state, state.status === 'victory', this.pinned, randomInt());
      this.pinned = next.pinned;
      this.state = createSimState(next.seed, state.roundId + 1, this.options.tuning);
    }
    this.hand = this.createHand();
    this.inbox.length = 0;
    this.runner.reset();
    this.poseGate.reset();
    markVrConnected(this.state);
    this.deliver(
      createRestartEvent({
        seed: this.state.seed,
        custom: this.state.custom,
        roundId: this.state.roundId,
        snapshot: this.buildSnapshot(),
      }),
    );
  }

  /** Tutoriel : le coureur, seul humain, passe l'étape en cours. */
  skipLesson(): void {
    this.dispatch(skipLesson(this.state));
    this.sendSnapshot();
  }

  private createHand(): HandBot {
    return new HandBot(AI_SKILLS[this.options.skill], randomInt(), { guide: true, dictated: true });
  }

  private receive(msg: ProtocolMessage): void {
    const decoded = decodeProtocolMessage(encodeProtocolMessage(msg));
    if (decoded && this.timer !== null) this.inbox.push(decoded);
  }

  private deliver(msg: ProtocolMessage): void {
    const decoded = decodeProtocolMessage(encodeProtocolMessage(msg));
    if (!decoded) return;
    if (decoded.t === 'p' || decoded.t === 's') this.callbacks.onRealtimeMessage?.(decoded);
    else this.callbacks.onReliableMessage?.(decoded);
  }

  private tick(nowMs: number): void {
    const dt = Math.max(0, (nowMs - this.lastTickMs) / 1000);
    this.lastTickMs = nowMs;
    for (const msg of this.inbox.splice(0)) this.handle(msg, nowMs);
    this.runner.advance(dt, (step) => {
      this.dispatch(this.hand.step(this.state, step));
      this.dispatch(stepSimulation(this.state, step));
    });
    this.syncAccumulator += Math.min(dt, 0.1);
    if (this.syncAccumulator >= NETWORK_SYNC_INTERVAL) {
      this.syncAccumulator %= NETWORK_SYNC_INTERVAL;
      this.sendSnapshot();
    }
  }

  private handle(msg: ProtocolMessage, nowMs: number): void {
    const { state } = this;
    if (msg.t === 'p') {
      if (!this.poseSeqGuard.accept(msg.seq)) return;
      if (this.poseGate.submit(state, msg, msg.epoch, nowMs) === 'corrected') this.sendSnapshot();
      return;
    }
    if (msg.t === 'hello') {
      markVrConnected(state);
      this.deliver(
        createWelcomeMessage({
          seed: state.seed,
          custom: state.custom,
          code: generateRoomCodeFromSeed(state.seed),
          roundId: state.roundId,
          paused: false,
          snapshot: this.buildSnapshot(),
        }),
      );
      return;
    }
    if (!('roundId' in msg) || msg.roundId !== state.roundId) return;
    switch (msg.t) {
      case 'vr_ready':
        if (markVrReady(state)) {
          this.runner.reset();
          this.poseGate.reset();
        }
        break;
      case 'vr_inactive':
        pauseSimForVrDisconnect(state);
        handleFingerCommand(state, { type: 'cancel', x: state.finger.x, z: state.finger.z });
        this.runner.reset();
        this.poseGate.reset();
        break;
      case 'use_item':
        if (consumeHeldItem(state, msg.yaw)) this.poseGate.reset();
        break;
      case 'interact':
        // À deux, le clavier de la porte n'existe pas : ici, il remplace la voix du coureur.
        this.dispatch(
          msg.device === 'keypad'
            ? this.hand.hear(state, msg.value)
            : interactWithGadget(state, msg.device, msg.value),
        );
        break;
      case 'fire':
        fireLaser(state, msg);
        break;
      default:
        return;
    }
    this.sendSnapshot();
  }

  private buildSnapshot(): HostSnapshotPacket {
    this.snapshotSeq += 1;
    return buildHostSnapshot(this.state, this.snapshotSeq, false, Math.round(performance.now()));
  }

  private sendSnapshot(): void {
    this.deliver(this.buildSnapshot());
  }

  /** Événements ponctuels du protocole ; tout le reste voyage dans les snapshots. */
  private dispatch(events: readonly SimEvent[]): void {
    for (const evt of events) {
      switch (evt.type) {
        case 'pellet_collected':
          this.deliver(
            createPelletEvent({
              pelletIndex: evt.pelletIndex,
              collectedCount: evt.collectedCount,
              totalCount: evt.totalCount,
              energy: evt.energy,
            }),
          );
          break;
        case 'player_damaged':
          this.deliver(
            createDamageEvent({
              lives: evt.lives,
              knockbackVx: evt.knockbackVx,
              knockbackVz: evt.knockbackVz,
              duration: evt.duration,
              invincibleSeconds: evt.invincibleSeconds,
            }),
          );
          break;
        case 'finger_appear':
          this.deliver(createFingerCueEvent({ kind: 'appear', x: evt.x, z: evt.z }));
          break;
        case 'finger_retract':
          this.deliver(createFingerCueEvent({ kind: 'retract', x: evt.x, z: evt.z }));
          break;
        case 'game_over':
          this.deliver(
            createGameOverEvent({
              roundId: this.state.roundId,
              status: evt.status,
              lives: this.state.player.lives,
            }),
          );
          this.sendSnapshot();
          break;
      }
    }
  }
}
