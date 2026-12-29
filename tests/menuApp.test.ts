// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MENU_PLAYED_STORAGE_KEY, MENU_SKILL_STORAGE_KEY, MenuApp } from '../src/menu/MenuApp.ts';
import { MENU_AUDIO_STORAGE_KEY, MenuAudio, loadMenuAudioEnabled } from '../src/menu/MenuAudio.ts';
import { saveMobileAudioEnabled } from '../src/audio/AudioBus.ts';

let root: HTMLElement;
let navigate: ReturnType<typeof vi.fn<(href: string) => void>>;

const create = (desktopSession = false): MenuApp =>
  new MenuApp(root, { desktopSession, navigate, audio: new MenuAudio(localStorage, null) });
const q = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(selector);
  return found;
};
const href = (id: string): string => q(`#${id}`).getAttribute('href') ?? '';
const visiblePanels = (): (string | undefined)[] =>
  [...root.querySelectorAll<HTMLElement>('[data-panel]')].filter((p) => !p.hidden).map((p) => p.dataset.panel);
const typeCode = (text: string): void => {
  const input = q<HTMLInputElement>('#menu-code');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  root = document.createElement('div');
  document.body.replaceChildren(root);
  navigate = vi.fn();
});
afterEach(() => vi.useRealTimers());

describe('Menu principal', () => {
  it('ne montre qu’un panneau à la fois et revient avec Échap', () => {
    create();
    expect(visiblePanels()).toEqual(['home']);
    q('[data-open="solo"]').click();
    expect(visiblePanels()).toEqual(['solo']);
    expect(window.history.state).toEqual({ menuView: 'solo' });
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    expect(visiblePanels()).toEqual(['home']);
  });

  it('rouvre le panneau quitté en revenant d’une partie', () => {
    window.history.replaceState({ menuView: 'duo' }, '');
    create();
    expect(visiblePanels()).toEqual(['duo']);
  });

  it('mène à chaque mode du jeu', () => {
    create();
    expect(href('link-ai-mobile')).toBe('?mode=mobile&ai=normal');
    expect(href('link-ai-play')).toBe('?mode=play&ai=normal');
    expect(href('link-mode-mobile')).toBe('?mode=mobile');
    expect(href('link-tuto-duo')).toBe('?mode=mobile&tuto=1');
    expect(href('link-tuto-mobile')).toBe('?mode=mobile&ai=normal&tuto=1');
    expect(href('link-tuto-play')).toBe('?mode=play&ai=normal&tuto=1');
    expect(href('link-maps')).toBe('?mode=levels');
    expect(href('link-edit')).toBe('?mode=edit');
  });

  it('retient le niveau de l’IA et propage la session de bureau', () => {
    create();
    const expert = q<HTMLInputElement>('input[value="expert"]');
    expert.checked = true;
    expert.dispatchEvent(new Event('change', { bubbles: true }));
    expect(localStorage.getItem(MENU_SKILL_STORAGE_KEY)).toBe('expert');
    create(true);
    expect(q<HTMLInputElement>('#desktop-session-toggle').checked).toBe(true);
    expect(href('link-ai-play')).toBe('?mode=play&ai=expert&desktop=1');
  });

  it('ne rejoint une salle qu’avec un code complet', () => {
    create();
    const join = q<HTMLButtonElement>('#menu-join-btn');
    const submit = (): boolean => q('#menu-join').dispatchEvent(new Event('submit', { cancelable: true }));
    typeCode('f8k');
    expect(join.disabled).toBe(true);
    submit();
    vi.runAllTimers();
    expect(navigate).not.toHaveBeenCalled();
    typeCode('f8-k2');
    expect(join.disabled).toBe(false);
    submit();
    vi.runAllTimers();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('?mode=play&code=F8K2');
  });

  it('pousse le tutoriel jusqu’à la première partie, pas après une visite aux cartes', () => {
    create();
    expect(q('#menu-new').hidden).toBe(false);
    q('#link-maps').click();
    vi.runAllTimers();
    expect(navigate).toHaveBeenCalledWith('?mode=levels');
    expect(localStorage.getItem(MENU_PLAYED_STORAGE_KEY)).toBeNull();
    create();
    q('#link-ai-play').click();
    q('#link-ai-play').click();
    vi.runAllTimers();
    expect(navigate).toHaveBeenCalledTimes(2);
    create();
    expect(q('#menu-new').hidden).toBe(true);
  });

  it('laisse le navigateur ouvrir un lien dans un nouvel onglet', () => {
    create();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    q('#link-ai-play').dispatchEvent(click);
    vi.runAllTimers();
    expect(click.defaultPrevented).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('Son du menu', () => {
  it('suit le réglage du jeu, puis garde son propre choix sans y toucher', async () => {
    expect(loadMenuAudioEnabled(localStorage)).toBe(true);
    saveMobileAudioEnabled(false, localStorage);
    expect(loadMenuAudioEnabled(localStorage)).toBe(false);
    const audio = new MenuAudio(localStorage, null);
    await audio.setEnabled(true);
    expect(localStorage.getItem(MENU_AUDIO_STORAGE_KEY)).toBe('on');
    expect(loadMenuAudioEnabled(localStorage)).toBe(true);
    expect(localStorage.getItem('tapman.audio')).toBe('off');
  });

  it('ne crée aucun contexte audio avant un geste, ni quand le son est coupé', async () => {
    const ctor = vi.fn(() => { throw new Error('refusé'); });
    const audio = new MenuAudio(localStorage, ctor as unknown as new () => AudioContext);
    audio.press(0);
    expect(ctor).not.toHaveBeenCalled();
    await audio.unlock();
    expect(ctor).toHaveBeenCalledOnce();
    expect(audio.isPlaying()).toBe(false);
    await audio.setEnabled(false);
    await audio.unlock();
    expect(ctor).toHaveBeenCalledOnce();
  });
});
