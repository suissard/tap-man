import { AI_SKILLS, AI_SKILL_LABELS, type AiSkillName } from '../ai/skill.ts';
import { DESKTOP_SESSION_BANNER_TEXT } from '../sessionPolicy.ts';
import { MAX_LEVEL } from '../sim/constants.ts';
import { renderGhostSvg } from './ghostSvg.ts';

export const MOBILE_HELP_TEXT =
  'Appui maintenu : doigt géant · Glisser : chemin de lumière (et bruit) · Glisser un mur violet : le déplacer · Toucher la porte dorée : saisir le code.';

export interface MobileTemplateOptions {
  roomCode: string;
  playUrl: string;
  desktopSession: boolean;
  audioLabel: string;
}

/** Liste déroulante des niveaux d'IA, commune à l'accueil et au salon. */
export function renderAiSkillSelect(id: string): string {
  const options = (Object.keys(AI_SKILLS) as AiSkillName[]).map(
    (name) =>
      `<option value="${name}"${name === 'normal' ? ' selected' : ''}>${AI_SKILL_LABELS[name]}</option>`,
  );
  return `<select class="ai-select" id="${id}" aria-label="Niveau de l’IA">${options.join('')}</select>`;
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
        <div class="hud-row">
          <span class="level-pill" id="hud-level">Niveau 1</span>
          <span class="lives" id="hud-lives" role="img"></span>
          <div class="hud-actions">
            <button class="icon-btn icon-audio" id="btn-audio" type="button" title="Activer ou couper le son" aria-label="Activer ou couper le son">${options.audioLabel}</button>
            <button class="icon-btn icon-tuning" id="btn-tuning" type="button" title="Réglages de la partie" aria-label="Réglages de la partie">Réglages</button>
            <button class="icon-btn icon-restart" id="btn-restart" type="button" title="Rejouer" aria-label="Rejouer">Rejouer</button>
          </div>
        </div>
        <div class="pellet-meter" id="pellet-meter">
          <span class="pellet-dot" aria-hidden="true"></span>
          <div class="pellet-track"><div class="pellet-fill" id="pellet-fill"></div></div>
          <span class="pellet-count" id="hud-pellets">0/0</span>
        </div>
      </div>

      <section class="tuto-card hidden" id="tutorial-card" role="status"></section>

      <div class="mobile-stage">
        <canvas class="mobile-canvas" id="mobile-canvas"></canvas>
        <div class="stage-flash" id="stage-flash" aria-hidden="true"></div>
        <div class="combo hidden" id="combo" aria-hidden="true">
          <strong id="combo-count"></strong><span id="combo-label"></span>
          <i class="combo-timer" id="combo-timer"></i>
        </div>

        <div class="lobby hidden" id="lobby">
          <div class="lobby-ghost">${renderGhostSvg('ghost-lobby')}</div>
          <p class="lobby-status" id="lobby-status" role="status"></p>
          <div class="lobby-invite" id="lobby-invite">
            <span class="lobby-hint">Code de la salle</span>
            <span class="lobby-code">${options.roomCode}</span>
            <div class="row">
              <button class="btn" id="btn-copy-code" type="button">Copier</button>
              <button class="btn btn-primary" id="btn-qr" type="button">QR code</button>
            </div>
            <a class="lobby-link" href="${options.playUrl}" target="_blank" rel="noopener">Ouvrir la vue du coureur</a>
          </div>
          <div class="lobby-map" id="lobby-map">
            <button class="btn" id="btn-tutorial" type="button"></button>
            <div class="row" id="map-fields">
              <label class="ai-level">Niveau
                <select class="ai-select" id="map-level">
                  ${Array.from({ length: MAX_LEVEL }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}
                </select>
              </label>
              <label class="ai-level">Carte n°
                <input class="ai-select seed-input" id="map-seed" type="text" inputmode="numeric" maxlength="10" autocomplete="off" />
              </label>
              <label class="ai-level hidden" id="map-custom-field">Mes niveaux
                <select class="ai-select" id="map-custom"></select>
              </label>
            </div>
            <span class="lobby-hint" id="map-note"></span>
          </div>
          <div class="lobby-ai" id="lobby-ai">
            <span class="lobby-hint" id="lobby-ai-hint">Personne pour courir ?</span>
            <div class="row">
              ${renderAiSkillSelect('ai-skill')}
              <button class="btn" id="btn-ai-start" type="button">Jouer avec une IA</button>
            </div>
          </div>
        </div>

        <div class="hud-effects hidden" id="hud-effects"></div>

        <div class="blackout-screen hidden" id="blackout-screen" role="status">
          <strong>Panne de courant</strong>
          <span>Le coureur doit réarmer le disjoncteur : il crépite.</span>
        </div>
        <div class="lock-screen hidden" id="lock-screen"></div>
        <div class="ai-speech hidden" id="ai-speech" role="status"></div>
        <div class="voice-partner hidden" id="voice-partner">Le coureur parle</div>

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
            <h2>Rejoindre la partie</h2>
            <div class="qr-box" id="qr-box"></div>
            <p>Scannez ce code, ou saisissez <strong>${options.roomCode}</strong> dans le casque.</p>
            <button class="btn" id="btn-qr-close" type="button">Fermer</button>
          </div>
        </div>

        <div class="overlay overlay-fixed hidden" id="gameover-overlay">
          <div class="confetti" id="confetti" aria-hidden="true"></div>
          <div class="modal gameover-modal" id="gameover-modal">
            <div class="gameover-ghost">${renderGhostSvg('ghost-gameover')}</div>
            <div class="stars" id="gameover-stars" role="img"></div>
            <h2 id="gameover-title">Partie terminée</h2>
            <p id="gameover-desc"></p>
            <dl class="gameover-stats">
              <div><dt>Pastilles</dt><dd id="stat-pellets"></dd></div>
              <div><dt>Meilleure série</dt><dd id="stat-combo"></dd></div>
              <div><dt>Temps</dt><dd id="stat-time"></dd></div>
            </dl>
            <p class="lobby-hint" id="gameover-map"></p>
            <button class="btn btn-cta" id="btn-restart-modal" type="button">
              Nouvelle partie
            </button>
            <a class="lobby-link" href="./">Accueil</a>
          </div>
        </div>

        <div class="overlay overlay-fixed hidden" id="tuning-overlay" role="dialog" aria-modal="true" aria-labelledby="tuning-title"></div>
        <div class="overlay overlay-fixed hidden" id="voice-overlay" role="dialog" aria-modal="true" aria-labelledby="voice-title"></div>
        <div class="overlay overlay-fixed hidden" id="door-code-overlay" role="dialog" aria-modal="true" aria-labelledby="door-code-title"></div>
      </div>

      <div class="mobile-dock">
        <div class="voice-bar" id="voice-bar">
          <button class="btn voice-talk" id="btn-talk" type="button" data-voice="off">Activer le micro</button>
          <button class="icon-btn icon-voice" id="btn-voice" type="button" title="Son et voix" aria-label="Son et voix">Son et voix</button>
        </div>
        <div class="energy-wrap" id="energy-wrap">
          <div class="energy-track"><div class="energy-fill" id="energy-fill"></div></div>
          <span class="energy-label">Énergie du doigt</span>
          <span class="energy-text" id="energy-text">100%</span>
        </div>
        <p class="dock-help" id="footer-info">${MOBILE_HELP_TEXT}</p>
        <div class="dock-net">
          <span class="badge badge-warn" id="net-badge">En attente</span>
          <span id="footer-diag">Canal : en attente · RTT : —</span>
        </div>
      </div>
    </div>
  `;
}
