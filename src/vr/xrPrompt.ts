import type { VrHudView } from './hudState.ts';

export type XrPromptTone = 'info' | 'warn' | 'err' | 'ok';

export interface XrPrompt {
  title: string;
  body: string;
  tone: XrPromptTone;
}

export interface XrPromptInput {
  view: VrHudView;
  connected: boolean;
  hostPaused: boolean;
  hostStale: boolean;
  /** Secondes restantes de calibrage, ou `null` hors calibrage. */
  calibrationRemaining: number | null;
  seated: boolean;
  /** Message temporaire (bonus ramassé, calibrage refusé…). */
  toast: string | null;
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
    return { title: 'Victoire !', body: 'Le mobile peut lancer le niveau suivant.', tone: 'ok' };
  }
  if (view.gameOverOverlay === 'defeat') {
    return { title: 'Défaite', body: 'Le mobile peut relancer une partie.', tone: 'err' };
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
          title: `Niveau ${view.level}`,
          body: `${posture}, appuyez sur la gâchette pour commencer.`,
          tone: 'info',
        };
  }
  if (input.toast) return { title: input.toast, body: '', tone: 'info' };
  return null;
}
