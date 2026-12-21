import { PeerSession, type PeerDiagnostics } from '../net/peerSession.ts';
import {
  PROTOCOL_VERSION,
  SequenceGuard,
  applyHostSnapshot,
  type ClientSyncedState,
  type ReliableMessage,
} from '../net/protocol.ts';
import {
  DEFAULT_STANDING_HEIGHT,
  MAX_LIVES,
  NETWORK_SYNC_INTERVAL,
  generateMaze,
  gridToWorld,
  normalizeRoomCode,
  stepPlayerMovement,
  type FingerState,
  type MazeData,
  type PlayerState,
} from '../sim/index.ts';
import { SimInputAdapter, WebXrInputAdapter, type VrInputSource } from './input.ts';
import { VrScene } from './VrScene.ts';

const HOST_STALE_TIMEOUT_MS = 1600;

/**
 * Client VR unifié : fonctionne à l'identique en mode WebXR (défaut sur casque)
 * et en mode simulateur bureau (`?mode=sim`). Seul `VrInputSource` change.
 */
export class VrApp {
  private readonly root: HTMLElement;
  private readonly mode: 'vr' | 'sim';
  private readonly sceneView: VrScene;
  private readonly input: VrInputSource;
  private readonly snapSeqGuard = new SequenceGuard();

  private session: PeerSession | null = null;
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
  private synced: ClientSyncedState | null = null;

  private poseSeq = 0;
  private syncAccumulator = 0;
  private lastFrameMs = 0;
  private lastSnapshotAtMs = 0;
  private damageFlashRemaining = 0;
  private hostPaused = false;
  private xrSupported = false;
  private connectedCode = '';

  private readonly joinOverlayEl: HTMLElement;
  private readonly codeInputEl: HTMLInputElement;
  private readonly joinStatusEl: HTMLElement;
  private readonly joinBtnEl: HTMLButtonElement;
  private readonly enterVrBtnEl: HTMLButtonElement;
  private readonly hudLivesEl: HTMLElement;
  private readonly hudPelletsEl: HTMLElement;
  private readonly hudPostureEl: HTMLElement;
  private readonly hudNetEl: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerTextEl: HTMLElement;
  private readonly gameoverOverlayEl: HTMLElement;
  private readonly gameoverTitleEl: HTMLElement;
  private readonly gameoverDescEl: HTMLElement;

  constructor(root: HTMLElement, mode: 'vr' | 'sim', prefilledCode = '') {
    this.root = root;
    this.mode = mode;

    const hintText =
      mode === 'sim'
        ? 'WASD / ZQSD : déplacer · Clic + souris (ou ←/→) : regarder · C : accroupir · K : calibrer'
        : 'Joystick : déplacer · Baissez la tête (≤ 70 %) : passer sous le doigt · Gâchette : calibrer';

    this.root.innerHTML = `
      <div class="vr-shell">
        <div class="vr-canvas-host" id="vr-canvas-host"></div>
        <div class="vr-vignette" id="vr-vignette"></div>
        <div class="vr-crosshair"></div>

        <div class="vr-hud">
          <div class="vr-hud-box">
            <span class="lives" id="vr-lives">❤️❤️❤️</span>
            <span id="vr-pellets">Pastilles : —</span>
            <span class="badge" id="vr-posture">Debout</span>
          </div>
          <div class="vr-hud-box">
            <span class="badge badge-warn" id="vr-net">Déconnecté</span>
            <button class="btn btn-small btn-success hidden" id="btn-enter-vr" type="button">
              Entrer en VR
            </button>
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
    this.hudNetEl = this.mustEl('vr-net');
    this.vignetteEl = this.mustEl('vr-vignette');
    this.bannerEl = this.mustEl('vr-banner');
    this.bannerTextEl = this.mustEl('vr-banner-text');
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
    this.mustEl('btn-calibrate').addEventListener('click', () => this.calibrateStandingHeight());
    this.enterVrBtnEl.addEventListener('click', () => void this.enterWebXr());

    void this.detectWebXrSupport();

    this.lastFrameMs = performance.now();
    this.sceneView.renderer.setAnimationLoop((nowMs) => this.frame(nowMs));

    if (normalizeRoomCode(prefilledCode).length === 4) {
      this.connectWithCode();
    }
  }

  destroy(): void {
    this.session?.leave();
    this.input.dispose();
    this.sceneView.dispose();
  }

  private mustEl(id: string): HTMLElement {
    const el = this.root.querySelector<HTMLElement>(`#${id}`);
    if (!el) throw new Error(`Élément DOM introuvable : #${id}`);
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
      this.enterVrBtnEl.classList.add('hidden');
      xrSession.addEventListener('end', () => {
        if (this.xrSupported) this.enterVrBtnEl.classList.remove('hidden');
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.showBanner(`Impossible de démarrer WebXR : ${reason}`, true);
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
        this.snapSeqGuard.reset();
        this.lastSnapshotAtMs = performance.now();
        session.sendReliable({
          v: PROTOCOL_VERSION,
          t: 'hello',
          role: this.mode,
          code: this.connectedCode,
        });
      },
      onPeerDisconnected: () => {
        this.showBanner('Connexion perdue avec l’hôte mobile.', true);
      },
      onRealtimeMessage: (msg) => {
        if (msg.t !== 's') return;
        if (!this.snapSeqGuard.accept(msg.seq)) return;
        this.lastSnapshotAtMs = performance.now();
        if (!this.maze) return;
        this.synced = applyHostSnapshot(msg, this.maze.pelletCells.length);
        this.finger = { ...this.synced.finger };
        this.hostPaused = this.synced.paused;
        if (this.player) {
          this.player.lives = this.synced.lives;
        }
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
      case 'restart_evt':
        this.initWorldFromSeed(msg.seed, msg.t === 'welcome' ? msg.paused : false);
        this.joinOverlayEl.classList.add('hidden');
        this.gameoverOverlayEl.classList.add('hidden');
        this.joinBtnEl.disabled = false;
        if (msg.t === 'welcome' && msg.paused) {
          this.showBanner('L’hôte mobile est actuellement en arrière-plan (en pause).', false);
        } else {
          this.hideBanner();
        }
        break;
      case 'damage_evt':
        this.damageFlashRemaining = 0.55;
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
          this.showBanner(
            'Hôte mobile en pause (onglet en arrière-plan ou écran verrouillé).',
            false,
          );
        } else {
          this.hideBanner();
        }
        break;
      case 'gameover_evt':
        this.gameoverOverlayEl.classList.remove('hidden');
        this.gameoverTitleEl.textContent = msg.status === 'victory' ? 'Victoire !' : 'Défaite';
        this.gameoverDescEl.textContent =
          msg.status === 'victory'
            ? 'Toutes les pastilles ont été ramassées et vous avez franchi la sortie !'
            : 'Vous avez perdu vos 3 vies.';
        break;
      default:
        break;
    }
  }

  private initWorldFromSeed(seed: number, paused: boolean): void {
    const maze = generateMaze(seed);
    this.maze = maze;
    const spawn = gridToWorld(maze.playerSpawn.col, maze.playerSpawn.row, maze.cellSize);

    this.player = {
      x: spawn.x,
      z: spawn.z,
      y: DEFAULT_STANDING_HEIGHT,
      yaw: 0,
      standingHeight: DEFAULT_STANDING_HEIGHT,
      crouching: false,
      lives: MAX_LIVES,
      invincibleRemaining: 0,
      knockbackRemaining: 0,
      knockbackVx: 0,
      knockbackVz: 0,
    };
    this.input.setStandingHeight(this.player.standingHeight);
    this.finger = {
      phase: 'idle',
      x: 0,
      z: 0,
      telegraphElapsed: 0,
      overheatRemaining: 0,
      energy: 100,
    };
    this.synced = null;
    this.hostPaused = paused;
    this.snapSeqGuard.reset();
    this.lastSnapshotAtMs = performance.now();
    this.sceneView.buildMaze(maze);
  }

  private calibrateStandingHeight(): void {
    if (!this.player) return;
    const sample = this.input.sample(0, this.player.standingHeight);
    if (sample.xrActive && sample.headHeight > 0.7) {
      this.player.standingHeight = sample.headHeight;
    } else {
      this.player.standingHeight = DEFAULT_STANDING_HEIGHT;
    }
    this.input.setStandingHeight(this.player.standingHeight);
    this.showBanner(`Taille debout calibrée (${this.player.standingHeight.toFixed(2)} m).`, false);
    window.setTimeout(() => {
      if (!this.hostPaused) this.hideBanner();
    }, 1800);
  }

  private frame(nowMs: number): void {
    const dt = Math.max(0.001, Math.min(0.08, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (this.damageFlashRemaining > 0) {
      this.damageFlashRemaining = Math.max(0, this.damageFlashRemaining - dt);
    }

    if (this.maze && this.player) {
      const inputFrame = this.input.sample(dt, this.player.standingHeight);
      if (inputFrame.calibratePressed) {
        this.calibrateStandingHeight();
      }

      // Déplacement local zéro latence : même fonction que l'hôte / tests.
      if (!this.hostPaused && this.synced?.status !== 'victory' && this.synced?.status !== 'defeat') {
        this.player = stepPlayerMovement(
          this.player,
          {
            moveForward: inputFrame.moveForward,
            moveRight: inputFrame.moveRight,
            yaw: inputFrame.yaw,
            headHeight: inputFrame.headHeight,
          },
          this.maze,
          this.finger,
          dt,
        );
      }

      this.sceneView.updateCameraPose(
        this.player.x,
        this.player.z,
        this.player.y,
        this.player.yaw,
        inputFrame.pitch,
        inputFrame.xrActive,
      );

      if (this.synced) {
        this.sceneView.applySyncedState(this.synced, dt, nowMs);
      }

      // Envoi de la pose vers l'hôte mobile à 30 Hz sur le canal non fiable.
      this.syncAccumulator += dt;
      if (this.syncAccumulator >= NETWORK_SYNC_INTERVAL) {
        this.syncAccumulator %= NETWORK_SYNC_INTERVAL;
        this.poseSeq += 1;
        this.session?.sendRealtime({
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

      // Watchdog : alerte si l'hôte mobile ne répond plus (ex. onglet gelé).
      if (
        this.session &&
        !this.hostPaused &&
        this.lastSnapshotAtMs > 0 &&
        nowMs - this.lastSnapshotAtMs > HOST_STALE_TIMEOUT_MS
      ) {
        this.showBanner(
          'Signal de l’hôte mobile interrompu (onglet en veille ou réseau instable ?).',
          true,
        );
      }

      this.updateHud();
    }

    this.sceneView.render();
  }

  private updateHud(): void {
    if (!this.player) return;
    this.hudLivesEl.textContent =
      '❤️'.repeat(Math.max(0, this.player.lives)) + '🖤'.repeat(Math.max(0, 3 - this.player.lives));

    if (this.synced) {
      const collected = this.synced.pelletsCollected.filter(Boolean).length;
      const total = this.synced.pelletsCollected.length;
      this.hudPelletsEl.textContent = this.synced.exitUnlocked
        ? `Sortie ouverte ! (${collected}/${total})`
        : `Pastilles : ${collected}/${total}`;
    }

    this.hudPostureEl.textContent = this.player.crouching ? 'Accroupi (-40%)' : 'Debout';
    this.hudPostureEl.className = this.player.crouching ? 'badge badge-ok' : 'badge';

    this.vignetteEl.classList.toggle('crouching', this.player.crouching);
    this.vignetteEl.classList.toggle('damaged', this.damageFlashRemaining > 0);
  }

  private updateDiagnostics(diag: PeerDiagnostics): void {
    this.hudNetEl.className = 'badge';
    if (diag.status === 'connected') {
      this.hudNetEl.classList.add('badge-ok');
      const rtt = diag.rttMs !== null ? ` · ${diag.rttMs} ms` : '';
      this.hudNetEl.textContent = `Connecté${rtt}`;
    } else if (diag.status === 'error') {
      this.hudNetEl.classList.add('badge-err');
      this.hudNetEl.textContent = 'Erreur P2P';
      this.joinBtnEl.disabled = false;
      this.joinStatusEl.className = 'status-text error';
      this.joinStatusEl.textContent = diag.detail;
    } else {
      this.hudNetEl.classList.add('badge-warn');
      this.hudNetEl.textContent =
        diag.status === 'connecting_relay' ? 'Connexion relais…' : 'Recherche salle…';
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
