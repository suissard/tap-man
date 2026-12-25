import { VAULT_CODE_LENGTH } from './constants.ts';
import { createRng } from './rng.ts';

/**
 * Table de conversion chiffre (0–9) → chiffre romain.
 * Choix documenté pour zéro : `N` (abréviation historique de *nulla*, « aucun »),
 * les Romains n'ayant pas de chiffre standard pour zéro.
 */
export const ROMAN_DIGITS: readonly string[] = [
  'N',
  'I',
  'II',
  'III',
  'IV',
  'V',
  'VI',
  'VII',
  'VIII',
  'IX',
];

/** Repli affiché si un chiffre transmis est hors [0, 9] ou non entier (jamais d'exception). */
export const ROMAN_FALLBACK_GLYPH = '?';

/** Séparateur visuel entre deux chiffres romains pour éviter toute ambiguïté (ex. `I · V` ≠ `IV`). */
export const ROMAN_DIGIT_SEPARATOR = ' · ';

/** Convertit un chiffre décimal (0–9) en chiffre romain, avec repli sûr hors bornes. */
export function formatRomanDigit(digit: number): string {
  if (typeof digit !== 'number' || !Number.isInteger(digit) || digit < 0 || digit > 9) {
    return ROMAN_FALLBACK_GLYPH;
  }
  return ROMAN_DIGITS[digit] ?? ROMAN_FALLBACK_GLYPH;
}

/**
 * Convertit un code numérique (suite de chiffres 0–9) chiffre par chiffre en chaîne romaine.
 * Ex. `[4, 0, 9, 2]` → `'IV · N · IX · II'`, `[]` → `''`. Ne lève jamais d'exception.
 */
export function formatRomanDigits(code: readonly number[]): string {
  if (!Array.isArray(code) || code.length === 0) return '';
  return code.map((digit) => formatRomanDigit(digit)).join(ROMAN_DIGIT_SEPARATOR);
}

/**
 * Vérifie strictement une saisie textuelle face au code attendu (longueur et chaque chiffre 0–9).
 * Refuse toute entrée vide, partielle, trop longue ou contenant des caractères non numériques.
 */
export function checkDoorCode(input: string, code: readonly number[]): boolean {
  if (typeof input !== 'string' || !Array.isArray(code) || code.length === 0) return false;
  if (input.length !== code.length) return false;
  for (let i = 0; i < code.length; i += 1) {
    const expected = code[i];
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0 || expected > 9) {
      return false;
    }
    const ch = input.charCodeAt(i);
    if (ch < 48 || ch > 57) return false;
    if (ch - 48 !== expected) return false;
  }
  return true;
}

/**
 * Dérive de manière déterministe le code de la salle forte depuis la graine du labyrinthe.
 * Partagé entre l'hôte (validation) et la scène VR (plaque visuelle en chiffres romains)
 * sans exposer le code dans les snapshots réseau.
 */
export function deriveVaultCode(seed: number, length = VAULT_CODE_LENGTH): number[] {
  const safeSeed = Number.isFinite(seed) ? seed >>> 0 : 0;
  const safeLength = Number.isInteger(length) && length > 0 ? length : VAULT_CODE_LENGTH;
  const rng = createRng((safeSeed ^ 0x27d4eb2f) >>> 0);
  return Array.from({ length: safeLength }, () => rng.nextInt(10));
}
