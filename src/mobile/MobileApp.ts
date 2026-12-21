import { PeerSession, type PeerDiagnostics } from '../net/peerSession.ts';
import {
  PROTOCOL_VERSION,
  SequenceGuard,
  buildHostSnapshot,
  type HostSnapshotPacket,
} from '../net/protocol.ts';
import {
  FixedStepRunner,
  MAX_ENERGY,
  NETWORK_SYNC_INTERVAL,
  applyRemotePlayerPose,
  createSimState,
  generateRoomCodeFromSeed,
  handleFingerCommand,
  markVrConnected,
  markVrReady,
  pauseSimForVrDisconnect,
  stepSimulation,
  type SimEvent,
  type SimState,
} from '../sim/index.ts';
import {
  DESKTOP_SESSION_BANNER_TEXT,
  HostBackgroundGuard,
  VrInactivityGuard,
  buildModeUrl,
} from '../sessionPolicy.ts';
import { MobileRenderer } from './MobileRenderer.ts';

const DESKTOP_BG_TICK_INTERVAL_MS = 33;

function generateCryptoSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] ?? 1) >>> 0;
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
  private simState: SimState;
  private readonly runner = new FixedStepRunner();
  private readonly poseSeqGuard = new SequenceGuard();
  private snapshotSeq = 0;
  private syncAccumulator = 0;
  private lastFrameMs = 0;
  private peerConnected = false;
  private networkErrorText: string | null = null;
  private rafId: number | null = null;
  private activePointerId: number | null = null;
  private lastPoseAtMs: number | null = null;
  private readonly desktopSession: boolean;
  private readonly bgGuard: HostBackgroundGuard;
  private readonly inactivityGuard: VrInactivityGuard;
  private backgroundTickerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  private readonly session: PeerSession;
  private readonly renderer: MobileRenderer;

  private readonly statusBadgeEl: HTMLElement;
  private readonly statusBannerEl: HTMLElement;
  private readonly statusBannerTextEl: HTMLElement;
  private readonly resumeBtnEl: HTMLButtonElement;
  private readonly livesEl: HTMLElement;
  private readonly pelletsEl: HTMLElement;
  private readonly energyFillEl: HTMLElement;
  private readonly energyTextEl: HTMLElement;
  private readonly footerInfoEl: HTMLElement;
  private readonly footerDiagEl: HTMLElement;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly gameOverOverlayEl: HTMLElement;
  private readonly gameOverTitleEl: HTMLElement;
  private readonly gameOverDescEl: HTMLElement;

  private readonly onVisibilityChangeBound = () => this.handleVisibilityChange();
  private readonly onPageHideBound = () => this.handlePageHide();
  private readonly onPointerDownBound = (e: PointerEvent) => this.handlePointerDown(e);
  private readonly onPointerMoveBound = (e: PointerEvent) => this.handlePointerMove(e);
  private readonly onPointerUpBound = (e: PointerEvent) => this.handlePointerUp(e);

  constructor(root: HTMLElement, desktopSession = false) {
    this.root = root;
    this.desktopSession = desktopSession;
    this.bgGuard = new HostBackgroundGuard(desktopSession);
    this.inactivityGuard = new VrInactivityGuard(desktopSession);
    const initialSeed = generateCryptoSeed();
    this.roomCode = generateRoomCodeFromSeed(initialSeed);
    this.simState = createSimState(initialSeed, this.roundId);

    const simUrl = buildModeUrl('sim', {
      code: this.roomCode,
      desktopSession: this.desktopSession,
      basePath: `${window.location.origin}${window.location.pathname}`,
    });
    const desktopStripHtml = this.desktopSession
      ? `<div class="desktop-session-strip" id="desktop-session-strip" role="status">${DESKTOP_SESSION_BANNER_TEXT}</div>`
      : '';

    this.root.innerHTML = `
      <div class="mobile-shell">
        ${desktopStripHtml}
        <div class="hud-bar">
          <div class="hud-group">
            <span class="room-code-pill" title="Code de salle">${this.roomCode}</span>
            <button class="btn btn-small" id="btn-copy-code" type="button">Copier</button>
            <a class="btn btn-small btn-primary" href="${simUrl}" target="_blank" rel="noopener">
              Ouvrir simulateur VR
            </a>
            <span class="badge badge-warn" id="net-badge">En attente</span>
          </div>
          <div class="hud-group">
            <span class="lives" id="hud-lives">❤️❤️❤️</span>
            <span id="hud-pellets">Pastilles : 0/0</span>
            <div class="energy-wrap">
              <div class="energy-track"><div class="energy-fill" id="energy-fill"></div></div>
              <span id="energy-text">100%</span>
            </div>
            <button class="btn btn-small" id="btn-restart" type="button">Rejouer</button>
          </div>
        </div>

        <div class="mobile-stage">
          <canvas class="mobile-canvas" id="mobile-canvas"></canvas>

          <div class="banner hidden" id="mobile-banner">
            <span id="mobile-banner-text"></span>
            <button class="btn btn-small btn-primary hidden" id="btn-resume" type="button">
              Reprendre la partie
            </button>
          </div>

          <div class="overlay hidden" id="gameover-overlay">
            <div class="modal">
              <h2 id="gameover-title">Partie terminée</h2>
              <p id="gameover-desc"></p>
              <div class="row">
                <button class="btn btn-primary" id="btn-restart-modal" type="button">
                  Nouvelle partie
                </button>
                <a class="btn" href="./">Accueil</a>
              </div>
            </div>
          </div>
        </div>

        <div class="mobile-footer">
          <span id="footer-info">Maintenez appuyé sur la carte pour poser le doigt géant (0,4 s de préavis).</span>
          <span id="footer-diag">Canal : en attente · RTT : —</span>
        </div>
      </div>
    `;

    this.statusBadgeEl = this.mustEl('net-badge');
    this.statusBannerEl = this.mustEl('mobile-banner');
    this.statusBannerTextEl = this.mustEl('mobile-banner-text');
    this.resumeBtnEl = this.mustEl('btn-resume') as HTMLButtonElement;
    this.livesEl = this.mustEl('hud-lives');
    this.pelletsEl = this.mustEl('hud-pellets');
    this.energyFillEl = this.mustEl('energy-fill');
    this.energyTextEl = this.mustEl('energy-text');
    this.footerInfoEl = this.mustEl('footer-info');
    this.footerDiagEl = this.mustEl('footer-diag');
    this.canvasEl = this.mustEl('mobile-canvas') as HTMLCanvasElement;
    this.gameOverOverlayEl = this.mustEl('gameover-overlay');
    this.gameOverTitleEl = this.mustEl('gameover-title');
    this.gameOverDescEl = this.mustEl('gameover-desc');

    this.renderer = new MobileRenderer(this.canvasEl);

    this.mustEl('btn-copy-code').addEventListener('click', () => {
      void navigator.clipboard?.writeText(this.roomCode);
      this.footerInfoEl.textContent = `Code ${this.roomCode} copié dans le presse-papiers.`;
    });
    this.mustEl('btn-restart').addEventListener('click', () => this.restartGame());
    this.mustEl('btn-restart-modal').addEventListener('click', () => this.restartGame());
    this.resumeBtnEl.addEventListener('click', () => this.resumeFromBackground());

    this.canvasEl.addEventListener('pointerdown', this.onPointerDownBound);
    this.canvasEl.addEventListener('pointermove', this.onPointerMoveBound);
    this.canvasEl.addEventListener('pointerup', this.onPointerUpBound);
    this.canvasEl.addEventListener('pointercancel', this.onPointerUpBound);
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.addEventListener('pagehide', this.onPageHideBound);

    this.session = new PeerSession('host', this.roomCode, {
      onStatusChange: (diag) => this.updateDiagnostics(diag),
      onPeerConnected: () => {
        this.peerConnected = true;
        this.networkErrorText = null;
        this.poseSeqGuard.reset();
        this.inactivityGuard.reset();
        this.lastPoseAtMs = null;
        markVrConnected(this.simState);
        this.sendWelcomeBundle();
        void this.requestWakeLock();
      },
      onPeerDisconnected: () => {
        this.peerConnected = false;
        this.handleVrPaused();
      },
      onRealtimeMessage: (msg) => {
        if (msg.t !== 'p') return;
        if (!this.poseSeqGuard.accept(msg.seq)) return;
        const nowMs = performance.now();
        const dtSeconds =
          this.lastPoseAtMs === null
            ? NETWORK_SYNC_INTERVAL
            : Math.max(NETWORK_SYNC_INTERVAL, Math.min(0.25, (nowMs - this.lastPoseAtMs) / 1000));
        this.lastPoseAtMs = nowMs;
        this.inactivityGuard.onPoseReceived(nowMs);
        applyRemotePlayerPose(this.simState, msg, dtSeconds);
      },
      onReliableMessage: (msg) => {
        if (msg.t === 'hello') {
          this.peerConnected = true;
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
            this.lastPoseAtMs = null;
            this.inactivityGuard.onPlayingStarted(nowMs);
          }
          this.sendSnapshotNow();
          this.updateHud();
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
    this.canvasEl.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvasEl.removeEventListener('pointermove', this.onPointerMoveBound);
    this.canvasEl.removeEventListener('pointerup', this.onPointerUpBound);
    this.canvasEl.removeEventListener('pointercancel', this.onPointerUpBound);
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    window.removeEventListener('pagehide', this.onPageHideBound);
    void this.wakeLock?.release?.().catch(() => {});
    this.session.leave();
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
    this.renderer.render(this.simState, nowMs);
    this.updateHud();

    this.rafId = requestAnimationFrame((t) => this.loop(t));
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
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'welcome',
      seed: this.simState.seed,
      code: this.roomCode,
      roundId: this.simState.roundId,
      paused: this.pausedForBackground,
      snapshot,
    });
    if (this.simState.status === 'victory' || this.simState.status === 'defeat') {
      this.session.sendReliable({
        v: PROTOCOL_VERSION,
        t: 'gameover_evt',
        roundId: this.simState.roundId,
        status: this.simState.status,
        lives: this.simState.player.lives,
      });
    }
    this.updateHud();
  }

  private handleVrPaused(): void {
    pauseSimForVrDisconnect(this.simState);
    this.activePointerId = null;
    this.lastPoseAtMs = null;
    this.runner.reset();
    this.inactivityGuard.reset();
    this.updateStatusBanner();
  }

  private dispatchSimEvents(events: SimEvent[]): void {
    for (const evt of events) {
      switch (evt.type) {
        case 'pellet_collected':
          this.session.sendReliable({
            v: PROTOCOL_VERSION,
            t: 'pellet_evt',
            pelletIndex: evt.pelletIndex,
            collectedCount: evt.collectedCount,
            totalCount: evt.totalCount,
            energy: evt.energy,
          });
          break;
        case 'exit_unlocked':
          this.session.sendReliable({ v: PROTOCOL_VERSION, t: 'exit_evt' });
          navigator.vibrate?.([80, 40, 80]);
          break;
        case 'player_damaged':
          this.session.sendReliable({
            v: PROTOCOL_VERSION,
            t: 'damage_evt',
            lives: evt.lives,
            knockbackVx: evt.knockbackVx,
            knockbackVz: evt.knockbackVz,
            duration: evt.duration,
            invincibleSeconds: evt.invincibleSeconds,
          });
          navigator.vibrate?.(250);
          break;
        case 'finger_changed':
          this.session.sendReliable({
            v: PROTOCOL_VERSION,
            t: 'finger_evt',
            cmd: evt.phase === 'idle' || evt.phase === 'overheated' ? 'up' : 'move',
            phase: evt.phase,
            x: evt.x,
            z: evt.z,
          });
          if (evt.phase === 'overheated') {
            navigator.vibrate?.([150, 60, 150]);
          }
          break;
        case 'game_over':
          this.session.sendReliable({
            v: PROTOCOL_VERSION,
            t: 'gameover_evt',
            roundId: this.simState.roundId,
            status: evt.status,
            lives: this.simState.player.lives,
          });
          this.sendSnapshotNow();
          break;
      }
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.pausedForBackground || this.simState.status !== 'playing') return;
    if (this.activePointerId !== null) return;
    const pt = this.renderer.canvasPointToWorld(e.clientX, e.clientY, this.simState.maze);
    if (!pt) return;
    this.activePointerId = e.pointerId;
    this.canvasEl.setPointerCapture(e.pointerId);
    const evt = handleFingerCommand(this.simState, { type: 'down', x: pt.x, z: pt.z });
    if (evt && evt.type === 'finger_changed') {
      this.session.sendReliable({
        v: PROTOCOL_VERSION,
        t: 'finger_evt',
        cmd: 'down',
        phase: evt.phase,
        x: evt.x,
        z: evt.z,
      });
    }
    this.sendSnapshotNow();
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.activePointerId !== e.pointerId) return;
    const pt = this.renderer.canvasPointToWorld(e.clientX, e.clientY, this.simState.maze);
    if (!pt) return;
    handleFingerCommand(this.simState, { type: 'move', x: pt.x, z: pt.z });
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.activePointerId !== e.pointerId) return;
    this.activePointerId = null;
    try {
      this.canvasEl.releasePointerCapture(e.pointerId);
    } catch {
      // Déjà relâché.
    }
    const pt = this.renderer.canvasPointToWorld(e.clientX, e.clientY, this.simState.maze) ?? {
      x: this.simState.finger.x,
      z: this.simState.finger.z,
    };
    const evt = handleFingerCommand(this.simState, { type: 'up', x: pt.x, z: pt.z });
    if (evt && evt.type === 'finger_changed') {
      this.session.sendReliable({
        v: PROTOCOL_VERSION,
        t: 'finger_evt',
        cmd: 'up',
        phase: evt.phase,
        x: evt.x,
        z: evt.z,
      });
    }
    this.sendSnapshotNow();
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
    const transition = this.bgGuard.onPageHide();
    if (transition.shouldPauseNow) {
      this.applyBackgroundPauseEffects();
    }
  }

  private applyBackgroundPauseEffects(): void {
    this.activePointerId = null;
    handleFingerCommand(this.simState, {
      type: 'up',
      x: this.simState.finger.x,
      z: this.simState.finger.z,
    });
    this.runner.reset();
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'host_status',
      paused: true,
      reason: 'background',
    });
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
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'host_status',
      paused: false,
      reason: 'manual',
    });
    this.sendSnapshotNow();
    this.updateStatusBanner();
    void this.requestWakeLock();
  }

  private restartGame(): void {
    const newSeed = generateCryptoSeed();
    this.roundId += 1;
    this.simState = createSimState(newSeed, this.roundId);
    if (this.peerConnected) {
      markVrConnected(this.simState);
    }
    this.bgGuard.resume();
    this.networkErrorText = null;
    this.inactivityGuard.reset();
    this.lastPoseAtMs = null;
    this.runner.reset();
    this.syncAccumulator = 0;
    this.poseSeqGuard.reset();
    this.gameOverOverlayEl.classList.add('hidden');
    const snapshot = this.buildCurrentSnapshot();
    this.session.sendReliable({
      v: PROTOCOL_VERSION,
      t: 'restart_evt',
      seed: newSeed,
      roundId: this.simState.roundId,
      snapshot,
    });
    this.updateHud();
  }

  private updateHud(): void {
    const { player, pellets, finger, status } = this.simState;
    const collected = pellets.filter((p) => p.collected).length;
    this.livesEl.textContent =
      '❤️'.repeat(Math.max(0, player.lives)) + '🖤'.repeat(Math.max(0, 3 - player.lives));
    this.pelletsEl.textContent = this.simState.exitUnlocked
      ? `Sortie ouverte ! (${collected}/${pellets.length})`
      : `Pastilles : ${collected}/${pellets.length}`;

    const pct = Math.max(0, Math.min(100, Math.round((finger.energy / MAX_ENERGY) * 100)));
    this.energyFillEl.style.width = `${pct}%`;
    this.energyFillEl.classList.toggle('overheated', finger.phase === 'overheated');
    this.energyTextEl.textContent =
      finger.phase === 'overheated'
        ? `Surchauffe ${finger.overheatRemaining.toFixed(1)}s`
        : `${pct}%`;

    this.updateStatusBadge();
    this.updateStatusBanner();

    if (status === 'victory' || status === 'defeat') {
      this.gameOverOverlayEl.classList.remove('hidden');
      this.gameOverTitleEl.textContent = status === 'victory' ? 'Victoire !' : 'Défaite';
      this.gameOverDescEl.textContent =
        status === 'victory'
          ? 'Le joueur VR a ramassé toutes les pastilles et atteint la sortie !'
          : 'Le joueur VR a perdu ses 3 vies face aux fantômes.';
    } else {
      this.gameOverOverlayEl.classList.add('hidden');
    }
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
    if (this.pausedForBackground) {
      this.showBanner(
        'Le mobile était en arrière-plan : la simulation hôte a été mise en pause pour éviter un gel.',
        false,
        true,
      );
      return;
    }
    if (this.networkErrorText) {
      this.showBanner(this.networkErrorText, true, false);
      return;
    }
    if (this.simState.status === 'waiting') {
      const text =
        this.simState.tick > 0
          ? 'Partie en pause : en attente du joueur VR (progression conservée).'
          : 'En attente du joueur VR — la partie démarrera dès son entrée en VR.';
      this.showBanner(text, false, false);
      return;
    }
    if (this.simState.status === 'ready') {
      const text =
        this.simState.tick > 0
          ? 'Joueur VR reconnecté — en attente de confirmation pour reprendre…'
          : 'Joueur VR connecté — en attente de confirmation (« Entrer en VR » / calibrage)…';
      this.showBanner(text, false, false);
      return;
    }
    this.hideBanner();
  }

  private updateDiagnostics(diag: PeerDiagnostics): void {
    this.updateStatusBadge();

    const rttLabel = diag.rttMs !== null ? `${diag.rttMs} ms` : '—';
    const chanLabel =
      diag.realtimeMode === 'unreliable-dc'
        ? 'DC non fiable'
        : diag.realtimeMode === 'fallback-action'
          ? 'repli Trystero'
          : 'en attente';
    this.footerDiagEl.textContent = `Canal : ${chanLabel} · RTT : ${rttLabel} · Relais : ${diag.relayOpenCount}/${diag.relayTotalCount}`;
    if (diag.status !== 'connected' && !this.pausedForBackground) {
      this.footerInfoEl.textContent = diag.detail;
    } else if (!this.pausedForBackground) {
      this.footerInfoEl.textContent =
        'Maintenez appuyé sur la carte pour poser le doigt géant (0,4 s de préavis).';
    }
  }

  private showBanner(text: string, isError: boolean, showResume: boolean): void {
    this.statusBannerEl.classList.remove('hidden');
    this.statusBannerEl.classList.toggle('error', isError);
    this.statusBannerTextEl.textContent = text;
    this.resumeBtnEl.classList.toggle('hidden', !showResume);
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
