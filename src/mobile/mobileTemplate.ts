import { DESKTOP_SESSION_BANNER_TEXT } from '../sessionPolicy.ts';

export const MOBILE_HELP_TEXT =
  'Appui long : doigt géant · Tap bref : balise (et bruit) · Glisser un mur violet : le déplacer · Toucher la porte dorée : saisir le code.';

export interface MobileTemplateOptions {
  roomCode: string;
  simUrl: string;
  desktopSession: boolean;
  audioLabel: string;
}

/** Structure HTML de l'interface mobile hôte. */
export function renderMobileTemplate(options: MobileTemplateOptions): string {
  const desktopStripHtml = options.desktopSession
    ? `<div class="desktop-session-strip" id="desktop-session-strip" role="status">${DESKTOP_SESSION_BANNER_TEXT}</div>`
    : '';

  return `
    <div class="mobile-shell">
      ${desktopStripHtml}
      <div class="hud-bar">
        <div class="hud-group">
          <span class="room-code-pill" title="Code de salle">${options.roomCode}</span>
          <button class="btn btn-small" id="btn-copy-code" type="button">Copier</button>
          <button class="btn btn-small" id="btn-qr" type="button">QR code</button>
          <a class="btn btn-small btn-primary" href="${options.simUrl}" target="_blank" rel="noopener">
            Ouvrir simulateur VR
          </a>
          <span class="badge badge-warn" id="net-badge">En attente</span>
        </div>
        <div class="hud-group">
          <span class="badge" id="hud-level">Niveau 1</span>
          <span class="badge badge-ok hidden" id="hud-effects"></span>
          <span class="lives" id="hud-lives">❤️❤️❤️</span>
          <span id="hud-pellets">Pastilles : 0/0</span>
          <div class="energy-wrap">
            <div class="energy-track"><div class="energy-fill" id="energy-fill"></div></div>
            <span id="energy-text">100%</span>
          </div>
          <button class="btn btn-small" id="btn-audio" type="button" title="Activer ou couper le son" aria-label="Activer ou couper le son">${options.audioLabel}</button>
          <button class="btn btn-small" id="btn-tuning" type="button" title="Réglages de la partie" aria-label="Réglages de la partie">⚙ Réglages</button>
          <button class="btn btn-small" id="btn-restart" type="button">Rejouer</button>
        </div>
      </div>

      <div class="mobile-stage">
        <canvas class="mobile-canvas" id="mobile-canvas"></canvas>
        <div class="blackout-screen hidden" id="blackout-screen" role="status">
          <strong>Panne de courant</strong>
          <span>Le coureur doit réarmer le disjoncteur : il crépite.</span>
        </div>
        <div class="lock-screen hidden" id="lock-screen"></div>

        <div class="banner hidden" id="mobile-banner">
          <span id="mobile-banner-text"></span>
          <button class="btn btn-small btn-primary hidden" id="btn-resume" type="button">
            Reprendre la partie
          </button>
          <button class="btn btn-small btn-primary hidden" id="btn-retry-net" type="button">
            Réessayer
          </button>
        </div>

        <div class="overlay hidden" id="qr-overlay">
          <div class="modal">
            <h2>Rejoindre en VR</h2>
            <div class="qr-box" id="qr-box"></div>
            <p>Scannez ce code, ou saisissez <strong>${options.roomCode}</strong> dans le casque.</p>
            <button class="btn" id="btn-qr-close" type="button">Fermer</button>
          </div>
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

        <div class="overlay overlay-fixed hidden" id="tuning-overlay" role="dialog" aria-modal="true" aria-labelledby="tuning-title"></div>
        <div class="overlay overlay-fixed hidden" id="door-code-overlay" role="dialog" aria-modal="true" aria-labelledby="door-code-title"></div>
      </div>

      <div class="mobile-footer">
        <span id="footer-info">${MOBILE_HELP_TEXT}</span>
        <span id="footer-diag">Canal : en attente · RTT : —</span>
      </div>
    </div>
  `;
}
