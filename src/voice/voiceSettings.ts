export const VOICE_STORAGE_KEY = 'tapman.voice';

export interface VoiceSettings {
  /** Le joueur veut être entendu. Faux au premier lancement : le micro ne s'ouvre jamais seul. */
  micOn: boolean;
  /** Vrai : la voix ne part que pendant l'appui sur la commande « parler ». */
  pushToTalk: boolean;
  /** Volume de la voix du partenaire, de 0 à 1. */
  voiceVolume: number;
  /** Volume des sons du jeu, de 0 à 1. */
  gameVolume: number;
}

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = {
  micOn: false,
  pushToTalk: false,
  voiceVolume: 1,
  gameVolume: 1,
};

export interface VoiceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function clampVolume(value: unknown, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

export function loadVoiceSettings(storage: VoiceStorage | null): VoiceSettings {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(VOICE_STORAGE_KEY) ?? 'null');
    if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_VOICE_SETTINGS };
    const saved = raw as Record<string, unknown>;
    return {
      micOn: saved.micOn === true,
      pushToTalk: saved.pushToTalk === true,
      voiceVolume: clampVolume(saved.voiceVolume),
      gameVolume: clampVolume(saved.gameVolume),
    };
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function saveVoiceSettings(settings: VoiceSettings, storage: VoiceStorage | null): void {
  try {
    storage?.setItem(VOICE_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Stockage indisponible : réglages valables pour cette session uniquement.
  }
}
