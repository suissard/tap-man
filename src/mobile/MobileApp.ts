import { AiRunner } from '../ai/RunnerBot.ts';
import { AI_SKILLS, AI_SKILL_LABELS, isAiSkillName, type AiSkillName } from '../ai/skill.ts';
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
  INCIDENT_LABELS,
  LESSONS,
  MAX_ENERGY,
  MAX_FRAME_DT,
  MAX_LEVEL,
  TUTORIAL_NAME,
  NETWORK_SYNC_INTERVAL,
  RemotePoseGate,
  consumeHeldItem,
  createLevelSimState,
  createSimState,
  createTutorialSimState,
  describeMap,
  fireLaser,
  generateRoomCodeFromSeed,
  getLevelKey,
  getMazeKey,
  getSimTuning,
  handleFingerCommand,
  interactWithGadget,
  isTouchBlocked,
  loadTuning,
  markVrConnected,
  markVrReady,
  nextMap,
  pauseSimForVrDisconnect,
  pickSeed,
  pressLockKey,
  rateLevel,
  rateSeed,
  saveTuning,
  skipLesson,
  slideWall,
  stepSimulation,
  submitVaultCode,
  type LevelFile,
  type SimEvent,
  type SimState,
  type Tuning,
} from '../sim/index.ts';
import { fillLevelSelect } from '../levels/levelSelect.ts';
import { listPlayableLevels, type StoredLevel } from '../levels/levelStore.ts';
import {
  CUSTOM_LEVEL_PARAM,
  HostBackgroundGuard,
  TUTORIAL_PARAM,
  VrInactivityGuard,
  buildModeUrl,
  parseSeedText,
} from '../sessionPolicy.ts';
import { VoiceChat, type VoiceView } from '../voice/VoiceChat.ts';
import { VoicePanel } from '../voice/VoicePanel.ts';
import { TutorialCard } from '../ui/TutorialCard.ts';
import { DoorCodeModal, isVaultDoorAt } from './DoorCodeModal.ts';
import { LockScreen } from './LockScreen.ts';
import { MobileFeedback } from './MobileFeedback.ts';
import { MobileRenderer } from './MobileRenderer.ts';
import { PointerGestureController } from './PointerGestureController.ts';
import { getVictoryStars } from './combo.ts';
import { prefersReducedMotion } from './ghostSvg.ts';
import { clearSavedGame, loadSavedGame, saveGame } from './hostPersistence.ts';
import { TuningPanel } from './TuningPanel.ts';
import { VoiceBar } from './VoiceBar.ts';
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

export interface MobileAppOptions {
  /** Le coureur est joué par une IA de ce niveau : aucune connexion réseau. */
  ai?: AiSkillName | null;
  /** Carte imposée, rejouée jusqu'à la victoire ; sinon une carte du niveau. */
  seed?: number | null;
  /** Niveau personnalisé, rejoué à chaque manche ; il l'emporte sur la graine. */
  custom?: Pick<StoredLevel, 'id' | 'level'> | null;
  /** Commence par le tutoriel à deux. */
  tutorial?: boolean;
}

/** Garde l'IA, le niveau et la carte choisie dans l'adresse, pour les retrouver après un rechargement. */
function rememberInUrl(
  ai: AiSkillName | null,
  { level, tutorial }: Pick<SimState, 'level' | 'tutorial'>,
  pinnedSeed: number | null,
  customId: string | null,
): void {
  const url = new URL(window.location.href);
  if (ai) url.searchParams.set('ai', ai);
  url.searchParams.set('level', String(level));
  if (pinnedSeed === null) url.searchParams.delete('seed');
  else url.searchParams.set('seed', String(pinnedSeed));
  if (customId === null) url.searchParams.delete(CUSTOM_LEVEL_PARAM);
  else url.searchParams.set(CUSTOM_LEVEL_PARAM, customId);
  if (tutorial) url.searchParams.set(TUTORIAL_PARAM, '1');
  else url.searchParams.delete(TUTORIAL_PARAM);
  window.history.replaceState(window.history.state, '', url);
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

  private aiSkill: AiSkillName | null;
  /** Joue le coureur à la place d'un humain ; `null` tant que la partie n'est pas lancée. */
  private aiRunner: AiRunner | null = null;
  /** Carte choisie par le joueur, ou `null` quand le jeu tire lui-même une carte du niveau. */
  private pinnedSeed: number | null;
  /** Niveau personnalisé en cours, ou `null`. */
  private customId: string | null;
  private readonly customLevels: readonly StoredLevel[];

  private session!: PeerSession;
  private readonly audio: SoundBus;
  private readonly voice: VoiceChat;
  private readonly voiceBar: VoiceBar;
  private readonly voicePanel: VoicePanel;
  private readonly renderer: MobileRenderer;
  private readonly feedback: MobileFeedback;
  private readonly gestureController: PointerGestureController;
  private readonly slideGesture: WallSlideGesture;
  private readonly lockScreen: LockScreen;
  private readonly tuningPanel: TuningPanel;
  private readonly doorCodeModal: DoorCodeModal;
  private readonly tutorialCard: TutorialCard;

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
  private readonly lobbyMapEl: HTMLElement;
  private readonly mapLevelEl: HTMLSelectElement;
  private readonly mapSeedEl: HTMLInputElement;
  private readonly mapCustomEl: HTMLSelectElement;
  private shownMap: string | null = null;
  private readonly lobbyStatusEl: HTMLElement;
  private readonly lobbyInviteEl: HTMLElement;
  private readonly lobbyAiEl: HTMLElement;
  private readonly aiSkillEl: HTMLSelectElement;
  private readonly aiStartBtnEl: HTMLButtonElement;
  private readonly aiSpeechEl: HTMLElement;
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

  constructor(
    root: HTMLElement,
    desktopSession = false,
    startLevel = 1,
    audioBus?: SoundBus,
    options: MobileAppOptions = {},
  ) {
    this.root = root;
    this.aiSkill = options.ai ?? null;
    const asked = options.tutorial ? null : (options.custom ?? null);
    this.customId = asked?.id ?? null;
    this.customLevels = listPlayableLevels();
    this.pinnedSeed = asked ? null : (options.seed ?? null);
    this.desktopSession = desktopSession;
    this.bgGuard = new HostBackgroundGuard(desktopSession);
    this.inactivityGuard = new VrInactivityGuard(desktopSession);
    this.runner = new FixedStepRunner(undefined, desktopSession ? DESKTOP_MAX_FRAME_DT : MAX_FRAME_DT);
    this.tuning = loadTuning();
    this.audio = audioBus ?? new AudioBus(loadMobileAudioEnabled(safeLocalStorage()));
    // Après un rechargement de l'onglet, reprend la même salle et la même partie.
    const saved = loadSavedGame();
    // Un niveau modifié depuis dans l'éditeur commence une nouvelle partie.
    const isAskedMap = asked
      ? !!saved?.state.custom && getLevelKey(saved.state.custom) === getLevelKey(asked.level)
      : this.pinnedSeed === null || (saved?.state.seed === this.pinnedSeed && !saved.state.custom);
    const wantsTutorial = options.tutorial ?? false;
    if (saved && isAskedMap && !!saved.state.tutorial === wantsTutorial) {
      this.roomCode = saved.roomCode;
      // Rouvrir le lien d'un tutoriel terminé, c'est vouloir le refaire.
      const isOver = wantsTutorial && saved.state.status === 'victory';
      this.simState = isOver ? createTutorialSimState(saved.state.roundId + 1) : saved.state;
      this.roundId = this.simState.roundId;
    } else {
      // Le code de salle reste imprévisible, même quand la carte est imposée.
      this.roomCode = generateRoomCodeFromSeed(generateCryptoSeed());
      const seed = this.pinnedSeed ?? pickSeed(startLevel, generateCryptoSeed());
      this.simState = wantsTutorial
        ? createTutorialSimState(this.roundId)
        : asked
          ? createLevelSimState(asked.level, this.roundId, this.tuning)
          : createSimState(seed, this.roundId, this.tuning);
    }

    const playUrl = buildModeUrl('play', {
      code: this.roomCode,
      desktopSession: this.desktopSession,
      basePath: `${window.location.origin}${window.location.pathname}`,
    });
    this.root.innerHTML = renderMobileTemplate({
      roomCode: this.roomCode,
      playUrl,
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
    this.lobbyMapEl = this.mustEl('lobby-map');
    this.mapLevelEl = this.mustEl('map-level') as HTMLSelectElement;
    this.mapSeedEl = this.mustEl('map-seed') as HTMLInputElement;
    this.mapCustomEl = this.mustEl('map-custom') as HTMLSelectElement;
    fillLevelSelect(this.mapCustomEl, this.customLevels);
    this.mustEl('map-custom-field').classList.toggle('hidden', this.customLevels.length === 0);
    this.lobbyStatusEl = this.mustEl('lobby-status');
    this.lobbyInviteEl = this.mustEl('lobby-invite');
    this.lobbyAiEl = this.mustEl('lobby-ai');
    this.aiSkillEl = this.mustEl('ai-skill') as HTMLSelectElement;
    this.aiSkillEl.value = this.aiSkill ?? 'normal';
    this.aiStartBtnEl = this.mustEl('btn-ai-start') as HTMLButtonElement;
    this.aiSpeechEl = this.mustEl('ai-speech');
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
    this.tutorialCard = new TutorialCard(this.mustEl('tutorial-card'), {
      role: 'hand',
      onSkip: () => {
        if (this.pausedForBackground) return;
        this.dispatchSimEvents(skipLesson(this.simState));
        this.sendSnapshotNow();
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
        !this.voicePanel.isOpen() &&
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

    this.voice = new VoiceChat({
      storage: safeLocalStorage(),
      onChange: (view) => this.renderVoice(view),
    });
    this.audio.setVolume?.(this.voice.getView().settings.gameVolume);
    this.voiceBar = new VoiceBar(
      { talkButton: this.mustEl('btn-talk'), partnerBadge: this.mustEl('voice-partner') },
      this.voice,
    );
    this.voiceBar.setHidden(this.aiSkill !== null);
    this.voicePanel = new VoicePanel({
      overlayEl: this.mustEl('voice-overlay'),
      voice: this.voice,
      partnerLabel: 'du coureur',
      talkHint: 'Le micro ne s’ouvre que pendant l’appui sur le bouton « parler ».',
      onGameVolume: (volume) => this.setGameVolume(volume),
      hasPartner: () => this.aiSkill === null,
    });
    this.mustEl('btn-voice').addEventListener('click', () => {
      this.resetGestureState();
      this.voicePanel.open();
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
    this.aiStartBtnEl.addEventListener('click', () => {
      const { value } = this.aiSkillEl;
      this.playWithAi(isAiSkillName(value) ? value : 'normal');
    });
    this.mustEl('btn-restart').addEventListener('click', () => this.restartGame());
    this.mustEl('btn-restart-modal').addEventListener('click', () => this.restartGame());
    this.mustEl('btn-tutorial').addEventListener('click', () => {
      this.pinnedSeed = null;
      if (this.simState.tutorial) this.loadMap(pickSeed(1, generateCryptoSeed()));
      else this.loadTutorial();
    });
    this.mapLevelEl.addEventListener('change', () => {
      this.pinnedSeed = null;
      this.loadMap(pickSeed(Number(this.mapLevelEl.value), generateCryptoSeed(), this.simState.seed));
    });
    this.mapSeedEl.addEventListener('change', () => {
      const seed = parseSeedText(this.mapSeedEl.value);
      if (seed === null) {
        this.mapSeedEl.value = String(this.simState.seed);
        return;
      }
      this.pinnedSeed = seed;
      this.loadMap(seed);
    });
    this.mapCustomEl.addEventListener('change', () => {
      this.pinnedSeed = null;
      const chosen = this.customLevels.find(({ id }) => id === this.mapCustomEl.value);
      if (chosen) this.loadCustomLevel(chosen.id, chosen.level);
      else this.loadMap(pickSeed(this.simState.level, generateCryptoSeed()));
    });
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
    this.voiceBar.destroy();
    this.voicePanel.destroy();
    this.voice.dispose();
    this.audio.dispose();
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.removeEventListener('pagehide', this.onPageHideBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    void this.wakeLock?.release?.().catch(() => {});
    this.session.leave();
    clearSavedGame();
  }

  /** Confie le coureur à une IA et lance (ou reprend) la partie, sans réseau. */
  private playWithAi(skill: AiSkillName): void {
    if (this.peerConnected || this.simState.status !== 'waiting') return;
    this.aiSkill = skill;
    this.networkErrorText = null;
    this.session.leave();
    this.voice.onPartnerDisconnected();
    this.voice.stopCapture();
    this.voiceBar.setHidden(true);
    this.footerDiagEl.textContent = 'Partie locale, sans réseau';
    rememberInUrl(skill, this.simState, this.pinnedSeed, this.customId);
    this.audio.unlock();
    this.startAiRunner(skill);
    this.updateHud();
    void this.requestWakeLock();
  }

  private startAiRunner(skill: AiSkillName): void {
    markVrConnected(this.simState);
    if (!markVrReady(this.simState)) return;
    this.aiRunner = new AiRunner(AI_SKILLS[skill], generateCryptoSeed());
    this.runner.reset();
    this.lastFrameMs = performance.now();
  }

  /** Avance d'un pas : l'IA joue le coureur, sinon ses poses arrivent par le réseau. */
  private stepGame(dt: number): SimEvent[] {
    const { aiRunner } = this;
    if (!aiRunner) return stepSimulation(this.simState, dt);
    const hitsBefore = aiRunner.shotsHit;
    const events = aiRunner.step(this.simState, dt);
    if (aiRunner.shotsHit > hitsBefore) navigator.vibrate?.(40);
    return events;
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
        this.voice.onPartnerConnected(this.session);
        this.sendWelcomeBundle();
        void this.requestWakeLock();
      },
      onPeerDisconnected: (peerId) => {
        if (this.activePeerId !== null && peerId !== this.activePeerId) return;
        this.peerConnected = false;
        this.activePeerId = null;
        this.voice.onPartnerDisconnected();
        this.handleVrPaused();
      },
      onVoiceStream: (stream) => this.voice.onPartnerStream(stream),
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
        if (msg.t === 'voice') {
          this.voice.onPartnerState(msg);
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

    if (this.aiSkill) this.footerDiagEl.textContent = 'Partie locale, sans réseau';
    else this.session.connect();
  }

  private retryNetworkConnection(): void {
    this.session.leave();
    this.voice.onPartnerDisconnected();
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

    if (!this.aiRunner && this.inactivityGuard.shouldPause(this.simState.status, nowMs)) {
      this.handleVrPaused();
      this.sendSnapshotNow();
    }

    this.runner.advance(rawDt, (dt) => {
      this.dispatchSimEvents(this.stepGame(dt));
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
    const url = buildModeUrl('play', {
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
        custom: this.simState.custom,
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

  private renderVoice(view: VoiceView): void {
    this.voiceBar.update(view);
    this.voicePanel.update(view);
    this.renderer.runnerTalking = view.partnerTalking;
  }

  /** Remonter le volume rétablit aussi un son coupé par le bouton haut-parleur. */
  private setGameVolume(volume: number): void {
    this.audio.setVolume?.(volume);
    if (volume > 0 && !this.audio.isEnabled()) this.toggleAudio();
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
      this.voicePanel.isOpen() ||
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
        case 'tutorial_step':
          if (evt.done) {
            this.audio.playReward('exit');
            navigator.vibrate?.([60, 40, 60]);
          }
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
    if (document.hidden) this.voice.releaseAll();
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

  /** Nouvelle manche : niveau suivant après une victoire, même niveau sinon ou s'il est personnalisé. */
  private restartGame(): void {
    const { simState } = this;
    if (simState.tutorial && simState.status !== 'victory') {
      this.loadTutorial();
      if (this.aiSkill) this.startAiRunner(this.aiSkill);
      return;
    }
    if (simState.custom) {
      this.loadCustomLevel(this.customId, simState.custom);
      if (this.aiSkill) this.startAiRunner(this.aiSkill);
      this.updateHud();
      return;
    }
    const next = nextMap(
      simState, simState.status === 'victory', this.pinnedSeed !== null, generateCryptoSeed(),
    );
    this.pinnedSeed = next.pinned ? next.seed : null;
    this.loadMap(next.seed);
    if (this.aiSkill) this.startAiRunner(this.aiSkill);
    this.updateHud();
  }

  /** Remplace la carte en cours et l'annonce au coureur, qui doit confirmer son départ. */
  private loadMap(seed: number): void {
    this.customId = null;
    this.startRound(createSimState(seed, this.roundId + 1, this.tuning));
  }

  private loadCustomLevel(id: string | null, level: LevelFile): void {
    this.customId = id;
    this.startRound(createLevelSimState(level, this.roundId + 1, this.tuning));
  }

  private loadTutorial(): void {
    this.pinnedSeed = null;
    this.customId = null;
    this.startRound(createTutorialSimState(this.roundId + 1));
  }

  private startRound(state: SimState): void {
    this.resetGestureState();
    this.doorCodeModal.close();
    this.roundId = state.roundId;
    this.simState = state;
    this.aiRunner = null;
    rememberInUrl(this.aiSkill, this.simState, this.pinnedSeed, this.customId);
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
        seed: state.seed,
        custom: state.custom,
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

    const speech = (playing && this.aiRunner?.bot.getMessage(this.simState)) || '';
    if (this.aiSpeechEl.textContent !== speech) {
      this.aiSpeechEl.textContent = speech;
      this.aiSpeechEl.classList.toggle('hidden', speech === '');
    }

    const { tutorial } = this.simState;
    this.tutorialCard.update(
      playing && tutorial ? { step: tutorial.step, done: tutorial.praise > 0 } : null,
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

    this.levelEl.textContent = tutorial ? 'Tutoriel' : `Niveau ${this.simState.level}`;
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
      this.gameOverTitleEl.textContent = tutorial
        ? 'Tutoriel terminé !'
        : status === 'victory'
          ? 'Victoire !'
          : 'Défaite';
      this.gameOverDescEl.textContent = tutorial
        ? 'Vous connaissez toutes les façons de vous entraider. Place à une vraie partie !'
        : status === 'victory'
          ? 'Le coureur a ramassé toutes les pastilles et atteint la sortie !'
          : maxLives === 1
            ? 'Le coureur a perdu sa vie face aux fantômes.'
            : `Le coureur a perdu ses ${maxLives} vies face aux fantômes.`;
      this.mustEl('btn-restart-modal').textContent =
        status === 'victory' && this.simState.level < MAX_LEVEL && !this.simState.custom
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
    this.mustEl('gameover-map').textContent = this.simState.tutorial
      ? TUTORIAL_NAME
      : describeMap(this.simState.seed, this.simState.custom);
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
    const { extras, gadgets, maze } = this.simState;
    const parts: string[] = [];
    if (gadgets.incident) {
      parts.push(`⚠ ${INCIDENT_LABELS[gadgets.incident]} ${Math.ceil(gadgets.incidentRemaining)} s`);
    }
    // État neutre uniquement : le code n'est jamais affiché en clair côté mobile
    // (le joueur VR le lit en chiffres romains sur la porte).
    if (maze.gadgets?.vault && !gadgets.vaultOpen && !isTouchBlocked(this.simState)) {
      parts.push('🔒 Porte verrouillée');
    }
    if (maze.gadgets?.gate && gadgets.leverHeld) {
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
    this.statusBadgeEl.className = 'badge';
    if (this.aiSkill) {
      const playing = this.simState.status === 'playing';
      this.statusBadgeEl.classList.add(playing ? 'badge-ok' : 'badge-warn');
      this.statusBadgeEl.textContent = `Coureur IA · ${AI_SKILL_LABELS[this.aiSkill]}`;
      return;
    }
    const diag = this.session.getDiagnostics();
    if (diag.status === 'error') {
      this.statusBadgeEl.classList.add('badge-err');
      this.statusBadgeEl.textContent = 'Erreur P2P';
      return;
    }
    if (this.simState.status === 'waiting') {
      this.statusBadgeEl.classList.add('badge-warn');
      this.statusBadgeEl.textContent =
        diag.status === 'connecting_relay' ? 'Connexion relais…' : 'En attente du coureur';
      return;
    }
    if (this.simState.status === 'ready') {
      this.statusBadgeEl.classList.add('badge-warn');
      this.statusBadgeEl.textContent =
        this.simState.tick > 0 ? 'Coureur connecté · En pause' : 'Coureur connecté · En attente';
      return;
    }
    this.statusBadgeEl.classList.add('badge-ok');
    this.statusBadgeEl.textContent = 'Coureur connecté · En cours';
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
    this.lobbyInviteEl.classList.toggle('hidden', !waiting || this.aiSkill !== null);
    this.lobbyAiEl.classList.toggle('hidden', !waiting);
    this.updateMapPicker(tick === 0);
    if (this.aiSkill) {
      const text =
        tick > 0
          ? 'Partie en pause (progression conservée).'
          : 'Une IA joue le coureur : aidez-la depuis la carte.';
      const button = tick > 0 ? 'Reprendre' : 'Commencer';
      if (this.lobbyStatusEl.textContent !== text) {
        this.lobbyStatusEl.textContent = text;
        this.mustEl('lobby-ai-hint').textContent = 'Niveau de l’IA';
        this.aiStartBtnEl.textContent = button;
        this.aiStartBtnEl.classList.add('btn-cta');
      }
      return;
    }
    const text = waiting
      ? tick > 0
        ? 'Partie en pause : en attente du coureur (progression conservée).'
        : 'En attente du coureur — la partie démarrera dès qu’il sera prêt.'
      : tick > 0
        ? 'Coureur reconnecté — en attente de confirmation pour reprendre…'
        : 'Coureur connecté — en attente de son départ…';
    // Appelé à chaque image : ne réécrit le texte que s'il change.
    if (this.lobbyStatusEl.textContent !== text) this.lobbyStatusEl.textContent = text;
  }

  /** Choix de la carte, tant que la partie n'a pas commencé. */
  private updateMapPicker(visible: boolean): void {
    this.lobbyMapEl.classList.toggle('hidden', !visible);
    const { seed, level, tutorial, custom, maze } = this.simState;
    const shown = tutorial ? 'tutorial' : getMazeKey(maze);
    if (!visible || this.shownMap === shown) return;
    this.shownMap = shown;
    this.mustEl('map-fields').classList.toggle('hidden', !!tutorial);
    const tutorialBtn = this.mustEl('btn-tutorial');
    tutorialBtn.textContent = tutorial ? 'Passer le tutoriel' : 'Première partie ? Tutoriel à deux';
    if (tutorial) {
      this.mustEl('map-note').textContent =
        `${TUTORIAL_NAME} : ${LESSONS.length} étapes pour découvrir comment vous entraider, sans pouvoir perdre.`;
      return;
    }
    this.mapLevelEl.value = String(level);
    this.mapSeedEl.value = String(seed);
    this.mapCustomEl.value = (custom && this.customId) ?? '';
    const { difficulty, measured } = custom ? rateLevel(custom) : rateSeed(seed);
    this.mustEl('map-note').textContent =
      `Difficulté ${measured ? 'mesurée' : 'estimée'} : ${difficulty} sur 100`;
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
