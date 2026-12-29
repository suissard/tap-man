import { MobileRenderer } from '../mobile/MobileRenderer.ts';
import { ComboTracker, getComboLabel } from '../mobile/combo.ts';
import { getGhostSkin } from '../mobile/ghostPainter.ts';
import { gridToWorld } from '../sim/maze.ts';
import type { SimEvent } from '../sim/types.ts';
import { DemoGame, type DemoEvent } from './DemoGame.ts';

const GOLD = ['#fde047', '#facc15', '#fff7cc'] as const;
const PARTY = ['#fde047', '#f472b6', '#38bdf8', '#a3e635', '#c084fc'] as const;

/** Part de l'écran laissée libre par le menu, en portrait (haut) et en paysage (droite). */
const FREE_HEIGHT_PORTRAIT = 0.62;
const PANEL_WIDTH_LANDSCAPE = 0.36;
/** La carte déborde un peu de cette zone : la caméra a de quoi suivre le coureur. */
const ZOOM = 1.28;
/** Budget de pixels du canvas : au-delà, l'animation ralentirait les téléphones. */
const MAX_CANVAS_PIXELS = 3_000_000;
const CAMERA_EASE = 2.2;
const GAME_OVER_SECONDS = 1.8;
/** Doit correspondre à la transition d'opacité de `.menu-stage`. */
const FADE_MS = 500;

export interface BackdropCallbacks {
  /** Le joueur a écrasé un fantôme ; `count` : total depuis l'ouverture du menu. */
  onSquash(count: number): void;
  /** Le coureur a pris une pastille ; `step` : rang dans la série. */
  onPellet(step: number): void;
}

/** Fond du menu : une vraie partie, filmée par une caméra qui suit le coureur. */
export class MenuBackdrop {
  private readonly host: HTMLElement;
  private readonly canvas = document.createElement('canvas');
  private readonly renderer: MobileRenderer;
  private readonly game: DemoGame;
  private readonly callbacks: BackdropCallbacks;
  private readonly reducedMotion: boolean;
  private readonly combo = new ComboTracker();
  private readonly observer: ResizeObserver | null = null;
  private squashed = 0;
  private camera: { x: number; y: number } | null = null;
  private lastMs: number | null = null;
  private overSeconds = 0;
  private fading = false;
  private frame = 0;

  constructor(host: HTMLElement, callbacks: BackdropCallbacks, reducedMotion: boolean) {
    this.host = host;
    this.callbacks = callbacks;
    this.reducedMotion = reducedMotion;
    this.game = new DemoGame(() => crypto.getRandomValues(new Uint32Array(1))[0] ?? 1);
    this.canvas.setAttribute('aria-hidden', 'true');
    host.append(this.canvas);
    this.renderer = new MobileRenderer(this.canvas, reducedMotion);
    this.layout();
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(() => {
        this.layout();
        if (this.reducedMotion) this.draw(performance.now(), 0);
      });
      this.observer.observe(host);
    }
    // Animations réduites : une image fixe de la partie, sans mouvement ni doigt.
    if (reducedMotion) {
      this.draw(performance.now(), 0);
    } else {
      host.addEventListener('pointerdown', this.onPointerDown);
      window.addEventListener('pointerup', this.onPointerUp);
      window.addEventListener('pointercancel', this.onPointerUp);
      this.frame = requestAnimationFrame(this.onFrame);
    }
    host.classList.add('ready');
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    this.host.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.remove();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    const { maze } = this.game.state;
    const point = this.renderer.canvasPointToPlane(event.clientX, event.clientY, maze);
    if (point) this.game.pressAt(point);
  };

  private readonly onPointerUp = (): void => this.game.release();

  private readonly onFrame = (nowMs: number): void => {
    this.frame = requestAnimationFrame(this.onFrame);
    // Au retour d'un onglet masqué, la partie reprend là où elle en était.
    const dt = this.lastMs === null ? 0 : Math.min(0.1, Math.max(0, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;
    for (const event of this.game.advance(dt)) this.react(event);
    if (this.game.finished) {
      this.overSeconds += dt;
      if (this.overSeconds > GAME_OVER_SECONDS) this.changeMap();
    }
    this.draw(nowMs, dt);
  };

  private changeMap(): void {
    if (this.fading) return;
    this.fading = true;
    this.host.classList.remove('ready');
    window.setTimeout(() => {
      this.game.next();
      this.combo.reset();
      this.renderer.effects.clear();
      this.camera = null;
      this.overSeconds = 0;
      this.fading = false;
      this.layout();
      this.host.classList.add('ready');
    }, FADE_MS);
  }

  /** Zone que le menu laisse libre : la partie s'y joue. */
  private getStage(): { left: number; top: number; width: number; height: number } {
    const { clientWidth, clientHeight } = this.host;
    if (clientWidth <= clientHeight) {
      return { left: 0, top: 0, width: clientWidth, height: clientHeight * FREE_HEIGHT_PORTRAIT };
    }
    const left = clientWidth * PANEL_WIDTH_LANDSCAPE;
    return { left, top: 0, width: clientWidth - left, height: clientHeight };
  }

  private layout(): void {
    const { cols, rows } = this.game.state.maze;
    const stage = this.getStage();
    const cell = Math.max(stage.width / cols, stage.height / rows) * ZOOM;
    const width = Math.max(1, Math.round(cols * cell));
    const height = Math.max(1, Math.round(rows * cell));
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.renderer.maxPixelRatio = Math.min(2, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
    this.camera = null;
  }

  private draw(nowMs: number, dt: number): void {
    this.moveCamera(dt);
    this.renderer.render(this.game.state, nowMs);
  }

  private moveCamera(dt: number): void {
    const { player, maze } = this.game.state;
    const stage = this.getStage();
    const width = this.canvas.offsetWidth;
    const height = this.canvas.offsetHeight;
    const scale = width / (maze.cols * maze.cellSize);
    const clamp = (value: number, start: number, free: number, size: number): number =>
      Math.max(start + free - size, Math.min(start, value));
    const x = clamp(stage.left + stage.width / 2 - player.x * scale, stage.left, stage.width, width);
    const y = clamp(stage.top + stage.height / 2 - player.z * scale, stage.top, stage.height, height);
    const ease = 1 - Math.exp(-CAMERA_EASE * dt);
    this.camera = this.camera
      ? { x: this.camera.x + (x - this.camera.x) * ease, y: this.camera.y + (y - this.camera.y) * ease }
      : { x, y };
    this.canvas.style.transform = `translate3d(${this.camera.x.toFixed(2)}px, ${this.camera.y.toFixed(2)}px, 0)`;
  }

  private react({ event, byPlayer }: DemoEvent): void {
    const { effects } = this.renderer;
    const { state } = this.game;
    const { player, finger } = state;
    switch (event.type) {
      case 'pellet_collected': {
        const count = this.combo.hit(state.elapsedTime);
        const at = state.pellets[event.pelletIndex] ?? player;
        effects.burst(at.x, at.z, GOLD, Math.min(16, 6 + count), 4 + count * 0.15);
        effects.ring(at.x, at.z, '#fde047', 1.3, 0.3);
        if (count > 1) effects.label(at.x, at.z, `×${count}`, '#fde047', 14 + Math.min(10, count));
        this.callbacks.onPellet(count - 1);
        break;
      }
      case 'finger_appear':
        effects.ring(event.x, event.z, '#fdba74', 3, 0.4);
        effects.burst(event.x, event.z, ['#fdba74', '#fed7aa', '#94a3b8'], 10, 6);
        if (byPlayer) effects.shake(6);
        break;
      case 'ghost_popped':
        this.celebratePop(event, byPlayer);
        break;
      case 'ghost_eaten':
      case 'bonus_collected':
        effects.burst(player.x, player.z, PARTY, 20, 8, true);
        effects.ring(player.x, player.z, '#f0abfc', 3.5, 0.6);
        break;
      case 'finger_shock':
        effects.burst(finger.x, finger.z, ['#fef08a', '#facc15'], 18, 9, true);
        effects.label(finger.x, finger.z, 'Bzzt !', '#fef08a', 20);
        break;
      case 'exit_unlocked': {
        const { exitCell, cellSize } = state.maze;
        const exit = gridToWorld(exitCell.col, exitCell.row, cellSize);
        effects.burst(exit.x, exit.z, ['#4ade80', '#bbf7d0', '#fde047'], 26, 9, true);
        effects.ring(exit.x, exit.z, '#4ade80', 7, 0.9);
        break;
      }
      case 'player_damaged':
        this.combo.break();
        effects.burst(player.x, player.z, ['#f43f5e', '#fda4af'], 14, 7);
        effects.ring(player.x, player.z, '#f43f5e', 3);
        break;
      case 'game_over':
        if (event.status !== 'victory') break;
        effects.burst(player.x, player.z, PARTY, 60, 13, true);
        effects.ring(player.x, player.z, '#fde047', 9, 1);
        effects.label(player.x, player.z, 'Gagné !', '#fde047', 30);
        break;
    }
  }

  private celebratePop(event: Extract<SimEvent, { type: 'ghost_popped' }>, byPlayer: boolean): void {
    const { effects } = this.renderer;
    const { finger, ghosts } = this.game.state;
    const kind = ghosts.find((ghost) => ghost.id === event.ghostId)?.kind;
    // L'éclat reste sous le doigt : la simulation a déjà renvoyé le fantôme chez lui.
    const colors = kind ? [getGhostSkin(kind, false).top, ...PARTY] : PARTY;
    effects.burst(finger.x, finger.z, colors, byPlayer ? 34 : 16, byPlayer ? 11 : 7, true);
    effects.ring(finger.x, finger.z, '#ffffff', byPlayer ? 4.6 : 2.6);
    if (!byPlayer) return;
    this.squashed += 1;
    effects.shake(12);
    effects.label(finger.x, finger.z, getComboLabel(this.squashed) || 'Paf !', '#ffffff', 28);
    navigator.vibrate?.([35, 25, 50]);
    this.callbacks.onSquash(this.squashed);
  }
}
