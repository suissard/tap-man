import { describe, expect, it } from 'vitest';
import { FULL_PLAN } from './helpers/levels.ts';
import {
  ROMAN_DIGITS,
  ROMAN_FALLBACK_GLYPH,
  checkDoorCode,
  deriveVaultCode,
  formatRomanDigit,
  formatRomanDigits,
} from '../src/sim/doorCode.ts';
import { createSimState, stepSimulation } from '../src/sim/engine.ts';
import { consumeHeldItem } from '../src/sim/extras.ts';
import { interactWithGadget, submitVaultCode } from '../src/sim/gadgets.ts';
import { gridToWorld, isWallAtCell } from '../src/sim/maze.ts';
import { VAULT_PLAQUE_CONFIG, drawVaultPlaque } from '../src/ingame/GadgetView.ts';

const DT = 1 / 60;

function makeVaultGame(seed = 3) {
  const state = createSimState(seed, 1, undefined, FULL_PLAN);
  state.status = 'playing';
  state.ghosts = [];
  const vault = state.maze.gadgets?.vault;
  if (!vault) throw new Error('Salle forte absente pour cette graine');
  return { state, vault };
}

describe('Module pur src/sim/doorCode.ts', () => {
  it('convertit 0 en N et 1..9 en I..IX via formatRomanDigits', () => {
    expect(ROMAN_DIGITS).toEqual(['N', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX']);
    expect(formatRomanDigits([0])).toBe('N');
    expect(formatRomanDigits([1])).toBe('I');
    expect(formatRomanDigits([2])).toBe('II');
    expect(formatRomanDigits([3])).toBe('III');
    expect(formatRomanDigits([4])).toBe('IV');
    expect(formatRomanDigits([5])).toBe('V');
    expect(formatRomanDigits([6])).toBe('VI');
    expect(formatRomanDigits([7])).toBe('VII');
    expect(formatRomanDigits([8])).toBe('VIII');
    expect(formatRomanDigits([9])).toBe('IX');
  });

  it('gère le code vide, un code à 4 chiffres et les chiffres hors bornes sans jamais lever', () => {
    expect(formatRomanDigits([])).toBe('');
    expect(formatRomanDigits([4, 0, 9, 2])).toBe('IV · N · IX · II');
    expect(formatRomanDigits([1, 5, 0, 8])).toBe('I · V · N · VIII');

    for (const invalid of [-1, 10, 99, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => formatRomanDigit(invalid)).not.toThrow();
      expect(formatRomanDigit(invalid)).toBe(ROMAN_FALLBACK_GLYPH);
    }
    expect(() => formatRomanDigits([-3, 12, Number.NaN, 5])).not.toThrow();
    expect(formatRomanDigits([-3, 12, Number.NaN, 5])).toBe('? · ? · ? · V');
    expect(formatRomanDigits(null as unknown as number[])).toBe('');
  });

  it('valide strictement le code avec checkDoorCode (exact, mauvais chiffre, longueur, vide)', () => {
    const code = [4, 0, 9, 2];
    expect(checkDoorCode('4092', code)).toBe(true);

    // Mauvais chiffre.
    expect(checkDoorCode('4093', code)).toBe(false);
    expect(checkDoorCode('0092', code)).toBe(false);

    // Longueur différente.
    expect(checkDoorCode('409', code)).toBe(false);
    expect(checkDoorCode('40920', code)).toBe(false);
    expect(checkDoorCode(' 4092', code)).toBe(false);
    expect(checkDoorCode('4092 ', code)).toBe(false);

    // Entrée vide ou non numérique.
    expect(checkDoorCode('', code)).toBe(false);
    expect(checkDoorCode('IV09', code)).toBe(false);
    expect(checkDoorCode('4092', [])).toBe(false);
  });

  it('dérive le même code déterministe pour l’hôte et la plaque VR depuis la graine', () => {
    const { state } = makeVaultGame(42);
    expect(deriveVaultCode(state.seed)).toEqual(state.gadgets.vaultCode);
  });
});

describe('Simulation — règle de la salle forte et sécurité téléporteur', () => {
  it('entrer dans la pièce ou s’approcher de la porte n’ouvre plus la salle forte', () => {
    const { state, vault } = makeVaultGame();
    // Devant la porte.
    Object.assign(state.player, gridToWorld(vault.front.cell.col, vault.front.cell.row));
    for (let i = 0; i < 30; i += 1) {
      const evts = stepSimulation(state, DT);
      expect(evts.some((e) => e.type === 'door_opened')).toBe(false);
    }
    expect(state.gadgets.vaultOpen).toBe(false);

    // Même placé directement dans la pièce sans téléporteur, la porte reste fermée.
    Object.assign(state.player, gridToWorld(vault.room.col, vault.room.row));
    const events = stepSimulation(state, DT);
    expect(events.some((e) => e.type === 'door_opened')).toBe(false);
    expect(state.gadgets.vaultOpen).toBe(false);
    expect(isWallAtCell(state.maze, vault.door.col, vault.door.row)).toBe(true);
  });

  it('ouvre la porte sur code correct, laisse l’état inchangé sur code faux et interdit l’ouverture VR directe', () => {
    const { state, vault } = makeVaultGame();
    const cellsBefore = [...state.maze.cells];
    const wrong = state.gadgets.vaultCode.map((d) => (d + 3) % 10).join('');

    // Tentative VR directe refusée (autorité hôte mobile exclusive).
    Object.assign(state.player, gridToWorld(vault.front.cell.col, vault.front.cell.row));
    for (const digit of state.gadgets.vaultCode) {
      expect(interactWithGadget(state, 'keypad', digit)).toEqual([]);
    }
    expect(state.gadgets.vaultOpen).toBe(false);

    // Mauvais code : aucun changement d'état du monde.
    const badResult = submitVaultCode(state, wrong);
    expect(badResult).toEqual({ accepted: false, events: [] });
    expect(state.gadgets.vaultOpen).toBe(false);
    expect(state.gadgets.vaultCodeError).toBe(true);
    expect(state.gadgets.vaultUnlockedAttempts).toBe(1);
    expect(state.maze.cells).toEqual(cellsBefore);
    expect(state.extras.bonus).toBeNull();

    // Bon code : ouvre la porte et émet `door_opened`.
    const okResult = submitVaultCode(state, state.gadgets.vaultCode.join(''));
    expect(okResult.accepted).toBe(true);
    expect(okResult.events).toEqual([{ type: 'door_opened', door: 'vault' }]);
    expect(state.gadgets.vaultOpen).toBe(true);
    expect(state.gadgets.vaultCodeError).toBe(false);
    expect(isWallAtCell(state.maze, vault.door.col, vault.door.row)).toBe(false);
    expect(state.extras.bonus).not.toBeNull();
  });

  it('ouvre toujours la porte si le joueur entre dans la salle forte par téléporteur', () => {
    const { state, vault } = makeVaultGame();
    Object.assign(state.player, gridToWorld(vault.front.cell.col, vault.front.cell.row));
    state.extras.heldItem = 'teleporter';

    const dirX = vault.room.col - vault.door.col;
    const dirZ = vault.room.row - vault.door.row;
    const yawIntoVault = Math.atan2(-dirX, -dirZ);

    expect(consumeHeldItem(state, yawIntoVault)).toBe('teleporter');
    expect(state.gadgets.vaultTeleportRescue).toBe(true);

    const events = stepSimulation(state, DT);
    expect(state.gadgets.vaultOpen).toBe(true);
    expect(state.gadgets.vaultTeleportRescue).toBe(false);
    expect(events).toContainEqual({ type: 'door_opened', door: 'vault' });
    expect(isWallAtCell(state.maze, vault.door.col, vault.door.row)).toBe(false);
  });

  it('dessine la plaque romaine VR avec la taille documentée et le code converti', () => {
    const texts: string[] = [];
    const fonts: string[] = [];
    const ctx = {
      canvas: { width: VAULT_PLAQUE_CONFIG.pxWidth, height: VAULT_PLAQUE_CONFIG.pxHeight },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      fillRect: () => {},
      strokeRect: () => {},
      fillText: (text: string) => {
        texts.push(text);
        fonts.push(ctx.font);
      },
    } as unknown as CanvasRenderingContext2D;

    const roman = formatRomanDigits([4, 0, 9, 2]);
    drawVaultPlaque(ctx, roman);
    expect(texts).toContain('CODE PORTE');
    expect(texts).toContain('IV · N · IX · II');
    expect(fonts.some((f) => f.includes(`${VAULT_PLAQUE_CONFIG.fontPx}px`))).toBe(true);
  });
});
