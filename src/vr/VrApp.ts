import { PeerSession, type PeerDiagnostics } from '../net/peerSession.ts';
import {
  PROTOCOL_VERSION,
  SequenceGuard,
  applyHostSnapshot,
  type HostSnapshotPacket,
  type ReliableMessage,
  type VrInactiveReason,
  type VrReadyTrigger,
} from '../net/protocol.ts';
import {
  CROUCH_SPEED_MULTIPLIER,
  DEFAULT_SEATED_HEIGHT_M,
  NETWORK_SYNC_INTERVAL,
  PLAYER_WALK_SPEED,
  generateMaze,
  getForwardVector,
  getRightVector,
  normalizeAngle,
  normalizeRoomCode,
  stepPlayerMovement,
  validateCalibrationHeight,
  type FingerState,
  type MazeData,
  type PlayerState,
} from '../sim/index.ts';
import {
  formatComfortLabel,
  loadComfortLevel,
  nextComfortLevel,
  saveComfortLevel,
  type ComfortLevel,
  type KeyValueStorage,
} from './comfort.ts';

function safeGetLocalStorage(): KeyValueStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
import {
  applyAuthoritativeWelcome,
  applyDamageEvent,
  applyGameOverEvent,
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
import {
  DESKTOP_SESSION_BANNER_TEXT,
  VrActivityGuard,
} from '../sessionPolicy.ts';
import { SimInputAdapter, WebXrInputAdapter, type VrInputFrame, type VrInputSource } from './input.ts';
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
import { VrScene } from './VrScene.ts';
import { computeFingerAlert, deriveXrHudRenderData } from './xrHudModel.ts';

const HOST_STALE_TIMEOUT_MS = 1600;
const HOST_STALE_TIMEOUT_DESKTOP_MS = 4000;
const DESKTOP_BG_KEEPALIVE_MS = 400;

/**
 * Client VR unifié : fonctionne à l'identique en mode WebXR (défaut sur casque)
 * et en mode simulateur bureau (`?mode=sim`). Seul `VrInputSource` change.
 */
export class VrApp {
  private readonly root: HTMLElement;
  private readonly mode: 'vr' | 'sim';
  private readonly desktopSession: boolean;
  private readonly activityGuard: VrActivityGuard;
  private readonly sceneView: VrScene;
  private readonly input: VrInputSource;
  private readonly snapSeqGuard = new SequenceGuard();

  private session: PeerSession | null = null;
  private activeXrSession: XRSession | null = null;
  private activeReferenceSpace: XRReferenceSpace | null = null;
  private backgroundKeepaliveId: number | null = null;
  private hostStaleBannerShown = false;
  private maze: MazeData | null = null;
  private player: PlayerState | null = null;
  private finger: FingerState = {
    phase: 'idle',
    x: 0,
    z: 0,
    telegraphElapsed: 0,
    overheatRemaining: 0,
    energy: 100,
  };
  private hudState: VrHudState = createInitialVrHudState();

  private poseSeq = 0;
  private syncAccumulator = 0;
  private lastFrameMs = 0;
  private lastSnapshotAtMs = 0;
  private damageFlashRemaining = 0;
  private hostPaused = false;
  private xrSupported = false;
  private connectedCode = '';
  private networkLabel = 'Déconnecté';
  private comfortLevel: ComfortLevel;
  private seatedMode: boolean;
  private seatedHeight = DEFAULT_SEATED_HEIGHT_M;
  private pendingAutoCalibrationFrames = 0;
  private lastHeadsetResting = false;
  private simHud3dPreview = false;
  private roomScale: RoomScaleState = createRoomScaleState();
  private initialCorridorYaw = 0;
  private hasPrevPlayerPose = false;
  private prevPlayerX = 0;
  private prevPlayerZ = 0;
  private prevSimYaw = 0;
  private lastDomHudSignature = '';
  private readonly shellEl: HTMLElement;

  private readonly joinOverlayEl: HTMLElement;
  private readonly codeInputEl: HTMLInputElement;
  private readonly joinStatusEl: HTMLElement;
  private readonly joinBtnEl: HTMLButtonElement;
  private readonly enterVrBtnEl: HTMLButtonElement;
  private readonly hudLivesEl: HTMLElement;
  private readonly hudPelletsEl: HTMLElement;
  private readonly hudPostureEl: HTMLElement;
  private readonly hudGameStatusEl: HTMLElement;
  private readonly hudNetEl: HTMLElement;
  private readonly comfortBtnEl: HTMLButtonElement;
  private readonly seatedBtnEl: HTMLButtonElement;
  private readonly vignetteEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerTextEl: HTMLElement;
  private readonly readyOverlayEl: HTMLElement;
  private readonly readyTitleEl: HTMLElement;
  private readonly readyDescEl: HTMLElement;
  private readonly readyEnterBtnEl: HTMLButtonElement;
  private readonly readyCalibrateBtnEl: HTMLButtonElement;
  private readonly gameoverOverlayEl: HTMLElement;
  private readonly gameoverTitleEl: HTMLElement;
  private readonly gameoverDescEl: HTMLElement;

  private readonly onVisibilityChangeBound = () => this.handleDocumentVisibilityChange();
  private readonly onWindowBlurBound = () => {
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
    const reason = this.activityGuard.onXrVisibilityChange(this.activeXrSession.visibilityState);
    if (reason) this.notifyVrInactive(reason);
  };
  private readonly onXrReferenceSpaceResetBound = () => {
    this.roomScale = resetRoomScaleReference(this.roomScale);
    const boundsGeometry = (this.activeReferenceSpace as XRBoundedReferenceSpace | null)
      ?.boundsGeometry;
    this.roomScale.playAreaRadius = computePlayAreaRadius(boundsGeometry);
  };
  private readonly onXrSessionEndBound = () => {
    this.shellEl.classList.remove('xr-active');
    this.sceneView.setXrHudVisible(this.simHud3dPreview);
    this.roomScale = resetRoomScaleReference(this.roomScale);
    this.pendingAutoCalibrationFrames = 0;
    this.lastHeadsetResting = false;
    if (this.xrSupported) this.enterVrBtnEl.classList.remove('hidden');
    this.detachXrSessionListeners();
    const reason = this.activityGuard.onXrSessionEnd();
    if (reason) this.notifyVrInactive(reason);
  };

  constructor(root: HTMLElement, mode: 'vr' | 'sim', prefilledCode = '', desktopSession = false) {
    this.root = root;
    this.mode = mode;
    this.desktopSession = desktopSession;
    this.activityGuard = new VrActivityGuard(desktopSession);
    this.comfortLevel = loadComfortLevel(safeGetLocalStorage());
    this.seatedMode = loadSeatedMode(safeGetLocalStorage());

    const desktopStripHtml = this.desktopSession
      ? `<div class="desktop-session-strip vr-desktop-strip" id="vr-desktop-strip" role="status">${DESKTOP_SESSION_BANNER_TEXT}</div>`
      : '';
    const shellClass = this.desktopSession ? 'vr-shell desktop-session' : 'vr-shell';

    const hintText =
      mode === 'sim'
        ? 'WASD / ZQSD : déplacer · Clic + souris (ou ←/→) : regarder · C : accroupir · K : calibrer · R : recentrer · M : mode assis · V : confort · H : HUD 3D'
        : 'Joystick : déplacer · Stick droit : snap-turn · Clic stick : recentrer · Baissez la tête (≤ 70 %) : accroupir · Gâchette : calibrer · A/B ou Grip : confort';

    this.root.innerHTML = `
      <div class="${shellClass}">
        ${desktopStripHtml}
        <div class="vr-canvas-host" id="vr-canvas-host"></div>
        <div class="vr-vignette" id="vr-vignette"></div>
        <div class="vr-crosshair"></div>

        <div class="vr-hud">
          <div class="vr-hud-box">
            <span class="lives" id="vr-lives">—</span>
            <span id="vr-pellets">Pastilles : —</span>
            <span class="badge" id="vr-posture">Debout</span>
            <span class="badge badge-warn" id="vr-game-status">En attente</span>
          </div>
          <div class="vr-hud-box">
            <span class="badge badge-warn" id="vr-net">Déconnecté</span>
            <button class="btn btn-small btn-success hidden" id="btn-enter-vr" type="button">
              Entrer en VR
            </button>
            <button class="btn btn-small" id="btn-comfort" type="button">${formatComfortLabel(this.comfortLevel)}</button>
            <button class="btn btn-small" id="btn-seated" type="button">${this.seatedMode ? 'Mode : Assis' : 'Mode : Debout'}</button>
            <button class="btn btn-small" id="btn-recenter" type="button">Recentrer</button>
            <button class="btn btn-small" id="btn-calibrate" type="button">Calibrer</button>
            <a class="btn btn-small" href="./">Accueil</a>
          </div>
        </div>

        <div class="banner hidden" id="vr-banner">
          <span id="vr-banner-text"></span>
        </div>

        <div class="vr-controls-hint">${hintText}</div>

        <div class="overlay" id="join-overlay">
          <div class="modal">
            <h2>${mode === 'sim' ? 'Simulateur VR (Bureau)' : 'Client Casque VR (WebXR)'}</h2>
            <p>
              Saisissez le code à 4 caractères affiché sur l’écran mobile hôte pour vous connecter en P2P.
            </p>
            <input
              id="code-input"
              class="code-input"
              type="text"
              maxlength="4"
              autocomplete="off"
              autocapitalize="characters"
              placeholder="F8K2"
              value="${normalizeRoomCode(prefilledCode)}"
            />
            <div class="row">
              <button class="btn btn-primary" id="btn-join" type="button">Rejoindre la partie</button>
              <a class="btn" href="./">Accueil</a>
            </div>
            <p class="status-text" id="join-status">En attente de la saisie du code…</p>
          </div>
        </div>

        <div class="overlay hidden" id="vr-ready-overlay">
          <div class="modal">
            <h2 id="vr-ready-title">Prêt à démarrer</h2>
            <p id="vr-ready-desc">
              La partie est en attente : aucun fantôme ne bouge tant que vous n’avez pas confirmé votre entrée.
            </p>
            <div class="row">
              <button class="btn btn-success" id="btn-ready-enter" type="button">
                Entrer en VR / Démarrer
              </button>
              <button class="btn" id="btn-ready-calibrate" type="button">
                Calibrer et démarrer
              </button>
            </div>
          </div>
        </div>

        <div class="overlay hidden" id="vr-gameover-overlay">
          <div class="modal">
            <h2 id="vr-gameover-title">Partie terminée</h2>
            <p id="vr-gameover-desc"></p>
            <p class="status-text">Le joueur mobile peut lancer une nouvelle partie.</p>
            <a class="btn" href="./">Accueil</a>
          </div>
        </div>
      </div>
    `;

    const canvasHost = this.mustEl('vr-canvas-host');
    this.shellEl = this.mustSelector('.vr-shell');
    this.sceneView = new VrScene(canvasHost);
    this.input =
      mode === 'sim'
        ? new SimInputAdapter(this.sceneView.renderer.domElement)
        : new WebXrInputAdapter(this.sceneView.renderer);

    this.joinOverlayEl = this.mustEl('join-overlay');
    this.codeInputEl = this.mustEl('code-input') as HTMLInputElement;
    this.joinStatusEl = this.mustEl('join-status');
    this.joinBtnEl = this.mustEl('btn-join') as HTMLButtonElement;
    this.enterVrBtnEl = this.mustEl('btn-enter-vr') as HTMLButtonElement;
    this.hudLivesEl = this.mustEl('vr-lives');
    this.hudPelletsEl = this.mustEl('vr-pellets');
    this.hudPostureEl = this.mustEl('vr-posture');
    this.hudGameStatusEl = this.mustEl('vr-game-status');
    this.hudNetEl = this.mustEl('vr-net');
    this.comfortBtnEl = this.mustEl('btn-comfort') as HTMLButtonElement;
    this.seatedBtnEl = this.mustEl('btn-seated') as HTMLButtonElement;
    this.vignetteEl = this.mustEl('vr-vignette');
    this.bannerEl = this.mustEl('vr-banner');
    this.bannerTextEl = this.mustEl('vr-banner-text');
    this.readyOverlayEl = this.mustEl('vr-ready-overlay');
    this.readyTitleEl = this.mustEl('vr-ready-title');
    this.readyDescEl = this.mustEl('vr-ready-desc');
    this.readyEnterBtnEl = this.mustEl('btn-ready-enter') as HTMLButtonElement;
    this.readyCalibrateBtnEl = this.mustEl('btn-ready-calibrate') as HTMLButtonElement;
    this.gameoverOverlayEl = this.mustEl('vr-gameover-overlay');
    this.gameoverTitleEl = this.mustEl('vr-gameover-title');
    this.gameoverDescEl = this.mustEl('vr-gameover-desc');

    this.codeInputEl.addEventListener('input', () => {
      this.codeInputEl.value = normalizeRoomCode(this.codeInputEl.value);
    });
    this.codeInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.connectWithCode();
    });
    this.joinBtnEl.addEventListener('click', () => this.connectWithCode());
    this.comfortBtnEl.addEventListener('click', () => this.cycleComfortLevel());
    this.seatedBtnEl.addEventListener('click', () => this.toggleSeatedMode());
    this.mustEl('btn-recenter').addEventListener('click', () => this.recenterView());
    this.mustEl('btn-calibrate').addEventListener('click', () => this.calibrateStandingHeight());
    this.enterVrBtnEl.addEventListener('click', () => void this.enterWebXr());
    this.readyEnterBtnEl.addEventListener('click', () => {
      if (this.mode === 'vr' && this.xrSupported) {
        void this.enterWebXr();
      } else {
        this.calibrateStandingHeight(false, false);
        this.confirmVrReady('enter_vr');
      }
    });
    this.readyCalibrateBtnEl.addEventListener('click', () => {
      this.calibrateStandingHeight(false, false);
      this.confirmVrReady('calibrate');
    });

    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.addEventListener('blur', this.onWindowBlurBound);
    window.addEventListener('focus', this.onWindowFocusBound);
    window.addEventListener('pagehide', this.onPageHideBound);

    void this.detectWebXrSupport();

    this.updateHud();
    this.lastFrameMs = performance.now();
    this.sceneView.renderer.setAnimationLoop((nowMs, xrFrame) => this.frame(nowMs, xrFrame));

    if (normalizeRoomCode(prefilledCode).length === 4) {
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
    this.sceneView.dispose();
  }

  private mustEl(id: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(`#${id}`);
    if (!el) throw new Error(`Élément DOM introuvable : #${id}`);
    return el;
  }

  private mustSelector(selector: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Élément DOM introuvable : ${selector}`);
    return el;
  }

  private async detectWebXrSupport(): Promise<void> {
    if (this.mode !== 'vr') return;
    try {
      const supported = (await navigator.xr?.isSessionSupported('immersive-vr')) ?? false;
      this.xrSupported = supported;
      if (supported) {
        this.enterVrBtnEl.classList.remove('hidden');
      } else {
        this.joinStatusEl.textContent =
          'WebXR immersif non détecté sur ce navigateur. Vous pouvez tout de même rejoindre ou utiliser ?mode=sim.';
      }
    } catch {
      this.xrSupported = false;
    }
  }

  private async enterWebXr(): Promise<void> {
    if (!this.xrSupported || !navigator.xr) return;
    try {
      const xrSession = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor'],
      });
      await this.sceneView.renderer.xr.setSession(xrSession);
      this.detachXrSessionListeners();
      this.activeXrSession = xrSession;
      const refSpace = this.sceneView.renderer.xr.getReferenceSpace();
      const boundsGeometry = (refSpace as XRBoundedReferenceSpace | null)?.boundsGeometry;
      this.activeReferenceSpace = refSpace;
      this.activeReferenceSpace?.addEventListener('reset', this.onXrReferenceSpaceResetBound);
      this.roomScale = resetRoomScaleReference(this.roomScale);
      this.roomScale.playAreaRadius = computePlayAreaRadius(boundsGeometry);
      this.activityGuard.onXrSessionStart(xrSession.visibilityState);
      this.stopBackgroundKeepalive();
      this.shellEl.classList.add('xr-active');
      this.sceneView.setXrHudVisible(true);
      xrSession.addEventListener('visibilitychange', this.onXrVisibilityChangeBound);
      xrSession.addEventListener('end', this.onXrSessionEndBound);
      this.enterVrBtnEl.classList.add('hidden');
      // Diffère la calibration automatique d'au moins 2 frames XR valides : juste après
      // `setSession`, three n'a pas encore appliqué la pose réelle du casque.
      this.pendingAutoCalibrationFrames = 2;
      this.confirmVrReady('enter_vr');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.showBanner(`Impossible de démarrer WebXR : ${reason}`, true);
    }
  }

  private detachXrSessionListeners(): void {
    if (this.activeReferenceSpace) {
      this.activeReferenceSpace.removeEventListener('reset', this.onXrReferenceSpaceResetBound);
      this.activeReferenceSpace = null;
    }
    if (!this.activeXrSession) return;
    this.activeXrSession.removeEventListener('visibilitychange', this.onXrVisibilityChangeBound);
    this.activeXrSession.removeEventListener('end', this.onXrSessionEndBound);
    this.activeXrSession = null;
  }

  private handleDocumentVisibilityChange(): void {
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
      if (
        !this.hostPaused &&
        this.hudState.snapshot?.status === 'playing' &&
        this.player !== null &&
        this.activityGuard.canEmitPose()
      ) {
        this.sendPoseNow();
      }
    }, DESKTOP_BG_KEEPALIVE_MS);
  }

  private stopBackgroundKeepalive(): void {
    if (this.backgroundKeepaliveId !== null) {
      window.clearInterval(this.backgroundKeepaliveId);
      this.backgroundKeepaliveId = null;
    }
  }

  private connectWithCode(): void {
    const code = normalizeRoomCode(this.codeInputEl.value);
    if (code.length !== 4) {
      this.joinStatusEl.className = 'status-text error';
      this.joinStatusEl.textContent = 'Veuillez saisir un code valide de 4 caractères.';
      return;
    }

    this.session?.leave();
    this.connectedCode = code;
    this.joinBtnEl.disabled = true;
    this.joinStatusEl.className = 'status-text';
    this.joinStatusEl.textContent = `Connexion à la salle ${code}…`;

    const session = new PeerSession('client', code, {
      onStatusChange: (diag) => this.updateDiagnostics(diag),
      onPeerConnected: () => {
        this.hudState = applyPeerConnected(this.hudState);
        this.snapSeqGuard.reset();
        this.lastSnapshotAtMs = performance.now();
        session.sendReliable({
          v: PROTOCOL_VERSION,
          t: 'hello',
          role: this.mode,
          code: this.connectedCode,
        });
        this.updateHud();
      },
      onPeerDisconnected: () => {
        this.hudState = applyPeerDisconnected(this.hudState);
        this.showBanner('Connexion perdue avec l’hôte mobile — partie mise en pause.', true);
        this.updateHud();
      },
      onRealtimeMessage: (msg) => {
        if (msg.t !== 's') return;
        if (!this.maze || this.hudState.roundId === null || msg.roundId !== this.hudState.roundId) {
          return;
        }
        if (!this.snapSeqGuard.accept(msg.seq)) return;
        this.lastSnapshotAtMs = performance.now();
        const applied = applyHostSnapshot(msg, this.maze.pelletCells.length);
        this.hudState = applySnapshotUpdate(this.hudState, applied);
        if (this.hudState.snapshot) {
          this.finger = { ...this.hudState.snapshot.finger };
          this.hostPaused = this.hudState.snapshot.paused;
          if (this.hostStaleBannerShown && !this.hostPaused) {
            this.hostStaleBannerShown = false;
            this.hideBanner();
          }
          if (this.player) {
            this.player.lives = this.hudState.snapshot.lives;
            if (this.hudState.snapshot.status !== 'playing') {
              this.player.x = this.hudState.snapshot.player.x;
              this.player.z = this.hudState.snapshot.player.z;
              this.player.y = this.hudState.snapshot.player.y;
              this.player.yaw = this.hudState.snapshot.player.yaw;
              this.player.standingHeight = this.hudState.snapshot.player.standingHeight;
              this.player.crouching = this.hudState.snapshot.player.crouching;
              this.player.invincibleRemaining = this.hudState.snapshot.invincibleRemaining;
            }
          }
        }
        this.updateHud();
      },
      onReliableMessage: (msg) => this.handleReliableMessage(msg),
      onError: (message) => {
        this.joinBtnEl.disabled = false;
        this.joinStatusEl.className = 'status-text error';
        this.joinStatusEl.textContent = message;
        this.showBanner(message, true);
      },
    });

    this.session = session;
    session.connect();
  }

  private handleReliableMessage(msg: ReliableMessage): void {
    switch (msg.t) {
      case 'welcome':
      case 'restart_evt': {
        this.initWorldFromSnapshot(
          msg.seed,
          msg.roundId,
          msg.t === 'welcome' ? msg.paused : false,
          msg.snapshot,
        );
        this.joinOverlayEl.classList.add('hidden');
        this.joinBtnEl.disabled = false;
        if (msg.t === 'welcome' && msg.paused) {
          this.showBanner('L’hôte mobile est actuellement en arrière-plan (en pause).', false);
        } else {
          this.hideBanner();
        }
        this.updateHud();
        break;
      }
      case 'pellet_evt':
        this.hudState = applyPelletEvent(this.hudState, msg.pelletIndex, msg.energy);
        this.updateHud();
        break;
      case 'damage_evt':
        this.damageFlashRemaining = 0.55;
        this.hudState = applyDamageEvent(this.hudState, msg.lives);
        if (this.player) {
          this.player.lives = msg.lives;
          this.player.invincibleRemaining = msg.invincibleSeconds;
          this.player.knockbackVx = msg.knockbackVx;
          this.player.knockbackVz = msg.knockbackVz;
          this.player.knockbackRemaining = msg.duration;
        }
        this.updateHud();
        break;
      case 'host_status':
        this.hostPaused = msg.paused;
        if (msg.paused) {
          this.showBanner(
            'Hôte mobile en pause (onglet en arrière-plan ou écran verrouillé).',
            false,
          );
        } else {
          this.hideBanner();
        }
        this.updateHud();
        break;
      case 'gameover_evt':
        this.hudState = applyGameOverEvent(this.hudState, msg);
        if (this.player && this.hudState.snapshot) {
          this.player.lives = this.hudState.snapshot.lives;
        }
        this.updateHud();
        break;
      default:
        break;
    }
  }

  private initWorldFromSnapshot(
    seed: number,
    roundId: number,
    paused: boolean,
    snapshot: HostSnapshotPacket,
  ): void {
    const maze = generateMaze(seed);
    this.maze = maze;
    const applied = applyHostSnapshot(snapshot, maze.pelletCells.length);

    this.player = {
      x: applied.player.x,
      z: applied.player.z,
      y: applied.player.y,
      yaw: applied.player.yaw,
      standingHeight: applied.player.standingHeight,
      crouching: applied.player.crouching,
      lives: applied.lives,
      invincibleRemaining: applied.invincibleRemaining,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    };
    this.input.setStandingHeight(this.player.standingHeight);
    this.finger = { ...applied.finger };
    this.hudState = applyAuthoritativeWelcome(this.hudState, roundId, applied);
    this.hostPaused = paused;
    this.syncAccumulator = 0;
    this.initialCorridorYaw = computeInitialCorridorYaw(maze);
    this.roomScale = resetRoomScaleReference(this.roomScale);
    this.snapSeqGuard.reset();
    this.snapSeqGuard.accept(snapshot.seq);
    this.lastSnapshotAtMs = performance.now();
    this.sceneView.buildMaze(maze);
    this.sceneView.applySyncedState(applied, 1, performance.now());
  }

  private confirmVrReady(trigger: VrReadyTrigger): void {
    const roundId = this.hudState.roundId;
    if (!this.session || roundId === null || !this.hudState.connected) return;
    const status = this.hudState.snapshot?.status;
    if (status !== 'waiting' && status !== 'ready') return;
    this.hudState = markLocalVrReadySent(this.hudState);
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'vr_ready',
      roundId,
      trigger,
    });
    this.updateHud();
  }

  private notifyVrInactive(reason: VrInactiveReason): void {
    const roundId = this.hudState.roundId;
    if (!this.session || roundId === null || !this.hudState.connected) return;
    const status = this.hudState.snapshot?.status;
    if (status !== 'playing' && status !== 'ready') return;
    this.hudState = markLocalVrInactive(this.hudState);
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'vr_inactive',
      roundId,
      reason,
    });
    this.updateHud();
  }

  private cycleComfortLevel(): void {
    this.comfortLevel = nextComfortLevel(this.comfortLevel);
    saveComfortLevel(this.comfortLevel, safeGetLocalStorage());
    this.comfortBtnEl.textContent = formatComfortLabel(this.comfortLevel);
    this.lastDomHudSignature = '';
    this.updateHud();
  }

  private recenterView(currentFrame?: VrInputFrame): void {
    if (!this.player) return;
    const sample = currentFrame ?? this.input.sample(0, this.player.standingHeight);
    if (sample.xrActive) {
      this.roomScale = recenterRoomScale(
        this.roomScale,
        sample.headLocalYaw,
        this.initialCorridorYaw,
      );
    } else {
      this.input.setYaw?.(this.initialCorridorYaw);
    }
    this.player.yaw = this.initialCorridorYaw;
  }

  private toggleSeatedMode(): void {
    this.seatedMode = !this.seatedMode;
    saveSeatedMode(this.seatedMode, safeGetLocalStorage());
    this.seatedBtnEl.textContent = this.seatedMode ? 'Mode : Assis' : 'Mode : Debout';
    this.lastDomHudSignature = '';
    this.updateHud();
  }

  private calibrateStandingHeight(
    showToast = true,
    confirmIfWaiting = true,
    currentFrame?: VrInputFrame,
  ): void {
    if (!this.player) return;
    const sample = currentFrame ?? this.input.sample(0, this.player.standingHeight);

    if (sample.xrActive) {
      if (!sample.hasValidXrPose) {
        if (showToast) {
          this.showBanner(
            'Calibration impossible : pose du casque non encore disponible.',
            true,
          );
        }
        return;
      }

      const validation = validateCalibrationHeight(sample.headHeight, {
        seated: this.seatedMode,
      });
      if (!validation.accepted) {
        if (showToast) {
          this.showBanner(validation.message, true);
        }
        return;
      }

      if (this.seatedMode) {
        this.seatedHeight = validation.measuredHeight;
      } else {
        this.player.standingHeight = validation.measuredHeight;
        this.input.setStandingHeight(this.player.standingHeight);
      }

      const status = this.hudState.snapshot?.status;
      if (confirmIfWaiting && (status === 'waiting' || status === 'ready')) {
        this.confirmVrReady('calibrate');
      }

      if (showToast) {
        this.showBanner(validation.message, validation.warning !== null);
        window.setTimeout(() => {
          if (!this.hostPaused) this.hideBanner();
        }, validation.warning !== null ? 3600 : 1800);
      }
      return;
    }

    // Mode simulateur / hors XR : aucune hauteur physique de casque n'est mesurée.
    this.input.setStandingHeight(this.player.standingHeight);
    const status = this.hudState.snapshot?.status;
    if (confirmIfWaiting && (status === 'waiting' || status === 'ready')) {
      this.confirmVrReady('calibrate');
    }

    if (showToast) {
      const refHeight = this.seatedMode ? this.seatedHeight : this.player.standingHeight;
      const modeLabel = this.seatedMode ? 'assise' : 'debout';
      this.showBanner(
        `Hors casque : référence ${modeLabel} conservée (${refHeight.toFixed(2)} m, non mesurée).`,
        false,
      );
      window.setTimeout(() => {
        if (!this.hostPaused) this.hideBanner();
      }, 2200);
    }
  }

  private frame(nowMs: number, xrFrame?: XRFrame): void {
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : performance.now();
    const dt = Math.max(0.001, Math.min(0.08, (safeNowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = safeNowMs;

    if (this.damageFlashRemaining > 0) {
      this.damageFlashRemaining = Math.max(0, this.damageFlashRemaining - dt);
    }

    if (this.maze && this.player) {
      const inputFrame = this.input.sample(
        dt,
        this.player.standingHeight,
        xrFrame,
        this.roomScale.rigYawOffset,
      );
      this.lastHeadsetResting = inputFrame.headsetResting;

      if (this.pendingAutoCalibrationFrames > 0 && inputFrame.xrActive && inputFrame.hasValidXrPose) {
        this.pendingAutoCalibrationFrames -= 1;
        if (this.pendingAutoCalibrationFrames === 0) {
          this.calibrateStandingHeight(true, false, inputFrame);
        }
      }

      if (inputFrame.calibratePressed) {
        this.calibrateStandingHeight(true, true, inputFrame);
      }
      if (inputFrame.comfortCyclePressed) {
        this.cycleComfortLevel();
      }
      if (inputFrame.toggleSeatedPressed) {
        this.toggleSeatedMode();
      }
      if (inputFrame.toggleHud3dPressed && !inputFrame.xrActive) {
        this.simHud3dPreview = !this.simHud3dPreview;
        this.sceneView.setXrHudVisible(this.simHud3dPreview);
      }

      const synced = this.hudState.snapshot;
      const isPlaying = !this.hostPaused && synced?.status === 'playing';

      let effectiveYaw = inputFrame.yaw;
      if (inputFrame.recenterPressed) {
        this.recenterView(inputFrame);
        effectiveYaw = this.initialCorridorYaw;
      }
      if (inputFrame.xrActive && inputFrame.snapTurnDelta !== 0) {
        this.roomScale = applySnapTurn(this.roomScale, inputFrame.snapTurnDelta);
        effectiveYaw = normalizeAngle(inputFrame.headLocalYaw + this.roomScale.rigYawOffset);
      }

      const playerBeforeX = this.player.x;
      const playerBeforeZ = this.player.z;
      let appliedPhysDx = 0;
      let appliedPhysDz = 0;
      let rigPosX: number | undefined;
      let rigPosZ: number | undefined;

      // Déplacement local zéro latence : uniquement quand la partie est en cours.
      if (isPlaying) {
        let deltaClamped = false;
        if (inputFrame.xrActive) {
          const deltaRes = computeRoomScaleDelta(
            this.roomScale,
            inputFrame.camLocalX,
            inputFrame.camLocalZ,
          );
          this.roomScale = deltaRes.state;
          appliedPhysDx = deltaRes.worldDx;
          appliedPhysDz = deltaRes.worldDz;
          deltaClamped = deltaRes.clamped;
        }

        const wasKnockedBack = this.player.knockbackRemaining > 0;
        this.player = stepPlayerMovement(
          this.player,
          {
            moveForward: inputFrame.moveForward,
            moveRight: inputFrame.moveRight,
            yaw: effectiveYaw,
            headHeight: inputFrame.headHeight,
            physicalDeltaX: appliedPhysDx,
            physicalDeltaZ: appliedPhysDz,
            seated: this.seatedMode,
            seatedHeight: this.seatedMode ? this.seatedHeight : undefined,
          },
          this.maze,
          this.finger,
          dt,
        );

        if (inputFrame.xrActive) {
          let joystickDx = 0;
          let joystickDz = 0;
          if (!wasKnockedBack) {
            let fwd = Math.max(-1, Math.min(1, inputFrame.moveForward));
            let rightAmt = Math.max(-1, Math.min(1, inputFrame.moveRight));
            const mag = Math.hypot(fwd, rightAmt);
            if (mag > 1) {
              fwd /= mag;
              rightAmt /= mag;
            }
            const speed =
              PLAYER_WALK_SPEED * (this.player.crouching ? CROUCH_SPEED_MULTIPLIER : 1);
            const forward = getForwardVector(effectiveYaw);
            const right = getRightVector(effectiveYaw);
            joystickDx = (forward.x * fwd + right.x * rightAmt) * speed * dt;
            joystickDz = (forward.z * fwd + right.z * rightAmt) * speed * dt;
          } else {
            appliedPhysDx = 0;
            appliedPhysDz = 0;
          }

          const rigPose = updateRoomScaleRig(this.roomScale, {
            playerBeforeX,
            playerBeforeZ,
            playerAfterX: this.player.x,
            playerAfterZ: this.player.z,
            joystickDx,
            joystickDz,
            appliedPhysDx,
            appliedPhysDz,
            wasClamped: deltaClamped,
            camLocalX: inputFrame.camLocalX,
            camLocalZ: inputFrame.camLocalZ,
            dt,
          });
          this.roomScale = rigPose.state;
          rigPosX = rigPose.rigX;
          rigPosZ = rigPose.rigZ;
        }
      } else if (inputFrame.xrActive) {
        const idlePose = syncRoomScaleIdle(
          this.roomScale,
          inputFrame.camLocalX,
          inputFrame.camLocalZ,
          this.player.x,
          this.player.z,
        );
        this.roomScale = idlePose.state;
        rigPosX = idlePose.rigX;
        rigPosZ = idlePose.rigZ;
      }

      let horizontalSpeed = 0;
      let angularSpeed = 0;
      if (this.hasPrevPlayerPose) {
        const moveDx = this.player.x - this.prevPlayerX - (inputFrame.xrActive ? appliedPhysDx : 0);
        const moveDz = this.player.z - this.prevPlayerZ - (inputFrame.xrActive ? appliedPhysDz : 0);
        horizontalSpeed = Math.hypot(moveDx, moveDz) / dt;
        angularSpeed = inputFrame.xrActive
          ? Math.abs(inputFrame.snapTurnDelta) / dt
          : Math.abs(normalizeAngle(effectiveYaw - this.prevSimYaw)) / dt;
      }
      this.hasPrevPlayerPose = true;
      this.prevPlayerX = this.player.x;
      this.prevPlayerZ = this.player.z;
      this.prevSimYaw = effectiveYaw;

      this.sceneView.updateCameraPose(
        this.player.x,
        this.player.z,
        this.player.y,
        this.player.yaw,
        inputFrame.pitch,
        inputFrame.xrActive,
        this.roomScale.rigYawOffset,
        rigPosX,
        rigPosZ,
      );

      if (synced) {
        this.sceneView.applySyncedState(synced, dt, safeNowMs);
      }

      this.sceneView.updateComfortVignette(
        horizontalSpeed,
        angularSpeed,
        this.comfortLevel,
        dt,
      );

      const xrActive = inputFrame.xrActive;
      this.sceneView.updateStatusTint(
        this.player.crouching,
        this.damageFlashRemaining,
        xrActive,
        safeNowMs,
      );
      if (xrActive || this.simHud3dPreview) {
        const view = deriveVrHudView(this.hudState);
        const fingerAlert = computeFingerAlert(
          { x: this.player.x, z: this.player.z },
          this.player.yaw,
          this.finger,
        );
        this.sceneView.updateXrHud(
          deriveXrHudRenderData(view, {
            hostPaused: this.hostPaused,
            crouching: this.player.crouching,
            networkLabel: this.networkLabel,
            comfortLevelLabel: formatComfortLabel(this.comfortLevel),
            fingerAlert,
          }),
        );
        this.sceneView.updateXrHudPose(dt);
      }

      // Envoi de la pose vers l'hôte mobile à 30 Hz uniquement pendant la partie active
      // (flux continu même immobile en session WebXR active ; interrompu sur xr_hidden).
      if (isPlaying && this.activityGuard.canEmitPose()) {
        this.syncAccumulator += dt;
        if (this.syncAccumulator >= NETWORK_SYNC_INTERVAL) {
          this.syncAccumulator %= NETWORK_SYNC_INTERVAL;
          this.sendPoseNow();
        }
      } else {
        this.syncAccumulator = 0;
      }

      // Watchdog : alerte si l'hôte mobile ne répond plus (ex. onglet gelé).
      const hostStaleTimeoutMs = this.desktopSession
        ? HOST_STALE_TIMEOUT_DESKTOP_MS
        : HOST_STALE_TIMEOUT_MS;
      if (
        this.session &&
        this.hudState.connected &&
        synced !== null &&
        !this.hostPaused &&
        this.lastSnapshotAtMs > 0 &&
        safeNowMs - this.lastSnapshotAtMs > hostStaleTimeoutMs
      ) {
        this.hostStaleBannerShown = true;
        this.showBanner(
          'Signal de l’hôte mobile interrompu (onglet en veille ou réseau instable ?).',
          true,
        );
      }

      this.updateHud();
    }

    this.sceneView.render();
  }

  private sendPoseNow(): void {
    if (!this.player || !this.session) return;
    this.poseSeq += 1;
    this.session.sendRealtime({
      v: PROTOCOL_VERSION,
      t: 'p',
      seq: this.poseSeq,
      x: Math.round(this.player.x * 1000) / 1000,
      z: Math.round(this.player.z * 1000) / 1000,
      y: Math.round(this.player.y * 1000) / 1000,
      yaw: Math.round(this.player.yaw * 1000) / 1000,
      standingHeight: Math.round(this.player.standingHeight * 1000) / 1000,
      crouching: this.player.crouching,
    });
  }

  private updateHud(): void {
    const view = deriveVrHudView(this.hudState);
    const crouching = this.player?.crouching ?? false;
    const damaged = this.damageFlashRemaining > 0;
    const resting = this.lastHeadsetResting;
    const seated = this.seatedMode;
    const domSignature = [
      view.livesText,
      view.pelletsText,
      view.statusLabel,
      view.status ?? 'none',
      view.showReadyOverlay ? '1' : '0',
      view.isResuming ? '1' : '0',
      view.gameOverOverlay ?? 'none',
      view.statusMessage,
      this.hostPaused ? '1' : '0',
      this.xrSupported ? '1' : '0',
      this.player ? '1' : '0',
      crouching ? '1' : '0',
      resting ? '1' : '0',
      seated ? '1' : '0',
      damaged ? '1' : '0',
    ].join('|');

    if (domSignature === this.lastDomHudSignature) {
      return;
    }
    this.lastDomHudSignature = domSignature;

    this.hudLivesEl.textContent = view.livesText;
    this.hudPelletsEl.textContent = view.pelletsText;

    this.hudGameStatusEl.textContent = view.statusLabel;
    this.hudGameStatusEl.className = 'badge';
    if (view.status === 'playing' && !this.hostPaused) {
      this.hudGameStatusEl.classList.add('badge-ok');
    } else if (view.gameOverOverlay === 'defeat') {
      this.hudGameStatusEl.classList.add('badge-err');
    } else if (view.gameOverOverlay === 'victory') {
      this.hudGameStatusEl.classList.add('badge-ok');
    } else {
      this.hudGameStatusEl.classList.add('badge-warn');
    }

    if (view.showReadyOverlay) {
      this.readyOverlayEl.classList.remove('hidden');
      this.readyTitleEl.textContent = view.isResuming
        ? 'Partie en pause'
        : 'En attente de démarrage';
      this.readyDescEl.textContent = view.statusMessage;
      this.readyEnterBtnEl.textContent = view.isResuming
        ? 'Reprendre la partie'
        : this.mode === 'vr' && this.xrSupported
          ? 'Entrer en VR'
          : 'Entrer en VR / Démarrer';
    } else {
      this.readyOverlayEl.classList.add('hidden');
    }

    if (view.gameOverOverlay === 'victory' || view.gameOverOverlay === 'defeat') {
      this.gameoverOverlayEl.classList.remove('hidden');
      this.gameoverTitleEl.textContent =
        view.gameOverOverlay === 'victory' ? 'Victoire !' : 'Défaite';
      this.gameoverDescEl.textContent = view.statusMessage;
    } else {
      this.gameoverOverlayEl.classList.add('hidden');
    }

    if (this.player) {
      if (this.lastHeadsetResting) {
        this.hudPostureEl.textContent = 'Casque posé';
        this.hudPostureEl.className = 'badge badge-warn';
      } else if (this.player.crouching) {
        this.hudPostureEl.textContent = 'Accroupi (-40%)';
        this.hudPostureEl.className = 'badge badge-ok';
      } else if (this.seatedMode) {
        this.hudPostureEl.textContent = 'Assis';
        this.hudPostureEl.className = 'badge';
      } else {
        this.hudPostureEl.textContent = 'Debout';
        this.hudPostureEl.className = 'badge';
      }
      this.vignetteEl.classList.toggle('crouching', this.player.crouching);
    }

    this.vignetteEl.classList.toggle('damaged', this.damageFlashRemaining > 0);
  }

  private updateDiagnostics(diag: PeerDiagnostics): void {
    this.hudNetEl.className = 'badge';
    if (diag.status === 'connected') {
      this.hudNetEl.classList.add('badge-ok');
      const rtt = diag.rttMs !== null ? ` · ${diag.rttMs} ms` : '';
      this.networkLabel = `Connecté${rtt}`;
      this.hudNetEl.textContent = this.networkLabel;
    } else if (diag.status === 'error') {
      this.hudNetEl.classList.add('badge-err');
      this.networkLabel = 'Erreur P2P';
      this.hudNetEl.textContent = this.networkLabel;
      this.joinBtnEl.disabled = false;
      this.joinStatusEl.className = 'status-text error';
      this.joinStatusEl.textContent = diag.detail;
    } else {
      this.hudNetEl.classList.add('badge-warn');
      this.networkLabel =
        diag.status === 'connecting_relay' ? 'Connexion relais…' : 'Recherche salle…';
      this.hudNetEl.textContent = this.networkLabel;
      this.joinStatusEl.className = 'status-text';
      this.joinStatusEl.textContent = diag.detail;
    }
  }

  private showBanner(text: string, isError: boolean): void {
    this.bannerEl.classList.remove('hidden');
    this.bannerEl.classList.toggle('error', isError);
    this.bannerTextEl.textContent = text;
  }

  private hideBanner(): void {
    this.bannerEl.classList.add('hidden');
  }
}
