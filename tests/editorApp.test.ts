// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import { EditorApp } from '../src/editor/EditorApp.ts';
import {
  LEVELS_STORAGE_KEY,
  createLevelId,
  deletePlayerLevel,
  findLevel,
  getLevelFileName,
  listLevels,
  listPlayableLevels,
  listPlayerLevels,
  readGameLevels,
  savePlayerLevel,
} from '../src/levels/levelStore.ts';
import { contentFromSeed, createBlankContent } from '../src/sim/level.ts';
import { isPlayable } from '../src/sim/levelCheck.ts';
import { isBaseOutdated, isOverlay, packFull, packOverlay, resolveLevel, stringifyLevel } from '../src/sim/levelFormat.ts';

const makeLevel = (name: string, seed = 7): ReturnType<typeof packOverlay> => {
  const base = contentFromSeed(seed);
  return packOverlay(name, base, { ...base, pellets: base.pellets.slice(1) });
};

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/?mode=edit');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createCanvas2DStub() as never);
  // 17 × 17 cases de 40 px, bord compris dans l'échelle choisie par la vue.
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 680, 680));
});
afterEach(() => vi.restoreAllMocks());

describe('Stockage des niveaux', () => {
  it('range les niveaux du plus récent au plus ancien, les relit et les supprime', () => {
    expect(savePlayerLevel('a', makeLevel('Un'), localStorage, 1)).toBe(true);
    savePlayerLevel('b', makeLevel('Deux'), localStorage, 2);
    expect(listPlayerLevels().map(({ level }) => level.name)).toEqual(['Deux', 'Un']);
    expect(findLevel('a')).toMatchObject({ id: 'a', readonly: false, level: makeLevel('Un') });
    deletePlayerLevel('a');
    expect(findLevel('a')).toBeNull();
    expect(listPlayerLevels()).toHaveLength(1);
  });

  it('ignore une entrée illisible sans la perdre, et un stockage refusé', () => {
    localStorage.setItem(LEVELS_STORAGE_KEY, JSON.stringify({ futur: { savedAtMs: 1, level: { version: 99 } } }));
    expect(listPlayerLevels()).toEqual([]);
    savePlayerLevel('a', makeLevel('Un'));
    expect(localStorage.getItem(LEVELS_STORAGE_KEY)).toContain('futur');
    const full = { getItem: () => null, setItem: () => { throw new Error('plein'); } };
    expect(savePlayerLevel('a', makeLevel('Un'), full)).toBe(false);
  });

  it('ne propose au jeu que les niveaux jouables', () => {
    savePlayerLevel('ok', makeLevel('Bon'));
    savePlayerLevel('vide', packFull('Vide', createBlankContent(13, 13, 1)));
    expect(listPlayableLevels().filter((entry) => !entry.readonly).map(({ id }) => id)).toEqual(['ok']);
  });

  it('lit les fichiers du dossier du jeu, dans l’ordre des noms', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const levels = readGameLevels({
      './game/02-b.json': makeLevel('B'), './game/01-a.json': makeLevel('A'), './game/03.json': {},
    });
    expect(levels.map(({ id, readonly }) => [id, readonly])).toEqual([['jeu-01-a', true], ['jeu-02-b', true]]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('tous les fichiers fournis avec le jeu sont lisibles, jouables et à jour', () => {
    const files = import.meta.glob('../src/levels/game/*.json', { eager: true, import: 'default' });
    const levels = readGameLevels(files);
    expect(levels).toHaveLength(Object.keys(files).length);
    for (const { id, level } of levels) {
      expect(isPlayable(resolveLevel(level)), id).toBe(true);
      expect(isBaseOutdated(level), `${id} : rouvrir et réexporter`).toBe(false);
    }
  });

  it('donne un nom de fichier simple et des identifiants distincts', () => {
    expect(getLevelFileName(makeLevel('Forêt n° 3 !'))).toBe('foret-n-3.json');
    expect(getLevelFileName(makeLevel(''))).toBe('niveau-7.json');
    expect(createLevelId()).not.toBe(createLevelId());
  });
});

describe('Éditeur de niveaux', () => {
  let app: EditorApp | null = null;
  let root: HTMLElement;
  const start = (levelId: string | null = null, seed: number | null = 1234): void => {
    root = document.createElement('div');
    document.body.replaceChildren(root);
    app = new EditorApp(root, { levelId, seed, desktopSession: false });
  };
  const el = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const found = root.querySelector<T>(`#${id}`);
    if (!found) throw new Error(id);
    return found;
  };
  const change = (id: string, value: string): void => {
    el<HTMLInputElement>(id).value = value;
    el(id).dispatchEvent(new Event('change'));
  };
  const own = (): ReturnType<typeof listLevels> => listPlayerLevels();
  const customParam = (): string | null => new URL(window.location.href).searchParams.get('custom');

  afterEach(() => {
    app?.destroy();
    app = null;
  });

  it('n’enregistre rien avant la première modification', () => {
    start();
    expect(own()).toEqual([]);
    change('editor-name', '  Mon niveau ');
    expect(own()).toHaveLength(1);
    expect(own()[0]?.level).toMatchObject({ name: 'Mon niveau', seed: 1234, changes: {} });
    expect(customParam()).toBe(own()[0]?.id);
  });

  it('un geste modifie la carte, compte pour une annulation et se retrouve au retour', () => {
    start();
    const canvas = el('editor-canvas');
    const send = (type: string, x: number, y: number): void => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 1, clientX: x, clientY: y, button: 0 });
      canvas.dispatchEvent(event);
    };
    root.querySelector<HTMLElement>('[data-tool="pellet"]')?.click();
    send('pointerdown', 100, 340);
    send('pointermove', 580, 340);
    send('pointerup', 580, 340);
    const { level, id } = own()[0] ?? {};
    expect(level && isOverlay(level) && Object.keys(level.changes).some((key) => key.startsWith('pellets'))).toBe(true);
    expect(JSON.stringify(level).length).toBeLessThan(600);

    el('editor-undo').click();
    expect(own()[0]?.level).toMatchObject({ changes: {} });
    el('editor-redo').click();
    expect(own()[0]?.level).toEqual(level);
    app?.destroy();
    start(id ?? null, null);
    el('editor-name').dispatchEvent(new Event('change'));
    expect(own()).toHaveLength(1);
    expect(own()[0]?.level).toEqual(level);
  });

  it('cache les boutons de jeu tant que le niveau est incomplet, sans perdre le brouillon', () => {
    start();
    expect(el('editor-play').classList.contains('hidden')).toBe(false);
    el('editor-blank').click();
    expect(el('editor-play').classList.contains('hidden')).toBe(true);
    expect(el('editor-issues').textContent).toMatch(/pastille/);
    expect(own()).toHaveLength(1);
    el('editor-undo').click();
    expect(el('editor-play').classList.contains('hidden')).toBe(false);
  });

  it('rend le niveau indépendant de sa carte d’origine', () => {
    start();
    el('editor-detach').click();
    const level = own()[0]?.level;
    expect(level && isOverlay(level)).toBe(false);
    expect(level && resolveLevel(level).cells).toEqual(contentFromSeed(1234).cells);
  });

  it('importe un niveau à part, et explique un fichier refusé', () => {
    start();
    change('editor-name', 'Ouvert');
    app?.importJson(stringifyLevel(makeLevel('Reçu')));
    expect(own().map(({ level }) => level.name).sort()).toEqual(['Ouvert', 'Reçu']);
    app?.importJson('{"format":"autre"}');
    expect(el('editor-hint').textContent).toMatch(/^Import impossible\. ./);
    expect(own()).toHaveLength(2);
  });

  it('demande confirmation avant de supprimer', () => {
    start();
    change('editor-name', 'Jetable');
    const deleteButton = (): HTMLElement | undefined =>
      [...root.querySelectorAll<HTMLElement>('#editor-levels button')].find((b) => /Supprimer|Confirmer/.test(b.textContent));
    const button = deleteButton();
    button?.click();
    expect(own()).toHaveLength(1);
    button?.click();
    expect(own()).toHaveLength(0);
    expect(customParam()).toBeNull();
  });

  it('prévient si le niveau demandé n’existe pas ici', () => {
    start('inconnu', null);
    expect(el('editor-hint').textContent).toMatch(/n’existe pas sur cet appareil/);
  });
});
