import type { PeerDiagnostics } from '../net/peerSession.ts';
import { DESKTOP_SESSION_BANNER_TEXT } from '../sessionPolicy.ts';
import { MAX_LEVEL } from '../sim/constants.ts';
import { normalizeRoomCode } from '../sim/rng.ts';
import type { VoiceView } from '../voice/VoiceChat.ts';
import { describeMic, describeMicShort, voiceTone } from '../voice/voiceLabels.ts';
import { TUTORIAL_NAME } from '../sim/tutorial.ts';
import type { VrHudView } from './hudState.ts';
import type { TouchElements } from './input/touch.ts';
import type { ControlScheme } from './input/types.ts';

const SOLO_TIPS =
  'Une IA tient la carte : elle écrase les fantômes et trace des chemins de lumière vers les pastilles. ' +
  'Restez devant la porte dorée pour qu’elle saisisse le code, tenez le levier pour qu’elle appuie sur la dalle.';

export interface InGameDomOptions {
  desktopSession: boolean;
  prefilledCode: string;
  /** Une IA tient la carte : ni code à saisir, ni partenaire pour relancer la partie. */
  solo: boolean;
  comfortLabel: string;
  audioLabel: string;
  seatedLabel: string;
  handsLabel: string;
  handLocoLabel: string;
}

export interface InGameDomHudInput {
  view: VrHudView;
  /** Nom de la carte en cours, `null` tant qu'aucune partie n'est chargée. */
  mapLabel: string | null;
  tutorial: boolean;
  hostPaused: boolean;
  xrSupported: boolean;
  /** `null` tant qu'aucune partie n'est chargée. */
  crouching: boolean | null;
  seated: boolean;
  headsetResting: boolean;
  damaged: boolean;
  /** Munitions laser, `null` tant qu'aucune partie n'est chargée. */
  ammo: number | null;
  effectsText: string;
  /** Bouton d'action tactile : ce qu'il ferait, et s'il y a quelque chose à faire. */
  actionLabel: string;
  actionReady: boolean;
}

/** Tout le DOM de la vue en jeu (hors scène 3D) : HUD, commandes tactiles, bannières, modales. */
export class InGameDom {
  readonly shellEl: HTMLElement;
  readonly canvasHostEl: HTMLElement;
  readonly codeInputEl: HTMLInputElement;
  readonly joinBtnEl: HTMLButtonElement;
  readonly enterVrBtnEl: HTMLButtonElement;
  readonly comfortBtnEl: HTMLButtonElement;
  readonly audioBtnEl: HTMLButtonElement;
  readonly seatedBtnEl: HTMLButtonElement;
  readonly handsBtnEl: HTMLButtonElement;
  readonly handLocoBtnEl: HTMLButtonElement;
  readonly recenterBtnEl: HTMLButtonElement;
  readonly calibrateBtnEl: HTMLButtonElement;
  readonly readyEnterBtnEl: HTMLButtonElement;
  readonly readyScreenBtnEl: HTMLButtonElement;
  readonly retryBtnEl: HTMLButtonElement;
  /** Relance la partie ; absent quand un joueur mobile s'en charge. */
  readonly nextRoundBtnEl: HTMLButtonElement | null;
  readonly menuBtnEl: HTMLButtonElement;
  /** Activent ou coupent le micro d'un clic (HUD, écran de départ). */
  readonly micBtnEls: readonly HTMLButtonElement[];
  readonly voiceBtnEl: HTMLButtonElement;
  readonly voiceOverlayEl: HTMLElement;
  readonly touch: TouchElements;
  readonly tutorialEl: HTMLElement;

  private readonly root: HTMLElement;
  private readonly joinOverlayEl: HTMLElement;
  private readonly joinStatusEl: HTMLElement;
  private readonly livesEl: HTMLElement;
  private readonly pelletsEl: HTMLElement;
  private readonly ammoEl: HTMLElement;
  private readonly crosshairEl: HTMLElement;
  private readonly postureEl: HTMLElement;
  private readonly gameStatusEl: HTMLElement;
  private readonly effectsEl: HTMLElement;
  private readonly netEl: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerTextEl: HTMLElement;
  private readonly readyOverlayEl: HTMLElement;
  private readonly readyTitleEl: HTMLElement;
  private readonly readyDescEl: HTMLElement;
  private readonly gameoverOverlayEl: HTMLElement;
  private readonly gameoverTitleEl: HTMLElement;
  private readonly gameoverDescEl: HTMLElement;
  private readonly mapEls: readonly HTMLElement[];
  private readonly hintEl: HTMLElement;
  private readonly actionLabelEl: HTMLElement;
  private readonly touchAmmoEl: HTMLElement;
  private readonly partnerVoiceEl: HTMLElement;
  private lastSignature = '';

  constructor(root: HTMLElement, options: InGameDomOptions) {
    this.root = root;
    const desktopStripHtml = options.desktopSession
      ? `<div class="desktop-session-strip vr-desktop-strip" id="vr-desktop-strip" role="status">${DESKTOP_SESSION_BANNER_TEXT}</div>`
      : '';
    const shellClass = options.desktopSession ? 'vr-shell desktop-session' : 'vr-shell';

    root.innerHTML = `
      <div class="${shellClass}">
        ${desktopStripHtml}
        <div class="vr-canvas-host" id="vr-canvas-host"></div>
        <div class="vr-vignette" id="vr-vignette"></div>
        <div class="vr-crosshair"></div>

        <div class="touch-layer" id="touch-layer">
          <div class="touch-stick touch-stick-move" id="touch-move" aria-label="Se déplacer"><i></i></div>
          <div class="touch-stick touch-stick-camera" id="touch-camera" aria-label="Caméra"><i></i></div>
          <button class="touch-btn touch-crouch" id="touch-crouch" type="button">S’accroupir</button>
          <button class="touch-btn touch-action" id="touch-action" type="button">
            <span id="touch-action-label">Action</span>
          </button>
          <button class="touch-btn touch-fire" id="touch-fire" type="button">
            <span>Tir</span><small id="touch-ammo">—</small>
          </button>
          <button class="touch-btn touch-talk${options.solo ? ' hidden' : ''}" id="touch-talk" type="button" data-voice="off">Micro coupé</button>
        </div>

        <div class="vr-hud">
          <div class="vr-hud-box">
            <span class="lives" id="vr-lives">—</span>
            <span id="vr-pellets">Pastilles : —</span>
            <span id="vr-ammo">Laser : —</span>
            <span class="badge" id="vr-posture">Debout</span>
            <span class="badge badge-warn" id="vr-game-status">En attente</span>
            <span class="badge badge-ok hidden" id="vr-effects"></span>
            <span class="badge badge-ok hidden" id="vr-partner-voice">Le mobile parle</span>
          </div>
          <div class="vr-hud-box">
            <span class="badge badge-warn" id="vr-net">Déconnecté</span>
            <button class="btn btn-small btn-success hidden" id="btn-enter-vr" type="button">
              Entrer en VR
            </button>
            <button class="btn btn-small hud-menu-btn" id="btn-menu" type="button" aria-expanded="false">
              Réglages
            </button>
            <div class="hud-settings">
            <button class="btn btn-small" id="btn-comfort" type="button">${options.comfortLabel}</button>
            <button class="btn btn-small" id="btn-audio" type="button">${options.audioLabel}</button>
            <button class="btn btn-small${options.solo ? ' hidden' : ''}" id="btn-mic" type="button" data-voice="off">Activer le micro</button>
            <button class="btn btn-small" id="btn-voice" type="button">Son et voix</button>
            <button class="btn btn-small" id="btn-seated" type="button">${options.seatedLabel}</button>
            <button class="btn btn-small" id="btn-hands" type="button">${options.handsLabel}</button>
            <button class="btn btn-small" id="btn-hand-loco" type="button">${options.handLocoLabel}</button>
            <button class="btn btn-small" id="btn-recenter" type="button">Recentrer</button>
            <button class="btn btn-small" id="btn-calibrate" type="button">Calibrer</button>
            <a class="btn btn-small" href="./">Accueil</a>
            </div>
          </div>
          <div class="tuto-slot">
            <section class="tuto-card tuto-card-runner hidden" id="vr-tutorial" role="status"></section>
          </div>
        </div>

        <div class="banner hidden" id="vr-banner">
          <span id="vr-banner-text"></span>
          <button class="btn btn-small btn-primary hidden" id="btn-vr-retry" type="button">
            Réessayer
          </button>
        </div>

        <div class="vr-controls-hint" id="controls-hint"></div>

        <div class="overlay${options.solo ? ' hidden' : ''}" id="join-overlay">
          <div class="modal">
            <h2>Entrer dans le labyrinthe</h2>
            <p>
              Saisissez le code à 4 caractères affiché par le joueur qui tient la carte. Casque VR, ordinateur ou téléphone.
            </p>
            <input
              id="code-input"
              class="code-input"
              type="text"
              maxlength="4"
              autocomplete="off"
              autocapitalize="characters"
              placeholder="F8K2"
              value="${normalizeRoomCode(options.prefilledCode)}"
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
            <p class="status-text" id="vr-ready-map"></p>
            <p id="vr-ready-desc">
              La partie est en attente : aucun fantôme ne bouge tant que vous n’avez pas confirmé votre entrée.
            </p>
            ${options.solo ? `<p class="status-text">${SOLO_TIPS}</p>` : ''}
            <div class="row">
              <button class="btn btn-success hidden" id="btn-ready-enter" type="button">
                Entrer en VR
              </button>
              <button class="btn btn-success" id="btn-ready-screen" type="button">Démarrer</button>
              <button class="btn${options.solo ? ' hidden' : ''}" id="btn-ready-mic" type="button" data-voice="off">Activer le micro</button>
            </div>
          </div>
        </div>

        <div class="overlay hidden" id="vr-gameover-overlay">
          <div class="modal">
            <h2 id="vr-gameover-title">Partie terminée</h2>
            <p id="vr-gameover-desc"></p>
            <p class="status-text" id="vr-gameover-map"></p>
            ${
              options.solo
                ? ''
                : '<p class="status-text">Le joueur mobile peut lancer une nouvelle partie.</p>'
            }
            <div class="row">
              ${options.solo ? '<button class="btn btn-success" id="btn-next-round" type="button">Rejouer</button>' : ''}
              <a class="btn" href="./">Accueil</a>
            </div>
          </div>
        </div>
        <div class="overlay overlay-fixed hidden" id="voice-overlay" role="dialog" aria-modal="true" aria-labelledby="voice-title"></div>
      </div>
    `;

    this.shellEl = this.must('.vr-shell');
    this.canvasHostEl = this.must('#vr-canvas-host');
    this.joinOverlayEl = this.must('#join-overlay');
    this.codeInputEl = this.must<HTMLInputElement>('#code-input');
    this.joinStatusEl = this.must('#join-status');
    this.joinBtnEl = this.must<HTMLButtonElement>('#btn-join');
    this.enterVrBtnEl = this.must<HTMLButtonElement>('#btn-enter-vr');
    this.livesEl = this.must('#vr-lives');
    this.pelletsEl = this.must('#vr-pellets');
    this.ammoEl = this.must('#vr-ammo');
    this.crosshairEl = this.must('.vr-crosshair');
    this.postureEl = this.must('#vr-posture');
    this.gameStatusEl = this.must('#vr-game-status');
    this.effectsEl = this.must('#vr-effects');
    this.netEl = this.must('#vr-net');
    this.comfortBtnEl = this.must<HTMLButtonElement>('#btn-comfort');
    this.audioBtnEl = this.must<HTMLButtonElement>('#btn-audio');
    this.seatedBtnEl = this.must<HTMLButtonElement>('#btn-seated');
    this.handsBtnEl = this.must<HTMLButtonElement>('#btn-hands');
    this.handLocoBtnEl = this.must<HTMLButtonElement>('#btn-hand-loco');
    this.recenterBtnEl = this.must<HTMLButtonElement>('#btn-recenter');
    this.calibrateBtnEl = this.must<HTMLButtonElement>('#btn-calibrate');
    this.tutorialEl = this.must('#vr-tutorial');
    this.vignetteEl = this.must('#vr-vignette');
    this.bannerEl = this.must('#vr-banner');
    this.bannerTextEl = this.must('#vr-banner-text');
    this.retryBtnEl = this.must<HTMLButtonElement>('#btn-vr-retry');
    this.readyOverlayEl = this.must('#vr-ready-overlay');
    this.readyTitleEl = this.must('#vr-ready-title');
    this.readyDescEl = this.must('#vr-ready-desc');
    this.readyEnterBtnEl = this.must<HTMLButtonElement>('#btn-ready-enter');
    this.readyScreenBtnEl = this.must<HTMLButtonElement>('#btn-ready-screen');
    this.gameoverOverlayEl = this.must('#vr-gameover-overlay');
    this.gameoverTitleEl = this.must('#vr-gameover-title');
    this.gameoverDescEl = this.must('#vr-gameover-desc');
    this.mapEls = [this.must('#vr-ready-map'), this.must('#vr-gameover-map')];
    this.nextRoundBtnEl = root.querySelector<HTMLButtonElement>('#btn-next-round');
    this.menuBtnEl = this.must<HTMLButtonElement>('#btn-menu');
    this.micBtnEls = [this.must<HTMLButtonElement>('#btn-mic'), this.must<HTMLButtonElement>('#btn-ready-mic')];
    this.voiceBtnEl = this.must<HTMLButtonElement>('#btn-voice');
    this.voiceOverlayEl = this.must('#voice-overlay');
    this.partnerVoiceEl = this.must('#vr-partner-voice');
    this.hintEl = this.must('#controls-hint');
    this.actionLabelEl = this.must('#touch-action-label');
    this.touchAmmoEl = this.must('#touch-ammo');
    this.touch = {
      layer: this.must('#touch-layer'),
      moveStick: this.must('#touch-move'),
      cameraStick: this.must('#touch-camera'),
      fireButton: this.must('#touch-fire'),
      actionButton: this.must('#touch-action'),
      crouchButton: this.must('#touch-crouch'),
      talkButton: this.must('#touch-talk'),
    };
  }

  private must<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`Élément DOM introuvable : ${selector}`);
    return el;
  }

  /** Affiche les commandes tactiles ou l'aide clavier selon le moyen de contrôle. */
  setControlScheme(scheme: ControlScheme, hint: string): void {
    this.shellEl.dataset.scheme = scheme;
    this.hintEl.textContent = hint;
    this.hintEl.classList.toggle('hidden', hint === '');
  }

  updateVoice(view: VoiceView): void {
    const tone = voiceTone(view);
    // Un clic bascule le micro : en push-to-talk, « Maintenir » n'y aurait pas de sens.
    const label = tone === 'ready' ? 'Micro activé' : describeMic(view);
    for (const el of this.micBtnEls) {
      el.textContent = label;
      el.dataset.voice = tone;
    }
    this.touch.talkButton.textContent = describeMicShort(view);
    this.touch.talkButton.dataset.voice = tone;
    this.partnerVoiceEl.classList.toggle('hidden', !view.partnerTalking);
  }

  toggleMenu(): void {
    const open = this.shellEl.classList.toggle('menu-open');
    this.menuBtnEl.setAttribute('aria-expanded', String(open));
  }

  setJoinStatus(text: string, isError = false): void {
    this.joinStatusEl.className = isError ? 'status-text error' : 'status-text';
    this.joinStatusEl.textContent = text;
  }

  hideJoinOverlay(): void {
    this.joinOverlayEl.classList.add('hidden');
    this.joinBtnEl.disabled = false;
  }

  showBanner(text: string, isError: boolean, showRetry = false): void {
    this.bannerEl.classList.remove('hidden');
    this.bannerEl.classList.toggle('error', isError);
    this.bannerTextEl.textContent = text;
    this.retryBtnEl.classList.toggle('hidden', !showRetry);
  }

  hideBanner(): void {
    this.bannerEl.classList.add('hidden');
  }

  /** Partie locale : le badge réseau nomme le partenaire. */
  showPartner(label: string): void {
    this.netEl.className = 'badge badge-ok';
    this.netEl.textContent = label;
  }

  /** Affiche l'état réseau et retourne le libellé court repris dans le HUD 3D. */
  updateNetwork(diag: PeerDiagnostics): string {
    let label: string;
    let badge: string;
    if (diag.status === 'connected') {
      label = `Connecté${diag.rttMs !== null ? ` · ${diag.rttMs} ms` : ''}`;
      badge = 'badge-ok';
    } else if (diag.status === 'error') {
      label = 'Erreur P2P';
      badge = 'badge-err';
      this.joinBtnEl.disabled = false;
      this.setJoinStatus(diag.detail, true);
    } else {
      label = diag.status === 'connecting_relay' ? 'Connexion relais…' : 'Recherche salle…';
      badge = 'badge-warn';
      this.setJoinStatus(diag.detail);
    }
    this.netEl.className = `badge ${badge}`;
    this.netEl.textContent = label;
    return label;
  }

  /** Viseur central : rouge sur un fantôme, estompé sans munition. */
  updateCrosshair(onGhost: boolean, empty: boolean): void {
    this.crosshairEl.classList.toggle('on-ghost', onGhost && !empty);
    this.crosshairEl.classList.toggle('empty', empty);
  }

  /** Met à jour le HUD bureau ; n'écrit dans le DOM que si quelque chose a changé. */
  updateHud(input: InGameDomHudInput): void {
    const signature = JSON.stringify(input);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;

    const { view } = input;
    this.livesEl.textContent = view.livesText;
    this.pelletsEl.textContent = view.pelletsText;
    this.ammoEl.textContent = `Laser : ${input.ammo ?? '—'}`;
    this.gameStatusEl.textContent = view.statusLabel;
    const isOk =
      (view.status === 'playing' && !input.hostPaused) || view.gameOverOverlay === 'victory';
    this.gameStatusEl.className = `badge ${
      view.gameOverOverlay === 'defeat' ? 'badge-err' : isOk ? 'badge-ok' : 'badge-warn'
    }`;
    this.touchAmmoEl.textContent = String(input.ammo ?? '—');
    this.touch.fireButton.classList.toggle('empty', input.ammo === 0);
    this.actionLabelEl.textContent = input.actionLabel;
    this.touch.actionButton.classList.toggle('ready', input.actionReady);
    this.touch.crouchButton.classList.toggle('active', input.crouching === true);
    this.effectsEl.textContent = input.effectsText;
    this.effectsEl.classList.toggle('hidden', input.effectsText === '');

    for (const el of this.mapEls) el.textContent = input.mapLabel ?? '';
    this.readyOverlayEl.classList.toggle('hidden', !view.showReadyOverlay);
    if (view.showReadyOverlay) {
      this.readyTitleEl.textContent = view.isResuming
        ? 'Partie en pause'
        : `${input.tutorial ? TUTORIAL_NAME : `Niveau ${view.level}`} — en attente de démarrage`;
      this.readyDescEl.textContent = view.statusMessage;
      const verb = view.isResuming ? 'Reprendre' : 'Démarrer';
      this.readyEnterBtnEl.classList.toggle('hidden', !input.xrSupported);
      this.readyScreenBtnEl.textContent = input.xrSupported ? `${verb} sur cet écran` : verb;
      this.readyScreenBtnEl.classList.toggle('btn-success', !input.xrSupported);
    }

    this.gameoverOverlayEl.classList.toggle('hidden', view.gameOverOverlay === null);
    if (view.gameOverOverlay !== null) {
      const title = view.gameOverOverlay === 'victory' ? 'Victoire !' : 'Défaite';
      this.gameoverTitleEl.textContent = input.tutorial ? 'Tutoriel terminé !' : title;
      this.gameoverDescEl.textContent = input.tutorial
        ? 'Vous connaissez toutes les façons de vous entraider. Place à une vraie partie !'
        : view.statusMessage;
      if (this.nextRoundBtnEl) {
        this.nextRoundBtnEl.textContent =
          view.gameOverOverlay === 'victory' && view.level < MAX_LEVEL
            ? `Niveau ${view.level + 1}`
            : 'Rejouer ce niveau';
      }
    }

    if (input.crouching !== null) {
      if (input.headsetResting) {
        this.postureEl.textContent = 'Casque posé';
        this.postureEl.className = 'badge badge-warn';
      } else if (input.crouching) {
        this.postureEl.textContent = 'Accroupi (-40%)';
        this.postureEl.className = 'badge badge-ok';
      } else {
        this.postureEl.textContent = input.seated ? 'Assis' : 'Debout';
        this.postureEl.className = 'badge';
      }
    }
    this.vignetteEl.classList.toggle('crouching', input.crouching === true);
    this.vignetteEl.classList.toggle('damaged', input.damaged);
  }
}
