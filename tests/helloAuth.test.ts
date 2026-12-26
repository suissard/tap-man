// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import type { PeerDiagnostics, PeerSessionCallbacks } from '../src/net/peerSession.ts';
import { PROTOCOL_VERSION, type ReliableMessage } from '../src/net/protocol.ts';

const mockState = vi.hoisted(() => ({
  instances: [] as { callbacks: PeerSessionCallbacks; reliableSent: ReliableMessage[]; leaveCalls: number }[],
}));

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class {
    readonly reliableSent: ReliableMessage[] = [];
    leaveCalls = 0;
    readonly callbacks: PeerSessionCallbacks;

    constructor(_role: 'host' | 'client', _code: string, callbacks: PeerSessionCallbacks = {}) {
      this.callbacks = callbacks;
      mockState.instances.push(this);
    }
    connect(): void {}
    leave(): void {
      this.leaveCalls += 1;
    }
    sendRealtime(): void {}
    sendReliable(msg: ReliableMessage): void {
      this.reliableSent.push(msg);
    }
    getDiagnostics(): PeerDiagnostics {
      return {
        status: 'waiting_peer',
        detail: 'En attente',
        realtimeMode: 'pending',
        rttMs: null,
        relayOpenCount: 1,
        relayTotalCount: 1,
      };
    }
  },
}));

import { MobileApp } from '../src/mobile/MobileApp.ts';

describe('Authentification du handshake hello côté hôte mobile', () => {
  let app: MobileApp;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  const roomCode = (): string => (app as unknown as { roomCode: string }).roomCode;
  const current = () => {
    const inst = mockState.instances[mockState.instances.length - 1];
    if (!inst) throw new Error('Session absente');
    return inst;
  };

  beforeEach(() => {
    mockState.instances = [];
    window.sessionStorage.clear();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => createCanvas2DStub() as unknown as RenderingContext,
    );
    const root = document.createElement('div');
    document.body.appendChild(root);
    app = new MobileApp(root);
  });

  afterEach(() => {
    app.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('rejette un hello avec un code de salle incorrect sans envoyer welcome', () => {
    const wrongCode = roomCode() === 'ABCD' ? 'WXYZ' : 'ABCD';
    current().callbacks.onReliableMessage?.(
      { v: PROTOCOL_VERSION, t: 'hello', role: 'vr', code: wrongCode },
      'peer-bad',
    );
    expect(current().reliableSent).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('code incorrect'));
  });

  it('rejette un hello avec un rôle non autorisé sans envoyer welcome', () => {
    current().callbacks.onReliableMessage?.(
      { v: PROTOCOL_VERSION, t: 'hello', role: 'host' as 'vr', code: roomCode() },
      'peer-bad-role',
    );
    expect(current().reliableSent).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('rôle non autorisé'));
  });

  it('accepte un hello valide puis refuse un second pair déjà connecté', () => {
    current().callbacks.onReliableMessage?.(
      { v: PROTOCOL_VERSION, t: 'hello', role: 'vr', code: roomCode() },
      'peer-1',
    );
    expect(current().reliableSent.map((m) => m.t)).toEqual(['welcome']);

    current().callbacks.onReliableMessage?.(
      { v: PROTOCOL_VERSION, t: 'hello', role: 'vr', code: roomCode() },
      'peer-2',
    );
    expect(current().reliableSent.map((m) => m.t)).toEqual(['welcome']);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('déjà connecté'));
  });

  it('accepte le simulateur VR (role: sim) et autorise une reconnexion après déconnexion', () => {
    current().callbacks.onReliableMessage?.(
      { v: PROTOCOL_VERSION, t: 'hello', role: 'sim', code: roomCode() },
      'peer-1',
    );
    expect(current().reliableSent).toHaveLength(1);

    current().callbacks.onPeerDisconnected?.('peer-1');
    current().callbacks.onReliableMessage?.(
      { v: PROTOCOL_VERSION, t: 'hello', role: 'vr', code: roomCode() },
      'peer-2',
    );
    expect(current().reliableSent).toHaveLength(2);
    expect(current().reliableSent[1]?.t).toBe('welcome');
  });

  it('affiche le bouton de reprise sur erreur réseau et recrée une session au clic', () => {
    const first = current();
    first.callbacks.onError?.('Délai de reconnexion dépassé');
    const retryBtn = document.querySelector<HTMLButtonElement>('#btn-retry-net');
    expect(retryBtn?.classList.contains('hidden')).toBe(false);

    retryBtn?.click();
    expect(first.leaveCalls).toBe(1);
    expect(mockState.instances).toHaveLength(2);
  });
});
