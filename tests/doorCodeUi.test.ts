// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SoundBus } from '../src/audio/AudioBus.ts';
import type { PeerDiagnostics, PeerSessionCallbacks } from '../src/net/peerSession.ts';
import { PROTOCOL_VERSION, type HostSnapshotPacket, type RealtimeMessage, type ReliableMessage } from '../src/net/protocol.ts';
import { computeViewTransform, worldToScreen } from '../src/mobile/viewTransform.ts';
import { deriveVaultCode } from '../src/sim/doorCode.ts';
import { generateMaze, gridToWorld } from '../src/sim/maze.ts';

interface MockSessionState {
  callbacks: PeerSessionCallbacks | null;
  realtimeSent: RealtimeMessage[];
  reliableSent: ReliableMessage[];
}

const mockSessionState: MockSessionState = {
  callbacks: null,
  realtimeSent: [],
  reliableSent: [],
};

vi.mock('../src/net/peerSession.ts', () => ({
  PeerSession: class MockPeerSession {
    constructor(_role: 'host' | 'client', _roomCode: string, callbacks: PeerSessionCallbacks = {}) {
      mockSessionState.callbacks = callbacks;
    }
    connect(): void {}
    leave(): void {}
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
}));

import { MobileApp } from '../src/mobile/MobileApp.ts';

function createCanvas2DStub(drawnTexts: string[]): CanvasRenderingContext2D {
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
    fillText: (text: string) => {
      drawnTexts.push(text);
    },
    strokeText: noop,
    setLineDash: noop,
    drawImage: noop,
  } as unknown as CanvasRenderingContext2D;
}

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

function getLatestSnapshot(): HostSnapshotPacket {
  for (let i = mockSessionState.realtimeSent.length - 1; i >= 0; i -= 1) {
    const msg = mockSessionState.realtimeSent[i];
    if (msg && msg.t === 's') return msg;
  }
  throw new Error('Aucun snapshot émis.');
}

describe('UI mobile — plaque de saisie du code de porte', () => {
  let root: HTMLDivElement;
  let app: MobileApp | null = null;
  let drawnTexts: string[];

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockSessionState.callbacks = null;
    mockSessionState.realtimeSent = [];
    mockSessionState.reliableSent = [];
    drawnTexts = [];

    // Graine déterministe garantissant la présence d'une salle forte (`seed = 3`).
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
      if (array instanceof Uint32Array) array[0] = 3;
      return array;
    });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => createCanvas2DStub(drawnTexts) as unknown as RenderingContext,
    );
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
    vi.restoreAllMocks();
  });

  function clickKey(selector: string): void {
    const btn = root.querySelector<HTMLButtonElement>(selector);
    if (!btn) throw new Error(`Touche introuvable : ${selector}`);
    btn.click();
  }

  it('s’ouvre au toucher de la porte, affiche une erreur sur mauvais code, ouvre et se ferme sur succès, et ne s’ouvre plus ensuite', () => {
    const soundCalls: string[] = [];
    const fakeBus: SoundBus = {
      isEnabled: () => true,
      setEnabled: () => {},
      unlock: () => {},
      playFingerAppear: () => soundCalls.push('appear'),
      playFingerRetract: () => soundCalls.push('retract'),
      playDoorUnlock: () => soundCalls.push('door_unlock'),
      playDoorError: () => soundCalls.push('door_error'),
      dispose: () => {},
    };

    app = new MobileApp(root, true, 1, fakeBus);
    mockSessionState.callbacks?.onPeerConnected?.('peer-vr');
    const welcome = mockSessionState.reliableSent.find((m) => m.t === 'welcome');
    if (!welcome || welcome.t !== 'welcome') throw new Error('welcome manquant');

    mockSessionState.callbacks?.onReliableMessage?.({
      v: PROTOCOL_VERSION,
      t: 'vr_ready',
      roundId: welcome.roundId,
      trigger: 'enter_vr',
    });

    const maze = generateMaze(welcome.seed);
    const vault = maze.gadgets?.vault;
    if (!vault) throw new Error('Salle forte absente');
    const expectedCode = deriveVaultCode(welcome.seed);
    const expectedStr = expectedCode.join('');

    // Le code ne doit JAMAIS apparaître en clair dans le HUD ni sur la carte 2D.
    expect(root.querySelector('#hud-effects')?.textContent).not.toContain(expectedStr);
    expect(root.querySelector('#hud-effects')?.textContent).toContain('Porte verrouillée');
    expect(drawnTexts).not.toContain(expectedStr);

    // Coordonnées écran du centre de la porte verrouillée.
    const doorWorld = gridToWorld(vault.door.col, vault.door.row, maze.cellSize);
    const doorScreen = worldToScreen(doorWorld.x, doorWorld.z, computeViewTransform(400, 400, maze));

    const canvas = root.querySelector('#mobile-canvas') as HTMLCanvasElement;
    const overlay = root.querySelector('#door-code-overlay') as HTMLElement;
    expect(overlay.classList.contains('hidden')).toBe(true);

    // Toucher la porte verrouillée ouvre la modale de saisie.
    canvas.dispatchEvent(
      makePointerEvent('pointerdown', {
        pointerId: 1,
        clientX: doorScreen.sx,
        clientY: doorScreen.sy,
      }),
    );
    expect(overlay.classList.contains('hidden')).toBe(false);

    // Saisie d'un mauvais code à 4 chiffres + validation → erreur explicite, saisie réinitialisée, porte toujours fermée.
    const wrongCode = expectedCode.map((d) => (d + 1) % 10);
    for (const d of wrongCode) clickKey(`[data-digit="${d}"]`);
    expect(root.querySelectorAll('.door-code-slot.filled')).toHaveLength(4);

    clickKey('#btn-door-code-submit');
    const errorEl = root.querySelector('#door-code-error') as HTMLElement;
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(errorEl.textContent).toContain('incorrect');
    expect(root.querySelectorAll('.door-code-slot.filled')).toHaveLength(0);
    expect(overlay.classList.contains('hidden')).toBe(false);
    expect(getLatestSnapshot().gadgets.vaultOpen).toBe(false);
    expect(soundCalls).toContain('door_error');

    // Teste aussi l'effacement : tape 2 chiffres, efface, puis tape le bon code.
    clickKey('[data-digit="9"]');
    clickKey('[data-action="backspace"]');
    expect(root.querySelectorAll('.door-code-slot.filled')).toHaveLength(0);
    clickKey('[data-digit="8"]');
    clickKey('[data-action="clear"]');
    expect(root.querySelectorAll('.door-code-slot.filled')).toHaveLength(0);

    for (const d of expectedCode) clickKey(`[data-digit="${d}"]`);
    clickKey('#btn-door-code-submit');

    // Succès : modale fermée, porte ouverte, son de déverrouillage joué.
    expect(overlay.classList.contains('hidden')).toBe(true);
    expect(getLatestSnapshot().gadgets.vaultOpen).toBe(true);
    expect(soundCalls).toContain('door_unlock');

    // Toucher à nouveau l'emplacement de la porte une fois ouverte ne rouvre pas la modale.
    canvas.dispatchEvent(
      makePointerEvent('pointerdown', {
        pointerId: 2,
        clientX: doorScreen.sx,
        clientY: doorScreen.sy,
      }),
    );
    expect(overlay.classList.contains('hidden')).toBe(true);
  });
});
