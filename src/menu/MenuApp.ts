import './menu.css';
import { isAiSkillName, type AiSkillName } from '../ai/skill.ts';
import { prefersReducedMotion } from '../mobile/ghostSvg.ts';
import { buildModeUrl } from '../sessionPolicy.ts';
import { ROOM_CODE_LENGTH } from '../sim/constants.ts';
import { normalizeRoomCode } from '../sim/rng.ts';
import type { MenuBackdrop } from './MenuBackdrop.ts';
import { MenuAudio } from './MenuAudio.ts';
import { isMenuView, renderMenuTemplate, type MenuView } from './menuTemplate.ts';

export const MENU_SKILL_STORAGE_KEY = 'tapman.menuSkill';
/** Présent dès qu'une partie a été lancée d'ici : le menu cesse alors de pousser le tutoriel. */
export const MENU_PLAYED_STORAGE_KEY = 'tapman.played';

/** Durée de l'ouverture en iris avant de changer de page ; identique dans `menu.css`. */
const LAUNCH_MS = 480;
const SPARK_COLORS = ['#fde047', '#f472b6', '#38bdf8', '#a3e635', '#c084fc'] as const;

export interface MenuOptions {
  desktopSession: boolean;
  storage?: Storage | null;
  audio?: MenuAudio;
  /** Changement de page, remplaçable dans les tests. */
  navigate?: (href: string) => void;
}

function getStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Menu principal : un seul écran sans défilement. Les choix s'enchaînent sur place, par-dessus
 * une vraie partie jouée par deux IA, et chaque appui répond par un son et un éclat.
 */
export class MenuApp {
  private readonly root: HTMLElement;
  private readonly storage: Storage | null;
  private readonly audio: MenuAudio;
  private readonly navigate: (href: string) => void;
  private readonly reducedMotion = prefersReducedMotion();
  private readonly menuEl: HTMLElement;
  private readonly soundEl: HTMLButtonElement;
  private readonly codeEl: HTMLInputElement;
  private desktopSession: boolean;
  private skill: AiSkillName;
  private view: MenuView = 'home';
  private launching = false;
  private backdrop: MenuBackdrop | null = null;

  constructor(root: HTMLElement, options: MenuOptions) {
    this.root = root;
    this.desktopSession = options.desktopSession;
    this.storage = options.storage === undefined ? getStorage() : options.storage;
    this.audio = options.audio ?? new MenuAudio(this.storage);
    this.navigate = options.navigate ?? ((href) => window.location.assign(href));
    const saved = this.read(MENU_SKILL_STORAGE_KEY);
    this.skill = isAiSkillName(saved) ? saved : 'normal';

    root.innerHTML = renderMenuTemplate();
    this.menuEl = this.el('.menu');
    this.soundEl = this.el<HTMLButtonElement>('#menu-sound');
    this.codeEl = this.el<HTMLInputElement>('#menu-code');
    this.el('#menu-new').hidden = this.read(MENU_PLAYED_STORAGE_KEY) !== null;

    this.bindNavigation();
    this.bindForms();
    this.bindAudio();
    this.syncLinks();
    this.syncSound();
    // Retour depuis une partie : on retrouve le panneau d'où l'on était parti.
    const state: unknown = window.history.state;
    this.show(this.viewOf(state), false);
  }

  /** Charge puis lance la partie de fond, sans retarder l'affichage du menu. */
  async startBackdrop(): Promise<void> {
    const { MenuBackdrop } = await import('./MenuBackdrop.ts');
    const toy = this.el('#menu-toy');
    this.backdrop = new MenuBackdrop(
      this.el('#menu-stage'),
      {
        onPellet: (step) => this.audio.pellet(step),
        onSquash: (count) => {
          toy.textContent = count > 1 ? `${count} fantômes écrasés` : '1 fantôme écrasé';
          this.pop(toy, 1.25);
          this.audio.squash();
        },
      },
      this.reducedMotion,
    );
    if (this.reducedMotion) return;
    toy.textContent = 'Touchez un fantôme !';
    toy.hidden = false;
  }

  private el<T extends HTMLElement = HTMLElement>(selector: string): T {
    const found = this.root.querySelector<T>(selector);
    if (!found) throw new Error(`Élément introuvable : ${selector}`);
    return found;
  }

  private read(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): void {
    try {
      this.storage?.setItem(key, value);
    } catch {
      // Stockage indisponible : le choix vaut pour cette visite.
    }
  }

  /* ---------------------------------------------------------------- Panneaux */

  private viewOf(state: unknown): MenuView {
    const view = (state as { menuView?: unknown } | null)?.menuView;
    return isMenuView(view) ? view : 'home';
  }

  private bindNavigation(): void {
    for (const button of this.root.querySelectorAll<HTMLElement>('[data-open]')) {
      button.addEventListener('click', () => {
        const view = button.dataset.open;
        if (!isMenuView(view) || view === this.view) return;
        this.audio.open();
        // Le bouton « retour » du téléphone ferme le panneau au lieu de quitter le jeu.
        if (this.view === 'home') window.history.pushState({ menuView: view }, '');
        else window.history.replaceState({ menuView: view }, '');
        this.show(view);
      });
    }
    for (const button of this.root.querySelectorAll<HTMLElement>('[data-back]')) {
      button.addEventListener('click', () => this.goBack());
    }
    this.menuEl.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.view !== 'home') this.goBack();
    });
    window.addEventListener('popstate', (event) => {
      const view = this.viewOf(event.state);
      if (view === this.view) return;
      if (view === 'home') this.audio.back();
      this.show(view);
    });

    for (const link of this.root.querySelectorAll<HTMLAnchorElement>('a[data-launch]')) {
      link.addEventListener('click', (event) => {
        // Nouvel onglet, nouvelle fenêtre : le lien reste un lien ordinaire.
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        // Regarder les cartes n'est pas encore jouer.
        const plays = link.id !== 'link-maps' && link.id !== 'link-edit';
        this.launch(link.getAttribute('href') ?? './', link, plays);
      });
    }
    // Page restaurée telle quelle par le navigateur : l'iris de départ doit se rouvrir.
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      this.launching = false;
      this.menuEl.classList.remove('launching');
      this.audio.resume();
    });
  }

  private goBack(): void {
    if (this.viewOf(window.history.state) === 'home') this.show('home');
    else window.history.back();
  }

  private show(view: MenuView, focus = true): void {
    const from = this.view;
    this.view = view;
    this.menuEl.dataset.view = view;
    for (const panel of this.root.querySelectorAll<HTMLElement>('[data-panel]')) {
      panel.hidden = panel.dataset.panel !== view;
    }
    if (!focus) return;
    // Le lecteur d'écran et le clavier suivent : titre du panneau, ou bouton qui l'avait ouvert.
    const target = view === 'home'
      ? this.root.querySelector<HTMLElement>(`[data-open="${from}"]`)
      : this.root.querySelector<HTMLElement>(`[data-panel="${view}"] h2`);
    target?.focus({ preventScroll: true });
  }

  private syncLinks(): void {
    const { skill: ai, desktopSession } = this;
    const links: Record<string, string> = {
      'link-ai-mobile': buildModeUrl('mobile', { ai, desktopSession }),
      'link-ai-play': buildModeUrl('play', { ai, desktopSession }),
      'link-mode-mobile': buildModeUrl('mobile', { desktopSession }),
      'link-tuto-mobile': buildModeUrl('mobile', { ai, tutorial: true, desktopSession }),
      'link-tuto-play': buildModeUrl('play', { ai, tutorial: true, desktopSession }),
      'link-tuto-duo': buildModeUrl('mobile', { tutorial: true, desktopSession }),
      'link-maps': buildModeUrl('levels', { desktopSession }),
      'link-edit': buildModeUrl('edit', { desktopSession }),
    };
    for (const [id, href] of Object.entries(links)) this.el<HTMLAnchorElement>(`#${id}`).href = href;
    this.el('#menu-options').classList.toggle('active', desktopSession);
  }

  /** Éclat, arpège, puis un iris se referme sur le bouton avant d'ouvrir la page. */
  private launch(href: string, from: HTMLElement, plays = true): void {
    if (this.launching) return;
    this.launching = true;
    if (plays) this.write(MENU_PLAYED_STORAGE_KEY, '1');
    this.audio.launch();
    if (this.reducedMotion) {
      this.navigate(href);
      return;
    }
    const { x, y } = this.centerOf(from);
    this.menuEl.style.setProperty('--iris-x', `${x}px`);
    this.menuEl.style.setProperty('--iris-y', `${y}px`);
    this.menuEl.classList.add('launching');
    this.sparkle(x, y, 26);
    window.setTimeout(() => this.navigate(href), LAUNCH_MS);
  }

  /* ---------------------------------------------------------------- Réglages et code */

  private bindForms(): void {
    for (const radio of this.root.querySelectorAll<HTMLInputElement>('input[name="menu-skill"]')) {
      radio.checked = radio.value === this.skill;
      radio.addEventListener('change', () => {
        if (!isAiSkillName(radio.value)) return;
        this.skill = radio.value;
        this.write(MENU_SKILL_STORAGE_KEY, radio.value);
        this.syncLinks();
      });
    }

    const desktop = this.el<HTMLInputElement>('#desktop-session-toggle');
    desktop.checked = this.desktopSession;
    desktop.addEventListener('change', () => {
      this.desktopSession = desktop.checked;
      this.syncLinks();
    });

    const join = this.el<HTMLButtonElement>('#menu-join-btn');
    let length = 0;
    this.codeEl.addEventListener('input', () => {
      const code = normalizeRoomCode(this.codeEl.value);
      this.codeEl.value = code;
      join.disabled = code.length !== ROOM_CODE_LENGTH;
      // Chaque caractère monte d'une note ; le quatrième allume le bouton.
      if (code.length > length) {
        if (join.disabled) this.audio.press(code.length - 1);
        else {
          this.audio.codeComplete();
          this.pop(join, 1.12);
        }
      }
      length = code.length;
    });
    this.el<HTMLFormElement>('#menu-join').addEventListener('submit', (event) => {
      event.preventDefault();
      const code = normalizeRoomCode(this.codeEl.value);
      if (code.length !== ROOM_CODE_LENGTH) return;
      this.launch(buildModeUrl('play', { code, desktopSession: this.desktopSession }), join);
    });
  }

  /* ---------------------------------------------------------------- Son et retours */

  private bindAudio(): void {
    const controls = [...this.root.querySelectorAll<HTMLElement>('button, a, .menu-skill label')];
    controls.forEach((control) => {
      // Une note par rang dans son panneau : parcourir le menu joue une petite gamme.
      const siblings = control.parentElement ? [...control.parentElement.children] : [];
      const step = Math.max(0, siblings.indexOf(control)) * 2;
      control.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'mouse') this.audio.hover(step);
      });
      control.addEventListener('pointerdown', (event) => {
        if (control === this.soundEl) return;
        this.audio.press(step);
        this.sparkle(event.clientX, event.clientY, 9);
      });
    });

    for (const letter of this.root.querySelectorAll<HTMLElement>('[data-letter]')) {
      letter.addEventListener('pointerdown', (event) => {
        this.audio.press(Number(letter.dataset.letter));
        this.sparkle(event.clientX, event.clientY, 7);
        this.squashLetter(letter);
      });
    }

    // Les navigateurs n'autorisent le son qu'après un geste : le premier, où qu'il soit, le lance.
    const start = (event: Event): void => {
      if (event.target instanceof Node && this.soundEl.contains(event.target)) return;
      if (!this.audio.isPlaying()) void this.audio.unlock().then(() => this.syncSound());
    };
    for (const type of ['pointerdown', 'pointerup', 'keydown'] as const) {
      this.menuEl.addEventListener(type, start, { capture: true });
    }
    this.soundEl.addEventListener('click', () => {
      // Allumée mais encore muette, faute de geste : ce premier appui la lance au lieu de la couper.
      const enable = !this.audio.isEnabled() || !this.audio.isPlaying();
      void this.audio.setEnabled(enable).then(() => this.syncSound());
      this.syncSound();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.audio.suspend();
      else this.audio.resume();
    });
  }

  private syncSound(): void {
    this.soundEl.setAttribute('aria-pressed', String(this.audio.isEnabled()));
    this.soundEl.classList.toggle('playing', this.audio.isPlaying());
  }

  private centerOf(element: HTMLElement): { x: number; y: number } {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  /** Gerbe d'étincelles à cet endroit de l'écran. */
  private sparkle(x: number, y: number, count: number): void {
    if (this.reducedMotion) return;
    const layer = this.el('#menu-fx');
    for (let i = 0; i < count; i += 1) {
      const spark = document.createElement('i');
      if (typeof spark.animate !== 'function') return;
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.7;
      const reach = (28 + Math.random() * 46) * (1 + count / 26);
      const dx = Math.cos(angle) * reach;
      const dy = Math.sin(angle) * reach;
      spark.style.cssText = `left:${x}px;top:${y}px;background:${SPARK_COLORS[i % SPARK_COLORS.length]}`;
      layer.append(spark);
      const animation = spark.animate(
        [
          { transform: 'translate(-50%, -50%) scale(1.2)', opacity: 1 },
          { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0)`, opacity: 1 },
        ],
        { duration: 380 + Math.random() * 260, easing: 'cubic-bezier(0.1, 0.8, 0.3, 1)' },
      );
      animation.onfinish = () => spark.remove();
    }
  }

  private pop(element: HTMLElement, scale: number): void {
    if (this.reducedMotion) return;
    element.animate?.(
      [
        { transform: 'scale(1)' },
        { transform: `scale(${scale})`, offset: 0.3 },
        { transform: 'scale(0.95)', offset: 0.65 },
        { transform: 'scale(1)' },
      ],
      { duration: 340, easing: 'ease-out' },
    );
  }

  /** La lettre s'aplatit comme un fantôme sous le doigt, puis rebondit. */
  private squashLetter(letter: HTMLElement): void {
    if (this.reducedMotion) return;
    letter.animate?.(
      [
        { transform: 'scale(1, 1)' },
        { transform: 'scale(1.28, 0.35)', offset: 0.18 },
        { transform: 'scale(0.86, 1.22)', offset: 0.48 },
        { transform: 'scale(1.06, 0.94)', offset: 0.74 },
        { transform: 'scale(1, 1)' },
      ],
      { duration: 520, easing: 'ease-out' },
    );
  }

  dispose(): void {
    this.backdrop?.dispose();
    this.audio.suspend();
  }
}
