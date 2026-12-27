import { getRelaySockets, joinRoom, type MessageAction, type Room } from 'trystero';
import {
  PROTOCOL_VERSION,
  decodeProtocolMessage,
  encodeProtocolMessage,
  type RealtimeMessage,
  type ReliableMessage,
} from './protocol.ts';

export type ConnectionStatus =
  | 'idle'
  | 'connecting_relay'
  | 'waiting_peer'
  | 'handshaking'
  | 'connected'
  | 'error';

export type RealtimeChannelMode = 'pending' | 'unreliable-dc' | 'fallback-action';

export interface PeerDiagnostics {
  status: ConnectionStatus;
  detail: string;
  realtimeMode: RealtimeChannelMode;
  rttMs: number | null;
  relayOpenCount: number;
  relayTotalCount: number;
}

export interface PeerSessionCallbacks {
  onStatusChange?: (diag: PeerDiagnostics) => void;
  onPeerConnected?: (peerId: string) => void;
  onPeerDisconnected?: (peerId: string) => void;
  onRealtimeMessage?: (msg: RealtimeMessage, peerId?: string) => void;
  onReliableMessage?: (msg: ReliableMessage, peerId?: string) => void;
  /** Voix du partenaire (piste audio WebRTC). */
  onVoiceStream?: (stream: MediaStream) => void;
  onError?: (message: string) => void;
}

const APP_ID = 'tap-man.finger-maze.v2';
const UNRELIABLE_DC_ID = 100;
const UNRELIABLE_DC_LABEL = 'tapman-realtime';
const RELAY_TIMEOUT_MS = 10000;
const PEER_TIMEOUT_MS = 18000;
/** Délai d'attente de reconnexion après déconnexion d'un pair avant erreur explicite (ms). */
export const RECONNECT_TIMEOUT_MS = 30000;
/** Seuil de contre-pression sur le canal temps réel (64 Ko) : au-delà, le paquet est sauté. */
export const REALTIME_MAX_BUFFERED_BYTES = 64 * 1024;

export interface TurnEnv {
  VITE_TURN_URL?: string;
  VITE_TURN_USERNAME?: string;
  VITE_TURN_CREDENTIAL?: string;
}

/**
 * STUN publics, plus un serveur TURN facultatif fourni au build (`VITE_TURN_*`) pour les
 * réseaux où la connexion directe est impossible (NAT strict, certains réseaux 4G/5G).
 * Ces valeurs finissent dans le JavaScript public : utiliser des identifiants limités.
 */
export function buildIceConfig(env: TurnEnv): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  const urls = (env.VITE_TURN_URL ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  if (urls.length > 0) {
    iceServers.push({
      urls,
      username: env.VITE_TURN_USERNAME ?? '',
      credential: env.VITE_TURN_CREDENTIAL ?? '',
    });
  }
  return { iceServers };
}

const ICE_CONFIG = buildIceConfig(
  (import.meta as unknown as { env?: TurnEnv }).env ?? {},
);

/**
 * Session P2P WebRTC sans backend basée sur Trystero (relais Nostr publics).
 * - Canal fiable : `room.makeAction('reliable')` pour les événements critiques.
 * - Canal temps réel (30 Hz) : `RTCDataChannel` négocié (`ordered: false, maxRetransmits: 0`),
 *   avec repli automatique sur une action Trystero dédiée si le canal direct échoue.
 * - Voix : piste audio ajoutée à la même connexion WebRTC, renégociée par Trystero.
 */
export class PeerSession {
  readonly role: 'host' | 'client';
  readonly roomCode: string;

  private room: Room | null = null;
  private reliableAction: MessageAction<Uint8Array> | null = null;
  private fallbackRealtimeAction: MessageAction<Uint8Array> | null = null;
  private realtimeChannel: RTCDataChannel | null = null;
  private activePeerId: string | null = null;
  private voiceStream: MediaStream | null = null;

  private status: ConnectionStatus = 'idle';
  private detail = 'En attente de connexion…';
  private realtimeMode: RealtimeChannelMode = 'pending';
  private rttMs: number | null = null;
  private pingSeq = 0;
  private disposed = false;
  private relayTimedOut = false;

  private relayPollTimer: number | null = null;
  private relayTimeoutTimer: number | null = null;
  private peerTimeoutTimer: number | null = null;
  private dcFallbackTimer: number | null = null;
  private pingTimer: number | null = null;
  private unsubscribers: Array<() => void> = [];

  private readonly callbacks: PeerSessionCallbacks;

  constructor(role: 'host' | 'client', roomCode: string, callbacks: PeerSessionCallbacks = {}) {
    this.role = role;
    this.roomCode = roomCode.toUpperCase();
    this.callbacks = callbacks;
  }

  getDiagnostics(): PeerDiagnostics {
    const relayStats = this.countRelays();
    return {
      status: this.status,
      detail: this.detail,
      realtimeMode: this.realtimeMode,
      rttMs: this.rttMs,
      relayOpenCount: relayStats.open,
      relayTotalCount: relayStats.total,
    };
  }

  connect(): void {
    if (this.room || this.disposed) return;

    this.setStatus('connecting_relay', 'Connexion au relais public de signalisation…');

    try {
      const room = joinRoom(
        {
          appId: APP_ID,
          // Permet à deux onglets du même navigateur (Mobile + Simulateur VR) de se voir.
          identity: 'none',
          maxUsers: 2,
          rtcConfig: ICE_CONFIG,
          relayConfig: {
            warnOnRelayFailure: false,
          },
        },
        `room-${this.roomCode}`,
      );
      this.room = room;

      this.reliableAction = room.makeAction<Uint8Array>('reliable');
      this.fallbackRealtimeAction = room.makeAction<Uint8Array>('realtime-fb');

      this.unsubscribers.push(
        this.reliableAction.onMessage((payload, context) => {
          if (this.disposed) return;
          const peerId = context?.peerId;
          if (!this.activePeerId || peerId !== this.activePeerId) return;
          const msg = decodeProtocolMessage(payload);
          if (!msg || msg.t === 'p' || msg.t === 's') return;
          if (msg.t === 'ping') {
            this.sendReliable({ v: PROTOCOL_VERSION, t: 'pong', id: msg.id, sentAtMs: msg.sentAtMs });
            return;
          }
          if (msg.t === 'pong') {
            const measured = Math.max(0, Math.round(performance.now() - msg.sentAtMs));
            this.rttMs = measured;
            this.emitDiag();
            return;
          }
          this.callbacks.onReliableMessage?.(msg, peerId);
        }),
        this.fallbackRealtimeAction.onMessage((payload, context) => {
          if (this.disposed) return;
          const peerId = context?.peerId;
          if (!this.activePeerId || peerId !== this.activePeerId) return;
          const msg = decodeProtocolMessage(payload);
          if (!msg || (msg.t !== 'p' && msg.t !== 's')) return;
          this.callbacks.onRealtimeMessage?.(msg, peerId);
        }),
        room.onPeerJoin(({ peerId }) => {
          if (this.disposed) return;
          if (this.activePeerId !== null) {
            console.warn(
              `[reseau] onPeerJoin ignoré (${peerId}) : pair actif déjà présent (${this.activePeerId}).`,
            );
            return;
          }
          this.clearPeerTimeout();
          this.relayTimedOut = false;
          this.activePeerId = peerId;
          this.setStatus('handshaking', 'Pair détecté, ouverture des canaux P2P…');
          this.setupUnreliableChannel(peerId);
          this.setStatus('connected', 'Connecté en P2P WebRTC.');
          this.startPingLoop();
          this.publishVoice();
          this.callbacks.onPeerConnected?.(peerId);
        }),
        room.onPeerLeave(({ peerId }) => {
          if (this.disposed) return;
          if (this.activePeerId === peerId) {
            this.activePeerId = null;
            this.teardownRealtimeChannel();
            this.stopPingLoop();
            this.rttMs = null;
            this.setStatus(
              'waiting_peer',
              this.role === 'host'
                ? 'Le joueur VR s’est déconnecté. En attente de reconnexion…'
                : 'Hôte mobile déconnecté. En attente de reconnexion…',
            );
            this.startPeerTimeout(
              RECONNECT_TIMEOUT_MS,
              this.role === 'host'
                ? 'Le joueur VR ne s’est pas reconnecté après 30 s. Vérifiez la connexion ou réessayez.'
                : 'L’hôte mobile ne s’est pas reconnecté après 30 s. Vérifiez le code ou réessayez.',
            );
            this.callbacks.onPeerDisconnected?.(peerId);
          }
        }),
        room.onPeerStream((stream, { peerId }) => {
          if (this.disposed || peerId !== this.activePeerId) return;
          this.callbacks.onVoiceStream?.(stream);
        }),
        room.onError((err) => {
          if (this.disposed) return;
          if (err.code === 'room-full') {
            this.reportError('Salle pleine (2 joueurs maximum). Vérifiez le code.');
            return;
          }
          if (err.code === 'relay-failed') {
            this.reportError(
              'Relais public de signalisation inaccessible. Vérifiez la connexion internet ou réessayez.',
            );
            return;
          }
          if (err.code === 'peer-connect-failed' || err.code === 'handshake-failed') {
            this.reportError(
              'Échec de la connexion directe WebRTC (pare-feu / NAT strict). Réessayez sur le même Wi-Fi.',
            );
            return;
          }
          this.reportError(`Erreur réseau P2P : ${err.message}`);
        }),
      );

      this.startRelayWatch();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.reportError(`Impossible d’initialiser la session WebRTC : ${reason}`);
    }
  }

  sendReliable(msg: ReliableMessage): void {
    if (!this.reliableAction || !this.activePeerId || this.disposed) return;
    const encoded = encodeProtocolMessage(msg);
    void this.reliableAction.send(encoded, { target: this.activePeerId }).catch(() => {
      // Ignoré silencieusement si le pair se déconnecte pendant l'envoi.
    });
  }

  /** Envoie ce flux audio au pair, dès maintenant et après chaque reconnexion. */
  setVoiceStream(stream: MediaStream | null): void {
    if (this.disposed || stream === this.voiceStream) return;
    const { room, activePeerId, voiceStream: previous } = this;
    if (previous && room && activePeerId) room.removeStream(previous, { target: activePeerId });
    this.voiceStream = stream;
    this.publishVoice();
  }

  sendRealtime(msg: RealtimeMessage): void {
    if (!this.activePeerId || this.disposed) return;

    if (this.realtimeChannel && this.realtimeChannel.readyState === 'open') {
      // Contre-pression : saute l'envoi si le tampon SCTP dépasse le seuil (le prochain snapshot est complet).
      if (this.realtimeChannel.bufferedAmount > REALTIME_MAX_BUFFERED_BYTES) {
        return;
      }
      const encoded = encodeProtocolMessage(msg);
      try {
        this.realtimeChannel.send(encoded as Uint8Array<ArrayBuffer>);
        return;
      } catch {
        // Bascule ponctuelle sur l'action de repli si le canal direct échoue.
      }
    }

    if (this.fallbackRealtimeAction) {
      const encoded = encodeProtocolMessage(msg);
      void this.fallbackRealtimeAction.send(encoded, { target: this.activePeerId }).catch(() => {
        // Canal temps réel : perte tolérée.
      });
    }
  }

  leave(): void {
    this.disposed = true;
    this.clearTimers();
    this.teardownRealtimeChannel();
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // Désabonnement tolérant.
      }
    }
    this.unsubscribers = [];
    if (this.room) {
      void this.room.leave().catch(() => {
        // Fermeture tolérante.
      });
      this.room = null;
    }
    this.activePeerId = null;
    this.reliableAction = null;
    this.fallbackRealtimeAction = null;
    this.voiceStream = null;
  }

  private publishVoice(): void {
    if (!this.room || !this.activePeerId || !this.voiceStream) return;
    void this.room.addStream(this.voiceStream, { target: this.activePeerId }).catch(() => {
      // Pair parti pendant l'envoi : le flux est republié à la reconnexion.
    });
  }

  private setupUnreliableChannel(peerId: string): void {
    this.teardownRealtimeChannel();
    const peerInfo = this.room?.getPeers()[peerId];
    const pc = peerInfo?.connection;

    if (!pc) {
      this.realtimeMode = 'fallback-action';
      this.emitDiag();
      return;
    }

    try {
      const dc = pc.createDataChannel(UNRELIABLE_DC_LABEL, {
        negotiated: true,
        id: UNRELIABLE_DC_ID,
        ordered: false,
        maxRetransmits: 0,
      });
      dc.binaryType = 'arraybuffer';

      const fallbackTimer = window.setTimeout(() => {
        if (this.disposed) return;
        if (this.realtimeChannel === dc && dc.readyState !== 'open') {
          this.realtimeMode = 'fallback-action';
          this.emitDiag();
        }
      }, 3000);
      this.dcFallbackTimer = fallbackTimer;

      dc.addEventListener('open', () => {
        window.clearTimeout(fallbackTimer);
        if (this.dcFallbackTimer === fallbackTimer) this.dcFallbackTimer = null;
        if (this.disposed) return;
        this.realtimeMode = 'unreliable-dc';
        this.emitDiag();
      });

      dc.addEventListener('message', (event: MessageEvent<ArrayBuffer | string>) => {
        if (this.disposed || typeof event.data === 'string') return;
        if (!this.activePeerId || peerId !== this.activePeerId || this.realtimeChannel !== dc) {
          return;
        }
        const msg = decodeProtocolMessage(event.data);
        if (!msg || (msg.t !== 'p' && msg.t !== 's')) return;
        this.callbacks.onRealtimeMessage?.(msg, peerId);
      });

      dc.addEventListener('error', () => {
        if (this.disposed) return;
        if (this.realtimeChannel === dc && dc.readyState !== 'open') {
          this.realtimeMode = 'fallback-action';
          this.emitDiag();
        }
      });

      dc.addEventListener('close', () => {
        window.clearTimeout(fallbackTimer);
        if (this.dcFallbackTimer === fallbackTimer) this.dcFallbackTimer = null;
        if (this.disposed) return;
        if (this.realtimeChannel === dc) {
          this.realtimeMode = 'fallback-action';
          this.emitDiag();
        }
      });

      this.realtimeChannel = dc;
    } catch {
      this.realtimeMode = 'fallback-action';
      this.emitDiag();
    }
  }

  private teardownRealtimeChannel(): void {
    if (this.dcFallbackTimer !== null) {
      window.clearTimeout(this.dcFallbackTimer);
      this.dcFallbackTimer = null;
    }
    if (this.realtimeChannel) {
      try {
        this.realtimeChannel.close();
      } catch {
        // Ignoré.
      }
      this.realtimeChannel = null;
    }
    this.realtimeMode = 'pending';
  }

  private countRelays(): { open: number; total: number } {
    try {
      const sockets = getRelaySockets();
      const values = Object.values(sockets);
      const open = values.filter((s) => s.readyState === WebSocket.OPEN).length;
      return { open, total: values.length };
    } catch {
      return { open: 0, total: 0 };
    }
  }

  private startRelayWatch(): void {
    this.relayPollTimer = window.setInterval(() => {
      if (this.disposed || this.activePeerId) return;
      const { open, total } = this.countRelays();
      if (open > 0 && (this.status === 'connecting_relay' || this.relayTimedOut)) {
        this.relayTimedOut = false;
        this.clearRelayTimeout();
        this.setStatus(
          'waiting_peer',
          this.role === 'host'
            ? `En attente du joueur VR (relais actifs : ${open}/${total})…`
            : `Recherche de la salle ${this.roomCode} (relais actifs : ${open}/${total})…`,
        );
        if (this.role === 'client') {
          this.startPeerTimeout();
        }
      }
    }, 350);

    this.relayTimeoutTimer = window.setTimeout(() => {
      if (this.disposed || this.activePeerId) return;
      const { open } = this.countRelays();
      if (open === 0 && this.status === 'connecting_relay') {
        this.relayTimedOut = true;
        this.reportError(
          'Aucun relais public de signalisation ne répond après 10 s. Vérifiez votre accès réseau ou réessayez.',
        );
      }
    }, RELAY_TIMEOUT_MS);
  }

  private startPeerTimeout(
    timeoutMs = PEER_TIMEOUT_MS,
    errorMessage = `Aucun hôte trouvé pour le code ${this.roomCode}. Vérifiez le code affiché sur le mobile.`,
  ): void {
    this.clearPeerTimeout();
    this.peerTimeoutTimer = window.setTimeout(() => {
      if (this.disposed || this.activePeerId) return;
      this.reportError(errorMessage);
    }, timeoutMs);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = window.setInterval(() => {
      if (!this.activePeerId || this.disposed) return;
      this.pingSeq += 1;
      this.sendReliable({
        v: PROTOCOL_VERSION,
        t: 'ping',
        id: this.pingSeq,
        sentAtMs: performance.now(),
      });
    }, 2000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearRelayTimeout(): void {
    if (this.relayTimeoutTimer !== null) {
      window.clearTimeout(this.relayTimeoutTimer);
      this.relayTimeoutTimer = null;
    }
  }

  private clearPeerTimeout(): void {
    if (this.peerTimeoutTimer !== null) {
      window.clearTimeout(this.peerTimeoutTimer);
      this.peerTimeoutTimer = null;
    }
  }

  private clearTimers(): void {
    if (this.relayPollTimer !== null) {
      window.clearInterval(this.relayPollTimer);
      this.relayPollTimer = null;
    }
    this.clearRelayTimeout();
    this.clearPeerTimeout();
    this.stopPingLoop();
  }

  private setStatus(status: ConnectionStatus, detail: string): void {
    this.status = status;
    this.detail = detail;
    this.emitDiag();
  }

  private reportError(message: string): void {
    this.setStatus('error', message);
    this.callbacks.onError?.(message);
  }

  private emitDiag(): void {
    this.callbacks.onStatusChange?.(this.getDiagnostics());
  }
}
