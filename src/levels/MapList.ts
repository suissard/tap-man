import { parseSeedText, type MapCategory } from '../sessionPolicy.ts';
import { MAX_LEVEL } from '../sim/constants.ts';
import { listSeeds, rateSeed, type SeedRating } from '../sim/difficulty.ts';
import { contentFromSeed, type LevelContent } from '../sim/level.ts';
import { createMapThumbnail } from './mapThumbnail.ts';

export const MAP_CATEGORY_LABELS: Readonly<Record<MapCategory, string>> = {
  classic: 'Cartes classiques',
  custom: 'Cartes personnalisées',
};

export interface MapListOptions {
  category: MapCategory;
  /** Niveau de difficulté montré d'abord dans les cartes classiques. */
  level: number;
  onPickSeed: (seed: number) => void;
  onRandom: (level: number) => void;
  /** La catégorie ou le niveau affiché a changé. */
  onBrowse?: (category: MapCategory, level: number) => void;
}

export function formatDifficulty({ difficulty, measured }: SeedRating): string {
  return `Difficulté ${measured ? 'mesurée' : 'estimée'} : ${difficulty} sur 100`;
}

/** Vignette cliquable d'une carte, classique ou personnalisée. */
export function createMapTile(
  content: LevelContent,
  name: string,
  detail: string,
  onPick: () => void,
): HTMLButtonElement {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'map-tile';
  tile.setAttribute('aria-pressed', 'false');
  const nameEl = document.createElement('strong');
  nameEl.textContent = name;
  const detailEl = document.createElement('span');
  detailEl.textContent = detail;
  tile.append(createMapThumbnail(content), nameEl, detailEl);
  tile.addEventListener('click', onPick);
  return tile;
}

/**
 * Liste des cartes en deux catégories, commune au menu de l'accueil et au salon du mobile :
 * les graines du catalogue, par niveau, et les cartes personnalisées, dont l'hôte de la liste
 * remplit lui-même le panneau (`customEl`).
 */
export class MapList {
  readonly customEl: HTMLElement;
  /** Bas du panneau classique, pour les actions sur la carte choisie. */
  readonly classicEl: HTMLElement;
  private readonly root: HTMLElement;
  private readonly options: MapListOptions;
  private readonly gridEl: HTMLElement;
  private readonly seedEl: HTMLInputElement;
  private category: MapCategory;
  private level: number;
  private shownLevel = 0;
  private selected: number | null = null;

  constructor(root: HTMLElement, options: MapListOptions) {
    this.root = root;
    this.options = options;
    this.category = options.category;
    this.level = Math.max(1, Math.min(MAX_LEVEL, options.level));
    const tabs = (Object.keys(MAP_CATEGORY_LABELS) as MapCategory[]).map(
      (id) => `<button class="btn map-tab" type="button" data-category="${id}">${MAP_CATEGORY_LABELS[id]}</button>`,
    );
    const levels = Array.from(
      { length: MAX_LEVEL },
      (_, i) => `<button class="btn btn-small" type="button" data-level="${i + 1}">Niveau ${i + 1}</button>`,
    );
    root.classList.add('map-list');
    root.innerHTML = `
      <div class="map-tabs" role="group" aria-label="Catégorie de cartes">${tabs.join('')}</div>
      <section class="map-panel" data-panel="classic">
        <div class="map-levels" role="group" aria-label="Niveau de difficulté">${levels.join('')}</div>
        <div class="map-tools">
          <button class="btn btn-small" type="button" data-random>Au hasard</button>
          <label class="ai-level">Carte n°
            <input class="ai-select seed-input" data-seed-input type="text" inputmode="numeric" maxlength="10" autocomplete="off" />
          </label>
        </div>
        <div class="map-grid" data-grid></div>
      </section>
      <section class="map-panel" data-panel="custom"></section>
    `;
    this.classicEl = this.find('[data-panel="classic"]');
    this.customEl = this.find('[data-panel="custom"]');
    this.gridEl = this.find('[data-grid]');
    this.seedEl = this.find<HTMLInputElement>('[data-seed-input]');

    for (const tab of root.querySelectorAll<HTMLElement>('[data-category]')) {
      tab.addEventListener('click', () => this.browse(tab.dataset.category as MapCategory, this.level));
    }
    for (const button of root.querySelectorAll<HTMLElement>('[data-level]')) {
      button.addEventListener('click', () => this.browse(this.category, Number(button.dataset.level)));
    }
    this.find('[data-random]').addEventListener('click', () => options.onRandom(this.level));
    this.seedEl.addEventListener('change', () => {
      const seed = parseSeedText(this.seedEl.value);
      if (seed === null) this.seedEl.value = this.selected === null ? '' : String(this.selected);
      else options.onPickSeed(seed);
    });
    this.render();
  }

  /** Montre une catégorie et un niveau sans prévenir l'hôte de la liste. */
  show(category: MapCategory, level: number): void {
    this.category = category;
    this.level = Math.max(1, Math.min(MAX_LEVEL, level));
    this.render();
  }

  /** Met une carte classique en évidence, même hors du catalogue ; `null` : aucune. */
  select(seed: number | null): void {
    this.selected = seed;
    this.seedEl.value = seed === null ? '' : String(seed);
    this.markSelected();
  }

  private browse(category: MapCategory, level: number): void {
    this.show(category, level);
    this.options.onBrowse?.(category, level);
  }

  private find<T extends HTMLElement = HTMLElement>(selector: string): T {
    const found = this.root.querySelector<T>(selector);
    if (!found) throw new Error(`Élément introuvable : ${selector}`);
    return found;
  }

  private render(): void {
    const press = (selector: string, isOn: (button: HTMLElement) => boolean): void => {
      for (const button of this.root.querySelectorAll<HTMLElement>(selector)) {
        button.setAttribute('aria-pressed', String(isOn(button)));
      }
    };
    press('[data-category]', (tab) => tab.dataset.category === this.category);
    press('[data-level]', (button) => Number(button.dataset.level) === this.level);
    this.classicEl.classList.toggle('hidden', this.category !== 'classic');
    this.customEl.classList.toggle('hidden', this.category !== 'custom');
    if (this.category === 'classic' && this.shownLevel !== this.level) {
      this.shownLevel = this.level;
      this.gridEl.replaceChildren(...listSeeds(this.level).map((seed) => {
        const tile = createMapTile(
          contentFromSeed(seed), `n° ${seed}`, `Difficulté ${rateSeed(seed).difficulty}`,
          () => this.options.onPickSeed(seed),
        );
        tile.dataset.seed = String(seed);
        return tile;
      }));
      this.gridEl.scrollTop = 0;
    }
    this.markSelected();
  }

  private markSelected(): void {
    for (const tile of this.gridEl.querySelectorAll<HTMLElement>('[data-seed]')) {
      tile.setAttribute('aria-pressed', String(tile.dataset.seed === String(this.selected)));
    }
  }
}
