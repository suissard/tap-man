import './style.css';
import { isAiSkillName, type AiSkillName } from './ai/skill.ts';
import { fillLevelSelect } from './levels/levelSelect.ts';
import { findLevel, listPlayableLevels } from './levels/levelStore.ts';
import { clearSavedGame } from './mobile/hostPersistence.ts';
import { renderGhostSvg } from './mobile/ghostSvg.ts';
import { renderAiSkillSelect } from './mobile/mobileTemplate.ts';
import {
  CUSTOM_LEVEL_PARAM,
  buildModeUrl,
  parseAiSkill,
  parseAppMode,
  parseDesktopSessionFlag,
  parseSeed,
  parseSeedText,
  parseStartLevel,
  parseTutorialFlag,
} from './sessionPolicy.ts';
import { isPlayable } from './sim/levelCheck.ts';
import { resolveLevel } from './sim/levelFormat.ts';

function renderLanding(root: HTMLElement, desktopSession: boolean, notice = ''): void {
  const mobileHref = buildModeUrl('mobile', { desktopSession });
  const playHref = buildModeUrl('play', { desktopSession });

  root.innerHTML = `
    <main class="landing">
      <div class="landing-hero">
        <div class="landing-ghost">${renderGhostSvg('ghost-landing')}</div>
        <h1>Tap-Man</h1>
        <p>
          Jeu coopératif asymétrique en P2P WebRTC
          <strong>sans backend</strong>. Un joueur guide et agit depuis son smartphone (hôte),
          l’autre parcourt le labyrinthe en vue première personne.
        </p>
      </div>

      <p class="banner landing-notice${notice ? '' : ' hidden'}" role="alert">${notice}</p>

      <section class="desktop-mode-box${desktopSession ? ' active' : ''}" id="desktop-mode-box">
        <label class="desktop-mode-label" for="desktop-session-toggle">
          <input
            type="checkbox"
            id="desktop-session-toggle"
            ${desktopSession ? 'checked' : ''}
          />
          <span>
            Mode <strong>session de bureau</strong> (<code>?desktop=1</code>) — tester à deux
            onglets sur un même écran
          </span>
        </label>
        <p class="desktop-mode-help">
          Désactive la pause d’arrière-plan sur l’hôte et le coureur pour éviter le gel
          lorsqu’on bascule d’un onglet à l’autre. À laisser décoché sur téléphone et casque réels.
        </p>
      </section>

      <section class="card card-tutorial">
        <div>
          <span class="badge badge-ok">Première partie ?</span>
          <h2>Tutoriel à deux</h2>
          <p>
            Douze étapes courtes pour découvrir comment la carte et le coureur s’entraident,
            sans pouvoir perdre. À deux, ou avec une IA.
          </p>
        </div>
        <div class="row">
          <a class="btn btn-primary" id="link-tuto-duo">À deux : créer la partie</a>
          <a class="btn" id="link-tuto-mobile">Avec une IA : tenir la carte</a>
          <a class="btn" id="link-tuto-play">Avec une IA : courir</a>
        </div>
      </section>

      <section class="landing-cards">
        <article class="card">
          <span class="badge badge-warn">Hôte · Autorité</span>
          <h2>Tenir la carte</h2>
          <p>
            Crée une salle, affiche un code à 4 caractères, observe tout le labyrinthe en Canvas 2D
            et pose le doigt géant.
          </p>
          <a class="btn btn-primary" id="link-mode-mobile" href="${mobileHref}">Créer la partie</a>
        </article>

        <article class="card">
          <span class="badge badge-ok">Coureur · Première personne</span>
          <h2>Entrer dans le labyrinthe</h2>
          <p>
            Rejoins la partie avec le code à 4 caractères, sur <strong>casque VR</strong> (WebXR),
            <strong>ordinateur</strong> (clavier et souris) ou <strong>téléphone</strong> (tactile).
          </p>
          <a class="btn btn-success" id="link-mode-play" href="${playHref}">Rejoindre la partie</a>
        </article>

        <article class="card card-ai">
          <span class="badge">Seul · Avec une IA</span>
          <h2>Jouer sans partenaire</h2>
          <p>
            Une IA prend l’autre rôle, avec les mêmes règles et les mêmes commandes qu’un humain.
            Aucune connexion n’est nécessaire.
          </p>
          <label class="ai-level">Niveau de l’IA ${renderAiSkillSelect('landing-ai-skill')}</label>
          <label class="ai-level">Carte n°
            <input class="ai-select seed-input" id="landing-seed" type="text" inputmode="numeric" maxlength="10" autocomplete="off" placeholder="au hasard" />
          </label>
          <label class="ai-level hidden" id="landing-custom-field">Mes niveaux
            <select class="ai-select" id="landing-custom"></select>
          </label>
          <div class="row">
            <a class="btn btn-primary" id="link-ai-mobile">Tenir la carte</a>
            <a class="btn btn-success" id="link-ai-play">Entrer dans le labyrinthe</a>
          </div>
        </article>

        <article class="card">
          <span class="badge">Création</span>
          <h2>Éditeur de niveaux</h2>
          <p>
            Retouchez une carte existante ou partez d’une page blanche, puis jouez votre niveau
            seul ou à deux.
          </p>
          <a class="btn btn-primary" id="link-edit" href="${buildModeUrl('edit', { desktopSession })}">Créer un niveau</a>
        </article>
      </section>
    </main>
  `;

  const box = root.querySelector<HTMLElement>('#desktop-mode-box');
  const toggle = root.querySelector<HTMLInputElement>('#desktop-session-toggle');
  const mobileLink = root.querySelector<HTMLAnchorElement>('#link-mode-mobile');
  const playLink = root.querySelector<HTMLAnchorElement>('#link-mode-play');

  const aiSelect = root.querySelector<HTMLSelectElement>('#landing-ai-skill');
  const aiMobileLink = root.querySelector<HTMLAnchorElement>('#link-ai-mobile');
  const aiPlayLink = root.querySelector<HTMLAnchorElement>('#link-ai-play');

  const tutoDuoLink = root.querySelector<HTMLAnchorElement>('#link-tuto-duo');
  const tutoMobileLink = root.querySelector<HTMLAnchorElement>('#link-tuto-mobile');
  const tutoPlayLink = root.querySelector<HTMLAnchorElement>('#link-tuto-play');

  const seedInput = root.querySelector<HTMLInputElement>('#landing-seed');

  const customSelect = root.querySelector<HTMLSelectElement>('#landing-custom');
  const editLink = root.querySelector<HTMLAnchorElement>('#link-edit');
  const customLevels = listPlayableLevels();
  if (customSelect) fillLevelSelect(customSelect, customLevels);
  root
    .querySelector('#landing-custom-field')
    ?.classList.toggle('hidden', customLevels.length === 0);

  const syncLinks = (): void => {
    const custom = customSelect?.value || null;
    if (seedInput) seedInput.disabled = custom !== null;
    const seed = parseSeedText(seedInput?.value ?? '');
    const enabled = toggle?.checked ?? false;
    const ai: AiSkillName = isAiSkillName(aiSelect?.value) ? aiSelect.value : 'normal';
    if (aiMobileLink) aiMobileLink.href = buildModeUrl('mobile', { ai, seed, custom, desktopSession: enabled });
    if (aiPlayLink) aiPlayLink.href = buildModeUrl('play', { ai, seed, custom, desktopSession: enabled });
    if (editLink) editLink.href = buildModeUrl('edit', { desktopSession: enabled });
    const tuto = { tutorial: true, desktopSession: enabled };
    if (tutoDuoLink) tutoDuoLink.href = buildModeUrl('mobile', tuto);
    if (tutoMobileLink) tutoMobileLink.href = buildModeUrl('mobile', { ...tuto, ai });
    if (tutoPlayLink) tutoPlayLink.href = buildModeUrl('play', { ...tuto, ai });
    box?.classList.toggle('active', enabled);
    if (mobileLink) mobileLink.href = buildModeUrl('mobile', { desktopSession: enabled });
    if (playLink) playLink.href = buildModeUrl('play', { desktopSession: enabled });
  };

  toggle?.addEventListener('change', syncLinks);
  aiSelect?.addEventListener('change', syncLinks);
  customSelect?.addEventListener('change', syncLinks);
  seedInput?.addEventListener('input', syncLinks);
  syncLinks();
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) throw new Error('Conteneur #app introuvable.');

  const params = new URLSearchParams(window.location.search);
  const mode = parseAppMode(params);
  const code = params.get('code') ?? '';
  const desktopSession = parseDesktopSessionFlag(params);
  const level = parseStartLevel(params);
  const ai = parseAiSkill(params);
  const seed = parseSeed(params);
  const tutorial = parseTutorialFlag(params);

  const customId = params.get(CUSTOM_LEVEL_PARAM);

  if (mode === 'edit') {
    const { EditorApp } = await import('./editor/EditorApp.ts');
    new EditorApp(root, { levelId: customId, seed, desktopSession });
    return;
  }

  const custom = customId ? findLevel(customId) : null;
  if (mode && customId && !(custom && isPlayable(resolveLevel(custom.level)))) {
    renderLanding(root, desktopSession, custom
      ? 'Ce niveau n’est pas encore jouable : ouvrez-le dans l’éditeur pour voir ce qui manque.'
      : 'Ce niveau n’existe pas sur cet appareil.');
    return;
  }

  // Chargement à la demande : le téléphone ne télécharge jamais Three.js.
  if (mode === 'mobile') {
    const { MobileApp } = await import('./mobile/MobileApp.ts');
    new MobileApp(root, desktopSession, level, undefined, { ai, seed, custom, tutorial });
    return;
  }
  if (mode === 'play') {
    const { InGameApp } = await import('./ingame/InGameApp.ts');
    new InGameApp(root, code, desktopSession, ai ? { skill: ai, level, seed, custom: custom?.level, tutorial } : null);
    return;
  }

  // Repasser par l'accueil signifie vouloir une nouvelle salle.
  clearSavedGame();
  renderLanding(root, desktopSession);
}

bootstrap().catch((err: unknown) => {
  console.error(err);
  const root = document.getElementById('app');
  if (root) {
    root.textContent = 'Le chargement du jeu a échoué. Vérifiez la connexion puis rechargez la page.';
  }
});
