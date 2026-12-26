import './style.css';
import { clearSavedGame } from './mobile/hostPersistence.ts';
import { renderGhostSvg } from './mobile/ghostSvg.ts';
import { buildModeUrl, parseAppMode, parseDesktopSessionFlag, parseStartLevel } from './sessionPolicy.ts';

function renderLanding(root: HTMLElement, desktopSession: boolean): void {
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
      </section>
    </main>
  `;

  const box = root.querySelector<HTMLElement>('#desktop-mode-box');
  const toggle = root.querySelector<HTMLInputElement>('#desktop-session-toggle');
  const mobileLink = root.querySelector<HTMLAnchorElement>('#link-mode-mobile');
  const playLink = root.querySelector<HTMLAnchorElement>('#link-mode-play');

  const syncLinks = (): void => {
    const enabled = toggle?.checked ?? false;
    box?.classList.toggle('active', enabled);
    if (mobileLink) mobileLink.href = buildModeUrl('mobile', { desktopSession: enabled });
    if (playLink) playLink.href = buildModeUrl('play', { desktopSession: enabled });
  };

  toggle?.addEventListener('change', syncLinks);
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) throw new Error('Conteneur #app introuvable.');

  const params = new URLSearchParams(window.location.search);
  const mode = parseAppMode(params);
  const code = params.get('code') ?? '';
  const desktopSession = parseDesktopSessionFlag(params);

  // Chargement à la demande : le téléphone ne télécharge jamais Three.js.
  if (mode === 'mobile') {
    const { MobileApp } = await import('./mobile/MobileApp.ts');
    new MobileApp(root, desktopSession, parseStartLevel(params));
    return;
  }
  if (mode === 'play') {
    const { InGameApp } = await import('./ingame/InGameApp.ts');
    new InGameApp(root, code, desktopSession);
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
