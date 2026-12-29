import { AI_SKILLS, AI_SKILL_LABELS, type AiSkillName } from '../ai/skill.ts';
import { ROOM_CODE_LENGTH } from '../sim/constants.ts';

export const MENU_VIEWS = ['home', 'solo', 'duo', 'tuto', 'options'] as const;
export type MenuView = (typeof MENU_VIEWS)[number];

export function isMenuView(value: unknown): value is MenuView {
  return MENU_VIEWS.some((view) => view === value);
}

/** Les deux rôles, dessinés comme sur la carte qui joue derrière le menu. */
const HAND_ICON = `
  <svg class="role-icon" viewBox="0 0 64 64" aria-hidden="true">
    <circle class="role-pulse" cx="32" cy="32" r="28" fill="none" stroke="#fdba74" stroke-width="3" />
    <circle cx="32" cy="32" r="19" fill="#fb923c" stroke="#ffedd5" stroke-width="3" />
    <g fill="none" stroke="#7c2d12" stroke-opacity=".6" stroke-width="2.6" stroke-linecap="round">
      <path d="M27 40a5.5 7 0 1 1 10 0" />
      <path d="M22.5 41a10 13 0 1 1 19 0" />
    </g>
  </svg>`;
const RUNNER_ICON = `
  <svg class="role-icon" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M32 32 8 4a37 37 0 0 1 48 0Z" fill="#fef08a" fill-opacity=".32" />
    <path d="M32 7 41 21H23Z" fill="#fde047" />
    <circle cx="32" cy="36" r="18" fill="#38bdf8" stroke="#f0f9ff" stroke-width="3" />
    <ellipse cx="32" cy="28.5" rx="11" ry="5.5" fill="#082f49" />
  </svg>`;

/** Chaque lettre du titre est une touche : on peut jouer avec avant même de jouer. */
const LETTERS = [...'Tap·Man']
  .map((letter, i) => (letter === '·'
    ? `<span class="menu-letter menu-letter-dot" data-letter="${i}" style="--i:${i}"></span>`
    : `<span class="menu-letter" data-letter="${i}" style="--i:${i}">${letter}</span>`))
  .join('');

function renderRole(id: string, role: 'hand' | 'runner', note?: string): string {
  const [icon, title, text] = role === 'hand'
    ? [HAND_ICON, 'Tenir la carte', 'Avec le doigt géant']
    : [RUNNER_ICON, 'Courir', 'Dans le labyrinthe'];
  return `
    <a class="menu-role menu-role-${role}" id="${id}" data-launch>
      ${icon}<strong>${title}</strong><span>${note ?? text}</span>
    </a>`;
}

function renderHeader(title: string): string {
  return `
    <header class="menu-view-head">
      <button class="menu-back" type="button" data-back aria-label="Retour"></button>
      <h2 tabindex="-1">${title}</h2>
    </header>`;
}

function renderSkills(): string {
  return (Object.keys(AI_SKILLS) as AiSkillName[])
    .map((name) => `
      <label><input type="radio" name="menu-skill" value="${name}" /><span>${AI_SKILL_LABELS[name]}</span></label>`)
    .join('');
}

export function renderMenuTemplate(): string {
  return `
    <main class="menu" data-view="home">
      <div class="menu-stage" id="menu-stage"></div>
      <div class="menu-scrim" aria-hidden="true"></div>

      <div class="menu-ui">
        <div class="menu-brand">
          <h1 aria-label="Tap-Man"><span class="menu-letters" aria-hidden="true">${LETTERS}</span></h1>
          <p class="menu-tagline">L’un court, l’autre écrase les fantômes.</p>
          <p class="menu-toy" id="menu-toy" hidden></p>
        </div>

        <div class="menu-panel">
          <section class="menu-view" data-panel="home">
            <button class="menu-cta menu-cta-solo" type="button" data-open="solo">
              <strong>Jouer seul</strong><span>Une IA prend l’autre rôle</span>
            </button>
            <button class="menu-cta menu-cta-duo" type="button" data-open="duo">
              <strong>Jouer à deux</strong><span>Deux appareils, un code</span>
            </button>
            <nav class="menu-tiles" aria-label="Autres choix">
              <button class="menu-tile" type="button" data-open="tuto">Tutoriel<i class="menu-new" id="menu-new" hidden>Débutez ici</i></button>
              <a class="menu-tile" id="link-maps" data-launch>Cartes</a>
              <a class="menu-tile" id="link-edit" data-launch>Créer</a>
            </nav>
          </section>

          <section class="menu-view" data-panel="solo" hidden>
            ${renderHeader('Quel rôle ?')}
            <div class="menu-roles">
              ${renderRole('link-ai-mobile', 'hand')}
              ${renderRole('link-ai-play', 'runner')}
            </div>
            <fieldset class="menu-skill" id="menu-skill">
              <legend>Niveau de l’IA</legend>${renderSkills()}
            </fieldset>
          </section>

          <section class="menu-view" data-panel="duo" hidden>
            ${renderHeader('Jouer à deux')}
            <a class="menu-cta menu-cta-solo" id="link-mode-mobile" data-launch>
              <strong>Créer la partie</strong><span>Vous tenez la carte, un code s’affiche</span>
            </a>
            <form class="menu-join" id="menu-join">
              <label for="menu-code">Rejoindre pour courir</label>
              <div class="menu-join-row">
                <input id="menu-code" type="text" maxlength="${ROOM_CODE_LENGTH}" placeholder="CODE" autocomplete="off" autocapitalize="characters" spellcheck="false" />
                <button class="menu-cta menu-cta-join" id="menu-join-btn" type="submit" disabled>Rejoindre</button>
              </div>
            </form>
          </section>

          <section class="menu-view" data-panel="tuto" hidden>
            ${renderHeader('Tutoriel')}
            <p class="menu-text">Douze étapes courtes, sans pouvoir perdre.</p>
            <div class="menu-roles">
              ${renderRole('link-tuto-mobile', 'hand', 'Avec une IA')}
              ${renderRole('link-tuto-play', 'runner', 'Avec une IA')}
            </div>
            <a class="menu-tile menu-tile-wide" id="link-tuto-duo" data-launch>À deux : créer la partie</a>
          </section>

          <section class="menu-view" data-panel="options" hidden>
            ${renderHeader('Options')}
            <label class="menu-option" for="desktop-session-toggle">
              <input type="checkbox" id="desktop-session-toggle" />
              <span>
                <strong>Deux onglets sur un même écran</strong>
                Le jeu ne se met plus en pause quand on change d’onglet. À laisser décoché sur
                téléphone et casque.
              </span>
            </label>
          </section>
        </div>
      </div>

      <div class="menu-corner">
        <button class="menu-sound" id="menu-sound" type="button" aria-label="Musique"><i></i><i></i><i></i><i></i></button>
        <button class="menu-gear" id="menu-options" type="button" data-open="options" aria-label="Options"></button>
      </div>
      <div class="menu-fx" id="menu-fx" aria-hidden="true"></div>
    </main>
  `;
}
