// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioBus, type AudioContextCtor, type SoundBus } from '../src/audio/AudioBus.ts';
import type { PeerDiagnostics, PeerSessionCallbacks } from '../src/net/peerSession.ts';
import { PROTOCOL_VERSION, type RealtimeMessage, type ReliableMessage } from '../src/net/protocol.ts';
import { computeViewTransform, worldToScreen } from '../src/mobile/viewTransform.ts';
import { generateMaze, gridToWorld } from '../src/sim/maze.ts';
import { createSimState, handleFingerCommand, stepSimulation } from '../src/sim/engine.ts';
import { DEFAULT_TUNING, cloneTuning } from '../src/sim/tuning.ts';
import { SpatialAudio } from '../src/vr/SpatialAudio.ts';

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
        rttMs: 10,
        relayOpenCount: 1,
        relayTotalCount: 1,
      };
    }
  },
}));

import { MobileApp } from '../src/mobile/MobileApp.ts';

class RecordingAudioBus implements SoundBus {
  enabled: boolean;
  unlocks = 0;
  calls: Array<'appear' | 'retract' | 'door_unlock' | 'door_error'> = [];

  constructor(enabled = true) {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  unlock(): void {
    this.unlocks += 1;
  }

  playFingerAppear(): void {
    if (!this.enabled) return;
    this.calls.push('appear');
  }

  playFingerRetract(): void {
    if (!this.enabled) return;
    this.calls.push('retract');
  }

  playDoorUnlock(): void {
    if (!this.enabled) return;
    this.calls.push('door_unlock');
  }

  playDoorError(): void {
    if (!this.enabled) return;
    this.calls.push('door_error');
  }

  dispose(): void {}
}

function createFakeAudioContextClass() {
  const created: Array<{
    oscillators: Array<{ type: OscillatorType; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }>;
    panners: Array<{ x: number; y: number; z: number }>;
    resumed: number;
  }> = [];

  class FakeAudioContext {
    currentTime = 1.0;
    state: AudioContextState = 'suspended';
    destination = {} as AudioDestinationNode;
    readonly record = {
      oscillators: [] as Array<{ type: OscillatorType; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }>,
      panners: [] as Array<{ x: number; y: number; z: number }>,
      resumed: 0,
    };

    constructor() {
      created.push(this.record);
    }

    resume(): Promise<void> {
      this.state = 'running';
      this.record.resumed += 1;
      return Promise.resolve();
    }

    close(): Promise<void> {
      return Promise.resolve();
    }

    createGain() {
      const node = {
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn().mockImplementation((dest: unknown) => dest),
        disconnect: vi.fn(),
      };
      return node as unknown as GainNode;
    }

    createBiquadFilter() {
      const node = {
        type: 'lowpass' as BiquadFilterType,
        frequency: { value: 200, setValueAtTime: vi.fn() },
        connect: vi.fn().mockImplementation((dest: unknown) => dest),
        disconnect: vi.fn(),
      };
      return node as unknown as BiquadFilterNode;
    }

    createOscillator() {
      const start = vi.fn();
      const stop = vi.fn();
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: {
          value: 440,
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn().mockImplementation((dest: unknown) => dest),
        start,
        stop,
        onended: null as (() => void) | null,
      };
      this.record.oscillators.push(osc);
      return osc as unknown as OscillatorNode;
    }

    createPanner() {
      const pos = { x: 0, y: 0, z: 0 };
      this.record.panners.push(pos);
      const panner = {
        panningModel: 'HRTF',
        distanceModel: 'inverse',
        refDistance: 1,
        rolloffFactor: 1,
        positionX: { setValueAtTime: (v: number) => { pos.x = v; } },
        positionY: { setValueAtTime: (v: number) => { pos.y = v; } },
        positionZ: { setValueAtTime: (v: number) => { pos.z = v; } },
        connect: vi.fn().mockImplementation((dest: unknown) => dest),
        disconnect: vi.fn(),
      };
      return panner as unknown as PannerNode;
    }
  }

  return { FakeAudioContext: FakeAudioContext as unknown as AudioContextCtor, created };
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

describe('Événements de simulation et sons du doigt', () => {
  it('émet un seul finger_appear à l’apparition et un seul finger_retract à la remontée', () => {
    const state = createSimState(42, 1, 1, cloneTuning(DEFAULT_TUNING));
    state.status = 'playing';
    state.ghosts = [];

    const downEvt = handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
    expect(downEvt?.type).toBe('finger_changed');

    // Avance pendant 0,5 s (le doigt apparaît à 0,2 s puis reste actif) : 1 seul finger_appear.
    const simEvents = [];
    for (let i = 0; i < 30; i += 1) {
      simEvents.push(...stepSimulation(state, 1 / 60));
    }
    const appears = simEvents.filter((e) => e.type === 'finger_appear');
    const retracts = simEvents.filter((e) => e.type === 'finger_retract');
    expect(appears).toHaveLength(1);
    expect(retracts).toHaveLength(0);
    expect(state.finger.phase).toBe('active');

    // Relâchement du doigt actif : 1 seul finger_retract.
    const upEvt = handleFingerCommand(state, { type: 'up', x: state.finger.x, z: state.finger.z });
    expect(upEvt).toEqual({ type: 'finger_retract', x: state.finger.x, z: state.finger.z });

    // Un tap bref (< délai) ne produit ni apparition ni remontée.
    handleFingerCommand(state, { type: 'down', x: state.player.x, z: state.player.z });
    const tapStep = stepSimulation(state, 0.05);
    expect(tapStep.some((e) => e.type === 'finger_appear')).toBe(false);
    const tapUp = handleFingerCommand(state, { type: 'up', x: state.player.x, z: state.player.z });
    expect(tapUp?.type).not.toBe('finger_retract');
  });

  it('AudioBus ne crée aucun AudioContext au chargement, respecte le mode muet et se replie sans erreur', () => {
    const { FakeAudioContext, created } = createFakeAudioContextClass();
    const bus = new AudioBus(true, FakeAudioContext);

    // Jamais d'AudioContext créé avant un geste utilisateur (`unlock`).
    expect(created).toHaveLength(0);
    bus.playFingerAppear();
    expect(created).toHaveLength(0);

    // Déblocage au premier geste utilisateur.
    bus.unlock();
    expect(created).toHaveLength(1);
    expect(created[0]?.resumed).toBe(1);

    // Apparition (sine grave) + remontée (triangle plus aigu).
    bus.playFingerAppear();
    bus.playFingerRetract();
    expect(created[0]?.oscillators).toHaveLength(2);
    expect(created[0]?.oscillators[0]?.type).toBe('sine');
    expect(created[0]?.oscillators[1]?.type).toBe('triangle');

    // Coupure du son : plus aucun oscillateur lancé.
    bus.setEnabled(false);
    bus.playFingerAppear();
    bus.playFingerRetract();
    bus.playDoorUnlock();
    expect(created[0]?.oscillators).toHaveLength(2);

    bus.dispose();

    // Repli silencieux si AudioContext est indisponible.
    const silentBus = new AudioBus(true, null);
    expect(() => {
      silentBus.unlock();
      silentBus.playFingerAppear();
      silentBus.playFingerRetract();
      silentBus.playDoorUnlock();
      silentBus.playDoorError();
      silentBus.dispose();
    }).not.toThrow();
  });

  it('SpatialAudio.playFingerCue spatialise à la position du doigt et respecte le mode muet', () => {
    const { FakeAudioContext, created } = createFakeAudioContextClass();
    const original = globalThis.AudioContext;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    try {
      const spatial = new SpatialAudio(true);
      expect(created).toHaveLength(0);
      spatial.unlock();
      expect(created).toHaveLength(1);

      spatial.playFingerCue('appear', 7.5, 11.25);
      spatial.playFingerCue('retract', 7.5, 11.25);
      expect(created[0]?.panners).toHaveLength(2);
      expect(created[0]?.panners[0]).toMatchObject({ x: 7.5, z: 11.25 });
      expect(created[0]?.oscillators).toHaveLength(2);

      // Son coupé : aucun son émis.
      spatial.setEnabled(false);
      spatial.playFingerCue('appear', 3, 4);
      spatial.playFingerCue('retract', 3, 4);
      expect(created[0]?.panners).toHaveLength(2);
      spatial.dispose();
    } finally {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = original;
    }
  });
});

describe('Intégration MobileApp avec un faux AudioBus et bouton son', () => {
  let root: HTMLDivElement;
  let app: MobileApp | null = null;
  let rafCb: FrameRequestCallback | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockSessionState.callbacks = null;
    mockSessionState.realtimeSent = [];
    mockSessionState.reliableSent = [];
    rafCb = null;

    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      rafCb = cb;
      return 1;
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => createCanvas2DStub() as unknown as RenderingContext,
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

  function startHostWithBus(audioBus: RecordingAudioBus) {
    app = new MobileApp(root, true, 1, audioBus);
    const canvas = root.querySelector('#mobile-canvas') as HTMLCanvasElement;
    mockSessionState.callbacks?.onPeerConnected?.('peer-vr');
    const welcome = mockSessionState.reliableSent.find((m) => m.t === 'welcome');
    if (!welcome || welcome.t !== 'welcome') throw new Error('welcome absent');
    mockSessionState.callbacks?.onReliableMessage?.({
      v: PROTOCOL_VERSION,
      t: 'vr_ready',
      roundId: welcome.roundId,
      trigger: 'enter_vr',
    });
    const maze = generateMaze(welcome.seed);
    const spawn = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);
    const pt = worldToScreen(spawn.x, spawn.z, computeViewTransform(400, 400, maze));
    return { canvas, pt: { clientX: pt.sx, clientY: pt.sy } };
  }

  it('émet un son sourd à l’apparition, un son à la remontée, et rien quand le son est coupé via btn-audio', () => {
    const bus = new RecordingAudioBus(true);
    const { canvas, pt } = startHostWithBus(bus);

    // 1. Appui maintenu : apparition au bout de 0,2 s → 1 son sourd + 1 finger_cue 'appear'.
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, ...pt }));
    expect(bus.unlocks).toBeGreaterThanOrEqual(1);

    let now = performance.now();
    for (let i = 0; i < 20; i += 1) {
      now += 17;
      rafCb?.(now);
    }
    expect(bus.calls).toEqual(['appear']);
    const appearCues = mockSessionState.reliableSent.filter(
      (m) => m.t === 'finger_cue' && m.kind === 'appear',
    );
    expect(appearCues).toHaveLength(1);

    // 2. Relâchement → 1 son de remontée + 1 finger_cue 'retract'.
    canvas.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, ...pt }));
    expect(bus.calls).toEqual(['appear', 'retract']);
    const retractCues = mockSessionState.reliableSent.filter(
      (m) => m.t === 'finger_cue' && m.kind === 'retract',
    );
    expect(retractCues).toHaveLength(1);

    // 3. Couper le son via #btn-audio : aucun son supplémentaire enregistré.
    const audioBtn = root.querySelector('#btn-audio') as HTMLButtonElement;
    expect(audioBtn.textContent).toBe('Son : activé');
    audioBtn.click();
    expect(audioBtn.textContent).toBe('Son : coupé');
    expect(bus.isEnabled()).toBe(false);

    bus.calls = [];
    canvas.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, ...pt }));
    for (let i = 0; i < 20; i += 1) {
      now += 17;
      rafCb?.(now);
    }
    canvas.dispatchEvent(makePointerEvent('pointerup', { pointerId: 2, ...pt }));
    expect(bus.calls).toEqual([]);
  });
});
