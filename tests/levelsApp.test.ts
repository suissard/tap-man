// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listSeeds } from '../src/sim/difficulty.ts';
import { LevelsApp, summarizeLevel } from '../src/levels/LevelsApp.ts';
import {
  LEVELS_STORAGE_KEY,
  importLevelText,
  listPlayerLevels,
  readGameLevels,
  savePlayerLevel,
} from '../src/levels/levelStore.ts';
import { buildModeUrl, parseMapCategory } from '../src/sessionPolicy.ts';
import { contentFromSeed, createBlankContent } from '../src/sim/level.ts';
import { packFull, packOverlay, stringifyLevel } from '../src/sim/levelFormat.ts';

const makeLevel = (name: string, seed = 7): ReturnType<typeof packOverlay> => {
  const base = contentFromSeed(seed);
  return packOverlay(name, base, { ...base, pellets: base.pellets.slice(1) });
};
const draft = (): ReturnType<typeof packFull> => packFull('Brouillon', createBlankContent(13, 13, 1));

let root: HTMLElement;

const item = (id: string): HTMLElement | null => root.querySelector(`[data-level-id="${id}"]`);
const action = (id: string, name: string): HTMLElement | null =>
  item(id)?.querySelector<HTMLElement>(`[data-action="${name}"]`) ?? null;
const href = (id: string, name: string): URLSearchParams =>
  new URLSearchParams((action(id, name) as HTMLAnchorElement).getAttribute('href') ?? '');
const status = (): string => root.querySelector('#levels-status')?.textContent ?? '';

beforeEach(() => {
  localStorage.clear();
  root = document.createElement('div');
  document.body.replaceChildren(root);
});
afterEach(() => vi.restoreAllMocks());

describe('Import d’un fichier', () => {
  it('ajoute le niveau sous un nouvel identifiant, sans écraser l’existant', () => {
    const text = stringifyLevel(makeLevel('Importé'));
    const first = importLevelText(text, localStorage, 5);
    const second = importLevelText(text, localStorage, 6);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.entry.id).not.toBe(second.entry.id);
    expect(listPlayerLevels().map(({ level, savedAtMs }) => [level.name, savedAtMs])).toEqual([
      ['Importé', 6],
      ['Importé', 5],
    ]);
  });

  it('refuse un fichier illisible ou un stockage plein, avec une raison', () => {
    const bad = importLevelText('{"format":"autre"}', localStorage);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason.length).toBeGreaterThan(5);
    expect(localStorage.getItem(LEVELS_STORAGE_KEY)).toBeNull();
    const full = { getItem: () => null, setItem: () => { throw new Error('plein'); } };
    const refused = importLevelText(stringifyLevel(makeLevel('Un')), full);
    expect(refused).toMatchObject({ ok: false });
  });
});

describe('Résumé d’un niveau', () => {
  it('donne la difficulté d’un niveau jouable, et le problème d’un brouillon', () => {
    expect(summarizeLevel({ id: 'a', level: makeLevel('Bon'), readonly: false })).toMatchObject({
      name: 'Bon', playable: true, firstError: null, outdated: false, shape: 'Retouche de la carte 7',
    });
    const summary = summarizeLevel({ id: 'b', level: draft(), readonly: false });
    expect(summary).toMatchObject({ playable: false, rating: null, shape: 'Niveau complet de 13 × 13 cases' });
    expect(summary.firstError).toBeTruthy();
  });
});

describe('Menu des niveaux personnalisés', () => {
  it('liste les niveaux du joueur, du plus récent au plus ancien, puis ceux du jeu', () => {
    savePlayerLevel('ancien', makeLevel('Ancien'), localStorage, 1);
    savePlayerLevel('recent', makeLevel('Récent', 9), localStorage, 2);
    const gameLevels = readGameLevels({ './game/01-couloir.json': makeLevel('Couloir', 11) });
    new LevelsApp(root, { desktopSession: false, gameLevels });

    const names = (list: string) =>
      Array.from(root.querySelectorAll(`#${list} h3`), (title) => title.textContent);
    expect(names('levels-player')).toEqual(['Récent', 'Ancien']);
    expect(names('levels-game')).toEqual(['Couloir']);
    expect(item('ancien')?.textContent).toContain('Jouable');
    expect(item('ancien')?.textContent).toMatch(/difficulté estimée \d+ sur 100/);
  });

  it('cache la section du jeu quand elle est vide et invite à créer un niveau', () => {
    new LevelsApp(root, { desktopSession: false, gameLevels: [] });
    expect(root.querySelector('#levels-game-section')?.classList.contains('hidden')).toBe(true);
    expect(root.querySelector('#levels-player')?.textContent).toContain('Aucun');
  });

  it('lance un niveau jouable seul ou à deux, au niveau d’IA choisi', () => {
    savePlayerLevel('ok', makeLevel('Bon'));
    new LevelsApp(root, { desktopSession: true, gameLevels: [] });

    expect(Object.fromEntries(href('ok', 'mobile-ai'))).toEqual({ mode: 'mobile', ai: 'normal', custom: 'ok', desktop: '1' });
    expect(Object.fromEntries(href('ok', 'play-ai'))).toMatchObject({ mode: 'play', custom: 'ok' });
    expect(href('ok', 'mobile').get('ai')).toBeNull();
    // Jamais de numéro de carte : la progression normale n'est pas concernée.
    expect(href('ok', 'mobile-ai').has('seed')).toBe(false);

    const skill = root.querySelector<HTMLSelectElement>('#levels-ai-skill');
    if (!skill) throw new Error('liste absente');
    skill.value = 'expert';
    skill.dispatchEvent(new Event('change'));
    expect(href('ok', 'play-ai').get('ai')).toBe('expert');
  });

  it('ne propose qu’à éditer un brouillon, en disant ce qui manque', () => {
    savePlayerLevel('vide', draft());
    new LevelsApp(root, { desktopSession: false, gameLevels: [] });
    expect(item('vide')?.textContent).toContain('Brouillon');
    expect(item('vide')?.querySelector('.level-error')?.textContent).toContain('À corriger');
    expect(action('vide', 'mobile-ai')).toBeNull();
    expect(Object.fromEntries(href('vide', 'edit'))).toEqual({ mode: 'edit', custom: 'vide' });
  });

  it('copie un niveau du jeu dans l’éditeur, sans pouvoir le supprimer', () => {
    const gameLevels = readGameLevels({ './game/01-couloir.json': makeLevel('Couloir', 11) });
    new LevelsApp(root, { desktopSession: false, gameLevels });
    expect(action('jeu-01-couloir', 'edit')?.textContent).toBe('Copier dans l’éditeur');
    expect(action('jeu-01-couloir', 'delete')).toBeNull();
    expect(action('jeu-01-couloir', 'mobile-ai')).not.toBeNull();
  });

  it('supprime après confirmation seulement', () => {
    savePlayerLevel('a', makeLevel('Un'));
    savePlayerLevel('b', makeLevel('Deux'));
    new LevelsApp(root, { desktopSession: false, gameLevels: [] });

    action('a', 'delete')?.click();
    expect(action('a', 'delete')?.textContent).toBe('Confirmer ?');
    expect(listPlayerLevels()).toHaveLength(2);
    action('a', 'delete')?.click();
    expect(item('a')).toBeNull();
    expect(listPlayerLevels().map(({ id }) => id)).toEqual(['b']);
    expect(status()).toBe('Niveau supprimé.');
  });

  it('exporte le fichier JSON sous un nom prêt pour src/levels/game/', () => {
    savePlayerLevel('a', makeLevel('Mon Niveau'));
    new LevelsApp(root, { desktopSession: false, gameLevels: [] });
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return 'blob:niveau';
    });
    let download = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      download = this.download;
    });
    action('a', 'export')?.click();
    expect(download).toBe('mon-niveau.json');
    expect(blobs).toHaveLength(1);
  });

  it('importe plusieurs fichiers et dit lesquels sont refusés', () => {
    const app = new LevelsApp(root, { desktopSession: false, gameLevels: [] });
    app.importTexts([stringifyLevel(makeLevel('Un')), 'pas du json', stringifyLevel(makeLevel('Deux', 9))]);
    expect(listPlayerLevels().map(({ level }) => level.name).sort()).toEqual(['Deux', 'Un']);
    expect(root.querySelectorAll('#levels-player .level-item')).toHaveLength(2);
    expect(status()).toMatch(/^2 niveaux importés\. Import impossible\. Fichier 2 : /);
    expect(root.querySelector('#levels-status')?.classList.contains('error')).toBe(true);
  });

  it('n’écrit rien d’autre que les niveaux du joueur', () => {
    savePlayerLevel('a', makeLevel('Un'));
    const app = new LevelsApp(root, { desktopSession: false, gameLevels: [] });
    app.importTexts([stringifyLevel(makeLevel('Deux'))]);
    action('a', 'delete')?.click();
    action('a', 'delete')?.click();
    expect(Object.keys(localStorage)).toEqual([LEVELS_STORAGE_KEY]);
  });

  it('affiche le message d’un lien vers un niveau injouable', () => {
    new LevelsApp(root, { desktopSession: false, gameLevels: [], notice: 'Ce niveau n’existe pas sur cet appareil.' });
    const notice = root.querySelector('#levels-notice');
    expect(notice?.textContent).toBe('Ce niveau n’existe pas sur cet appareil.');
    expect(notice?.classList.contains('hidden')).toBe(false);
  });
});

describe('Catégories de cartes', () => {
  const get = (selector: string): HTMLElement => {
    const found = root.querySelector<HTMLElement>(selector);
    if (!found) throw new Error(`${selector} introuvable`);
    return found;
  };
  const isShown = (panel: string): boolean => !get(`[data-panel="${panel}"]`).classList.contains('hidden');
  const seeds = (): number[] =>
    Array.from(root.querySelectorAll<HTMLElement>('[data-seed]'), (tile) => Number(tile.dataset.seed));
  const choice = (name: string): string[][] =>
    [...new URLSearchParams(get(`#levels-choice [data-action="${name}"]`).getAttribute('href') ?? '')];

  beforeEach(() => window.history.replaceState(null, '', '/?mode=levels'));

  it('montre d’abord les cartes classiques, puis toutes celles du niveau choisi', () => {
    new LevelsApp(root, { desktopSession: false, gameLevels: [] });
    expect([isShown('classic'), isShown('custom')]).toEqual([true, false]);
    expect(seeds()).toEqual(listSeeds(1));
    get('[data-level="5"]').click();
    expect(seeds()).toEqual(listSeeds(5));
  });

  it('garde la catégorie et le niveau dans l’adresse', () => {
    new LevelsApp(root, { desktopSession: true, gameLevels: [] });
    get('[data-level="3"]').click();
    get('[data-category="custom"]').click();
    expect(isShown('custom')).toBe(true);
    const params = new URLSearchParams(window.location.search);
    expect(Object.fromEntries(params)).toEqual({ mode: 'levels', cat: 'perso', level: '3', desktop: '1' });
    expect(parseMapCategory(params)).toBe('custom');
    expect(parseMapCategory(new URLSearchParams(buildModeUrl('levels')))).toBe('classic');
  });

  it('propose de jouer ou de retoucher la carte classique choisie', () => {
    new LevelsApp(root, { desktopSession: false, gameLevels: [], level: 2 });
    expect(get('#levels-choice').classList.contains('hidden')).toBe(true);
    const [seed] = seeds();
    get(`[data-seed="${seed}"]`).click();
    expect(get(`[data-seed="${seed}"]`).getAttribute('aria-pressed')).toBe('true');
    expect(get('#levels-choice').textContent).toContain(`Carte ${seed} · niveau 2`);
    expect(choice('mobile-ai')).toEqual([['mode', 'mobile'], ['ai', 'normal'], ['seed', String(seed)]]);
    expect(choice('mobile')).toEqual([['mode', 'mobile'], ['seed', String(seed)]]);
    expect(choice('edit')).toEqual([['mode', 'edit'], ['seed', String(seed)]]);
  });

  it('accepte un numéro hors du catalogue et tire une carte au hasard dans le niveau', () => {
    new LevelsApp(root, { desktopSession: false, gameLevels: [], level: 4 });
    const input = get('[data-seed-input]') as HTMLInputElement;
    input.value = '4000000000';
    input.dispatchEvent(new Event('change'));
    expect(get('#levels-choice').textContent).toContain('estimée');
    get('[data-random]').click();
    expect(listSeeds(4)).toContain(Number(input.value));
  });
});
