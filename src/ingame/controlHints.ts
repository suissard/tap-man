import type { SnapshotExtras } from '../net/protocol.ts';
import { BONUS_LABELS } from '../sim/extras.ts';
import type { Lesson } from '../sim/tutorial.ts';
import type { InteractDevice } from '../sim/types.ts';
import type { ActionTarget } from './PlayerInteractions.ts';
import type { ControlScheme } from './input/types.ts';

/** Tout ce que l'interface dit des commandes, par moyen de contrôle. */
export const ACTION_LABELS: Readonly<Record<ControlScheme, string>> = {
  xr: 'grip',
  keyboard: 'clic droit',
  touch: 'bouton d’action',
};

export const CONTROLS_HINTS: Readonly<Record<ControlScheme, string>> = {
  xr: 'Manettes : stick déplacer / snap-turn · gâchette tirer · grip agripper · A confort · B/Y calibrer · X parler · clic stick gauche : son et voix | Mains : pincement gauche avancer · pincement droit tirer · poing agripper',
  keyboard:
    'WASD / ZQSD : déplacer · Souris : regarder · Clic gauche : tirer · Clic droit : action · C : s’accroupir · T : parler · P : son et voix · Échap : libérer la souris',
  touch: '',
};

/** Commande rappelée au coureur avec la consigne du tutoriel. */
export const LESSON_CONTROLS: Readonly<
  Record<ControlScheme, Readonly<Record<NonNullable<Lesson['control']>, string>>>
> = {
  xr: { move: 'stick gauche', fire: 'gâchette', action: 'grip' },
  keyboard: { move: 'ZQSD / WASD', fire: 'clic gauche', action: 'clic droit maintenu' },
  touch: { move: 'manche gauche', fire: 'bouton Tir', action: 'bouton Action maintenu' },
};

const DEVICE_LABELS: Readonly<Record<InteractDevice, string>> = {
  crank: 'Manivelle',
  breaker: 'Disjoncteur',
  lever: 'Levier',
  keypad: 'Porte',
};

const XR_GADGET_HINTS: Readonly<Record<InteractDevice, string>> = {
  crank: 'Manivelle : saisissez la poignée (grip) et tournez',
  breaker: 'Disjoncteur : saisissez le levier (grip) et relevez-le',
  lever: 'Levier : tenez-le (grip) pendant que le mobile appuie sur la dalle',
  keypad: 'Porte verrouillée : dictez les chiffres romains au mobile',
};

export function gadgetHint(device: InteractDevice, scheme: ControlScheme): string {
  if (scheme === 'xr' || device === 'keypad') return XR_GADGET_HINTS[device];
  const hold = `${DEVICE_LABELS[device]} : maintenez le ${ACTION_LABELS[scheme]}`;
  return device === 'lever' ? `${hold} pendant que le mobile appuie sur la dalle` : hold;
}

/** Avec une main IA, on dicte un chiffre en le visant. */
export function dictationHint(scheme: ControlScheme): string {
  return `visez chaque chiffre : ${LESSON_CONTROLS[scheme].fire}`;
}

/** Texte du bouton d'action tactile. */
export function actionButtonLabel(target: ActionTarget | null): string {
  if (!target) return 'Action';
  return target.kind === 'gadget' ? DEVICE_LABELS[target.device] : BONUS_LABELS[target.item];
}

/** Résumé « objet tenu · effets actifs » du HUD, à la seconde près. */
export function describeExtras(extras: SnapshotExtras, scheme: ControlScheme): string {
  const parts: string[] = [];
  if (extras.heldItem) parts.push(`${BONUS_LABELS[extras.heldItem]} (${ACTION_LABELS[scheme]})`);
  for (const kind of ['power', 'titan', 'xray'] as const) {
    if (extras[kind] > 0) parts.push(`${BONUS_LABELS[kind]} ${Math.ceil(extras[kind])} s`);
  }
  return parts.join(' · ');
}
