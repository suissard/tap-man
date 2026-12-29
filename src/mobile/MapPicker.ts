import { MapList, createMapTile } from '../levels/MapList.ts';
import { listPlayableLevels, type StoredLevel } from '../levels/levelStore.ts';
import { getSeedLevel, rateLevel } from '../sim/difficulty.ts';
import { UNNAMED_LEVEL, resolveLevel } from '../sim/levelFormat.ts';

export interface MapPickerOptions {
  overlayEl: HTMLElement;
  onPickSeed: (seed: number) => void;
  onRandom: (level: number) => void;
  onPickLevel: (stored: StoredLevel) => void;
}

/** Choix de la carte depuis le salon : la liste à deux catégories, dans une fenêtre. */
export class MapPicker {
  private readonly overlayEl: HTMLElement;
  private readonly options: MapPickerOptions;
  private list: MapList | null = null;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.close();
  };
  private readonly onBackdropClick = (event: MouseEvent): void => {
    if (event.target === this.overlayEl) this.close();
  };

  constructor(options: MapPickerOptions) {
    this.options = options;
    this.overlayEl = options.overlayEl;
    this.overlayEl.addEventListener('click', this.onBackdropClick);
    document.addEventListener('keydown', this.onKeyDown);
  }

  destroy(): void {
    this.overlayEl.removeEventListener('click', this.onBackdropClick);
    document.removeEventListener('keydown', this.onKeyDown);
  }

  isOpen(): boolean {
    return !this.overlayEl.classList.contains('hidden');
  }

  /** S'ouvre sur la carte en cours. */
  open(current: { seed: number; customId: string | null }): void {
    const list = this.list ?? this.build();
    this.list = list;
    this.renderCustom(list, current.customId);
    list.show(current.customId === null ? 'classic' : 'custom', getSeedLevel(current.seed));
    list.select(current.customId === null ? current.seed : null);
    this.overlayEl.classList.remove('hidden');
    this.overlayEl.querySelector('.map-tile[aria-pressed="true"]')?.scrollIntoView?.({ block: 'center' });
  }

  close(): void {
    this.overlayEl.classList.add('hidden');
  }

  private build(): MapList {
    this.overlayEl.innerHTML = `
      <div class="modal map-modal">
        <div class="map-modal-head">
          <h2 id="map-picker-title">Choisir une carte</h2>
          <button class="btn btn-small" id="btn-map-close" type="button">Fermer</button>
        </div>
        <div id="map-picker-list"></div>
      </div>
    `;
    this.overlayEl.querySelector('#btn-map-close')?.addEventListener('click', () => this.close());
    const listEl = this.overlayEl.querySelector<HTMLElement>('#map-picker-list');
    if (!listEl) throw new Error('Liste des cartes introuvable.');
    return new MapList(listEl, {
      category: 'classic',
      level: 1,
      onPickSeed: (seed) => this.finish(() => this.options.onPickSeed(seed)),
      onRandom: (level) => this.finish(() => this.options.onRandom(level)),
    });
  }

  private finish(action: () => void): void {
    this.close();
    action();
  }

  private renderCustom({ customEl }: MapList, currentId: string | null): void {
    const levels = listPlayableLevels();
    if (levels.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = 'Aucune carte jouable pour l’instant. Créez-en une dans l’éditeur, depuis l’accueil.';
      customEl.replaceChildren(empty);
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'map-grid';
    grid.append(...levels.map((stored) => {
      const { id, level, readonly } = stored;
      const tile = createMapTile(
        resolveLevel(level),
        level.name || UNNAMED_LEVEL,
        `Niveau ${rateLevel(level).level} (estimé)${readonly ? ' · fournie avec le jeu' : ''}`,
        () => this.finish(() => this.options.onPickLevel(stored)),
      );
      tile.dataset.levelId = id;
      tile.setAttribute('aria-pressed', String(id === currentId));
      return tile;
    }));
    customEl.replaceChildren(grid);
  }
}
