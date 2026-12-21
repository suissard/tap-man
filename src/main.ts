import './style.css';
import { MobileApp } from './mobile/MobileApp.ts';
import { VrApp } from './vr/VrApp.ts';

function renderLanding(root: HTMLElement): void {
  root.innerHTML = `
    <main class="landing">
      <div class="landing-hero">
        <h1>Tap-Man</h1>
        <p>
          Prototype coopératif asymétrique <strong>WebXR &amp; Mobile</strong> en P2P WebRTC
          <strong>sans backend</strong>. Un joueur guide et agit depuis son smartphone (hôte),
          l’autre parcourt le labyrinthe en vue première personne.
        </p>
      </div>

      <section class="landing-cards">
        <article class="card">
          <span class="badge badge-warn">Hôte · Autorité</span>
          <h2>Jouer sur Mobile</h2>
          <p>
            Crée une salle, affiche un code à 4 caractères, observe tout le labyrinthe en Canvas 2D
            et pose le doigt géant.
          </p>
          <a class="btn btn-primary" href="?mode=mobile">Créer la partie (Mobile)</a>
        </article>

        <article class="card">
          <span class="badge badge-ok">Client · WebXR</span>
          <h2>Jouer en VR</h2>
          <p>
            Rejoins la partie avec le code à 4 caractères sur Meta Quest Browser (WebXR) ou un
            navigateur compatible.
          </p>
          <a class="btn btn-success" href="?mode=vr">Rejoindre en VR</a>
        </article>

        <article class="card">
          <span class="badge">Sans casque</span>
          <h2>Simulateur Bureau</h2>
          <p>
            Même moteur de simulation et même réseau P2P que le casque, piloté au clavier/souris
            (WASD/ZQSD, souris, <code>C</code> pour s’accroupir).
          </p>
          <a class="btn" href="?mode=sim">Ouvrir le simulateur</a>
        </article>
      </section>
    </main>
  `;
}

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Conteneur #app introuvable.');

  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode');
  const code = params.get('code') ?? '';

  if (mode === 'mobile') {
    new MobileApp(root);
    return;
  }
  if (mode === 'sim') {
    new VrApp(root, 'sim', code);
    return;
  }
  if (mode === 'vr') {
    new VrApp(root, 'vr', code);
    return;
  }

  renderLanding(root);
}

bootstrap();
