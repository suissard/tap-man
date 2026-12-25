// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerDiagnostics, PeerSessionCallbacks } from '../src/net/peerSession.ts';
import type { HostSnapshotPacket, RealtimeMessage, ReliableMessage } from '../src/net/protocol.ts';
import {
  GHOST_SPEED_CONTROLS,
  TuningPanel,
  fingerRadiusToDiameterCm,
} from '../src/mobile/TuningPanel.ts';
import {
  DEFAULT_TUNING,
  TUNING_STORAGE_KEY,
  cloneTuning,
  loadTuning,
  saveTuning,
  type Tuning,
} from '../src/sim/tuning.ts';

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

function mustQuery<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Élément introuvable : ${selector}`);
  return el;
}

describe('7. UI des réglages côté hôte mobile', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockSessionState.callbacks = null;
    mockSessionState.realtimeSent = [];
    mockSessionState.reliableSent = [];
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('rend tous les curseurs, affiche les valeurs formatées et réinitialise aux valeurs par défaut', () => {
    const overlay = document.createElement('div');
    overlay.className = 'overlay hidden';
    document.body.appendChild(overlay);

    const changes: Tuning[] = [];
    const panel = new TuningPanel({
      overlayEl: overlay,
      initialTuning: cloneTuning(DEFAULT_TUNING),
      onChange: (next) => changes.push(next),
    });

    panel.open();
    expect(panel.isOpen()).toBe(true);

    // Notice claire sur l'application à la nouvelle partie.
    expect(overlay.textContent).toContain('nouvelle partie');

    // Vérifie tous les noms de fantômes en français.
    for (const expectedName of [
      'Rôdeur',
      'Timide',
      'Rampeur',
      'Électrique',
      'Spectre',
      'Ballon',
      'Aveugle',
      'Imitateur',
      'Voleur',
    ]) {
      expect(overlay.textContent).toContain(expectedName);
    }

    const livesInput = mustQuery<HTMLInputElement>(overlay, '#tuning-lives');
    const fingerInput = mustQuery<HTMLInputElement>(overlay, '#tuning-finger');
    const telegraphInput = mustQuery<HTMLInputElement>(overlay, '#tuning-finger-telegraph');
    const walkInput = mustQuery<HTMLInputElement>(overlay, '#tuning-walk');
    const stalkerInput = mustQuery<HTMLInputElement>(overlay, '#tuning-ghost-stalker');

    expect(overlay.querySelector('#tuning-lives-val')?.textContent).toBe('3 vies');
    expect(overlay.querySelector('#tuning-finger-val')?.textContent).toBe(
      `${fingerRadiusToDiameterCm(DEFAULT_TUNING.fingerRadius)} cm`,
    );
    expect(overlay.querySelector('#tuning-finger-telegraph-val')?.textContent).toBe('0,20 s');
    expect(overlay.querySelector('#tuning-walk-val')?.textContent).toBe('3,80 m/s');
    expect(overlay.querySelector('#tuning-ghost-stalker-val')?.textContent).toBe('2,40 m/s');
    expect(overlay.querySelectorAll('input[type="range"]').length).toBe(
      4 + GHOST_SPEED_CONTROLS.length,
    );

    // Modifie vies (5), diamètre (300 cm -> rayon 1,5 m), vitesse joueur et Rôdeur.
    livesInput.value = '5';
    livesInput.dispatchEvent(new Event('input', { bubbles: true }));
    fingerInput.value = '300';
    fingerInput.dispatchEvent(new Event('input', { bubbles: true }));
    telegraphInput.value = '0.75';
    telegraphInput.dispatchEvent(new Event('input', { bubbles: true }));
    walkInput.value = '5.5';
    walkInput.dispatchEvent(new Event('input', { bubbles: true }));
    stalkerInput.value = '4.8';
    stalkerInput.dispatchEvent(new Event('input', { bubbles: true }));

    expect(overlay.querySelector('#tuning-lives-val')?.textContent).toBe('5 vies');
    expect(overlay.querySelector('#tuning-finger-val')?.textContent).toBe('300 cm');
    expect(overlay.querySelector('#tuning-finger-telegraph-val')?.textContent).toBe('0,75 s');
    expect(overlay.querySelector('#tuning-walk-val')?.textContent).toBe('5,50 m/s');
    expect(overlay.querySelector('#tuning-ghost-stalker-val')?.textContent).toBe('4,80 m/s');

    const latest = changes[changes.length - 1];
    if (!latest) throw new Error('Aucun événement onChange');
    expect(latest.lives).toBe(5);
    expect(latest.fingerRadius).toBeCloseTo(1.5, 5);
    expect(latest.fingerTelegraphSeconds).toBeCloseTo(0.75, 5);
    expect(latest.playerWalkSpeed).toBeCloseTo(5.5, 5);
    expect(latest.ghostSpeeds.stalker).toBeCloseTo(4.8, 5);

    // Bouton « Réinitialiser » : ramène tout aux valeurs par défaut.
    const resetBtn = mustQuery<HTMLButtonElement>(overlay, '#btn-tuning-reset');
    expect(resetBtn.textContent?.trim()).toBe('Réinitialiser');
    resetBtn.click();

    expect(panel.getTuning()).toEqual(DEFAULT_TUNING);
    expect(changes[changes.length - 1]).toEqual(DEFAULT_TUNING);
    expect(livesInput.value).toBe(String(DEFAULT_TUNING.lives));
    expect(fingerInput.value).toBe('180');
    expect(overlay.querySelector('#tuning-lives-val')?.textContent).toBe('3 vies');
    expect(overlay.querySelector('#tuning-finger-val')?.textContent).toBe('180 cm');
    expect(overlay.querySelector('#tuning-finger-telegraph-val')?.textContent).toBe('0,20 s');
    expect(overlay.querySelector('#tuning-ghost-stalker-val')?.textContent).toBe('2,40 m/s');

    panel.destroy();
  });

  it('charge les réglages persistés au démarrage de MobileApp et les applique au clic sur « Rejouer »', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => createCanvas2DStub(),
    );

    const savedCustom: Tuning = {
      ...cloneTuning(DEFAULT_TUNING),
      lives: 5,
      fingerRadius: 1.5,
    };
    saveTuning(savedCustom, window.localStorage);

    const root = document.createElement('div');
    document.body.appendChild(root);
    const app = new MobileApp(root, true);

    // Au démarrage, le HUD mobile reflète les 5 vies chargées depuis localStorage.
    expect(root.querySelector('#hud-lives')?.textContent).toBe('❤️❤️❤️❤️❤️');

    // Ouvre l'écran de réglages depuis le bouton du HUD, passe à 2 vies et 240 cm.
    const tuningBtn = mustQuery<HTMLButtonElement>(root, '#btn-tuning');
    tuningBtn.click();
    expect(root.querySelector('#tuning-overlay')?.classList.contains('hidden')).toBe(false);

    const livesInput = mustQuery<HTMLInputElement>(root, '#tuning-lives');
    livesInput.value = '2';
    livesInput.dispatchEvent(new Event('input', { bubbles: true }));

    const fingerInput = mustQuery<HTMLInputElement>(root, '#tuning-finger');
    fingerInput.value = '240';
    fingerInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Enregistré immédiatement dans localStorage, mais la partie en cours garde ses 5 vies.
    expect(window.localStorage.getItem(TUNING_STORAGE_KEY)).not.toBeNull();
    expect(loadTuning(window.localStorage).lives).toBe(2);
    expect(loadTuning(window.localStorage).fingerRadius).toBeCloseTo(1.2, 5);
    expect(root.querySelector('#hud-lives')?.textContent).toBe('❤️❤️❤️❤️❤️');

    // Au clic sur « Rejouer », la nouvelle partie applique les réglages et les transmet dans restart_evt.
    mustQuery<HTMLButtonElement>(root, '#btn-tuning-close').click();
    mustQuery<HTMLButtonElement>(root, '#btn-restart').click();

    expect(root.querySelector('#hud-lives')?.textContent).toBe('❤️❤️');
    const restartMsg = mockSessionState.reliableSent.find((m) => m.t === 'restart_evt');
    expect(restartMsg).toBeDefined();
    if (restartMsg && restartMsg.t === 'restart_evt') {
      const snap: HostSnapshotPacket = restartMsg.snapshot;
      expect(snap.lives).toBe(2);
      expect(snap.tuning.lives).toBe(2);
      expect(snap.tuning.fingerRadius).toBeCloseTo(1.2, 5);
      expect(snap.finger.radius).toBeCloseTo(1.2, 5);
    }

    app.destroy();
  });
});
