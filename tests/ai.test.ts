import { describe, expect, it } from 'vitest';
import { FULL_PLAN } from './helpers/levels.ts';
import { AiRunner, isShownOnMap } from '../src/ai/RunnerBot.ts';
import { scoreMatch, summarize, summarizeMaps } from '../src/ai/mapStats.ts';
import { playMatch, type MatchResult } from '../src/ai/match.ts';
import { AI_SKILLS, isAiSkillName, type AiSkillName } from '../src/ai/skill.ts';
import { FIXED_DT } from '../src/sim/constants.ts';
import { deriveVaultCode } from '../src/sim/doorCode.ts';
import { listSeeds } from '../src/sim/difficulty.ts';
import { createSimState, markVrReady } from '../src/sim/engine.ts';

const SEEDS = listSeeds(3).slice(0, 6);

function playAll(skill: AiSkillName): MatchResult[] {
  return SEEDS.map((seed) => playMatch({ seed, runner: skill, hand: skill }));
}

const result = (patch: Partial<MatchResult>): MatchResult => ({
  seed: 1, level: 1, attempt: 0, outcome: 'victory', seconds: 100, lives: 3, maxLives: 3,
  pellets: 50, pelletsTotal: 50, hitsBy: {}, crushed: 0, shotsFired: 0, shotsHit: 0, bonuses: 0,
  ...patch,
});

describe('Parties jouées entre IA', () => {
  it('donne toujours le même résultat pour la même partie, un autre pour un autre essai', () => {
    const options = { seed: 77, runner: 'normal', hand: 'normal' } as const;
    const first = playMatch(options);
    expect(playMatch(options)).toEqual(first);
    expect(playMatch({ ...options, attempt: 1 })).not.toEqual({ ...first, attempt: 1 });
  });

  it('termine ses parties, et un expert fait mieux qu’un débutant', () => {
    const novice = summarize(playAll('novice'));
    const expert = summarize(playAll('expert'));
    expect(novice.timeouts + expert.timeouts).toBe(0);
    expect(expert.winRate).toBeGreaterThan(0.6);
    expect(expert.difficulty).toBeLessThan(novice.difficulty);
  }, 20_000);

  it('abandonne une partie trop longue', () => {
    const match = playMatch({ seed: 1, runner: 'normal', hand: null, maxSeconds: 5 });
    expect(match.outcome).toBe('timeout');
    expect(match.seconds).toBeGreaterThanOrEqual(5);
    expect(match.seconds).toBeLessThan(5.1);
  });

  it('dit à la main le code de la porte dorée en chiffres romains, après l’avoir lu', () => {
    const state = createSimState(5, 1, undefined, FULL_PLAN);
    markVrReady(state);
    const front = state.maze.gadgets?.vault?.front;
    if (!front) throw new Error('Carte sans porte dorée');
    const { bot } = new AiRunner(AI_SKILLS.expert, 1);
    expect(bot.getMessage(state)).toBeNull();
    const heard = new Set<string>();
    const runner = new AiRunner(AI_SKILLS.expert, 1);
    while (state.status === 'playing' && state.elapsedTime < 300) {
      runner.step(state, FIXED_DT);
      const message = runner.bot.getMessage(state);
      if (message) heard.add(message);
    }
    const said = [...heard].find((text) => text.startsWith('Sur la porte dorée'));
    expect(said).toMatch(/[IVX]/);
    expect(said).not.toContain(deriveVaultCode(state.maze.seed).join(''));
  });
});

describe('Ce que l’IA a le droit de savoir', () => {
  it('ignore ce que la carte cache aussi à un humain', () => {
    expect(isShownOnMap({ kind: 'stalker' })).toBe(true);
    expect(isShownOnMap({ kind: 'specter' })).toBe(false);
    expect(isShownOnMap({ kind: 'mimic', mood: 'disguised' })).toBe(false);
  });
});

describe('Difficulté des cartes', () => {
  it('va de 0, sans perdre de vie, à 100, sans rien ramasser', () => {
    expect(summarize([result({})]).difficulty).toBe(0);
    expect(summarize([result({ outcome: 'defeat', lives: 0, pellets: 0 })]).difficulty).toBe(100);
  });

  it('départage deux victoires et deux défaites', () => {
    expect(scoreMatch(result({ lives: 1 }))).toBeLessThan(scoreMatch(result({ lives: 2 })));
    const lost = (pellets: number) => scoreMatch(result({ outcome: 'defeat', lives: 0, pellets }));
    expect(lost(10)).toBeLessThan(lost(40));
    expect(lost(50)).toBeLessThan(scoreMatch(result({ lives: 1 })));
  });

  it('regroupe les essais d’une même graine', () => {
    const maps = summarizeMaps([
      result({}), result({ attempt: 1, outcome: 'defeat', lives: 0 }), result({ seed: 2 }),
    ]);
    expect(maps).toHaveLength(2);
    expect(maps.find((m) => m.seed === 1)).toMatchObject({ seed: 1, matches: 2, winRate: 0.5 });
  });

  it('ne reconnaît que les niveaux d’IA existants', () => {
    expect(isAiSkillName('expert')).toBe(true);
    expect(isAiSkillName('toString')).toBe(false);
    expect(isAiSkillName(null)).toBe(false);
  });
});
