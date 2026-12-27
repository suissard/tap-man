import type { VoiceView } from './VoiceChat.ts';

/** État affiché par les boutons « parler » : pilote leur couleur (`data-voice`). */
export type VoiceTone = 'off' | 'ready' | 'talking' | 'error';

export function voiceTone(view: VoiceView): VoiceTone {
  if (view.talking) return 'talking';
  if (view.micStatus === 'denied' || view.micStatus === 'unavailable') return 'error';
  return view.settings.micOn && view.micStatus === 'open' ? 'ready' : 'off';
}

/** Libellé complet : ce que fait le micro, ou ce que ferait un appui. */
export function describeMic(view: VoiceView): string {
  if (view.micStatus === 'requesting') return 'Autorisez le micro…';
  if (view.micStatus === 'denied') return 'Micro refusé';
  if (view.micStatus === 'unavailable') return 'Micro indisponible';
  if (!view.settings.micOn) return view.micStatus === 'open' ? 'Micro coupé' : 'Activer le micro';
  if (view.talking) return 'Vous parlez';
  return view.settings.pushToTalk ? 'Maintenir pour parler' : 'Micro ouvert';
}

/** Même information, assez courte pour un bouton rond. */
export function describeMicShort(view: VoiceView): string {
  if (view.talking) return 'Vous parlez';
  if (voiceTone(view) !== 'ready') return 'Micro coupé';
  return view.settings.pushToTalk ? 'Parler' : 'Micro ouvert';
}

/** Explication d'une erreur, avec ce que le joueur peut faire. */
export function describeMicProblem(view: VoiceView): string {
  if (view.micStatus === 'denied') {
    return 'Le navigateur bloque le micro : autorisez-le pour ce site, puis réactivez-le ici.';
  }
  if (view.micStatus === 'unavailable') {
    return 'Aucun micro utilisable. Vérifiez qu’il est branché et que la page est ouverte en HTTPS.';
  }
  return '';
}

export function formatVolume(volume: number): string {
  return volume === 0 ? 'Coupé' : `${Math.round(volume * 100)} %`;
}
