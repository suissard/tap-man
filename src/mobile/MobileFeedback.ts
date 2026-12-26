import type { SoundBus } from '../audio/AudioBus.ts';
import { BONUS_LABELS } from '../sim/extras.ts';
import { getFingerRadius } from '../sim/finger.ts';
import { gridToWorld } from '../sim/maze.ts';
import type { SimEvent, SimState, Vec2 } from '../sim/types.ts';
import { ComboTracker, getComboLabel } from './combo.ts';
import { getGhostSkin, isGhostRevealed, isGhostStunned } from './ghostPainter.ts';
import { prefersReducedMotion } from './ghostSvg.ts';
import type { MapEffects } from './MapEffects.ts';

export interface FeedbackElements {
  combo: HTMLElement;
  comboCount: HTMLElement;
  comboLabel: HTMLElement;
  comboTimer: HTMLElement;
  flash: HTMLElement;
  pellets: HTMLElement;
  lives: HTMLElement;
  energy: HTMLElement;
}

interface GhostMemory extends Vec2 {
  stunned: boolean;
  pinned: boolean;
}

const GOLD = ['#fde047', '#facc15', '#fff7cc'] as const;
const PARTY = ['#fde047', '#f472b6', '#38bdf8', '#a3e635', '#c084fc'] as const;

/**
 * Récompenses sensorielles du joueur mobile : à chaque événement de jeu, un éclat sur la carte,
 * un son, une vibration et un rebond du HUD. Ne modifie jamais la simulation.
 */
export class MobileFeedback {
  readonly combo = new ComboTracker();
  private readonly effects: MapEffects;
  private readonly audio: SoundBus;
  private readonly els: FeedbackElements;
  private readonly reducedMotion = prefersReducedMotion();
  private ghosts = new Map<string, GhostMemory>();
  private shownCombo = 0;
  private lastLight = 0;

  constructor(effects: MapEffects, audio: SoundBus, els: FeedbackElements) {
    this.effects = effects;
    this.audio = audio;
    this.els = els;
  }

  /** Nouvelle manche : oublie la série, les effets et les fantômes précédents. */
  reset(): void {
    this.combo.reset();
    this.effects.clear();
    this.ghosts.clear();
    this.hideCombo();
  }

  /** À chaque image : repère les fantômes tout juste écrasés et actualise la série affichée. */
  observe(state: SimState): void {
    const seen = new Map<string, GhostMemory>();
    for (const ghost of state.ghosts) {
      // Un fantôme caché ne doit produire aucun effet : ce serait révéler sa position.
      if (!isGhostRevealed(ghost)) continue;
      const stunned = isGhostStunned(ghost);
      const before = this.ghosts.get(ghost.id);
      if (before && ((stunned && !before.stunned) || (ghost.pinned && !before.pinned))) {
        const skin = getGhostSkin(ghost.kind, false);
        this.effects.burst(ghost.x, ghost.z, [skin.top, skin.mid, '#ffffff'], 14, 6);
        this.effects.ring(ghost.x, ghost.z, skin.top, 2.4);
        this.effects.label(ghost.x, ghost.z, stunned ? 'Paf !' : 'Bloqué !', '#ffffff', 18);
        this.effects.shake(5);
        this.audio.playReward('hit');
        navigator.vibrate?.(35);
      }
      seen.set(ghost.id, { x: ghost.x, z: ghost.z, stunned, pinned: ghost.pinned });
    }
    this.ghosts = seen;
    // Un cran sous le doigt à chaque case qui s'allume.
    const { lights } = state.extras;
    const newest = lights[lights.length - 1]?.remaining ?? 0;
    if (newest > this.lastLight) navigator.vibrate?.(8);
    this.lastLight = newest;
    this.updateCombo(state);
  }

  onEvent(evt: SimEvent, state: SimState): void {
    const { player, finger } = state;
    switch (evt.type) {
      case 'pellet_collected': {
        const count = this.combo.hit(state.elapsedTime);
        const pellet = state.pellets[evt.pelletIndex] ?? player;
        this.effects.burst(pellet.x, pellet.z, GOLD, Math.min(18, 7 + count), 4 + count * 0.15);
        this.effects.ring(pellet.x, pellet.z, '#fde047', 1.3, 0.3);
        this.effects.label(pellet.x, pellet.z, count > 1 ? `×${count}` : '+1', '#fde047', 14 + Math.min(10, count));
        this.audio.playReward('pellet', count - 1);
        navigator.vibrate?.(count > 3 ? 22 : 12);
        this.bounce(this.els.pellets, 1.35);
        this.bounce(this.els.energy, 1.03);
        break;
      }
      case 'exit_unlocked': {
        const { exitCell, cellSize } = state.maze;
        const exit = gridToWorld(exitCell.col, exitCell.row, cellSize);
        this.effects.burst(exit.x, exit.z, ['#4ade80', '#bbf7d0', '#fde047'], 26, 9, true);
        this.effects.ring(exit.x, exit.z, '#4ade80', 7, 0.9);
        this.effects.label(exit.x, exit.z, 'Ouverte !', '#86efac', 20);
        this.audio.playReward('exit');
        this.flash('good');
        break;
      }
      case 'player_damaged':
        this.combo.break();
        this.effects.burst(player.x, player.z, ['#f43f5e', '#fda4af'], 16, 7);
        this.effects.ring(player.x, player.z, '#f43f5e', 3);
        this.effects.shake(12);
        this.audio.playReward('hurt');
        this.flash('hurt');
        this.bounce(this.els.lives, 1.3);
        break;
      case 'finger_appear': {
        const radius = getFingerRadius(finger);
        this.effects.ring(evt.x, evt.z, '#fdba74', radius * 3.2, 0.4);
        this.effects.burst(evt.x, evt.z, ['#fdba74', '#fed7aa', '#94a3b8'], 12, 6 * radius);
        this.effects.shake(4 + radius * 2);
        navigator.vibrate?.(28);
        break;
      }
      case 'finger_shock':
        this.effects.burst(finger.x, finger.z, ['#fef08a', '#facc15'], 20, 9, true);
        this.effects.label(finger.x, finger.z, 'Bzzt !', '#fef08a', 22);
        this.effects.shake(12);
        this.flash('shock');
        break;
      case 'bonus_collected':
        this.effects.burst(player.x, player.z, PARTY, 22, 8, true);
        this.effects.ring(player.x, player.z, '#f0abfc', 3.5, 0.6);
        this.effects.label(player.x, player.z, BONUS_LABELS[evt.kind], '#f5d0fe', 18);
        this.audio.playReward('bonus');
        break;
      case 'ghost_popped': {
        // La simulation l'a déjà renvoyé chez lui : on éclate sa dernière position visible.
        const at = this.ghosts.get(evt.ghostId);
        const kind = state.ghosts.find((g) => g.id === evt.ghostId)?.kind;
        if (at) this.celebratePop(at, 'Écrasé !');
        // Spectre ou Mime écrasé à l'aveugle : l'éclat reste sous le doigt et ne révèle rien de plus.
        else if (kind === 'specter' || kind === 'mimic') this.celebratePop(finger, 'Écrasé !');
        navigator.vibrate?.([45, 30, 60]);
        break;
      }
      case 'ghost_eaten':
        // Il a été mangé au contact du coureur.
        this.celebratePop(player, 'Miam !');
        break;
      case 'door_opened':
        this.effects.shake(5);
        this.flash('good');
        break;
      case 'game_over':
        this.hideCombo();
        this.audio.playReward(evt.status);
        navigator.vibrate?.(evt.status === 'victory' ? [60, 50, 60, 50, 160] : [220, 80, 220]);
        break;
    }
  }

  private celebratePop(at: Vec2, text: string): void {
    this.effects.burst(at.x, at.z, PARTY, 26, 9, true);
    this.effects.ring(at.x, at.z, '#ffffff', 3.4);
    this.effects.label(at.x, at.z, text, '#ffffff', 22);
    this.effects.shake(7);
    this.audio.playReward('pop');
  }

  private updateCombo(state: SimState): void {
    const count = state.status === 'playing' ? this.combo.current(state.elapsedTime) : 0;
    if (count < 2) {
      this.hideCombo();
      return;
    }
    if (count !== this.shownCombo) {
      this.shownCombo = count;
      this.els.combo.classList.remove('hidden');
      this.els.comboCount.textContent = `×${count}`;
      this.els.comboLabel.textContent = getComboLabel(count);
      this.bounce(this.els.combo, 1.3);
    }
    this.els.comboTimer.style.transform = `scaleX(${this.combo.remainingRatio(state.elapsedTime).toFixed(3)})`;
  }

  private hideCombo(): void {
    if (this.shownCombo === 0) return;
    this.shownCombo = 0;
    this.els.combo.classList.add('hidden');
  }

  private bounce(el: HTMLElement, scale: number): void {
    if (this.reducedMotion) return;
    el.animate?.(
      [
        { transform: 'scale(1)' },
        { transform: `scale(${scale})`, offset: 0.3 },
        { transform: `scale(${1 - (scale - 1) * 0.3})`, offset: 0.65 },
        { transform: 'scale(1)' },
      ],
      { duration: 320, easing: 'ease-out' },
    );
  }

  private flash(kind: 'good' | 'hurt' | 'shock'): void {
    this.els.flash.dataset.kind = kind;
    // Fondu unique et doux : jamais de clignotement répété.
    this.els.flash.animate?.([{ opacity: this.reducedMotion ? 0.35 : 0.8 }, { opacity: 0 }], {
      duration: 520,
      easing: 'ease-out',
    });
  }
}
