import { AiHost } from '../ai/AiHost.ts';
import { AI_SKILL_LABELS, type AiSkillName } from '../ai/skill.ts';
import { PeerSession } from '../net/peerSession.ts';
import {
  PROTOCOL_VERSION,
  SequenceGuard,
  applyHostSnapshot,
  type ClientSyncedState,
  type HostSnapshotPacket,
  type ReliableMessage,
  type RestartEventMessage,
  type SnapshotExtras,
  type VrInactiveReason,
  type VrReadyTrigger,
  type WelcomeMessage,
} from '../net/protocol.ts';
import { VrActivityGuard } from '../sessionPolicy.ts';
import {
  BONUS_LABELS,
  DEFAULT_SEATED_HEIGHT_M,
  DEFAULT_STANDING_HEIGHT,
  DEFAULT_TUNING,
  INCIDENT_LABELS,
  NETWORK_SYNC_INTERVAL,
  VAULT_CODE_LENGTH,
  applyGadgetCells,
  buildLevelMaze,
  computeJoystickStep,
  createInitialFingerState,
  describeMap,
  generateMaze,
  getLesson,
  getLevelKey,
  getMazeKey,
  isPlayerUnderFinger,
  loadTuning,
  normalizeAngle,
  normalizeRoomCode,
  resolveLevel,
  stepPlayerMovement,
  validateCalibrationHeight,
  type FingerState,
  type GadgetsPublicState,
  type IncidentKind,
  type LevelFile,
  type MazeData,
  type PlayerState,
  type Vec2,
} from '../sim/index.ts';
import { VoiceChat, type VoiceView } from '../voice/VoiceChat.ts';
import { VoicePanel } from '../voice/VoicePanel.ts';
import { describeMic } from '../voice/voiceLabels.ts';
import { CalibrationCountdown, canRecalibrateInGame } from './calibration.ts';
import {
  formatComfortLabel,
  loadComfortLevel,
  nextComfortLevel,
  saveComfortLevel,
  type ComfortLevel,
  type KeyValueStorage,
} from './comfort.ts';
import {
  ACTION_LABELS,
  CONTROLS_HINTS,
  LESSON_CONTROLS,
  actionButtonLabel,
  describeExtras,
  dictationHint,
  gadgetHint,
} from './controlHints.ts';
import {
  loadHandLocomotionEnabled,
  loadHandsVisible,
  saveHandLocomotionEnabled,
  saveHandsVisible,
} from './handTracking.ts';
import {
  applyAuthoritativeWelcome,
  applyDamageEvent,
  applyGameOverEvent,
  applyLaserFired,
  applyPeerConnected,
  applyPeerDisconnected,
  applyPelletEvent,
  applySnapshotUpdate,
  createInitialVrHudState,
  deriveVrHudView,
  markLocalVrInactive,
  markLocalVrReadySent,
  type VrHudState,
} from './hudState.ts';
import { PlayerInput } from './input/playerInput.ts';
import type { HandPose, PlayerInputFrame } from './input/types.ts';
import {
  applySnapTurn,
  computeInitialCorridorYaw,
  computePlayAreaRadius,
  computeRoomScaleDelta,
  createRoomScaleState,
  loadSeatedMode,
  recenterRoomScale,
  resetRoomScaleReference,
  saveSeatedMode,
  syncRoomScaleIdle,
  updateRoomScaleRig,
  type RoomScaleState,
} from './locomotion.ts';
import {
  PlayerInteractions,
  type ActionResult,
  type ActionTarget,
  type InteractionWorld,
} from './PlayerInteractions.ts';
import { SpatialAudio, loadAudioEnabled, saveAudioEnabled } from './SpatialAudio.ts';
import { TutorialCard } from '../ui/TutorialCard.ts';
import { InGameDom } from './InGameDom.ts';
import { InGameScene } from './InGameScene.ts';
import { XrVoiceMenu } from './XrVoiceMenu.ts';
import { computeFingerAlert, deriveXrHudRenderData } from './xrHudModel.ts';
import { deriveLessonPrompt, deriveXrPrompt } from './xrPrompt.ts';

const HOST_STALE_TIMEOUT_MS = 1600;
const HOST_STALE_TIMEOUT_DESKTOP_MS = 4000;
const DESKTOP_BG_KEEPALIVE_MS = 400;
const TOAST_SECONDS = 2.5;
const INCIDENT_TOAST_SECONDS = 6;
const DAMAGE_FLASH_SECONDS = 0.55;
/** Distance (m) sous laquelle les manettes vibrent à l'approche d'un fantôme. */
const HAPTIC_GHOST_RANGE = 4;

const INCIDENT_HINTS: Readonly<Record<IncidentKind, string>> = {
  blackout: 'Panne de courant ! Trouvez le disjoncteur qui crépite',
  lock: 'Écran du mobile verrouillé ! Regardez le ciel et dictez le code',
  dark: 'Panne de lampe ! Le doigt géant éclaire',
};

/** Avec une IA sur la carte, le coureur dicte les codes en visant les chiffres. */
const SOLO_LOCK_HINT = 'Écran de l’IA verrouillé ! Dans le ciel';
const SOLO_KEYPAD_HINT = 'Porte verrouillée';
/** Délai (s) avant que la gâchette relance la partie : elle servait à tirer l'instant d'avant. */
const SOLO_REPLAY_DELAY_SECONDS = 1.5;

/** Partie sans partenaire : une IA tient la carte. */
export interface SoloOptions {
  skill: AiSkillName;
  level: number;
  /** Carte imposée, ou `null` pour une carte du niveau. */
  seed: number | null;
  /** Niveau personnalisé, qui l'emporte sur la graine. */
  custom?: LevelFile | null;
  /** Commence par le tutoriel. */
  tutorial?: boolean;
}

const INCIDENT_END_TEXTS: Readonly<Record<IncidentKind, string>> = {
  blackout: 'Courant rétabli',
  lock: 'Écran du mobile déverrouillé',
  dark: 'Lumière rétablie',
};

function safeGetLocalStorage(): KeyValueStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Un chiffre dicté vient d'être refusé, sur la porte ou sur l'écran verrouillé. */
function isCodeRefused(was: GadgetsPublicState, is: GadgetsPublicState): boolean {
  if (was.lock && is.lock) return is.lock.progress === 0 && is.lock.tapAge < was.lock.tapAge;
  return (
    !is.vaultOpen && is.entry.length === VAULT_CODE_LENGTH && was.entry.length < VAULT_CODE_LENGTH
  );
}

const EMPTY_HANDS: readonly HandPose[] = [];

function formatAudioLabel(enabled: boolean): string {
  return enabled ? 'Son : activé' : 'Son : coupé';
}

function formatSeatedLabel(seated: boolean): string {
  return seated ? 'Mode : Assis' : 'Mode : Debout';
}

function formatHandsLabel(visible: boolean): string {
  return visible ? 'Mains : visibles' : 'Mains : masquées';
}

function formatHandLocoLabel(enabled: boolean): string {
  return enabled ? 'Pincement : avance' : 'Pincement : fixe';
}

/**
 * Vue du coureur, à la première personne, sur casque (WebXR), ordinateur ou écran tactile.
 * Une seule partie, une seule logique : `PlayerInput` traduit l'appareil en intentions,
 * `PlayerInteractions` décide de leur effet, cette classe l'envoie à l'hôte et l'affiche.
 *
 * Répartition : la posture (hauteur, taille debout, orientation) appartient toujours au
 * client ; la position lui appartient pendant la partie, sauf quand l'hôte impose la
 * sienne en changeant `poseEpoch`.
 */
export class InGameApp {
  private readonly desktopSession: boolean;
  private readonly activityGuard: VrActivityGuard;
  private readonly dom: InGameDom;
  private readonly sceneView: InGameScene;
  private readonly input: PlayerInput;
  private readonly audio: SpatialAudio;
  private readonly voice: VoiceChat;
  private readonly voicePanel: VoicePanel;
  private readonly xrVoiceMenu: XrVoiceMenu;
  private wasTalkHeld = false;
  private readonly snapSeqGuard = new SequenceGuard();

  private session: Pick<PeerSession, 'connect' | 'leave' | 'sendReliable' | 'sendRealtime'> | null =
    null;
  private readonly solo: SoloOptions | null;
  private aiHost: AiHost | null = null;
  private secondsSinceGameOver = 0;
  private activeXrSession: XRSession | null = null;
  private activeReferenceSpace: XRReferenceSpace | null = null;
  private backgroundKeepaliveId: number | null = null;
  private maze: MazeData | null = null;
  private mapLabel: string | null = null;
  private player: PlayerState | null = null;
  private finger: FingerState = createInitialFingerState();
  private hudState: VrHudState = createInitialVrHudState();

  private poseSeq = 0;
  private poseEpoch = 0;
  private syncAccumulator = 0;
  private lastFrameMs = 0;
  private lastSnapshotAtMs = 0;
  private damageFlashRemaining = 0;
  private hostPaused = false;
  private hostStale = false;
  private xrSupported = false;
  private connectedCode = '';
  private networkLabel = 'Déconnecté';
  private comfortLevel: ComfortLevel;
  private hud3dPreview = false;

  /** Taille debout mesurée par le joueur ; conservée d'une manche et d'une connexion à l'autre. */
  private calibratedHeight: number | null = null;
  private calibration: CalibrationCountdown | null = null;
  private lastInput: PlayerInputFrame | null = null;
  private seatedMode: boolean;
  private handsVisible: boolean;
  private handLocomotionEnabled: boolean;
  private seatedHeight = DEFAULT_SEATED_HEIGHT_M;
  private roomScale: RoomScaleState = createRoomScaleState();
  /** Axe du couloir de départ, cible du recentrage. */
  private corridorYaw = 0;
  /** Position monde de la tête affichée ; confondue avec le joueur pendant la partie. */
  private viewPos: Vec2 = { x: 0, z: 0 };
  /** Position monde du rig XR, nécessaire pour situer le fusil. */
  private rigPos: Vec2 = { x: 0, z: 0 };
  private wasPlaying = false;
  private prevYaw: number | null = null;
  private toast: { text: string; remaining: number } | null = null;
  private readonly tutorialCard: TutorialCard;
  /** Temps passé sur l'étape du tutoriel, pour rythmer les rappels dans le casque. */
  private lessonAge = 0;
  private hapticCooldown = 0;
  private readonly interactions = new PlayerInteractions();
  private gadgetFocus: ActionResult['focus'] = null;
  private actionTarget: ActionTarget | null = null;
  private crankHandAngle: number | null = null;
  private aimedDigit: number | null = null;

  private readonly onVisibilityChangeBound = () => this.handleDocumentVisibilityChange();
  private readonly onWindowBlurBound = () => {
    this.stopTalking();
    const reason = this.activityGuard.onWindowBlur();
    if (reason) this.notifyVrInactive(reason);
  };
  private readonly onWindowFocusBound = () => {
    this.activityGuard.onWindowFocus();
  };
  private readonly onPageHideBound = () => {
    const reason = this.activityGuard.onPageHide();
    if (reason) this.notifyVrInactive(reason);
  };
  private readonly onXrVisibilityChangeBound = () => {
    if (!this.activeXrSession) return;
    if (this.activeXrSession.visibilityState === 'hidden') this.stopTalking();
    const reason = this.activityGuard.onXrVisibilityChange(this.activeXrSession.visibilityState);
    if (reason) this.notifyVrInactive(reason);
  };
  private readonly onXrReferenceSpaceResetBound = () => this.resetRoomScale();
  private readonly onXrSessionEndBound = () => {
    this.dom.shellEl.classList.remove('xr-active');
    this.sceneView.setXrHudVisible(this.hud3dPreview);
    if (this.xrSupported) this.dom.enterVrBtnEl.classList.remove('hidden');
    this.detachXrSessionListeners();
    this.calibration = null;
    this.xrVoiceMenu.close();
    this.stopTalking();
    this.roomScale = resetRoomScaleReference(this.roomScale);
    const reason = this.activityGuard.onXrSessionEnd();
    if (reason) this.notifyVrInactive(reason);
  };

  constructor(
    root: HTMLElement,
    prefilledCode = '',
    desktopSession = false,
    solo: SoloOptions | null = null,
  ) {
    this.solo = solo;
    this.desktopSession = desktopSession;
    this.activityGuard = new VrActivityGuard(desktopSession);
    const storage = safeGetLocalStorage();
    this.comfortLevel = loadComfortLevel(storage);
    this.seatedMode = loadSeatedMode(storage);
    this.handsVisible = loadHandsVisible(storage);
    this.handLocomotionEnabled = loadHandLocomotionEnabled(storage);
    this.audio = new SpatialAudio(loadAudioEnabled(storage));

    this.dom = new InGameDom(root, {
      desktopSession,
      prefilledCode,
      solo: solo !== null,
      comfortLabel: formatComfortLabel(this.comfortLevel),
      audioLabel: formatAudioLabel(this.audio.isEnabled()),
      seatedLabel: formatSeatedLabel(this.seatedMode),
      handsLabel: formatHandsLabel(this.handsVisible),
      handLocoLabel: formatHandLocoLabel(this.handLocomotionEnabled),
    });
    this.tutorialCard = new TutorialCard(this.dom.tutorialEl, {
      role: 'runner',
      // À deux, c'est la carte qui passe une étape.
      onSkip: solo ? () => this.aiHost?.skipLesson() : undefined,
    });
    this.sceneView = new InGameScene(this.dom.canvasHostEl);
    this.sceneView.setHandsVisible?.(this.handsVisible);
    this.input = new PlayerInput(this.sceneView.renderer, this.dom.touch);
    this.input.setHandLocomotionEnabled(this.handLocomotionEnabled);

    const { dom } = this;
    this.voice = new VoiceChat({ storage, onChange: (view) => this.renderVoice(view) });
    this.audio.setVolume(this.voice.getView().settings.gameVolume);
    this.voicePanel = new VoicePanel({
      overlayEl: dom.voiceOverlayEl,
      voice: this.voice,
      partnerLabel: 'du mobile',
      talkHint: 'Maintenir T, le bouton tactile, le bouton X, ou une main devant la bouche en VR.',
      onGameVolume: (volume) => this.setGameVolume(volume),
      hasPartner: () => solo === null,
    });
    this.xrVoiceMenu = new XrVoiceMenu(
      this.voice,
      (volume) => this.setGameVolume(volume),
      solo !== null,
    );
    dom.voiceBtnEl.addEventListener('click', () => this.voicePanel.open());
    for (const button of dom.micBtnEls) {
      button.addEventListener('click', () => {
        void this.voice.setMicOn(!this.voice.getView().settings.micOn);
      });
    }
    // Les navigateurs n'autorisent le son qu'après un geste de l'utilisateur.
    dom.shellEl.addEventListener(
      'pointerdown',
      (e) => {
        this.audio.unlock();
        this.updateControlScheme(e);
      },
      { capture: true },
    );
    dom.menuBtnEl.addEventListener('click', () => dom.toggleMenu());
    dom.codeInputEl.addEventListener('input', () => {
      dom.codeInputEl.value = normalizeRoomCode(dom.codeInputEl.value);
    });
    dom.codeInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.connectWithCode();
    });
    dom.joinBtnEl.addEventListener('click', () => this.connectWithCode());
    dom.comfortBtnEl.addEventListener('click', () => this.cycleComfortLevel());
    dom.audioBtnEl.addEventListener('click', () => this.toggleAudio());
    dom.seatedBtnEl.addEventListener('click', () => this.toggleSeatedMode());
    dom.handsBtnEl.addEventListener('click', () => this.toggleHandsVisible());
    dom.handLocoBtnEl.addEventListener('click', () => this.toggleHandLocomotion());
    dom.recenterBtnEl.addEventListener('click', () => this.recenterView(this.lastInput));
    dom.calibrateBtnEl.addEventListener('click', () => this.recalibrateInGame());
    dom.enterVrBtnEl.addEventListener('click', () => void this.enterWebXr());
    dom.readyEnterBtnEl.addEventListener('click', () => {
      if (this.activeXrSession) this.confirmVrReady('enter_vr');
      else void this.enterWebXr();
    });
    dom.readyScreenBtnEl.addEventListener('click', () => this.startOnScreen());
    dom.retryBtnEl.addEventListener('click', () => this.connectWithCode());
    dom.nextRoundBtnEl?.addEventListener('click', () => this.aiHost?.nextRound());

    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.addEventListener('blur', this.onWindowBlurBound);
    window.addEventListener('focus', this.onWindowFocusBound);
    window.addEventListener('pagehide', this.onPageHideBound);

    this.dom.setControlScheme(this.input.scheme, CONTROLS_HINTS[this.input.scheme]);
    void this.detectWebXrSupport();

    this.updateHud();
    this.lastFrameMs = performance.now();
    this.sceneView.renderer.setAnimationLoop((nowMs, xrFrame) => this.frame(nowMs, xrFrame));

    if (solo) {
      this.connectToAi(solo);
    } else if (normalizeRoomCode(prefilledCode).length === 4) {
      this.connectWithCode();
    }
  }

  destroy(): void {
    this.stopBackgroundKeepalive();
    this.detachXrSessionListeners();
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    window.removeEventListener('focus', this.onWindowFocusBound);
    window.removeEventListener('pagehide', this.onPageHideBound);
    this.session?.leave();
    this.input.dispose();
    this.audio.dispose();
    this.voicePanel.destroy();
    this.voice.dispose();
    this.sceneView.dispose();
  }

  /* ---------------------------------------------------------------- Session WebXR */

  private async detectWebXrSupport(): Promise<void> {
    try {
      this.xrSupported = (await navigator.xr?.isSessionSupported('immersive-vr')) ?? false;
      if (this.xrSupported) {
        this.dom.enterVrBtnEl.classList.remove('hidden');
        this.updateHud();
      }
    } catch {
      this.xrSupported = false;
    }
  }

  private async enterWebXr(): Promise<void> {
    if (!this.xrSupported || !navigator.xr) return;
    this.audio.unlock();
    try {
      const xrSession = await navigator.xr.requestSession('immersive-vr', {
        // Indispensable : sans elle, la hauteur du casque (accroupissement) est inconnue.
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['bounded-floor', 'hand-tracking'],
      });
      await this.sceneView.renderer.xr.setSession(xrSession);
      this.detachXrSessionListeners();
      this.activeXrSession = xrSession;
      this.activityGuard.onXrSessionStart(xrSession.visibilityState);
      this.stopBackgroundKeepalive();
      this.dom.shellEl.classList.add('xr-active');
      this.sceneView.setXrHudVisible(true);
      xrSession.addEventListener('visibilitychange', this.onXrVisibilityChangeBound);
      xrSession.addEventListener('end', this.onXrSessionEndBound);
      this.dom.enterVrBtnEl.classList.add('hidden');
      this.activeReferenceSpace = this.sceneView.renderer.xr.getReferenceSpace();
      this.activeReferenceSpace?.addEventListener('reset', this.onXrReferenceSpaceResetBound);
      this.resetRoomScale();
      this.calibration = new CalibrationCountdown(this.seatedMode);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.dom.showBanner(`Impossible de démarrer WebXR : ${reason}`, true);
    }
  }

  /** Repart de la pose courante (début de session, recentrage système) sans déplacer le joueur. */
  private resetRoomScale(): void {
    const bounds = (this.activeReferenceSpace as XRBoundedReferenceSpace | null)?.boundsGeometry;
    this.roomScale = {
      ...resetRoomScaleReference(this.roomScale),
      playAreaRadius: computePlayAreaRadius(bounds),
    };
  }

  private detachXrSessionListeners(): void {
    this.activeReferenceSpace?.removeEventListener('reset', this.onXrReferenceSpaceResetBound);
    this.activeReferenceSpace = null;
    if (!this.activeXrSession) return;
    this.activeXrSession.removeEventListener('visibilitychange', this.onXrVisibilityChangeBound);
    this.activeXrSession.removeEventListener('end', this.onXrSessionEndBound);
    this.activeXrSession = null;
  }

  private handleDocumentVisibilityChange(): void {
    if (document.hidden) this.stopTalking();
    const transition = this.activityGuard.onDocumentVisibilityChange(document.hidden);
    if (transition.needsBackgroundKeepalive) {
      this.startBackgroundKeepalive();
    } else {
      this.stopBackgroundKeepalive();
    }
    if (transition.inactiveReason) {
      this.notifyVrInactive(transition.inactiveReason);
    }
  }

  private startBackgroundKeepalive(): void {
    if (this.backgroundKeepaliveId !== null) return;
    this.backgroundKeepaliveId = window.setInterval(() => {
      if (this.isPlaying() && this.activityGuard.canEmitPose()) this.sendPoseNow();
    }, DESKTOP_BG_KEEPALIVE_MS);
  }

  private stopBackgroundKeepalive(): void {
    if (this.backgroundKeepaliveId !== null) {
      window.clearInterval(this.backgroundKeepaliveId);
      this.backgroundKeepaliveId = null;
    }
  }

  /* ---------------------------------------------------------------- Réseau */

  private isPlaying(): boolean {
    return (
      this.player !== null &&
      this.hudState.connected &&
      !this.hostPaused &&
      this.hudState.snapshot?.status === 'playing'
    );
  }

  /** Joue seul : l'IA héberge la partie dans cet onglet, sans réseau. */
  private connectToAi(solo: SoloOptions): void {
    const host = new AiHost(
      { ...solo, tuning: loadTuning() },
      {
        onPeerConnected: () => this.greetHost(),
        onRealtimeMessage: (msg) => {
          if (msg.t === 's') this.handleSnapshot(msg);
        },
        onReliableMessage: (msg) => this.handleReliableMessage(msg),
      },
    );
    this.aiHost = host;
    this.session = host;
    this.networkLabel = `Main IA · ${AI_SKILL_LABELS[solo.skill]}`;
    this.dom.showPartner(this.networkLabel);
    host.connect();
  }

  private greetHost(): void {
    this.hudState = applyPeerConnected(this.hudState);
    this.snapSeqGuard.reset();
    this.lastSnapshotAtMs = performance.now();
    this.dom.hideBanner();
    this.session?.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'hello',
      role: this.activeXrSession ? 'vr' : 'sim',
      code: this.connectedCode,
    });
    this.updateHud();
  }

  private connectWithCode(): void {
    const { dom } = this;
    const code = normalizeRoomCode(dom.codeInputEl.value);
    if (code.length !== 4) {
      dom.setJoinStatus('Veuillez saisir un code valide de 4 caractères.', true);
      return;
    }

    this.session?.leave();
    this.voice.onPartnerDisconnected();
    this.connectedCode = code;
    dom.joinBtnEl.disabled = true;
    dom.setJoinStatus(`Connexion à la salle ${code}…`);

    const session = new PeerSession('client', code, {
      onStatusChange: (diag) => {
        this.networkLabel = dom.updateNetwork(diag);
      },
      onPeerConnected: () => {
        this.greetHost();
        this.voice.onPartnerConnected(session);
      },
      onVoiceStream: (stream) => this.voice.onPartnerStream(stream),
      onPeerDisconnected: () => {
        this.voice.onPartnerDisconnected();
        this.hudState = applyPeerDisconnected(this.hudState);
        dom.showBanner('Connexion perdue avec l’hôte mobile — partie mise en pause.', true);
        this.updateHud();
      },
      onRealtimeMessage: (msg) => {
        if (msg.t !== 's') return;
        this.handleSnapshot(msg);
      },
      onReliableMessage: (msg) => this.handleReliableMessage(msg),
      onError: (message) => {
        dom.joinBtnEl.disabled = false;
        dom.setJoinStatus(message, true);
        dom.showBanner(message, true, true);
      },
    });

    this.session = session;
    session.connect();
  }

  private handleSnapshot(msg: HostSnapshotPacket): void {
    if (!this.maze || this.hudState.roundId === null || msg.roundId !== this.hudState.roundId) {
      return;
    }
    if (!this.snapSeqGuard.accept(msg.seq)) return;
    this.lastSnapshotAtMs = performance.now();
    if (this.hostStale) {
      this.hostStale = false;
      this.dom.hideBanner();
    }

    const previous = this.hudState.snapshot;
    const previousExtras = previous?.extras ?? null;
    const wasUnlocked = this.hudState.snapshot?.exitUnlocked ?? false;
    this.hudState = applySnapshotUpdate(
      this.hudState,
      applyHostSnapshot(msg, this.maze.pelletCells.length),
    );
    const snapshot = this.hudState.snapshot;
    if (!snapshot) return;

    this.finger = { ...snapshot.finger };
    this.hostPaused = snapshot.paused;
    applyGadgetCells(this.maze, snapshot.gadgets);
    this.announceExtras(previousExtras, snapshot.extras);
    this.announceGadgets(previous, snapshot);
    this.announceLesson(previous, snapshot);
    if (snapshot.exitUnlocked && !wasUnlocked) this.audio.play('exit');

    if (this.player) {
      this.player.lives = snapshot.lives;
      if (snapshot.poseEpoch !== this.poseEpoch) {
        this.poseEpoch = snapshot.poseEpoch;
        this.moveToHostPosition(snapshot.player);
      } else if (snapshot.status !== 'playing') {
        this.player.x = snapshot.player.x;
        this.player.z = snapshot.player.z;
        this.player.invincibleRemaining = snapshot.invincibleRemaining;
      }
    }
    this.updateHud();
  }

  /** L'hôte impose une position (resynchronisation, téléporteur) : on s'y place d'un coup. */
  private moveToHostPosition(pos: Vec2): void {
    if (!this.player) return;
    this.player.x = pos.x;
    this.player.z = pos.z;
    this.player.knockbackRemaining = 0;
    this.roomScale = resetRoomScaleReference(this.roomScale);
    this.viewPos = { x: pos.x, z: pos.z };
  }

  private announceExtras(before: SnapshotExtras | null, now: SnapshotExtras): void {
    if (!before) return;
    const latest = now.lights[now.lights.length - 1];
    const previous = before.lights[before.lights.length - 1];
    if (latest && (!previous || latest[2] > previous[2])) {
      this.audio.play(previous ? 'light_step' : 'light');
    }
    if (now.heldItem && now.heldItem !== before.heldItem) {
      this.audio.play('bonus');
      this.showToast(`${BONUS_LABELS[now.heldItem]} : ${ACTION_LABELS[this.input.scheme]}`);
    }
    for (const kind of ['power', 'titan', 'xray'] as const) {
      if (now[kind] > before[kind]) {
        this.audio.play('bonus');
        this.showToast(`${BONUS_LABELS[kind]} !`);
      }
    }
  }

  private handleReliableMessage(msg: ReliableMessage): void {
    switch (msg.t) {
      case 'welcome':
      case 'restart_evt': {
        const paused = msg.t === 'welcome' && msg.paused;
        this.initWorldFromSnapshot(msg, paused);
        this.dom.hideJoinOverlay();
        if (paused) {
          this.dom.showBanner('L’hôte mobile est actuellement en arrière-plan (en pause).', false);
        } else {
          this.dom.hideBanner();
        }
        break;
      }
      case 'pellet_evt':
        this.hudState = applyPelletEvent(this.hudState, msg.pelletIndex, msg.energy);
        this.audio.play('pellet');
        break;
      case 'finger_cue':
        this.audio.playFingerCue(msg.kind, msg.x, msg.z);
        break;
      case 'damage_evt':
        this.damageFlashRemaining = DAMAGE_FLASH_SECONDS;
        this.audio.play('damage');
        this.input.pulse(1, 250);
        this.hudState = applyDamageEvent(this.hudState, msg.lives);
        if (this.player) {
          this.player.lives = msg.lives;
          this.player.invincibleRemaining = msg.invincibleSeconds;
          this.player.knockbackVx = msg.knockbackVx;
          this.player.knockbackVz = msg.knockbackVz;
          this.player.knockbackRemaining = msg.duration;
        }
        break;
      case 'host_status':
        this.hostPaused = msg.paused;
        if (msg.paused) {
          this.dom.showBanner(
            'Hôte mobile en pause (onglet en arrière-plan ou écran verrouillé).',
            false,
          );
        } else {
          this.dom.hideBanner();
        }
        break;
      case 'voice':
        this.voice.onPartnerState(msg);
        break;
      case 'gameover_evt':
        this.hudState = applyGameOverEvent(this.hudState, msg);
        this.audio.play(msg.status);
        this.secondsSinceGameOver = 0;
        // Le bouton de relance doit être cliquable.
        if (this.solo) document.exitPointerLock?.();
        if (this.player && this.hudState.snapshot) {
          this.player.lives = this.hudState.snapshot.lives;
        }
        break;
      default:
        return;
    }
    this.updateHud();
  }

  private initWorldFromSnapshot(
    { seed, custom, roundId, snapshot }: WelcomeMessage | RestartEventMessage,
    paused: boolean,
  ): void {
    // Le même labyrinthe est ré-annoncé à chaque poignée de main : inutile de le reconstruire.
    const key = custom ? getLevelKey(custom) : String(seed >>> 0);
    const sameWorld = this.maze !== null && getMazeKey(this.maze) === key;
    const maze =
      sameWorld && this.maze
        ? this.maze
        : custom ? buildLevelMaze(resolveLevel(custom), key) : generateMaze(seed);
    this.maze = maze;
    this.mapLabel = describeMap(seed, custom);
    const applied = applyHostSnapshot(snapshot, maze.pelletCells.length);
    const standingHeight = this.calibratedHeight ?? applied.player.standingHeight;

    this.player = {
      x: applied.player.x,
      z: applied.player.z,
      y: this.player?.y ?? applied.player.y,
      yaw: this.player?.yaw ?? applied.player.yaw,
      standingHeight,
      crouching: this.player?.crouching ?? applied.player.crouching,
      lives: applied.lives,
      invincibleRemaining: applied.invincibleRemaining,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    };
    this.input.setStandingHeight(standingHeight);
    this.viewPos = { x: this.player.x, z: this.player.z };
    this.poseEpoch = applied.poseEpoch;
    this.corridorYaw = computeInitialCorridorYaw(maze);
    // Une première partie ne doit pas s'ouvrir face à un mur.
    if (applied.tutorial?.step === 0) this.input.setYaw(this.corridorYaw);
    this.roomScale = resetRoomScaleReference(this.roomScale);
    this.finger = { ...applied.finger };
    this.hudState = applyAuthoritativeWelcome(this.hudState, roundId, applied);
    this.hostPaused = paused;
    this.hostStale = false;
    this.syncAccumulator = 0;
    this.snapSeqGuard.reset();
    this.snapSeqGuard.accept(snapshot.seq);
    this.lastSnapshotAtMs = performance.now();
    applyGadgetCells(maze, applied.gadgets);
    if (!sameWorld) this.sceneView.buildMaze(maze, applied.ghosts);
    this.sceneView.applySyncedState(applied, 1, performance.now());
  }

  private confirmVrReady(trigger: VrReadyTrigger): void {
    const roundId = this.hudState.roundId;
    if (!this.session || roundId === null || !this.hudState.connected) return;
    const status = this.hudState.snapshot?.status;
    if (status !== 'waiting' && status !== 'ready') return;
    this.hudState = markLocalVrReadySent(this.hudState);
    this.session.sendReliable({ v: PROTOCOL_VERSION, t: 'vr_ready', roundId, trigger });
    this.updateHud();
  }

  private notifyVrInactive(reason: VrInactiveReason): void {
    const roundId = this.hudState.roundId;
    if (!this.session || roundId === null || !this.hudState.connected) return;
    const status = this.hudState.snapshot?.status;
    if (status !== 'playing' && status !== 'ready') return;
    this.hudState = markLocalVrInactive(this.hudState);
    this.session.sendReliable({ v: PROTOCOL_VERSION, t: 'vr_inactive', roundId, reason });
    this.updateHud();
  }

  private sendPoseNow(): void {
    if (!this.player || !this.session) return;
    this.poseSeq += 1;
    const round = (value: number): number => Math.round(value * 1000) / 1000;
    this.session.sendRealtime({
      v: PROTOCOL_VERSION,
      t: 'p',
      seq: this.poseSeq,
      x: round(this.player.x),
      z: round(this.player.z),
      y: round(this.player.y),
      yaw: round(this.player.yaw),
      standingHeight: round(this.player.standingHeight),
      crouching: this.player.crouching,
      epoch: this.poseEpoch,
    });
  }

  /* ---------------------------------------------------------------- Actions du joueur */

  /** Joue à l'écran, au clavier ou au toucher, même si un casque est disponible. */
  private startOnScreen(): void {
    this.audio.unlock();
    this.input.capturePointer();
    this.confirmVrReady('manual');
  }

  /** Suit l'appareil que le joueur utilise vraiment, plutôt que de le deviner. */
  private updateControlScheme(e: PointerEvent): void {
    if (this.activeXrSession) return;
    const touching = e.pointerType === 'touch' || e.pointerType === 'pen';
    if (!this.input.useScreenScheme(touching ? 'touch' : 'keyboard')) return;
    this.dom.setControlScheme(this.input.scheme, CONTROLS_HINTS[this.input.scheme]);
  }

  private setStandingHeight(height: number): void {
    this.calibratedHeight = height;
    if (this.player) this.player.standingHeight = height;
    this.input.setStandingHeight(height);
  }

  private recalibrateInGame(): void {
    if (!this.player) return;
    const status = this.hudState.snapshot?.status;
    if (status === 'waiting' || status === 'ready') {
      this.confirmStart();
      return;
    }
    const frame = this.lastInput;
    if (frame?.xrActive) {
      const reference = this.seatedMode ? this.seatedHeight : this.player.standingHeight;
      if (!canRecalibrateInGame(frame.headHeight, reference)) {
        this.showToast('Redressez-vous pour calibrer');
        return;
      }
      if (!this.applyMeasuredHeight(frame)) return;
    }
    this.showToast(
      this.seatedMode
        ? `Hauteur assise : ${this.seatedHeight.toFixed(2)} m`
        : `Taille debout : ${this.player.standingHeight.toFixed(2)} m`,
    );
  }

  /** Enregistre la hauteur du casque comme référence, si elle est plausible. */
  private applyMeasuredHeight(frame: PlayerInputFrame): boolean {
    if (!frame.hasValidXrPose) {
      this.showToast('Casque non suivi');
      return false;
    }
    const result = validateCalibrationHeight(frame.headHeight, { seated: this.seatedMode });
    if (!result.accepted) {
      this.showToast(
        result.reason === 'headset_resting'
          ? 'Casque posé : calibrage refusé'
          : `Hauteur hors plage : ${frame.headHeight.toFixed(2)} m`,
      );
      return false;
    }
    this.storeHeight(frame.headHeight);
    return true;
  }

  private storeHeight(height: number): void {
    if (this.seatedMode) this.seatedHeight = height;
    else this.setStandingHeight(height);
  }

  private recenterView(input: PlayerInputFrame | null): void {
    if (!this.player || !input) return;
    if (input.xrActive) {
      this.roomScale = recenterRoomScale(this.roomScale, input.headLocalYaw, this.corridorYaw);
    } else {
      this.input.setYaw(this.corridorYaw);
    }
  }

  private toggleSeatedMode(): void {
    this.seatedMode = !this.seatedMode;
    saveSeatedMode(this.seatedMode, safeGetLocalStorage());
    this.dom.seatedBtnEl.textContent = formatSeatedLabel(this.seatedMode);
    this.updateHud();
  }

  private toggleHandsVisible(): void {
    this.handsVisible = !this.handsVisible;
    saveHandsVisible(this.handsVisible, safeGetLocalStorage());
    this.sceneView.setHandsVisible?.(this.handsVisible);
    this.dom.handsBtnEl.textContent = formatHandsLabel(this.handsVisible);
  }

  private toggleHandLocomotion(): void {
    this.handLocomotionEnabled = !this.handLocomotionEnabled;
    saveHandLocomotionEnabled(this.handLocomotionEnabled, safeGetLocalStorage());
    this.input.setHandLocomotionEnabled(this.handLocomotionEnabled);
    this.dom.handLocoBtnEl.textContent = formatHandLocoLabel(this.handLocomotionEnabled);
  }

  /** Démarre ou reprend la partie si elle attend le joueur VR. */
  private confirmStart(): void {
    const status = this.hudState.snapshot?.status;
    if (status === 'victory' || status === 'defeat') {
      if (this.secondsSinceGameOver >= SOLO_REPLAY_DELAY_SECONDS) this.aiHost?.nextRound();
      return;
    }
    if (status !== 'waiting' && status !== 'ready') return;
    const frame = this.lastInput;
    // La consigne affichée demande de se tenir droit : on en profite pour mesurer.
    const reference = this.seatedMode ? this.seatedHeight : this.player?.standingHeight;
    if (
      frame?.xrActive &&
      reference !== undefined &&
      canRecalibrateInGame(frame.headHeight, reference)
    ) {
      this.applyMeasuredHeight(frame);
    }
    this.confirmVrReady('calibrate');
  }

  private useHeldItem(): void {
    if (!this.isPlaying() || !this.player || !this.session || this.hudState.roundId === null) return;
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'use_item',
      roundId: this.hudState.roundId,
      yaw: this.player.yaw,
    });
  }

  private interactionWorld(): InteractionWorld {
    return {
      maze: this.maze,
      player: this.player,
      snapshot: this.hudState.snapshot,
      playing: this.isPlaying(),
      rig: { ...this.rigPos, yaw: this.roomScale.rigYawOffset },
      pickSkyDigit: this.solo ? (ray) => this.sceneView.pickSkyDigit?.(ray) ?? null : null,
    };
  }

  /** Transmet à l'hôte les gestes décidés par `PlayerInteractions` et guide le joueur. */
  private applyAction(action: ActionResult): void {
    const { session } = this;
    const { roundId } = this.hudState;
    this.crankHandAngle = action.crankHandAngle;
    this.aimedDigit = action.aimedDigit;
    // Dans le casque, le message s'affiche au milieu de la vue : il cacherait les chiffres.
    if (action.aimedDigit !== null) this.toast = null;
    this.actionTarget = action.target;
    if (session && roundId !== null) {
      for (const { device, value } of action.gestures) {
        session.sendReliable({ v: PROTOCOL_VERSION, t: 'interact', roundId, device, value });
        if (device === 'keypad') this.audio.play('key');
        if (value > 0 || device === 'keypad') this.input.pulse(0.4, 40);
      }
    }
    if (action.useItem) this.useHeldItem();
    if (action.focus !== this.gadgetFocus && this.isPlaying()) {
      this.gadgetFocus = action.focus;
      if (action.focus) {
        const soloKeypad = this.solo !== null && action.focus === 'keypad';
        this.showToast(
          soloKeypad
            ? `${SOLO_KEYPAD_HINT} : ${dictationHint(this.input.scheme)}`
            : gadgetHint(action.focus, this.input.scheme),
        );
      }
    }
  }

  private announceGadgets(before: ClientSyncedState | null, now: ClientSyncedState): void {
    if (!before || before.roundId !== now.roundId) return;
    const was = before.gadgets;
    const is = now.gadgets;
    if (is.incident && is.incident !== was.incident) {
      this.audio.play('power_down');
      const hint =
        this.solo && is.incident === 'lock'
          ? `${SOLO_LOCK_HINT}, ${dictationHint(this.input.scheme)}`
          : INCIDENT_HINTS[is.incident];
      this.showToast(hint, INCIDENT_TOAST_SECONDS);
    } else if (was.incident && !is.incident) {
      this.audio.play('power_up');
      this.showToast(INCIDENT_END_TEXTS[was.incident]);
    }
    if (this.solo && isCodeRefused(was, is)) this.audio.play('laser_empty');
    if ((is.vaultOpen && !was.vaultOpen) || (is.gateOpen && !was.gateOpen)) {
      this.audio.play('unlock');
      this.showToast('Porte ouverte : un bonus vous attend');
    }
    if (now.movedPellets.some(([i, x, z]) => {
      const old = before.movedPellets.find(([j]) => j === i);
      return !old || old[1] !== x || old[2] !== z;
    })) {
      this.audio.play('throw');
    }
    for (const ghost of now.ghosts) {
      const old = before.ghosts.find((g) => g.id === ghost.id);
      if (ghost.mood === 'gone' && old && old.mood !== 'gone') this.audio.play('pop');
    }
  }

  private announceLesson(before: ClientSyncedState | null, now: ClientSyncedState): void {
    const was = before?.tutorial;
    const is = now.tutorial;
    if (!is) return;
    if (is.step !== was?.step) this.lessonAge = 0;
    if (is.done && !was?.done) this.audio.play('bonus');
  }

  /** Commande du coureur utile à l'étape, sur l'appareil qu'il utilise. */
  private getLessonControl(): string {
    const lesson = getLesson(this.hudState.snapshot ?? {});
    if (this.solo && (lesson?.id === 'vault' || lesson?.id === 'lock')) {
      return dictationHint(this.input.scheme);
    }
    const control = lesson?.control;
    return control ? LESSON_CONTROLS[this.input.scheme][control] : '';
  }

  /** Vise en continu (mire) et tire : l'effet est immédiat ici, l'hôte arbitre le résultat. */
  private updateLaser(input: PlayerInputFrame, fire: boolean, dt: number): void {
    const { session } = this;
    const { roundId } = this.hudState;
    const { ray, impact, onGhost, ammo, outcome } = this.interactions.resolveShot(
      input,
      this.interactionWorld(),
      fire,
    );
    this.sceneView.updateLaser({ aim: input.aim, target: impact, onGhost, ammo }, dt);
    this.dom.updateCrosshair(onGhost, ammo <= 0);

    if (outcome === 'none' || !ray || !impact || !session || roundId === null) return;
    if (outcome === 'empty') {
      this.audio.play('laser_empty');
      this.showToast('Plus de munitions : ramassez des pastilles');
      return;
    }
    session.sendReliable({ v: PROTOCOL_VERSION, t: 'fire', roundId, ...ray });
    this.hudState = applyLaserFired(this.hudState);
    this.sceneView.showLightning(impact, impact.ghostId);
    this.audio.play(onGhost ? 'laser_hit' : 'laser');
    this.input.pulse(0.7, 60);
  }

  private cycleComfortLevel(): void {
    this.comfortLevel = nextComfortLevel(this.comfortLevel);
    saveComfortLevel(this.comfortLevel, safeGetLocalStorage());
    this.dom.comfortBtnEl.textContent = formatComfortLabel(this.comfortLevel);
  }

  private toggleAudio(): void {
    const enabled = !this.audio.isEnabled();
    this.audio.unlock();
    this.audio.setEnabled(enabled);
    saveAudioEnabled(enabled, safeGetLocalStorage());
    this.dom.audioBtnEl.textContent = formatAudioLabel(enabled);
  }

  /* ---------------------------------------------------------------- Voix */

  private renderVoice(view: VoiceView): void {
    this.dom.updateVoice(view);
    this.voicePanel.update(view);
    this.sceneView.setGiantTalking?.(view.partnerTalking);
    // Le casque ne montre pas les messages du panneau HTML.
    const failed = view.micStatus === 'denied' || view.micStatus === 'unavailable';
    if (failed && this.activeXrSession) {
      this.showToast(`${describeMic(view)} : réglez-le hors de la VR`);
    }
  }

  /** Remonter le volume rétablit aussi un son coupé. */
  private setGameVolume(volume: number): void {
    this.audio.setVolume(volume);
    if (volume > 0 && !this.audio.isEnabled()) this.toggleAudio();
  }

  private stopTalking(): void {
    this.wasTalkHeld = false;
    this.voice.releaseAll();
  }

  /** Applique les commandes de voix ; le menu du casque emprunte le stick de déplacement. */
  private handleVoiceInput(input: PlayerInputFrame): PlayerInputFrame {
    const { xrVoiceMenu } = this;
    if (!this.solo) {
      const held = input.talkHeld ?? false;
      if (held && !this.wasTalkHeld) this.voice.press();
      else if (!held && this.wasTalkHeld) this.voice.release();
      this.wasTalkHeld = held;
      this.voice.setNearMouth(input.handNearMouth ?? false);
    }
    if (input.voiceMenuPressed) {
      if (input.xrActive) {
        xrVoiceMenu.toggle();
      } else {
        document.exitPointerLock?.();
        this.voicePanel.toggle();
      }
    }
    if (!input.xrActive || !xrVoiceMenu.isOpen()) return input;
    xrVoiceMenu.steer(input.moveRight, input.moveForward);
    return { ...input, moveForward: 0, moveRight: 0 };
  }

  /** Dans le HUD du casque, l'état de la voix remplace le ping dès que le micro sert. */
  private getHudVoiceLabel(): string | null {
    const view = this.voice.getView();
    if (!view.partnerConnected) return null;
    if (view.partnerTalking) return 'Mobile parle';
    if (view.talking) return 'Vous parlez';
    if (view.micStatus !== 'open') return null;
    if (!view.settings.micOn) return 'Micro coupé';
    return view.settings.pushToTalk ? 'X : parler' : 'Micro ouvert';
  }

  private showToast(text: string, seconds = TOAST_SECONDS): void {
    this.toast = { text, remaining: seconds };
  }

  /* ---------------------------------------------------------------- Boucle de rendu */

  private frame(nowMs: number, xrFrame?: XRFrame): void {
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : performance.now();
    const dt = Math.max(0.001, Math.min(0.08, (safeNowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = safeNowMs;

    this.damageFlashRemaining = Math.max(0, this.damageFlashRemaining - dt);
    this.secondsSinceGameOver += dt;
    if (this.toast) {
      this.toast.remaining -= dt;
      if (this.toast.remaining <= 0) this.toast = null;
    }

    this.sceneView.refreshXrCamera();
    const sampled = this.input.sample(
      dt,
      this.player?.standingHeight ?? this.calibratedHeight ?? DEFAULT_STANDING_HEIGHT,
      xrFrame,
      this.roomScale.rigYawOffset,
    );
    const input = this.handleVoiceInput(sampled);
    this.lastInput = input;
    // La gâchette qui valide le calibrage ne doit ni tirer ni utiliser l'objet tenu.
    const calibrating = this.calibration !== null && input.xrActive;
    const action = this.interactions.resolveAction(input, this.interactionWorld(), dt, calibrating);
    this.applyAction(action);
    this.handleInputActions(input, dt);

    if (this.maze && this.player) {
      this.stepLocalPlayer(input, this.player, this.maze, dt, safeNowMs);
    }
    this.sceneView.updateHands?.(input.hands ?? EMPTY_HANDS, dt);
    this.updateLaser(input, action.fire, dt);
    this.updateOverlays(input, dt, safeNowMs);
    this.sceneView.render();
  }

  private handleInputActions(input: PlayerInputFrame, dt: number): void {
    if (this.calibration && input.xrActive) {
      const height = this.calibration.update(
        dt,
        input.hasValidXrPose ? input.headHeight : null,
        input.confirmPressed,
      );
      if (height !== null) {
        this.calibration = null;
        this.storeHeight(height);
        this.confirmVrReady('enter_vr');
      }
    } else {
      if (input.confirmPressed) this.confirmStart();
      if (input.calibratePressed) this.recalibrateInGame();
    }
    if (input.toggleSeatedPressed) this.toggleSeatedMode();
    if (input.comfortCyclePressed) this.cycleComfortLevel();
    if (input.toggleAudioPressed) this.toggleAudio();
    if (input.toggleHud3dPressed && !input.xrActive) {
      this.hud3dPreview = !this.hud3dPreview;
      this.sceneView.setXrHudVisible(this.hud3dPreview);
    }
    if (input.snapTurnDelta !== 0) {
      this.roomScale = applySnapTurn(this.roomScale, input.snapTurnDelta);
    }
    if (input.recenterPressed) this.recenterView(input);
  }

  private stepLocalPlayer(
    input: PlayerInputFrame,
    player: PlayerState,
    maze: MazeData,
    dt: number,
    nowMs: number,
  ): void {
    const isPlaying = this.isPlaying();
    // Le yaw du casque est physique ; la rotation par paliers du rig s'y ajoute.
    const { rigYawOffset } = this.roomScale;
    let yaw = input.yaw;
    if (input.xrActive) yaw = normalizeAngle(input.headLocalYaw + rigYawOffset);
    else if (input.recenterPressed) yaw = this.corridorYaw;

    const physical: Vec2 = { x: 0, z: 0 };
    let physicalClamped = false;
    if (input.hasValidXrPose) {
      const delta = computeRoomScaleDelta(this.roomScale, input.camLocalX, input.camLocalZ);
      this.roomScale = delta.state;
      physical.x = delta.worldDx;
      physical.z = delta.worldDz;
      physicalClamped = delta.clamped;
    }
    let rig: { rigX: number; rigZ: number; state: RoomScaleState } | null = null;
    let artificialSpeed = 0;

    if (isPlaying) {
      const walkSpeed =
        this.hudState.snapshot?.tuning.playerWalkSpeed ?? DEFAULT_TUNING.playerWalkSpeed;
      // Déplacement local zéro latence.
      const next = stepPlayerMovement(
        player,
        {
          moveForward: input.moveForward,
          moveRight: input.moveRight,
          yaw,
          headHeight: input.headHeight,
          physicalDeltaX: physical.x,
          physicalDeltaZ: physical.z,
          seated: this.seatedMode,
          seatedHeight: this.seatedMode ? this.seatedHeight : undefined,
        },
        maze,
        this.finger,
        dt,
        walkSpeed,
      );
      if (this.wasPlaying) {
        // Seul le mouvement non ressenti par le corps doit déclencher le vignettage.
        artificialSpeed =
          Math.hypot(next.x - player.x - physical.x, next.z - player.z - physical.z) / dt;
      }
      if (input.hasValidXrPose) {
        // Pendant un recul, l'écart vient de l'impact et non d'un mur : aucun résiduel.
        const knockedBack = player.knockbackRemaining > 0;
        const slowed = next.crouching || isPlayerUnderFinger(player, this.finger);
        const joystick = computeJoystickStep({ ...input, yaw }, slowed, dt, walkSpeed);
        rig = updateRoomScaleRig(this.roomScale, {
          playerBeforeX: player.x,
          playerBeforeZ: player.z,
          playerAfterX: next.x,
          playerAfterZ: next.z,
          joystickDx: joystick.x,
          joystickDz: joystick.z,
          appliedPhysDx: knockedBack ? 0 : physical.x,
          appliedPhysDz: knockedBack ? 0 : physical.z,
          wasClamped: physicalClamped,
          camLocalX: input.camLocalX,
          camLocalZ: input.camLocalZ,
          dt,
        });
      }
      this.player = next;
      this.viewPos = { x: next.x, z: next.z };
    } else {
      // Hors partie, le joueur ne bouge pas dans le jeu mais la vue suit toujours la tête.
      player.y = input.headHeight;
      player.yaw = yaw;
      this.viewPos = { x: this.viewPos.x + physical.x, z: this.viewPos.z + physical.z };
      if (input.hasValidXrPose) {
        rig = syncRoomScaleIdle(
          this.roomScale,
          input.camLocalX,
          input.camLocalZ,
          this.viewPos.x,
          this.viewPos.z,
        );
      }
    }
    if (rig) {
      this.roomScale = rig.state;
      this.rigPos = { x: rig.rigX, z: rig.rigZ };
    }
    this.wasPlaying = isPlaying;

    const angularSpeed = input.xrActive
      ? Math.abs(input.snapTurnDelta) / dt
      : Math.abs(normalizeAngle(yaw - (this.prevYaw ?? yaw))) / dt;
    this.prevYaw = yaw;

    const view = input.xrActive ? this.viewPos : (this.player ?? player);
    this.sceneView.updateCameraPose(
      view.x,
      view.z,
      input.headHeight,
      yaw,
      input.pitch,
      input.xrActive,
      rigYawOffset,
      rig?.rigX,
      rig?.rigZ,
    );
    this.sceneView.updateComfortVignette(artificialSpeed, angularSpeed, this.comfortLevel, dt);

    const synced = this.hudState.snapshot;
    const head = { x: view.x, z: view.z, y: input.headHeight, yaw };
    if (synced) {
      const dictation = this.solo ? { aimed: this.aimedDigit } : null;
      this.sceneView.applySyncedState(synced, dt, nowMs, head, this.crankHandAngle, dictation);
    }
    const breaker =
      synced?.gadgets.incident === 'blackout'
        ? (maze.gadgets?.breakers[synced.gadgets.breaker] ?? null)
        : null;
    this.audio.update(synced, head, isPlaying, breaker);
    if (isPlaying) this.pulseNearGhosts(dt);

    // Envoi de la pose à 30 Hz uniquement pendant la partie active
    // (flux continu même immobile ; interrompu sur xr_hidden).
    if (isPlaying && this.activityGuard.canEmitPose()) {
      this.syncAccumulator += dt;
      if (this.syncAccumulator >= NETWORK_SYNC_INTERVAL) {
        this.syncAccumulator %= NETWORK_SYNC_INTERVAL;
        this.sendPoseNow();
      }
    } else {
      this.syncAccumulator = 0;
    }

    this.watchHost(nowMs);
  }

  /** Battement dans les manettes, plus fort et plus rapide quand un fantôme approche. */
  private pulseNearGhosts(dt: number): void {
    this.hapticCooldown -= dt;
    const { player } = this;
    const snapshot = this.hudState.snapshot;
    if (this.hapticCooldown > 0 || !player || !snapshot || snapshot.extras.power > 0) return;
    let nearest = Number.POSITIVE_INFINITY;
    for (const ghost of snapshot.ghosts) {
      if (ghost.stunned || ghost.kind === 'thief') continue;
      nearest = Math.min(nearest, Math.hypot(ghost.x - player.x, ghost.z - player.z));
    }
    if (nearest > HAPTIC_GHOST_RANGE) return;
    const closeness = 1 - nearest / HAPTIC_GHOST_RANGE;
    this.input.pulse(0.15 + closeness * 0.45, 40);
    this.hapticCooldown = 0.7 - closeness * 0.45;
  }

  /** Alerte si l'hôte mobile ne répond plus (ex. onglet gelé). */
  private watchHost(nowMs: number): void {
    const timeout = this.desktopSession ? HOST_STALE_TIMEOUT_DESKTOP_MS : HOST_STALE_TIMEOUT_MS;
    if (
      this.hostStale ||
      !this.hudState.connected ||
      this.hudState.snapshot === null ||
      this.hostPaused ||
      nowMs - this.lastSnapshotAtMs <= timeout
    ) {
      return;
    }
    this.hostStale = true;
    this.dom.showBanner(
      'Signal de l’hôte mobile interrompu (onglet en veille ou réseau instable ?).',
      true,
    );
  }

  private updateOverlays(input: PlayerInputFrame, dt: number, nowMs: number): void {
    const crouching = this.player?.crouching ?? false;
    this.sceneView.updateStatusTint(crouching, this.damageFlashRemaining, input.xrActive, nowMs);

    const tutorial = this.hudState.snapshot?.tutorial;
    if (this.isPlaying()) this.lessonAge += dt;
    this.tutorialCard.update((this.isPlaying() && tutorial) || null, this.getLessonControl());

    if (input.xrActive || this.hud3dPreview) {
      const view = deriveVrHudView(this.hudState);
      this.sceneView.updateXrHud(
        deriveXrHudRenderData(view, {
          hostPaused: this.hostPaused,
          crouching,
          networkLabel: this.getHudVoiceLabel() ?? this.networkLabel,
          comfortLevelLabel: formatComfortLabel(this.comfortLevel),
          fingerAlert: this.player
            ? computeFingerAlert(
                this.player,
                this.player.yaw,
                this.finger,
                this.hudState.snapshot?.tuning.fingerTelegraphSeconds ??
                  DEFAULT_TUNING.fingerTelegraphSeconds,
              )
            : null,
        }),
      );
      this.sceneView.updateXrHudPose(dt);
      this.sceneView.updateXrPrompt(
        this.xrVoiceMenu.getPrompt() ?? deriveXrPrompt({
          view,
          mapLabel: this.getMapLabel(),
          connected: this.hudState.connected,
          hostPaused: this.hostPaused,
          hostStale: this.hostStale,
          calibrationRemaining: this.calibration?.remaining ?? null,
          seated: this.seatedMode,
          solo: this.solo !== null,
          lesson:
            tutorial && this.isPlaying() && this.aimedDigit === null
              ? deriveLessonPrompt(tutorial.step, tutorial.done, this.lessonAge, this.getLessonControl())
              : null,
          tutorial: !!tutorial,
          toast: this.toast?.text ?? null,
        }),
        dt,
      );
    } else {
      this.sceneView.updateXrPrompt(null, dt);
    }
    this.updateHud();
  }

  private getMapLabel(): string | null {
    if (this.hudState.snapshot?.tutorial) return null;
    return this.mapLabel;
  }

  private updateHud(): void {
    const extras = this.hudState.snapshot?.extras;
    const incident = this.hudState.snapshot?.gadgets.incident;
    const effects = [incident ? `⚠ ${INCIDENT_LABELS[incident]}` : '', extras ? describeExtras(extras, this.input.scheme) : '']
      .filter((text) => text !== '')
      .join(' · ');
    this.dom.updateHud({
      view: deriveVrHudView(this.hudState),
      mapLabel: this.getMapLabel(),
      tutorial: !!this.hudState.snapshot?.tutorial,
      hostPaused: this.hostPaused,
      xrSupported: this.xrSupported,
      crouching: this.player ? this.player.crouching : null,
      seated: this.seatedMode,
      headsetResting: this.lastInput?.headsetResting ?? false,
      damaged: this.damageFlashRemaining > 0,
      ammo: extras?.ammo ?? null,
      effectsText: this.toast?.text ?? effects,
      actionLabel: actionButtonLabel(this.actionTarget),
      actionReady: this.actionTarget !== null,
    });
  }
}
