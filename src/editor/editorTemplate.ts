import { GHOST_SPEED_CONTROLS } from '../mobile/TuningPanel.ts';
import { MAX_LEVEL_NAME_LENGTH } from '../sim/levelFormat.ts';
import { INCIDENT_LABELS } from '../sim/gadgets.ts';
import type { GhostKind, IncidentKind } from '../sim/types.ts';
import type { EditorTool } from './editorTools.ts';

export const TOOLS: readonly { id: EditorTool; label: string; hint: string }[] = [
  { id: 'wall', label: 'Murs', hint: 'Glissez pour murer ou ouvrir des cases.' },
  { id: 'pellet', label: 'Pastilles', hint: 'Glissez pour poser ou enlever des pastilles.' },
  { id: 'ghost', label: 'Fantômes', hint: 'Touchez le sol pour poser un fantôme, touchez-le encore pour le retirer.' },
  { id: 'spawn', label: 'Départ', hint: 'Touchez la case où commence le coureur.' },
  { id: 'exit', label: 'Sortie', hint: 'Touchez la case de la sortie.' },
  { id: 'slider', label: 'Mur coulissant', hint: 'Touchez un mur. Encore : autre direction, puis retrait.' },
  { id: 'vault', label: 'Porte à code', hint: 'Touchez le fond d’une impasse. Touchez la porte pour la retirer.' },
  { id: 'gate', label: 'Double interrupteur', hint: 'Touchez le fond d’une impasse : porte, levier et dalle se posent ensemble.' },
  { id: 'lever', label: 'Levier', hint: 'Touchez une case à côté d’un mur pour y déplacer le levier.' },
  { id: 'slab', label: 'Dalle', hint: 'Touchez la case où déplacer la dalle.' },
  { id: 'crank', label: 'Manivelle', hint: 'Touchez une case à côté d’un mur. Encore : autre mur, puis retrait.' },
  { id: 'breaker', label: 'Disjoncteur', hint: 'Touchez une case à côté d’un mur. Encore : autre mur, puis retrait.' },
  { id: 'restore', label: 'Gomme', hint: 'Glissez pour revenir à la carte d’origine, case par case.' },
];

export const GHOST_NAMES = GHOST_SPEED_CONTROLS.filter(({ key }) => key !== 'power') as readonly {
  key: GhostKind;
  label: string;
}[];

const SIZES = [9, 11, 13, 15, 17, 19, 21];

const sizeOptions = SIZES.map(
  (size) => `<option value="${size}"${size === 13 ? ' selected' : ''}>${size}</option>`,
).join('');

export function renderEditorTemplate(): string {
  const tools = TOOLS.map(
    ({ id, label }) =>
      `<button class="btn btn-small editor-tool" type="button" data-tool="${id}">${label}</button>`,
  ).join('');
  const ghosts = GHOST_NAMES.map(({ key, label }) => `<option value="${key}">${label}</option>`).join('');
  const incidents = (Object.keys(INCIDENT_LABELS) as IncidentKind[]).map(
    (kind) =>
      `<label class="editor-check"><input type="checkbox" data-incident="${kind}" /> ${INCIDENT_LABELS[kind]}</label>`,
  ).join('');

  return `
    <main class="editor">
      <header class="editor-bar">
        <a class="btn btn-small" id="editor-home" href="./">Accueil</a>
        <a class="btn btn-small" id="editor-menu" href="?mode=levels&amp;cat=perso">Mes cartes</a>
        <label class="editor-name">
          <span class="sr-only">Nom du niveau</span>
          <input class="ai-select" id="editor-name" type="text" maxlength="${MAX_LEVEL_NAME_LENGTH}" autocomplete="off" placeholder="Nom du niveau" />
        </label>
        <button class="btn btn-small" id="editor-undo" type="button">Annuler</button>
        <button class="btn btn-small" id="editor-redo" type="button">Rétablir</button>
        <span class="editor-saved" id="editor-saved" role="status"></span>
      </header>

      <div class="editor-stage"><canvas class="editor-canvas" id="editor-canvas"></canvas></div>

      <div class="editor-panel">
        <section class="editor-tools" id="editor-tools" aria-label="Outils">${tools}</section>
        <p class="editor-hint" id="editor-hint" role="status"></p>
        <label class="ai-level hidden" id="editor-ghost-field">Fantôme
          <select class="ai-select" id="editor-ghost">${ghosts}</select>
        </label>

        <section class="editor-section">
          <h2>Jouer ce niveau</h2>
          <ul class="editor-issues" id="editor-issues"></ul>
          <p id="editor-rating"></p>
          <div class="editor-actions" id="editor-play">
            <a class="btn btn-primary" data-play="mobile-ai">Tenir la carte, avec une IA</a>
            <a class="btn btn-success" data-play="play-ai">Courir, avec une IA</a>
            <a class="btn" data-play="mobile">Jouer à deux</a>
          </div>
        </section>

        <section class="editor-section">
          <h2>Carte d’origine</h2>
          <p id="editor-base"></p>
          <label class="editor-check" id="editor-show-field"><input type="checkbox" id="editor-show" checked /> Montrer mes modifications</label>
          <div class="editor-actions">
            <label class="ai-level">Carte n°
              <input class="ai-select seed-input" id="editor-seed" type="text" inputmode="numeric" maxlength="10" autocomplete="off" />
            </label>
            <button class="btn" id="editor-random" type="button">Au hasard</button>
          </div>
          <div class="editor-actions">
            <label class="ai-level">Taille
              <select class="ai-select" id="editor-cols" aria-label="Largeur">${sizeOptions}</select>
              ×
              <select class="ai-select" id="editor-rows" aria-label="Hauteur">${sizeOptions}</select>
            </label>
            <button class="btn" id="editor-blank" type="button">Page blanche</button>
          </div>
          <button class="btn" id="editor-detach" type="button">Rendre indépendant de la carte</button>
        </section>

        <section class="editor-section">
          <h2>Pannes possibles</h2>
          ${incidents}
        </section>

        <section class="editor-section">
          <h2>Mes niveaux</h2>
          <ul class="editor-levels" id="editor-levels"></ul>
          <div class="editor-actions">
            <button class="btn" id="editor-new" type="button">Nouveau niveau</button>
            <button class="btn" id="editor-export" type="button">Exporter en JSON</button>
            <button class="btn" id="editor-import" type="button">Importer un JSON</button>
            <input class="hidden" id="editor-file" type="file" accept=".json,application/json" />
          </div>
        </section>
      </div>
    </main>
  `;
}
