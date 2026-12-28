import { isAiSkillName, type AiSkillName } from '../ai/skill.ts';
import { renderAiSkillSelect } from '../mobile/mobileTemplate.ts';
import { DESKTOP_SESSION_PARAM, DESKTOP_SESSION_VALUE, buildModeUrl } from '../sessionPolicy.ts';
import { rateLevel } from '../sim/difficulty.ts';
import { checkLevel } from '../sim/levelCheck.ts';
import { UNNAMED_LEVEL, isBaseOutdated, isOverlay, resolveLevel } from '../sim/levelFormat.ts';
import { downloadLevel } from './levelFiles.ts';
import {
  deletePlayerLevel,
  importLevelText,
  listGameLevels,
  listPlayerLevels,
  type StoredLevel,
} from './levelStore.ts';

export interface LevelsOptions {
  desktopSession: boolean;
  /** Message affiché en haut, par exemple après un lien vers un niveau injouable. */
  notice?: string;
  /** Niveaux fournis avec le jeu ; par défaut ceux de `src/levels/game/`. */
  gameLevels?: readonly StoredLevel[];
}

/** Ce que l'on montre d'un niveau dans la liste. */
export interface LevelSummary {
  name: string;
  playable: boolean;
  /** Premier problème bloquant d'un brouillon. */
  firstError: string | null;
  rating: { level: number; difficulty: number } | null;
  outdated: boolean;
  shape: string;
}

export function summarizeLevel({ level }: StoredLevel): LevelSummary {
  const content = resolveLevel(level);
  const firstError = checkLevel(content).find(({ severity }) => severity === 'error')?.message ?? null;
  const playable = firstError === null;
  const rating = playable ? rateLevel(level) : null;
  return {
    name: level.name || UNNAMED_LEVEL,
    playable,
    firstError,
    rating: rating ? { level: rating.level, difficulty: rating.difficulty } : null,
    outdated: isBaseOutdated(level),
    shape: isOverlay(level)
      ? `Retouche de la carte ${level.seed}`
      : `Niveau complet de ${content.cols} × ${content.rows} cases`,
  };
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

/**
 * Menu des niveaux personnalisés : ceux du joueur et ceux fournis avec le jeu. Il ne touche
 * jamais à la progression des cartes du jeu ; une partie lancée d'ici rejoue le même niveau.
 */
export class LevelsApp {
  private readonly root: HTMLElement;
  private readonly desktopSession: boolean;
  private readonly gameLevels: readonly StoredLevel[];
  private readonly aiEl: HTMLSelectElement;

  constructor(root: HTMLElement, options: LevelsOptions) {
    this.root = root;
    this.desktopSession = options.desktopSession;
    this.gameLevels = options.gameLevels ?? listGameLevels();
    const home = this.desktopSession ? `./?${DESKTOP_SESSION_PARAM}=${DESKTOP_SESSION_VALUE}` : './';

    root.innerHTML = `
      <main class="levels">
        <header class="levels-bar">
          <a class="btn btn-small" id="levels-home" href="${home}">Accueil</a>
          <h1>Mes niveaux</h1>
        </header>

        <p class="banner levels-notice hidden" id="levels-notice" role="alert"></p>

        <section class="card levels-tools">
          <p>
            Les niveaux créés dans l’éditeur ou importés. Ils se jouent à part : les cartes
            du jeu et leur progression ne changent pas.
          </p>
          <div class="row">
            <label class="ai-level">Niveau de l’IA ${renderAiSkillSelect('levels-ai-skill')}</label>
            <a class="btn btn-primary" id="levels-new" href="${buildModeUrl('edit', { desktopSession: this.desktopSession })}">Nouveau niveau</a>
            <button class="btn" id="levels-import" type="button">Importer des JSON</button>
            <input class="hidden" id="levels-file" type="file" accept=".json,application/json" multiple />
          </div>
          <p class="levels-status" id="levels-status" role="status"></p>
        </section>

        <section class="levels-section">
          <h2>Créés sur cet appareil</h2>
          <ul class="levels-list" id="levels-player"></ul>
        </section>

        <section class="levels-section" id="levels-game-section">
          <h2>Fournis avec le jeu</h2>
          <ul class="levels-list" id="levels-game"></ul>
        </section>
      </main>
    `;

    this.aiEl = this.el<HTMLSelectElement>('levels-ai-skill');
    this.aiEl.addEventListener('change', () => this.render());
    const fileEl = this.el<HTMLInputElement>('levels-file');
    this.el('levels-import').addEventListener('click', () => fileEl.click());
    fileEl.addEventListener('change', () => {
      const files = Array.from(fileEl.files ?? []);
      fileEl.value = '';
      void Promise.all(files.map((file) => file.text())).then((texts) => this.importTexts(texts));
    });

    const notice = this.el('levels-notice');
    notice.textContent = options.notice ?? '';
    notice.classList.toggle('hidden', !options.notice);
    this.render();
  }

  private el<T extends HTMLElement = HTMLElement>(id: string): T {
    const found = this.root.querySelector<T>(`#${id}`);
    if (!found) throw new Error(`Élément introuvable : ${id}`);
    return found;
  }

  private get aiSkill(): AiSkillName {
    return isAiSkillName(this.aiEl.value) ? this.aiEl.value : 'normal';
  }

  /** Ajoute chaque fichier aux niveaux du joueur et dit ce qui a été refusé. */
  importTexts(texts: readonly string[]): void {
    const refused: string[] = [];
    let added = 0;
    texts.forEach((text, index) => {
      const result = importLevelText(text);
      if (result.ok) added += 1;
      else refused.push(texts.length > 1 ? `Fichier ${index + 1} : ${result.reason}` : result.reason);
    });
    const parts = [];
    if (added > 0) parts.push(added > 1 ? `${added} niveaux importés.` : 'Niveau importé.');
    if (refused.length > 0) parts.push(`Import impossible. ${refused.join(' ')}`);
    const status = this.el('levels-status');
    status.textContent = parts.join(' ');
    status.classList.toggle('error', refused.length > 0);
    this.render();
  }

  private render(): void {
    const players = listPlayerLevels();
    const playerEl = this.el('levels-player');
    if (players.length === 0) {
      playerEl.replaceChildren(
        make('li', 'levels-empty', 'Aucun pour l’instant : créez un niveau ou importez un fichier JSON.'),
      );
    } else {
      playerEl.replaceChildren(...players.map((stored) => this.renderItem(stored)));
    }
    this.el('levels-game').replaceChildren(...this.gameLevels.map((stored) => this.renderItem(stored)));
    this.el('levels-game-section').classList.toggle('hidden', this.gameLevels.length === 0);
  }

  private renderItem(stored: StoredLevel): HTMLLIElement {
    const { id, readonly, savedAtMs } = stored;
    const summary = summarizeLevel(stored);
    const item = make('li', 'card level-item');
    item.dataset.levelId = id;

    const head = make('div', 'level-head');
    head.append(make('h3', '', summary.name));
    head.append(summary.playable
      ? make('span', 'badge badge-ok', 'Jouable')
      : make('span', 'badge badge-err', 'Brouillon'));
    if (summary.outdated) head.append(make('span', 'badge badge-warn', 'Carte d’origine changée'));
    item.append(head);

    const facts = [summary.shape];
    if (summary.rating) facts.push(`niveau ${summary.rating.level} · difficulté estimée ${summary.rating.difficulty} sur 100`);
    if (savedAtMs) facts.push(`modifié le ${formatDate(savedAtMs)}`);
    item.append(make('p', 'level-facts', facts.join(' · ')));
    if (summary.firstError) item.append(make('p', 'level-error', `À corriger dans l’éditeur : ${summary.firstError}`));

    const actions = make('div', 'row level-actions');
    if (summary.playable) {
      const common = { custom: id, desktopSession: this.desktopSession };
      actions.append(
        this.link('Tenir la carte (IA)', buildModeUrl('mobile', { ...common, ai: this.aiSkill }), 'mobile-ai', 'btn-primary'),
        this.link('Courir (IA)', buildModeUrl('play', { ...common, ai: this.aiSkill }), 'play-ai', 'btn-success'),
        this.link('À deux : créer la partie', buildModeUrl('mobile', common), 'mobile'),
      );
    }
    actions.append(
      this.link(
        readonly ? 'Copier dans l’éditeur' : 'Éditer',
        buildModeUrl('edit', { custom: id, desktopSession: this.desktopSession }),
        'edit',
      ),
    );
    const exportBtn = make('button', 'btn btn-small', 'Exporter');
    exportBtn.type = 'button';
    exportBtn.dataset.action = 'export';
    exportBtn.addEventListener('click', () => downloadLevel(stored.level));
    actions.append(exportBtn);
    if (!readonly) actions.append(this.createDeleteButton(id));
    item.append(actions);
    return item;
  }

  private link(text: string, href: string, action: string, variant = ''): HTMLAnchorElement {
    const link = make('a', `btn btn-small ${variant}`.trim(), text);
    link.href = href;
    link.dataset.action = action;
    return link;
  }

  /** Une suppression ne s'annule pas : le bouton demande un second appui. */
  private createDeleteButton(id: string): HTMLButtonElement {
    const button = make('button', 'btn btn-small', 'Supprimer');
    button.type = 'button';
    button.dataset.action = 'delete';
    let armed = false;
    button.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        button.textContent = 'Confirmer ?';
        button.classList.add('btn-danger');
        return;
      }
      const status = this.el('levels-status');
      const deleted = deletePlayerLevel(id);
      status.textContent = deleted ? 'Niveau supprimé.' : 'Suppression refusée par le navigateur.';
      status.classList.toggle('error', !deleted);
      this.render();
    });
    return button;
  }
}
