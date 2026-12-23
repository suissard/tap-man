// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerDiagnostics, PeerSessionCallbacks } from '../src/net/peerSession.ts';
import type { HostSnapshotPacket, RealtimeMessage, ReliableMessage } from '../src/net/protocol.ts';
import { PROTOCOL_VERSION } from '../src/net/protocol.ts';
import { computeViewTransform, worldToScreen } from '../src/mobile/viewTransform.ts';
import { generateMaze, gridToWorld } from '../src/sim/maze.ts';

interface MockSessionState {
  callbacks: PeerSessionCallbacks | null;
  realtimeSent: RealtimeMessage[];
  reliableSent: ReliableMessage[];
  leaveCalls: number;
}

const mockSessionState: MockSessionState = {
  callbacks: null,
  realtimeSent: [],
  reliableSent: [],
  leaveCalls: 0,
};

vi.mock('../src/net/peerSession.ts', () => {
  return {
    PeerSession: class MockPeerSession {
      readonly role: 'host' | 'client';
      readonly roomCode: string;

      constructor(role: 'host' | 'client', roomCode: string, callbacks: PeerSessionCallbacks = {}) {
        this.role = role;
        this.roomCode = roomCode;
        mockSessionState.callbacks = callbacks;
      }

      connect(): void {
        // No-op en test.
      }

      leave(): void {
        mockSessionState.leaveCalls += 1;
      }

      sendRealtime(msg: RealtimeMessage): void {
        mockSessionState.realtimeSent.push(msg);
      }

      sendReliable(msg: ReliableMessage): void {
        mockSessionState.reliableSent.push(msg);
      }

      getDiagnostics(): PeerDiagnostics {
        return {
          status: 'connected',
          detail: 'Mock connecté',
          realtimeMode: 'unreliable-dc',
          rttMs: 12,
          relayOpenCount: 1,
          relayTotalCount: 1,
        };
      }
    },
  };
});

import { MobileApp } from '../src/mobile/MobileApp.ts';

function makePointerEvent(
  type: string,
  init: { pointerId: number; clientX: number; clientY: number },
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
  });
  return event;
}

function createCanvas2DStub(): CanvasRenderingContext2D {
  const noop = () => {};
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    setTransform: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    arc: noop,
    fill: noop,
    stroke: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    fillText: noop,
    strokeText: () => {},
    setLineDash: noop,
    drawImage: noop,
  } as unknown as CanvasRenderingContext2D;
}

function getLatestSnapshot(): HostSnapshotPacket {
  for (let i = mockSessionState.realtimeSent.length - 1; i >= 0; i -= 1) {
    const msg = mockSessionState.realtimeSent[i];
    if (msg && msg.t === 's') return msg;
  }
  throw new Error('Aucun snapshot émis.');
}

function getLatestSeed(): number {
  for (let i = mockSessionState.reliableSent.length - 1; i >= 0; i -= 1) {
    const msg = mockSessionState.reliableSent[i];
    if (msg && (msg.t === 'welcome' || msg.t === 'restart_evt')) {
      return msg.seed;
    }
  }
  throw new Error('Aucun message welcome ou restart_evt émis.');
}

function screenPointForSpawn(seed: number): { clientX: number; clientY: number } {
  const maze = generateMaze(seed);
  const spawnWorld = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);
  const transform = computeViewTransform(400, 400, maze);
  const { sx, sy } = worldToScreen(spawnWorld.x, spawnWorld.z, transform);
  return { clientX: sx, clientY: sy };
}

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

describe('MobileApp — cycle de vie et réinitialisation gestuelle', () => {
  let root: HTMLDivElement;
  let app: MobileApp | null = null;
  let rafCallback: FrameRequestCallback | null = null;

  beforeEach(() => {
    mockSessionState.callbacks = null;
    mockSessionState.realtimeSent = [];
    mockSessionState.reliableSent = [];
    mockSessionState.leaveCalls = 0;
    rafCallback = null;
    setDocumentHidden(false);

    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafCallback = cb;
      return 1;
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {
      rafCallback = null;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      return createCanvas2DStub() as unknown as RenderingContext;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      toJSON: () => ({}),
    });

    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    app?.destroy();
    app = null;
    root.remove();
    setDocumentHidden(false);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function setupPlayingApp(): {
    canvas: HTMLCanvasElement;
    setCapture: ReturnType<typeof vi.fn<(pointerId: number) => void>>;
    releaseCapture: ReturnType<typeof vi.fn<(pointerId: number) => void>>;
    pt: { clientX: number; clientY: number };
  } {
    app = new MobileApp(root, false);
    const canvas = root.querySelector('#mobile-canvas') as HTMLCanvasElement;
    const setCapture = vi.fn<(pointerId: number) => void>();
    const releaseCapture = vi.fn<(pointerId: number) => void>();
    Object.defineProperties(canvas, {
      setPointerCapture: { value: setCapture, configurable: true },
      releasePointerCapture: { value: releaseCapture, configurable: true },
    });

    mockSessionState.callbacks?.onPeerConnected?.('peer-vr');
    const seed = getLatestSeed();
    const pt = screenPointForSpawn(seed);
    return { canvas, setCapture, releaseCapture, pt };
  }

  function sendVrReady(roundId: number): void {
    mockSessionState.callbacks?.onReliableMessage?.({
      v: PROTOCOL_VERSION,
      t: 'vr_ready',
      roundId,
      trigger: 'enter_vr',
    });
  }

  it('rejette un appui avant vr_ready puis exécute le geste nominal down -> move -> up', () => {
    const { canvas, setCapture, releaseCapture, pt } = setupPlayingApp();

    // Avant vr_ready (statut ready) : ignoré.
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, ...pt }));
    expect(setCapture).not.toHaveBeenCalled();

    sendVrReady(1);
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, ...pt }));
    expect(setCapture).toHaveBeenCalledWith(1);
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    canvas.dispatchEvent(
      makePointerEvent('pointermove', { pointerId: 1, clientX: pt.clientX + 2, clientY: pt.clientY }),
    );
    canvas.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, ...pt }));
    expect(releaseCapture).toHaveBeenCalledWith(1);
    expect(getLatestSnapshot().finger.phase).toBe('idle');

    // Vérifie qu'une frame de rendu s'exécute sans erreur.
    expect(rafCallback).not.toBeNull();
    rafCallback?.(performance.now() + 16);
  });

  it('réinitialise l’état gestuel et relâche la capture sur vr_inactive et onPeerDisconnected', () => {
    const { canvas, setCapture, releaseCapture, pt } = setupPlayingApp();
    sendVrReady(1);

    // 1. vr_inactive pendant un geste actif.
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, ...pt }));
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    mockSessionState.callbacks?.onReliableMessage?.({
      v: PROTOCOL_VERSION,
      t: 'vr_inactive',
      roundId: 1,
      reason: 'xr_hidden',
    });
    expect(releaseCapture).toHaveBeenCalledWith(1);
    expect(getLatestSnapshot().finger.phase).toBe('idle');

    // Reprise : un nouveau geste fonctionne immédiatement.
    sendVrReady(1);
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, ...pt }));
    expect(setCapture).toHaveBeenCalledWith(2);
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    // 2. Déconnexion VR pendant un geste actif (aucun snapshot temps réel émis car pair déconnecté,
    // mais la capture est relâchée et le snapshot de reconnexion confirme le doigt 'idle').
    mockSessionState.callbacks?.onPeerDisconnected?.('peer-vr');
    expect(releaseCapture).toHaveBeenCalledWith(2);

    mockSessionState.callbacks?.onPeerConnected?.('peer-vr-2');
    const lastReliable = mockSessionState.reliableSent[mockSessionState.reliableSent.length - 1];
    expect(lastReliable?.t).toBe('welcome');
    if (lastReliable && lastReliable.t === 'welcome') {
      expect(lastReliable.snapshot.finger.phase).toBe('idle');
    }

    sendVrReady(1);
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 3, ...pt }));
    expect(setCapture).toHaveBeenCalledWith(3);
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');
  });

  it('réinitialise l’état gestuel et relâche la capture sur restartGame', () => {
    const { canvas, setCapture, releaseCapture, pt } = setupPlayingApp();
    sendVrReady(1);

    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 3, ...pt }));
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    const restartBtn = root.querySelector('#btn-restart') as HTMLButtonElement;
    restartBtn.click();

    expect(releaseCapture).toHaveBeenCalledWith(3);
    const lastReliable = mockSessionState.reliableSent[mockSessionState.reliableSent.length - 1];
    expect(lastReliable?.t).toBe('restart_evt');
    if (lastReliable && lastReliable.t === 'restart_evt') {
      expect(lastReliable.snapshot.finger.phase).toBe('idle');
      expect(lastReliable.roundId).toBe(2);
      const nextPt = screenPointForSpawn(lastReliable.seed);
      sendVrReady(2);
      canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 4, ...nextPt }));
      expect(setCapture).toHaveBeenCalledWith(4);
      expect(getLatestSnapshot().finger.phase).toBe('telegraph');
    }
  });

  it('relâche la capture sur perte de focus (blur) et mise en arrière-plan (visibilitychange)', () => {
    const { canvas, releaseCapture, pt } = setupPlayingApp();
    sendVrReady(1);

    // 1. Perte de focus fenêtre.
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 5, ...pt }));
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    window.dispatchEvent(new Event('blur'));
    expect(releaseCapture).toHaveBeenCalledWith(5);
    expect(getLatestSnapshot().finger.phase).toBe('idle');

    // 2. Mise en arrière-plan puis reprise manuelle.
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 6, ...pt }));
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    setDocumentHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(releaseCapture).toHaveBeenCalledWith(6);
    expect(getLatestSnapshot().finger.phase).toBe('idle');

    setDocumentHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));
    (root.querySelector('#btn-resume') as HTMLButtonElement).click();

    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 7, ...pt }));
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');
  });

  it('libère le geste sur lostpointercapture sans pointerup et permet un geste suivant', () => {
    const { canvas, setCapture, releaseCapture, pt } = setupPlayingApp();
    sendVrReady(1);

    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 8, ...pt }));
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');

    canvas.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 8, ...pt }));
    expect(releaseCapture).toHaveBeenCalledWith(8);
    expect(getLatestSnapshot().finger.phase).toBe('idle');

    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 9, ...pt }));
    expect(setCapture).toHaveBeenCalledWith(9);
    expect(getLatestSnapshot().finger.phase).toBe('telegraph');
  });
});
