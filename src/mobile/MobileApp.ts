import {
  AudioBus,
  loadMobileAudioEnabled,
  saveMobileAudioEnabled,
  type AudioPreferenceStorage,
  type SoundBus,
} from '../audio/AudioBus.ts';
import { PeerSession, type PeerDiagnostics } from '../net/peerSession.ts';
import {
  SequenceGuard,
  buildHostSnapshot,
  createDamageEvent,
  createFingerCueEvent,
  createGameOverEvent,
  createHostStatus,
  createPelletEvent,
  createRestartEvent,
  createWelcomeMessage,
  type HostSnapshotPacket,
} from '../net/protocol.ts';
import {
  BONUS_LABELS,
  FixedStepRunner,
  GATE_FROM_LEVEL,
  INCIDENT_LABELS,
  MAX_ENERGY,
  MAX_FRAME_DT,
  MAX_LEVEL,
  NETWORK_SYNC_INTERVAL,
  RemotePoseGate,
  consumeHeldItem,
  createSimState,
  fireLaser,
  generateRoomCodeFromSeed,
  getSimTuning,
  handleFingerCommand,
  interactWithGadget,
  isTouchBlocked,
  loadTuning,
  markVrConnected,
  markVrReady,
  pauseSimForVrDisconnect,
  pressLockKey,
  saveTuning,
  slideWall,
  stepSimulation,
  submitVaultCode,
  type SimEvent,
  type SimState,
  type Tuning,
} from '../sim/index.ts';
import {
  HostBackgroundGuard,
  VrInactivityGuard,
  buildModeUrl,
} from '../sessionPolicy.ts';
import { DoorCodeModal, isVaultDoorAt } from './DoorCodeModal.ts';
import { LockScreen } from './LockScreen.ts';
import { MobileFeedback } from './MobileFeedback.ts';
import { MobileRenderer } from './MobileRenderer.ts';
import { PointerGestureController } from './PointerGestureController.ts';
import { getVictoryStars } from './combo.ts';
import { prefersReducedMotion } from './ghostSvg.ts';
import { clearSavedGame, loadSavedGame, saveGame } from './hostPersistence.ts';
import { TuningPanel } from './TuningPanel.ts';
import { WallSlideGesture } from './WallSlideGesture.ts';
import { renderMobileTemplate } from './mobileTemplate.ts';

const DESKTOP_BG_TICK_INTERVAL_MS = 33;
/** Un onglet masqué peut n'être réveillé qu'une fois par seconde : la simulation rattrape. */
const DESKTOP_MAX_FRAME_DT = 1.1;
const SAVE_INTERVAL_MS = 1000;
const COPIED_LABEL_MS = 1500;
const CONFETTI_COUNT = 44;
const CONFETTI_COLORS = ['#fde047', '#f472b6', '#38bdf8', '#a3e635', '#c084fc'] as const;
/** En dessous, la jauge d'énergie alerte. */
const LOW_ENERGY_PERCENT = 25;

function generateCryptoSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] ?? 1) >>> 0;
}

function safeLocalStorage(): AudioPreferenceStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function formatMobileAudioLabel(enabled: boolean): string {
  return enabled ? 'Son : activé' : 'Son : coupé';
}

/**
 * Application Mobile Hôte :
 * - Autorité complète de la simulation à pas fixe (60 Hz).
 * - Diffuse l'état autoritaire à 30 Hz sur le canal non fiable.
 * - Envoie les événements critiques sur le canal fiable.
 * - Protège la boucle contre la mise en arrière-plan / verrouillage écran.
 */
export class MobileApp {
  private readonly root: HTMLElement;
  private readonly roomCode: string;
  private roundId = 1;
  private tuning: Tuning;
  private simState: SimState;
  private readonly runner: FixedStepRunner;
  private readonly poseGate = new RemotePoseGate();
  private lastSavedAtMs = 0;
  private lastHudSignature = '';
  private readonly poseSeqGuard = new SequenceGuard();
  private snapshotSeq = 0;
  private syncAccumulator = 0;
  private lastFrameMs = 0;
  private peerConnected = false;
  private activePeerId: string | null = null;
  private networkErrorText: string | null = null;
  private rafId: number | null = null;
  private readonly desktopSession: boolean;
  private readonly bgGuard: HostBackgroundGuard;
  private readonly inactivityGuard: VrInactivityGuard;
  private backgroundTickerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  private session!: PeerSession;
  private readonly audio: SoundBus;
  private readonly renderer: MobileRenderer;
  private readonly feedback: MobileFeedback;
  private readonly gestureController: PointerGestureController;
  private readonly slideGesture: WallSlideGesture;
  private readonly lockScreen: LockScreen;
  private readonly tuningPanel: TuningPanel;
  private readonly doorCodeModal: DoorCodeModal;

  private readonly statusBadgeEl: HTMLElement;
  private readonly statusBannerEl: HTMLElement;
  private readonly statusBannerTextEl: HTMLElement;
  private readonly resumeBtnEl: HTMLButtonElement;
  private readonly retryNetBtnEl: HTMLButtonElement;
  private readonly audioBtnEl: HTMLButtonElement;
  private readonly levelEl: HTMLElement;
  private readonly effectsEl: HTMLElement;
  private readonly livesEl: HTMLElement;
  private readonly pelletsEl: HTMLElement;
  private readonly pelletMeterEl: HTMLElement;
  private readonly pelletFillEl: HTMLElement;
  private readonly energyWrapEl: HTMLElement;
  private readonly lobbyEl: HTMLElement;
  private readonly lobbyStatusEl: HTMLElement;
  private readonly lobbyInviteEl: HTMLElement;
  private readonly energyFillEl: HTMLElement;
  private readonly energyTextEl: HTMLElement;
  private readonly footerDiagEl: HTMLElement;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly gameOverOverlayEl: HTMLElement;
  private readonly gameOverTitleEl: HTMLElement;
  private readonly gameOverDescEl: HTMLElement;

  private readonly onVisibilityChangeBound = () => this.handleVisibilityChange();
  private readonly onPageHideBound = () => this.handlePageHide();
  private readonly onWindowBlurBound = () => this.handleWindowBlur();
  private readonly onUnlockAudioBound = () => this.audio.unlock();
  private readonly onVaultDoorTapBound = (event: PointerEvent) => this.handleVaultDoorTap(event);

  constructor(root: HTMLElement, desktopSession = false, startLevel = 1, audioBus?: SoundBus) {
    this.root = root;
    this.desktopSession = desktopSession;
    this.bgGuard = new HostBackgroundGuard(desktopSession);
    this.inactivityGuard = new VrInactivityGuard(desktopSession);
    this.runner = new FixedStepRunner(undefined, desktopSession ? DESKTOP_MAX_FRAME_DT : MAX_FRAME_DT);
    this.tuning = loadTuning();
    this.audio = audioBus ?? new AudioBus(loadMobileAudioEnabled(safeLocalStorage()));
    // Après un rechargement de l'onglet, reprend la même salle et la même partie.
    const saved = loadSavedGame();
    if (saved) {
      this.roomCode = saved.roomCode;
      this.simState = saved.state;
      this.roundId = saved.state.roundId;
    } else {
      const initialSeed = generateCryptoSeed();
      this.roomCode = generateRoomCodeFromSeed(initialSeed);
      this.simState = createSimState(initialSeed, this.roundId, startLevel, this.tuning);
    }

    const simUrl = buildModeUrl('sim', {
      code: this.roomCode,
      desktopSession: this.desktopSession,
      basePath: `${window.location.origin}${window.location.pathname}`,
    });
    this.root.innerHTML = renderMobileTemplate({
      roomCode: this.roomCode,
      simUrl,
      desktopSession: this.desktopSession,
      audioLabel: formatMobileAudioLabel(this.audio.isEnabled()),
    });

    this.statusBadgeEl = this.mustEl('net-badge');
    this.statusBannerEl = this.mustEl('mobile-banner');
    this.statusBannerTextEl = this.mustEl('mobile-banner-text');
    this.resumeBtnEl = this.mustEl('btn-resume') as HTMLButtonElement;
    this.retryNetBtnEl = this.mustEl('btn-retry-net') as HTMLButtonElement;
    this.audioBtnEl = this.mustEl('btn-audio') as HTMLButtonElement;
    this.levelEl = this.mustEl('hud-level');
    this.effectsEl = this.mustEl('hud-effects');
    this.livesEl = this.mustEl('hud-lives');
    this.pelletsEl = this.mustEl('hud-pellets');
    this.pelletMeterEl = this.mustEl('pellet-meter');
    this.pelletFillEl = this.mustEl('pellet-fill');
    this.energyWrapEl = this.mustEl('energy-wrap');
    this.lobbyEl = this.mustEl('lobby');
    this.lobbyStatusEl = this.mustEl('lobby-status');
    this.lobbyInviteEl = this.mustEl('lobby-invite');
    this.energyFillEl = this.mustEl('energy-fill');
    this.energyTextEl = this.mustEl('energy-text');
    this.footerDiagEl = this.mustEl('footer-diag');
    this.canvasEl = this.mustEl('mobile-canvas') as HTMLCanvasElement;
    this.gameOverOverlayEl = this.mustEl('gameover-overlay');
    this.gameOverTitleEl = this.mustEl('gameover-title');
    this.gameOverDescEl = this.mustEl('gameover-desc');

    this.renderer = new MobileRenderer(this.canvasEl, prefersReducedMotion());
    this.feedback = new MobileFeedback(this.renderer.effects, this.audio, {
      combo: this.mustEl('combo'),
      comboCount: this.mustEl('combo-count'),
      comboLabel: this.mustEl('combo-label'),
      comboTimer: this.mustEl('combo-timer'),
      flash: this.mustEl('stage-flash'),
      pellets: this.pelletsEl,
      lives: this.livesEl,
      energy: this.energyWrapEl,
    });
    this.audioBtnEl.setAttribute('aria-pressed', String(this.audio.isEnabled()));
    this.lockScreen = new LockScreen(
      this.mustEl('blackout-screen'),
      this.mustEl('lock-screen'),
      (key) => {
        const ended = pressLockKey(this.simState, key);
        if (ended) this.dispatchSimEvents([ended]);
        navigator.vibrate?.(20);
        this.sendSnapshotNow();
      },
    );
    // Avant le doigt géant : toucher la porte verrouillée ouvre la plaque de saisie du code.
    this.doorCodeModal = new DoorCodeModal({
      overlayEl: this.mustEl('door-code-overlay'),
      onSubmit: (input) => {
        this.audio.unlock();
        const result = submitVaultCode(this.simState, input);
        if (result.accepted) {
          this.dispatchSimEvents(result.events);
          return true;
        }
        this.audio.playDoorError();
        navigator.vibrate?.([30, 40, 30]);
        return false;
      },
    });
    this.canvasEl.addEventListener('pointerdown', this.onVaultDoorTapBound);
    // Avant le doigt géant : un geste commencé sur un mur coulissant lui est réservé.
    this.slideGesture = new WallSlideGesture(this.canvasEl, {
      toPlane: (clientX, clientY) => this.renderer.canvasPointToPlane(clientX, clientY, this.simState.maze),
      getState: () => this.simState,
      onSlide: (index) => {
        if (slideWall(this.simState, index)) navigator.vibrate?.(50);
        else navigator.vibrate?.([20, 40, 20]);
        this.sendSnapshotNow();
      },
    });
    this.gestureController = new PointerGestureController({
      target: this.canvasEl,
      clientToWorld: (clientX, clientY) =>
        this.renderer.canvasPointToWorld(clientX, clientY, this.simState.maze),
      canStart: () =>
        !this.pausedForBackground &&
        this.simState.status === 'playing' &&
        !this.doorCodeModal.isOpen() &&
        !this.tuningPanel.isOpen(),
      callbacks: {
        onFingerDown: (pt) => {
          this.audio.unlock();
          const evt = handleFingerCommand(this.simState, { type: 'down', x: pt.x, z: pt.z });
          if (evt) this.dispatchSimEvents([evt]);
          this.sendSnapshotNow();
        },
        onFingerMove: (pt) => {
          const evt = handleFingerCommand(this.simState, { type: 'move', x: pt.x, z: pt.z });
          if (evt) this.dispatchSimEvents([evt]);
        },
        onFingerUp: () => {
          const evt = handleFingerCommand(this.simState, {
            type: 'up',
            x: this.simState.finger.x,
            z: this.simState.finger.z,
          });
          if (evt) this.dispatchSimEvents([evt]);
          this.sendSnapshotNow();
        },
        onFingerCancel: () => {
          const evt = handleFingerCommand(this.simState, {
            type: 'cancel',
            x: this.simState.finger.x,
            z: this.simState.finger.z,
          });
          if (evt) this.dispatchSimEvents([evt]);
          this.sendSnapshotNow();
        },
      },
    });

    this.root.addEventListener('pointerdown', this.onUnlockAudioBound);
    this.audioBtnEl.addEventListener('click', () => this.toggleAudio());

    this.tuningPanel = new TuningPanel({
      overlayEl: this.mustEl('tuning-overlay'),
      initialTuning: this.tuning,
      onChange: (nextTuning) => {
        this.tuning = nextTuning;
        saveTuning(nextTuning);
      },
    });
    this.mustEl('btn-tuning').addEventListener('click', () => {
      this.resetGestureState();
      this.tuningPanel.open();
    });
    const copyBtn = this.mustEl('btn-copy-code');
    copyBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(this.roomCode).then(
        () => {
          copyBtn.textContent = 'Copié !';
          window.setTimeout(() => (copyBtn.textContent = 'Copier'), COPIED_LABEL_MS);
        },
        () => {},
      );
    });
    this.mustEl('btn-restart').addEventListener('click', () => this.restartGame());
    this.mustEl('btn-restart-modal').addEventListener('click', () =>
      this.restartGame(this.simState.status === 'victory' ? 1 : 0),
    );
    this.mustEl('btn-qr').addEventListener('click', () => void this.showQrCode());
    this.mustEl('btn-qr-close').addEventListener('click', () =>
      this.mustEl('qr-overlay').classList.add('hidden'),
    );
    this.resumeBtnEl.addEventListener('click', () => this.resumeFromBackground());
    this.retryNetBtnEl.addEventListener('click', () => this.retryNetworkConnection());

    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.addEventListener('pagehide', this.onPageHideBound);
    window.addEventListener('blur', this.onWindowBlurBound);

    this.connectSession();
    this.updateHud();
    this.lastFrameMs = performance.now();
    if (this.desktopSession && document.hidden) {
      this.handleVisibilityChange();
    }
    this.loop(this.lastFrameMs);
  }

  destroy(): void {
    this.stopBackgroundTicker();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.canvasEl.removeEventListener('pointerdown', this.onVaultDoorTapBound);
    this.root.removeEventListener('pointerdown', this.onUnlockAudioBound);
    this.gestureController.destroy();
    this.slideGesture.destroy();
    this.doorCodeModal.destroy();
    this.tuningPanel.destroy();
    this.audio.dispose();
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.removeEventListener('pagehide', this.onPageHideBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    void this.wakeLock?.release?.().catch(() => {});
    this.session.leave();
    clearSavedGame();
  }

  private connectSession(): void {
    this.session = new PeerSession('host', this.roomCode, {
      onStatusChange: (diag) => this.updateDiagnostics(diag),
      onPeerConnected: (peerId) => {
        if (this.peerConnected && this.activePeerId !== null && peerId !== this.activePeerId) {
          console.warn(
            `[reseau] Connexion secondaire ignorée (${peerId}) : un joueur VR est déjà actif (${this.activePeerId}).`,
          );
          return;
        }
        this.peerConnected = true;
        this.activePeerId = peerId;
        this.networkErrorText = null;
        this.poseSeqGuard.reset();
        this.inactivityGuard.reset();
        this.poseGate.reset();
        markVrConnected(this.simState);
        this.sendWelcomeBundle();
        void this.requestWakeLock();
      },
      onPeerDisconnected: (peerId) => {
        if (this.activePeerId !== null && peerId !== this.activePeerId) return;
        this.peerConnected = false;
        this.activePeerId = null;
        this.handleVrPaused();
      },
      onRealtimeMessage: (msg) => {
        if (msg.t !== 'p') return;
        if (!this.poseSeqGuard.accept(msg.seq)) return;
        const nowMs = performance.now();
        this.inactivityGuard.onPoseReceived(nowMs);
        const verdict = this.poseGate.submit(this.simState, msg, msg.epoch, nowMs);
        // La nouvelle époque voyage dans le snapshot : le casque se replace dès sa réception.
        if (verdict === 'corrected') this.sendSnapshotNow();
      },
      onReliableMessage: (msg, peerId) => {
        if (msg.t === 'hello') {
          if (msg.code !== this.roomCode) {
            console.warn(
              `[reseau] hello refusé : code incorrect (${msg.code} ≠ ${this.roomCode}).`,
            );
            return;
          }
          if (msg.role !== 'vr' && msg.role !== 'sim') {
            console.warn(`[reseau] hello refusé : rôle non autorisé (${String(msg.role)}).`);
            return;
          }
          if (
            this.peerConnected &&
            (this.activePeerId === null || (peerId !== undefined && peerId !== this.activePeerId))
          ) {
            console.warn(
              `[reseau] hello refusé : un joueur VR est déjà connecté (${this.activePeerId ?? 'actif'}).`,
            );
            return;
          }
          this.peerConnected = true;
          if (peerId !== undefined) this.activePeerId = peerId;
          markVrConnected(this.simState);
          this.sendWelcomeBundle();
          return;
        }
        if (msg.t === 'vr_ready') {
          if (msg.roundId !== this.simState.roundId) return;
          if (markVrReady(this.simState)) {
            const nowMs = performance.now();
            this.runner.reset();
            this.lastFrameMs = nowMs;
            this.poseGate.reset();
            this.inactivityGuard.onPlayingStarted(nowMs);
          }
          this.sendSnapshotNow();
          this.updateHud();
          return;
        }
        if (msg.t === 'use_item') {
          if (msg.roundId !== this.simState.roundId || this.pausedForBackground) return;
          if (consumeHeldItem(this.simState, msg.yaw)) {
            this.poseGate.reset();
            this.sendSnapshotNow();
          }
          return;
        }
        if (msg.t === 'interact') {
          if (msg.roundId !== this.simState.roundId || this.pausedForBackground) return;
          const events = interactWithGadget(this.simState, msg.device, msg.value);
          this.dispatchSimEvents(events);
          if (events.length > 0 || msg.device === 'keypad') this.sendSnapshotNow();
          return;
        }
        if (msg.t === 'fire') {
          if (msg.roundId !== this.simState.roundId || this.pausedForBackground) return;
          const impact = fireLaser(this.simState, msg);
          if (impact?.ghostId) navigator.vibrate?.(40);
          // Même refusé, le snapshot remet le compteur de munitions du casque à jour.
          this.sendSnapshotNow();
          return;
        }
        if (msg.t === 'vr_inactive') {
          if (msg.roundId !== this.simState.roundId) return;
          this.handleVrPaused();
          this.sendSnapshotNow();
          this.updateHud();
        }
      },
      onError: (message) => {
        this.networkErrorText = message;
        this.updateStatusBanner();
      },
    });

    this.session.connect();
  }

  private retryNetworkConnection(): void {
    this.session.leave();
    this.peerConnected = false;
    this.activePeerId = null;
    this.networkErrorText = null;
    this.connectSession();
    this.updateStatusBanner();
    this.updateStatusBadge();
  }

  private mustEl(id: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(`#${id}`);
    if (!el) throw new Error(`Élément DOM introuvable : #${id}`);
    return el;
  }

  private get pausedForBackground(): boolean {
    return this.bgGuard.isPausedForBackground();
  }

  private advanceSimulationAndSync(nowMs: number): void {
    const rawDt = Math.max(0, (nowMs - this.lastFrameMs) / 1000);
    this.lastFrameMs = nowMs;

    if (!this.bgGuard.canSimulate()) return;

    if (this.inactivityGuard.shouldPause(this.simState.status, nowMs)) {
      this.handleVrPaused();
      this.sendSnapshotNow();
    }

    this.runner.advance(rawDt, (dt) => {
      const events = stepSimulation(this.simState, dt);
      this.dispatchSimEvents(events);
    });

    this.syncAccumulator += Math.min(rawDt, 0.1);
    if (this.syncAccumulator >= NETWORK_SYNC_INTERVAL) {
      this.syncAccumulator %= NETWORK_SYNC_INTERVAL;
      this.sendSnapshotNow();
    }
  }

  private loop(nowMs: number): void {
    this.advanceSimulationAndSync(nowMs);
    this.feedback.observe(this.simState);
    this.renderer.render(this.simState, nowMs);
    this.updateHud();
    if (nowMs - this.lastSavedAtMs >= SAVE_INTERVAL_MS) this.saveNow();

    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  private saveNow(): void {
    this.lastSavedAtMs = performance.now();
    saveGame(this.roomCode, this.simState);
  }

  private async showQrCode(): Promise<void> {
    const url = buildModeUrl('vr', {
      code: this.roomCode,
      basePath: `${window.location.origin}${window.location.pathname}`,
    });
    const { renderSVG } = await import('uqr');
    this.mustEl('qr-box').innerHTML = renderSVG(url, { border: 2 });
    this.mustEl('qr-overlay').classList.remove('hidden');
  }

  private startBackgroundTicker(): void {
    if (this.backgroundTickerId !== null) return;
    this.backgroundTickerId = window.setInterval(() => {
      this.advanceSimulationAndSync(performance.now());
    }, DESKTOP_BG_TICK_INTERVAL_MS);
  }

  private stopBackgroundTicker(): void {
    if (this.backgroundTickerId !== null) {
      window.clearInterval(this.backgroundTickerId);
      this.backgroundTickerId = null;
    }
  }

  private buildCurrentSnapshot(): HostSnapshotPacket {
    this.snapshotSeq += 1;
    return buildHostSnapshot(
      this.simState,
      this.snapshotSeq,
      this.pausedForBackground,
      Math.round(performance.now()),
    );
  }

  private sendSnapshotNow(): HostSnapshotPacket {
    const snap = this.buildCurrentSnapshot();
    this.session.sendRealtime(snap);
    return snap;
  }

  private sendWelcomeBundle(): void {
    const snapshot = this.buildCurrentSnapshot();
    this.session.sendReliable(
      createWelcomeMessage({
        seed: this.simState.seed,
        code: this.roomCode,
        roundId: this.simState.roundId,
        paused: this.pausedForBackground,
        snapshot,
      }),
    );
    if (this.simState.status === 'victory' || this.simState.status === 'defeat') {
      this.session.sendReliable(
        createGameOverEvent({
          roundId: this.simState.roundId,
          status: this.simState.status,
          lives: this.simState.player.lives,
        }),
      );
    }
    this.updateHud();
  }

  private toggleAudio(): void {
    const nextEnabled = !this.audio.isEnabled();
    this.audio.unlock();
    this.audio.setEnabled(nextEnabled);
    saveMobileAudioEnabled(nextEnabled, safeLocalStorage());
    this.audioBtnEl.textContent = formatMobileAudioLabel(nextEnabled);
    this.audioBtnEl.setAttribute('aria-pressed', String(nextEnabled));
  }

  private handleVaultDoorTap(event: PointerEvent): void {
    if (
      this.pausedForBackground ||
      this.simState.status !== 'playing' ||
      isTouchBlocked(this.simState) ||
      this.doorCodeModal.isOpen() ||
      this.tuningPanel.isOpen()
    ) {
      return;
    }
    const point = this.renderer.canvasPointToPlane(event.clientX, event.clientY, this.simState.maze);
    if (!point || !isVaultDoorAt(this.simState, point)) return;
    event.stopImmediatePropagation();
    this.audio.unlock();
    this.resetGestureState();
    this.doorCodeModal.open();
  }

  private resetGestureState(): void {
    this.gestureController.reset();
    const evt = handleFingerCommand(this.simState, {
      type: 'cancel',
      x: this.simState.finger.x,
      z: this.simState.finger.z,
    });
    if (evt) this.dispatchSimEvents([evt]);
  }

  private handleVrPaused(): void {
    pauseSimForVrDisconnect(this.simState);
    this.resetGestureState();
    this.poseGate.reset();
    this.runner.reset();
    this.inactivityGuard.reset();
    this.updateStatusBanner();
  }

  private dispatchSimEvents(events: SimEvent[]): void {
    for (const evt of events) {
      this.feedback.onEvent(evt, this.simState);
      switch (evt.type) {
        case 'pellet_collected':
          this.session.sendReliable(
            createPelletEvent({
              pelletIndex: evt.pelletIndex,
              collectedCount: evt.collectedCount,
              totalCount: evt.totalCount,
              energy: evt.energy,
            }),
          );
          break;
        case 'exit_unlocked':
          // État propagé immédiatement par le snapshot autoritaire (`exitUnlocked`).
          this.sendSnapshotNow();
          navigator.vibrate?.([80, 40, 80]);
          break;
        case 'player_damaged':
          this.session.sendReliable(
            createDamageEvent({
              lives: evt.lives,
              knockbackVx: evt.knockbackVx,
              knockbackVz: evt.knockbackVz,
              duration: evt.duration,
              invincibleSeconds: evt.invincibleSeconds,
            }),
          );
          navigator.vibrate?.(250);
          break;
        case 'finger_changed':
          // État du doigt propagé par snapshot autoritaire (phase, x, z, préavis, énergie).
          if (evt.phase === 'overheated') {
            navigator.vibrate?.([150, 60, 150]);
          }
          break;
        case 'finger_appear':
          this.audio.playFingerAppear();
          this.session.sendReliable(
            createFingerCueEvent({ kind: 'appear', x: evt.x, z: evt.z }),
          );
          break;
        case 'finger_retract':
          this.audio.playFingerRetract();
          this.session.sendReliable(
            createFingerCueEvent({ kind: 'retract', x: evt.x, z: evt.z }),
          );
          break;
        case 'finger_shock':
          // Le geste en cours est perdu : il faut reposer le doigt après la décharge.
          this.gestureController.reset();
          navigator.vibrate?.(600);
          this.sendSnapshotNow();
          break;
        case 'bonus_collected':
          navigator.vibrate?.(60);
          break;
        case 'pellet_thrown':
          this.sendSnapshotNow();
          break;
        case 'incident_started':
          if (evt.kind !== 'dark') this.gestureController.reset();
          navigator.vibrate?.([200, 80, 200]);
          this.sendSnapshotNow();
          break;
        case 'incident_ended':
          navigator.vibrate?.([60, 40, 60]);
          this.sendSnapshotNow();
          break;
        case 'door_opened':
          if (evt.door === 'vault') this.doorCodeModal.close();
          this.audio.playDoorUnlock();
          navigator.vibrate?.([60, 40, 60]);
          this.sendSnapshotNow();
          break;
        case 'ghost_popped':
        case 'ghost_eaten':
          navigator.vibrate?.([40, 30, 40]);
          break;
        case 'game_over':
          this.session.sendReliable(
            createGameOverEvent({
              roundId: this.simState.roundId,
              status: evt.status,
              lives: this.simState.player.lives,
            }),
          );
          this.sendSnapshotNow();
          break;
      }
    }
  }

  private handleVisibilityChange(): void {
    const transition = this.bgGuard.onVisibilityChange(document.hidden);
    if (transition.needsBackgroundTicker) {
      this.startBackgroundTicker();
    } else {
      this.stopBackgroundTicker();
    }
    if (transition.shouldPauseNow) {
      this.applyBackgroundPauseEffects();
      return;
    }
    if (transition.showReturnedBanner) {
      this.showBanner(
        'Le mobile était en arrière-plan : la simulation hôte a été mise en pause pour éviter un gel.',
        false,
        true,
      );
    }
  }

  private handlePageHide(): void {
    this.saveNow();
    const transition = this.bgGuard.onPageHide();
    if (transition.shouldPauseNow) {
      this.applyBackgroundPauseEffects();
    }
  }

  private handleWindowBlur(): void {
    if (!this.gestureController.isActive()) return;
    this.resetGestureState();
    this.sendSnapshotNow();
  }

  private applyBackgroundPauseEffects(): void {
    this.resetGestureState();
    this.runner.reset();
    this.session.sendReliable(createHostStatus(true, 'background'));
    this.sendSnapshotNow();
    this.showBanner(
      'Attention : page mobile en arrière-plan — boucle hôte en pause.',
      false,
      true,
    );
  }

  private resumeFromBackground(): void {
    this.bgGuard.resume();
    this.lastFrameMs = performance.now();
    if (this.simState.status === 'playing') {
      this.inactivityGuard.onPlayingStarted(this.lastFrameMs);
    }
    this.runner.reset();
    this.syncAccumulator = 0;
    this.session.sendReliable(createHostStatus(false, 'manual'));
    this.sendSnapshotNow();
    this.updateStatusBanner();
    void this.requestWakeLock();
  }

  /** Nouvelle manche ; `levelStep` vaut 1 pour passer au niveau suivant après une victoire. */
  private restartGame(levelStep = 0): void {
    this.resetGestureState();
    this.doorCodeModal.close();
    const newSeed = generateCryptoSeed();
    this.roundId += 1;
    const level = Math.min(MAX_LEVEL, this.simState.level + levelStep);
    this.simState = createSimState(newSeed, this.roundId, level, this.tuning);
    if (this.peerConnected) {
      markVrConnected(this.simState);
    }
    this.bgGuard.resume();
    this.networkErrorText = null;
    this.inactivityGuard.reset();
    this.poseGate.reset();
    this.runner.reset();
    this.syncAccumulator = 0;
    this.poseSeqGuard.reset();
    this.feedback.reset();
    this.gameOverOverlayEl.classList.add('hidden');
    const snapshot = this.buildCurrentSnapshot();
    this.session.sendReliable(
      createRestartEvent({
        seed: newSeed,
        roundId: this.simState.roundId,
        snapshot,
      }),
    );
    this.updateHud();
  }

  private updateHud(): void {
    const { player, pellets, finger, status } = this.simState;
    const collected = pellets.filter((p) => p.collected).length;
    this.updateStatusBadge();
    this.updateStatusBanner();

    const playing = status === 'playing';
    this.lockScreen.update(
      playing && this.simState.gadgets.incident === 'blackout',
      playing ? this.simState.gadgets.lock : null,
    );

    // Appelé à chaque image : n'écrit dans le DOM que si une valeur affichée a changé.
    const maxLives = getSimTuning(this.simState).lives;
    const effects = this.describeEffects();
    const pct = Math.max(0, Math.min(100, Math.round((finger.energy / MAX_ENERGY) * 100)));
    const signature = [
      this.simState.level, player.lives, maxLives, collected, this.simState.exitUnlocked, pct,
      finger.phase, finger.overheatRemaining.toFixed(1), effects, status,
    ].join('|');
    if (signature === this.lastHudSignature) return;
    this.lastHudSignature = signature;

    this.levelEl.textContent = `Niveau ${this.simState.level}`;
    this.effectsEl.textContent = effects;
    this.effectsEl.classList.toggle('hidden', effects === '');
    this.livesEl.textContent =
      '❤️'.repeat(Math.max(0, player.lives)) + '🖤'.repeat(Math.max(0, maxLives - player.lives));
    this.livesEl.setAttribute('aria-label', `Vies : ${player.lives} sur ${maxLives}`);
    this.livesEl.classList.toggle('critical', player.lives === 1 && maxLives > 1);
    this.pelletsEl.textContent = this.simState.exitUnlocked
      ? 'Sortie ouverte !'
      : `${collected}/${pellets.length}`;
    this.pelletFillEl.style.width = `${(collected / Math.max(1, pellets.length)) * 100}%`;
    this.pelletMeterEl.classList.toggle('complete', this.simState.exitUnlocked);

    this.energyFillEl.style.width = `${pct}%`;
    this.energyWrapEl.classList.toggle('overheated', finger.phase === 'overheated');
    this.energyWrapEl.classList.toggle('low', pct < LOW_ENERGY_PERCENT);
    this.energyTextEl.textContent =
      finger.phase === 'overheated'
        ? `Surchauffe ${finger.overheatRemaining.toFixed(1)}s`
        : `${pct}%`;

    if (status === 'victory' || status === 'defeat') {
      this.gameOverOverlayEl.classList.remove('hidden');
      this.showGameOverRewards(status, collected, maxLives);
      this.gameOverTitleEl.textContent = status === 'victory' ? 'Victoire !' : 'Défaite';
      this.gameOverDescEl.textContent =
        status === 'victory'
          ? 'Le joueur VR a ramassé toutes les pastilles et atteint la sortie !'
          : maxLives === 1
            ? 'Le joueur VR a perdu sa vie face aux fantômes.'
            : `Le joueur VR a perdu ses ${maxLives} vies face aux fantômes.`;
      this.mustEl('btn-restart-modal').textContent =
        status === 'victory' && this.simState.level < MAX_LEVEL
          ? `Niveau ${this.simState.level + 1}`
          : 'Rejouer ce niveau';
    } else {
      this.gameOverOverlayEl.classList.add('hidden');
    }
  }

  /** Étoiles, statistiques et confettis de l'écran de fin. */
  private showGameOverRewards(
    status: 'victory' | 'defeat',
    collected: number,
    maxLives: number,
  ): void {
    const { player, pellets, elapsedTime } = this.simState;
    const won = status === 'victory';
    this.mustEl('gameover-modal').classList.toggle('won', won);

    const stars = won ? getVictoryStars(player.lives, maxLives) : 0;
    const starsEl = this.mustEl('gameover-stars');
    starsEl.classList.toggle('hidden', !won);
    starsEl.setAttribute('aria-label', `${stars} étoiles sur 3`);
    starsEl.innerHTML = [1, 2, 3]
      .map((n) => `<span class="star${n <= stars ? ' earned' : ''}" style="--i:${n}">★</span>`)
      .join('');

    const seconds = Math.floor(elapsedTime);
    this.mustEl('stat-pellets').textContent = `${collected}/${pellets.length}`;
    this.mustEl('stat-combo').textContent = `×${this.feedback.combo.best}`;
    this.mustEl('stat-time').textContent =
      `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

    this.mustEl('confetti').innerHTML = won && !prefersReducedMotion()
      ? Array.from({ length: CONFETTI_COUNT }, (_, i) => {
          const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
          const x = (Math.random() * 100).toFixed(1);
          const delay = (Math.random() * 1.2).toFixed(2);
          const duration = (2.2 + Math.random() * 1.8).toFixed(2);
          return `<i style="left:${x}%;background:${color};animation-delay:${delay}s;animation-duration:${duration}s"></i>`;
        }).join('')
      : '';
  }

  private describeEffects(): string {
    const { extras, gadgets, maze, level } = this.simState;
    const parts: string[] = [];
    if (gadgets.incident) {
      parts.push(`⚠ ${INCIDENT_LABELS[gadgets.incident]} ${Math.ceil(gadgets.incidentRemaining)} s`);
    }
    // État neutre uniquement : le code n'est jamais affiché en clair côté mobile
    // (le joueur VR le lit en chiffres romains sur la porte).
    if (maze.gadgets?.vault && !gadgets.vaultOpen && !isTouchBlocked(this.simState)) {
      parts.push('🔒 Porte verrouillée');
    }
    if (maze.gadgets?.gate && level >= GATE_FROM_LEVEL && gadgets.leverHeld) {
      parts.push('Levier tenu : appuyez sur la dalle !');
    }
    if (extras.ammo > 0) parts.push(`🔫 ${extras.ammo}`);
    if (extras.touchDisabled > 0) {
      parts.push(`⚡ Tactile coupé ${Math.ceil(extras.touchDisabled)} s`);
    }
    for (const kind of ['power', 'titan', 'xray'] as const) {
      if (extras[kind] > 0) parts.push(`${BONUS_LABELS[kind]} ${Math.ceil(extras[kind])} s`);
    }
    if (extras.heldItem) parts.push(`Coureur : ${BONUS_LABELS[extras.heldItem]}`);
    if (extras.bonus) parts.push(`Bonus : ${BONUS_LABELS[extras.bonus.kind]}`);
    return parts.join(' · ');
  }

  private updateStatusBadge(): void {
    const diag = this.session.getDiagnostics();
    this.statusBadgeEl.className = 'badge';
    if (diag.status === 'error') {
      this.statusBadgeEl.classList.add('badge-err');
      this.statusBadgeEl.textContent = 'Erreur P2P';
      return;
    }
    if (this.simState.status === 'waiting') {
      this.statusBadgeEl.classList.add('badge-warn');
      this.statusBadgeEl.textContent =
        diag.status === 'connecting_relay' ? 'Connexion relais…' : 'En attente du joueur VR';
      return;
    }
    if (this.simState.status === 'ready') {
      this.statusBadgeEl.classList.add('badge-warn');
      this.statusBadgeEl.textContent =
        this.simState.tick > 0 ? 'VR connecté · En pause' : 'VR connecté · En attente';
      return;
    }
    this.statusBadgeEl.classList.add('badge-ok');
    this.statusBadgeEl.textContent = 'VR connecté · En cours';
  }

  private updateStatusBanner(): void {
    this.updateLobby();
    if (this.pausedForBackground) {
      this.showBanner(
        'Le mobile était en arrière-plan : la simulation hôte a été mise en pause pour éviter un gel.',
        false,
        true,
      );
      return;
    }
    if (this.networkErrorText) {
      this.showBanner(this.networkErrorText, true, false, true);
      return;
    }
    this.hideBanner();
  }

  /** Salon d'attente, affiché tant que le joueur VR n'a pas lancé (ou relancé) la partie. */
  private updateLobby(): void {
    const { status, tick } = this.simState;
    const waiting = status === 'waiting';
    const visible = waiting || status === 'ready';
    this.lobbyEl.classList.toggle('hidden', !visible);
    if (!visible) return;
    this.lobbyInviteEl.classList.toggle('hidden', !waiting);
    const text = waiting
      ? tick > 0
        ? 'Partie en pause : en attente du joueur VR (progression conservée).'
        : 'En attente du joueur VR — la partie démarrera dès son entrée en VR.'
      : tick > 0
        ? 'Joueur VR reconnecté — en attente de confirmation pour reprendre…'
        : 'Joueur VR connecté — en attente de confirmation (« Entrer en VR » / calibrage)…';
    // Appelé à chaque image : ne réécrit le texte que s'il change.
    if (this.lobbyStatusEl.textContent !== text) this.lobbyStatusEl.textContent = text;
  }

  private updateDiagnostics(diag: PeerDiagnostics): void {
    // Un relais qui finit par répondre efface l'erreur affichée pendant l'attente.
    if (diag.status !== 'error') this.networkErrorText = null;
    this.updateStatusBadge();

    const rttLabel = diag.rttMs !== null ? `${diag.rttMs} ms` : '—';
    const chanLabel =
      diag.realtimeMode === 'unreliable-dc'
        ? 'DC non fiable'
        : diag.realtimeMode === 'fallback-action'
          ? 'repli Trystero'
          : 'en attente';
    this.footerDiagEl.textContent = `Canal : ${chanLabel} · RTT : ${rttLabel} · Relais : ${diag.relayOpenCount}/${diag.relayTotalCount}`;
  }

  private showBanner(
    text: string,
    isError: boolean,
    showResume: boolean,
    showRetry = false,
  ): void {
    this.statusBannerEl.classList.remove('hidden');
    this.statusBannerEl.classList.toggle('error', isError);
    this.statusBannerTextEl.textContent = text;
    this.resumeBtnEl.classList.toggle('hidden', !showResume);
    this.retryNetBtnEl.classList.toggle('hidden', !showRetry);
  }

  private hideBanner(): void {
    this.statusBannerEl.classList.add('hidden');
  }

  private async requestWakeLock(): Promise<void> {
    try {
      if ('wakeLock' in navigator && navigator.wakeLock?.request) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      // Wake Lock non supporté ou refusé : avertissement arrière-plan actif en secours.
    }
  }
}
