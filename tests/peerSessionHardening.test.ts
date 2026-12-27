// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROTOCOL_VERSION,
  encodeProtocolMessage,
  type RealtimeMessage,
  type ReliableMessage,
} from '../src/net/protocol.ts';

type ActionHandler = (payload: Uint8Array, context: { peerId: string }) => void;
type PeerEventHandler = (context: { peerId: string }) => void;
type StreamHandler = (stream: MediaStream, context: { peerId: string }) => void;

const trysteroMock = vi.hoisted(() => ({
  actions: {} as Record<string, { handler: ActionHandler | null; send: ReturnType<typeof vi.fn>; unsub: ReturnType<typeof vi.fn> }>,
  onPeerJoin: null as PeerEventHandler | null,
  onPeerLeave: null as PeerEventHandler | null,
  onPeerStream: null as StreamHandler | null,
  addStream: vi.fn(),
  removeStream: vi.fn(),
  unsubs: [] as ReturnType<typeof vi.fn>[],
  dc: null as {
    readyState: string;
    binaryType: string;
    bufferedAmount: number;
    send: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    listeners: Record<string, ((evt: unknown) => void)[]>;
    addEventListener: (type: string, cb: (evt: unknown) => void) => void;
    emit: (type: string, evt?: unknown) => void;
  } | null,
  relayOpen: true,
}));

vi.mock('trystero', () => ({
  getRelaySockets: () => ({
    'wss://relay.example': { readyState: trysteroMock.relayOpen ? WebSocket.OPEN : WebSocket.CLOSED },
  }),
  joinRoom: () => {
    const createDc = () => {
      const listeners: Record<string, ((evt: unknown) => void)[]> = {};
      const dc = {
        readyState: 'open',
        binaryType: 'arraybuffer',
        bufferedAmount: 0,
        send: vi.fn(),
        close: vi.fn(),
        listeners,
        addEventListener: (type: string, cb: (evt: unknown) => void) => {
          (listeners[type] ??= []).push(cb);
        },
        emit: (type: string, evt?: unknown) => {
          for (const cb of listeners[type] ?? []) cb(evt);
        },
      };
      trysteroMock.dc = dc;
      return dc;
    };

    return {
      makeAction: (name: string) => {
        const entry = {
          handler: null as ActionHandler | null,
          send: vi.fn().mockResolvedValue(undefined),
          unsub: vi.fn(),
        };
        trysteroMock.actions[name] = entry;
        trysteroMock.unsubs.push(entry.unsub);
        return {
          onMessage: (handler: ActionHandler) => {
            entry.handler = handler;
            return entry.unsub;
          },
          send: entry.send,
        };
      },
      onPeerJoin: (handler: PeerEventHandler) => {
        trysteroMock.onPeerJoin = handler;
        const u = vi.fn();
        trysteroMock.unsubs.push(u);
        return u;
      },
      onPeerLeave: (handler: PeerEventHandler) => {
        trysteroMock.onPeerLeave = handler;
        const u = vi.fn();
        trysteroMock.unsubs.push(u);
        return u;
      },
      onPeerStream: (handler: StreamHandler) => {
        trysteroMock.onPeerStream = handler;
        const u = vi.fn();
        trysteroMock.unsubs.push(u);
        return u;
      },
      addStream: trysteroMock.addStream,
      removeStream: trysteroMock.removeStream,
      onError: () => {
        const u = vi.fn();
        trysteroMock.unsubs.push(u);
        return u;
      },
      getPeers: () => ({
        'peer-1': { connection: { createDataChannel: createDc } },
        'peer-2': { connection: { createDataChannel: createDc } },
      }),
      leave: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

import {
  PeerSession,
  REALTIME_MAX_BUFFERED_BYTES,
  RECONNECT_TIMEOUT_MS,
} from '../src/net/peerSession.ts';

function pose(seq: number): RealtimeMessage {
  return {
    v: PROTOCOL_VERSION,
    t: 'p',
    seq,
    x: 2,
    z: 2,
    y: 1.6,
    yaw: 0,
    standingHeight: 1.65,
    crouching: false,
    epoch: 0,
  };
}

describe('Durcissement PeerSession (pair actif, disposed, contre-pression, timeout)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    trysteroMock.actions = {};
    trysteroMock.onPeerJoin = null;
    trysteroMock.onPeerLeave = null;
    trysteroMock.addStream.mockReset().mockResolvedValue(undefined);
    trysteroMock.removeStream.mockReset();
    trysteroMock.unsubs = [];
    trysteroMock.dc = null;
    trysteroMock.relayOpen = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('ignore les messages d’un pair inconnu et un onPeerJoin secondaire', () => {
    const onRealtime = vi.fn();
    const onReliable = vi.fn();
    const onConnected = vi.fn();
    const session = new PeerSession('host', 'ABCD', {
      onRealtimeMessage: onRealtime,
      onReliableMessage: onReliable,
      onPeerConnected: onConnected,
    });
    session.connect();

    trysteroMock.onPeerJoin?.({ peerId: 'peer-1' });
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledWith('peer-1');

    // Second onPeerJoin ignoré : activePeerId reste peer-1.
    trysteroMock.onPeerJoin?.({ peerId: 'peer-2' });
    expect(onConnected).toHaveBeenCalledTimes(1);

    // Messages instantanés et fiables depuis un pair inconnu ignorés.
    trysteroMock.actions['realtime-fb']?.handler?.(encodeProtocolMessage(pose(1)), { peerId: 'peer-2' });
    trysteroMock.actions.reliable?.handler?.(
      encodeProtocolMessage({ v: PROTOCOL_VERSION, t: 'hello', role: 'vr', code: 'ABCD' } satisfies ReliableMessage),
      { peerId: 'peer-2' },
    );
    expect(onRealtime).not.toHaveBeenCalled();
    expect(onReliable).not.toHaveBeenCalled();

    // Messages depuis le pair actif acceptés.
    trysteroMock.actions['realtime-fb']?.handler?.(encodeProtocolMessage(pose(2)), { peerId: 'peer-1' });
    expect(onRealtime).toHaveBeenCalledTimes(1);
    expect(onRealtime).toHaveBeenCalledWith(expect.objectContaining({ t: 'p', seq: 2 }), 'peer-1');

    session.leave();
  });

  it('bloque les callbacks après leave() et appelle tous les désabonnements', () => {
    const onRealtime = vi.fn();
    const onReliable = vi.fn();
    const session = new PeerSession('host', 'ABCD', {
      onRealtimeMessage: onRealtime,
      onReliableMessage: onReliable,
    });
    session.connect();
    trysteroMock.onPeerJoin?.({ peerId: 'peer-1' });

    const reliableHandler = trysteroMock.actions.reliable?.handler;
    const fbHandler = trysteroMock.actions['realtime-fb']?.handler;
    const dc = trysteroMock.dc;

    session.leave();

    for (const unsub of trysteroMock.unsubs) {
      expect(unsub).toHaveBeenCalledTimes(1);
    }

    reliableHandler?.(
      encodeProtocolMessage({ v: PROTOCOL_VERSION, t: 'hello', role: 'vr', code: 'ABCD' } satisfies ReliableMessage),
      { peerId: 'peer-1' },
    );
    fbHandler?.(encodeProtocolMessage(pose(3)), { peerId: 'peer-1' });
    dc?.emit('message', { data: encodeProtocolMessage(pose(4)).buffer });

    expect(onReliable).not.toHaveBeenCalled();
    expect(onRealtime).not.toHaveBeenCalled();
  });

  it('envoie la voix au pair, la republie après reconnexion et filtre les flux reçus', () => {
    const onVoice = vi.fn();
    const session = new PeerSession('host', 'ABCD', { onVoiceStream: onVoice });
    const mine = {} as MediaStream;
    const theirs = {} as MediaStream;
    session.connect();
    session.setVoiceStream(mine);
    expect(trysteroMock.addStream).not.toHaveBeenCalled();
    trysteroMock.onPeerJoin?.({ peerId: 'peer-1' });
    expect(trysteroMock.addStream).toHaveBeenLastCalledWith(mine, { target: 'peer-1' });
    trysteroMock.onPeerStream?.(theirs, { peerId: 'inconnu' });
    expect(onVoice).not.toHaveBeenCalled();
    trysteroMock.onPeerStream?.(theirs, { peerId: 'peer-1' });
    expect(onVoice).toHaveBeenCalledWith(theirs);

    trysteroMock.onPeerLeave?.({ peerId: 'peer-1' });
    trysteroMock.onPeerJoin?.({ peerId: 'peer-2' });
    expect(trysteroMock.addStream).toHaveBeenLastCalledWith(mine, { target: 'peer-2' });
    session.setVoiceStream(null);
    expect(trysteroMock.removeStream).toHaveBeenCalledWith(mine, { target: 'peer-2' });
    session.leave();
  });

  it('applique la contre-pression quand bufferedAmount dépasse 64 Ko', () => {
    const session = new PeerSession('host', 'ABCD');
    session.connect();
    trysteroMock.onPeerJoin?.({ peerId: 'peer-1' });

    const dc = trysteroMock.dc;
    const fb = trysteroMock.actions['realtime-fb'];
    if (!dc || !fb) throw new Error('Canal manquant');

    dc.bufferedAmount = REALTIME_MAX_BUFFERED_BYTES;
    session.sendRealtime(pose(1));
    expect(dc.send).toHaveBeenCalledTimes(1);

    dc.bufferedAmount = REALTIME_MAX_BUFFERED_BYTES + 1;
    session.sendRealtime(pose(2));
    expect(dc.send).toHaveBeenCalledTimes(1);
    expect(fb.send).not.toHaveBeenCalled();

    session.leave();
  });

  it('réarme le timeout après déconnexion et passe en erreur à l’expiration', () => {
    const onStatus = vi.fn();
    const onError = vi.fn();
    const session = new PeerSession('client', 'ABCD', {
      onStatusChange: onStatus,
      onError,
    });
    session.connect();
    trysteroMock.onPeerJoin?.({ peerId: 'peer-1' });
    trysteroMock.onPeerLeave?.({ peerId: 'peer-1' });

    expect(session.getDiagnostics().status).toBe('waiting_peer');
    expect(onError).not.toHaveBeenCalled();

    vi.advanceTimersByTime(RECONNECT_TIMEOUT_MS - 1);
    expect(onError).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(session.getDiagnostics().status).toBe('error');
    expect(onError).toHaveBeenCalledTimes(1);

    session.leave();
  });

  it('annule le timeout de reconnexion si le pair revient à temps', () => {
    const onError = vi.fn();
    const session = new PeerSession('host', 'ABCD', { onError });
    session.connect();
    trysteroMock.onPeerJoin?.({ peerId: 'peer-1' });
    trysteroMock.onPeerLeave?.({ peerId: 'peer-1' });
    vi.advanceTimersByTime(RECONNECT_TIMEOUT_MS / 2);
    trysteroMock.onPeerJoin?.({ peerId: 'peer-2' });
    vi.advanceTimersByTime(RECONNECT_TIMEOUT_MS);

    expect(onError).not.toHaveBeenCalled();
    expect(session.getDiagnostics().status).toBe('connected');
    session.leave();
  });
});
