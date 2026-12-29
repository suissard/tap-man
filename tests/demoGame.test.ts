import { describe, expect, it } from 'vitest';
import { DEMO_SEEDS, DemoGame } from '../src/menu/DemoGame.ts';
import { isGhostRevealed } from '../src/mobile/ghostPainter.ts';
import { FIXED_DT, MAX_ENERGY } from '../src/sim/constants.ts';
import { planLevel } from '../src/sim/levelPlan.ts';
import { createRng } from '../src/sim/rng.ts';

const createGame = (seed = 1): DemoGame => {
  const rng = createRng(seed);
  return new DemoGame(() => rng.nextInt(1_000_000));
};
const run = (game: DemoGame, seconds: number): ReturnType<DemoGame['advance']> => {
  const events = [];
  for (let t = 0; t < seconds; t += FIXED_DT) events.push(...game.advance(FIXED_DT));
  return events;
};

describe('Partie de démonstration du menu', () => {
  it('s’ouvre sur une partie déjà lancée, qui avance seule', () => {
    const game = createGame();
    expect(game.state.status).toBe('playing');
    expect(game.state.elapsedTime).toBeGreaterThan(2);
    const collected = run(game, 15).filter(({ event }) => event.type === 'pellet_collected');
    expect(collected.length).toBeGreaterThan(3);
    expect(collected.every(({ byPlayer }) => !byPlayer)).toBe(true);
  });

  it('ne choisit que des cartes sans fantôme caché', () => {
    for (const seed of DEMO_SEEDS) {
      const { ghosts } = planLevel(seed);
      expect(ghosts.length, `carte ${seed}`).toBeGreaterThanOrEqual(4);
      expect(ghosts).not.toContain('specter');
      expect(ghosts).not.toContain('mimic');
    }
  });

  it('écrase le fantôme visé par un appui bref, même à côté et en surchauffe', () => {
    for (let seed = 1; seed <= 6; seed += 1) {
      const game = createGame(seed);
      const { state } = game;
      const ghost = state.ghosts.find((g) => isGhostRevealed(g)
        && Math.hypot(g.x - state.player.x, g.z - state.player.z) > 6);
      if (!ghost) continue;
      state.finger.phase = 'overheated';
      state.finger.energy = 0;
      state.extras.touchDisabled = 3;
      expect(game.pressAt({ x: ghost.x + 0.6, z: ghost.z })).toBe(true);
      expect(state.finger.energy).toBeCloseTo(MAX_ENERGY, 0);
      game.release();
      const popped = run(game, 1).filter(({ event }) => event.type === 'ghost_popped');
      expect(popped.some(({ byPlayer }) => byPlayer), `partie ${seed}`).toBe(true);
    }
  });

  it('change de carte et n’a jamais de panne', () => {
    const game = createGame(3);
    const before = game.state.seed;
    const events = run(game, 60);
    expect(events.some(({ event }) => event.type === 'incident_started')).toBe(false);
    game.next();
    expect(game.state.seed).not.toBe(before);
    expect(game.finished).toBe(false);
  });
});
