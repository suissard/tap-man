import { LESSONS, TUTORIAL_NAME } from '../sim/tutorial.ts';
import type { VrHudView } from './hudState.ts';

export type XrPromptTone = 'info' | 'warn' | 'err' | 'ok';

export interface XrPrompt {
  title: string;
  body: string;
  tone: XrPromptTone;
}

export interface XrPromptInput {
  view: VrHudView;
  /** Nom de la carte, `null` tant qu'aucune partie n'est chargée. */
  mapLabel: string | null;
  connected: boolean;
  hostPaused: boolean;
  hostStale: boolean;
  /** Secondes restantes de calibrage, ou `null` hors calibrage. */
  calibrationRemaining: number | null;
  seated: boolean;
  /** Une IA tient la carte : le coureur relance lui-même la partie. */
  solo?: boolean;
  /** Étape du tutoriel à rappeler maintenant, ou `null`. */
  lesson?: XrPrompt | null;
  /** Vrai dans le tutoriel : on le termine, on ne le gagne pas. */
  tutorial?: boolean;
  /** Message temporaire (bonus ramassé, calibrage refusé…). */
  toast: string | null;
}

const LESSON_SHOWN_SECONDS = 10;
const LESSON_REMINDER_EVERY = 30;
const LESSON_REMINDER_SECONDS = 6;

/**
 * Le panneau est au milieu de la vue : la consigne s'affiche au début de l'étape, puis revient
 * brièvement tant que l'étape n'est pas réussie.
 */
export function deriveLessonPrompt(
  step: number,
  done: boolean,
  secondsOnStep: number,
  control: string,
): XrPrompt | null {
  const lesson = LESSONS[step];
  if (!lesson) return null;
  if (done) return { title: 'Réussi à deux !', body: '', tone: 'ok' };
  const reminder = secondsOnStep % LESSON_REMINDER_EVERY;
  const shown =
    secondsOnStep < LESSON_SHOWN_SECONDS ||
    (secondsOnStep >= LESSON_REMINDER_EVERY && reminder < LESSON_REMINDER_SECONDS);
  if (!shown) return null;
  return {
    title: `${step + 1}/${LESSONS.length} · ${lesson.title}`,
    body: control ? `${lesson.runner} (${control})` : lesson.runner,
    tone: 'info',
  };
}

/** Coupe un texte en lignes d'au plus `max` caractères, sans couper les mots. */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last.length + 1 + word.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/**
 * Message affiché devant le joueur en immersion : en session XR, aucun élément HTML
 * (bannière, modale) n'est visible. Du plus bloquant au moins bloquant.
 */
export function deriveXrPrompt(input: XrPromptInput): XrPrompt | null {
  const { view } = input;
  const posture = input.seated ? 'Assis bien droit' : 'Debout';
  if (!input.connected) {
    return view.hasAuthoritativeState
      ? {
          title: 'Connexion perdue',
          body: 'Partie en pause. Reconnexion au mobile en cours…',
          tone: 'err',
        }
      : {
          title: 'Pas encore connecté',
          body: 'Quittez la VR et saisissez le code affiché sur le mobile.',
          tone: 'warn',
        };
  }
  if (!view.hasAuthoritativeState) {
    return { title: 'Synchronisation…', body: 'Réception de la partie du mobile.', tone: 'info' };
  }
  if (view.gameOverOverlay === 'victory') {
    const body = input.solo
      ? 'Appuyez sur la gâchette pour continuer.'
      : 'Le mobile peut lancer le niveau suivant.';
    return { title: input.tutorial ? 'Tutoriel terminé !' : 'Victoire !', body, tone: 'ok' };
  }
  if (view.gameOverOverlay === 'defeat') {
    const body = input.solo
      ? 'Appuyez sur la gâchette pour rejouer.'
      : 'Le mobile peut relancer une partie.';
    return { title: 'Défaite', body, tone: 'err' };
  }
  if (input.hostPaused) {
    return { title: 'Mobile en pause', body: 'Le joueur mobile doit reprendre la partie.', tone: 'warn' };
  }
  if (input.hostStale) {
    return { title: 'Signal interrompu', body: 'Le mobile ne répond plus.', tone: 'err' };
  }
  if (input.calibrationRemaining !== null) {
    return {
      title: input.seated ? 'Asseyez-vous droit' : 'Tenez-vous droit',
      body: `Gâchette pour valider, ou patientez ${Math.max(1, Math.ceil(input.calibrationRemaining))} s.`,
      tone: 'info',
    };
  }
  if (view.showReadyOverlay) {
    return view.isResuming
      ? { title: 'Partie en pause', body: `${posture}, appuyez sur la gâchette pour reprendre.`, tone: 'warn' }
      : {
          title: input.mapLabel ?? (input.tutorial ? TUTORIAL_NAME : `Niveau ${view.level}`),
          body: `${posture}, appuyez sur la gâchette pour commencer.`,
          tone: 'info',
        };
  }
  if (input.lesson) return input.lesson;
  if (input.toast) return { title: input.toast, body: '', tone: 'info' };
  return null;
}
