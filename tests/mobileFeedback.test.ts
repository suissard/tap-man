// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createCanvas2DStub } from './helpers/canvasStub.ts';
import type { SoundBus } from '../src/audio/AudioBus.ts';
import { PELLET_MAX_STEP, getPelletPitch } from '../src/audio/rewardSounds.ts';
import { COMBO_WINDOW_SECONDS, ComboTracker, getComboLabel, getVictoryStars } from '../src/mobile/combo.ts';
import {
  drawGhost,
  getBlink,
  getGhostExpression,
  getGhostSkin,
  isGhostRevealed,
} from '../src/mobile/ghostPainter.ts';
import { MAX_PARTICLES, MapEffects } from '../src/mobile/MapEffects.ts';
import { MobileFeedback } from '../src/mobile/MobileFeedback.ts';
import { createSimState } from '../src/sim/engine.ts';
import type { GhostKind, GhostState } from '../src/sim/types.ts';

function ghost(kind: GhostKind, extra: Partial<GhostState> = {}): GhostState {
  return { id: kind, kind, x: 5, z: 5, pinned: false, frozen: false, ...extra };
}

function createHarness() {
  const rewards: Array<[string, number | undefined]> = [];
  const audio: SoundBus = {
    isEnabled: () => true,
    setEnabled: () => {},
    unlock: () => {},
    playFingerAppear: () => {},
    playFingerRetract: () => {},
    playDoorUnlock: () => {},
    playDoorError: () => {},
    playReward: (kind, step) => rewards.push([kind, step]),
    dispose: () => {},
  };
  const el = () => document.createElement('div');
  const combo = el();
  combo.classList.add('hidden');
  const comboCount = el();
  const effects = new MapEffects();
  const feedback = new MobileFeedback(effects, audio, {
    combo, comboCount, comboLabel: el(), comboTimer: el(),
    flash: el(), pellets: el(), lives: el(), energy: el(),
  });
  const state = createSimState(3);
  state.status = 'playing';
  return { rewards, combo, comboCount, effects, feedback, state };
}

describe('Série de pastilles', () => {
  it('monte dans la fenêtre, retombe après, et garde la meilleure série', () => {
    const combo = new ComboTracker();
    expect([combo.hit(10), combo.hit(11), combo.hit(12)]).toEqual([1, 2, 3]);
    expect(combo.remainingRatio(12 + COMBO_WINDOW_SECONDS / 2)).toBeCloseTo(0.5);
    expect(combo.current(12 + COMBO_WINDOW_SECONDS + 0.1)).toBe(0);
    expect(combo.hit(30)).toBe(1);
    expect(combo.best).toBe(3);
  });

  it('nomme les paliers, monte dans les aigus puis plafonne', () => {
    expect(getComboLabel(1)).toBe('');
    expect(getComboLabel(4)).toBe('Super !');
    expect(getPelletPitch(5)).toBeCloseTo(getPelletPitch(0) * 2);
    expect(getPelletPitch(99)).toBe(getPelletPitch(PELLET_MAX_STEP));
  });

  it('attribue 1 à 3 étoiles selon les vies restantes', () => {
    expect([getVictoryStars(3, 3), getVictoryStars(2, 3), getVictoryStars(1, 3)]).toEqual([3, 2, 1]);
    expect(getVictoryStars(1, 1)).toBe(3);
  });
});

describe('Fantôme animé', () => {
  it('traduit l’état du fantôme en expression', () => {
    expect(getGhostExpression(ghost('stalker'), false)).toBe('angry');
    expect(getGhostExpression(ghost('stalker', { stunRemaining: 2 }), false)).toBe('dizzy');
    expect(getGhostExpression(ghost('stalker'), true)).toBe('scared');
    expect(getGhostExpression(ghost('shy', { frozen: true }), false)).toBe('shy');
    expect(getGhostExpression(ghost('blind', { mood: 'alert' }), false)).toBe('furious');
  });

  it('cligne brièvement et se dessine pour tous les types sans erreur', () => {
    expect(getBlink(1)).toBe(1);
    expect(getBlink(0.08)).toBeCloseTo(0);
    const kinds: GhostKind[] = [
      'stalker', 'shy', 'crawler', 'electric', 'specter', 'balloon', 'blind', 'mimic', 'thief', 'twin',
    ];
    for (const kind of kinds) {
      for (const expression of ['angry', 'furious', 'scared', 'shy', 'dizzy'] as const) {
        expect(() =>
          drawGhost(createCanvas2DStub(), 0, 0, 40, {
            skin: getGhostSkin(kind, false), expression, lookX: 1, lookY: 0,
            lean: 0, stretch: 0.5, eyeOpen: 1, time: 1,
          }),
        ).not.toThrow();
      }
    }
  });
});

describe('Récompenses de la carte', () => {
  it('ne trahit jamais le Spectre ni le Mime caché', () => {
    expect(isGhostRevealed(ghost('specter', { stunRemaining: 2 }))).toBe(false);
    expect(isGhostRevealed(ghost('mimic', { mood: 'disguised' }))).toBe(false);
    expect(isGhostRevealed(ghost('mimic', { mood: 'hidden' }))).toBe(false);
    expect(isGhostRevealed(ghost('mimic', { mood: 'alert' }))).toBe(true);

    const { effects, feedback, state, rewards } = createHarness();
    const specter = ghost('specter');
    state.ghosts = [specter];
    feedback.observe(state);
    specter.stunRemaining = 3;
    feedback.observe(state);
    expect(effects.particleCount).toBe(0);
    expect(rewards).toEqual([]);
  });

  it('récompense une seule fois l’écrasement d’un fantôme visible', () => {
    const { effects, feedback, state, rewards } = createHarness();
    const stalker = ghost('stalker');
    state.ghosts = [stalker];
    feedback.observe(state);
    stalker.pinned = true;
    feedback.observe(state);
    feedback.observe(state);
    expect(rewards).toEqual([['hit', undefined]]);
    expect(effects.particleCount).toBeGreaterThan(0);
  });

  it('enchaîne les pastilles, affiche la série, puis la casse sur un dégât', () => {
    const { feedback, state, rewards, combo, comboCount } = createHarness();
    const pellet = { type: 'pellet_collected', pelletIndex: 0, collectedCount: 1, totalCount: 9, energy: 50 } as const;
    feedback.onEvent(pellet, state);
    feedback.observe(state);
    expect(combo.classList.contains('hidden')).toBe(true);
    feedback.onEvent(pellet, state);
    feedback.observe(state);
    expect(combo.classList.contains('hidden')).toBe(false);
    expect(comboCount.textContent).toBe('×2');
    expect(rewards).toEqual([['pellet', 0], ['pellet', 1]]);

    feedback.onEvent(
      { type: 'player_damaged', lives: 2, knockbackVx: 0, knockbackVz: 0, duration: 0, invincibleSeconds: 2 },
      state,
    );
    feedback.observe(state);
    expect(combo.classList.contains('hidden')).toBe(true);
    expect(feedback.combo.best).toBe(2);
  });

  it('plafonne les particules, les fait disparaître, et les coupe en mouvement réduit', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const effects = new MapEffects();
    for (let i = 0; i < 20; i += 1) effects.burst(0, 0, ['#fff'], 30);
    expect(effects.particleCount).toBe(MAX_PARTICLES);
    for (let t = 0; t <= 2000; t += 16) effects.step(t);
    expect(effects.particleCount).toBe(0);

    const calm = new MapEffects(true);
    calm.burst(0, 0, ['#fff'], 30);
    calm.shake(20);
    expect(calm.particleCount).toBe(0);
    expect(calm.step(0)).toEqual({ dx: 0, dy: 0 });
    vi.restoreAllMocks();
  });
});
