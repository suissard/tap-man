import './style.css';
import { findLevel } from './levels/levelStore.ts';
import { clearSavedGame } from './mobile/hostPersistence.ts';
import {
  CUSTOM_LEVEL_PARAM,
  parseAiSkill,
  parseAppMode,
  parseDesktopSessionFlag,
  parseMapCategory,
  parseSeed,
  parseStartLevel,
  parseTutorialFlag,
} from './sessionPolicy.ts';
import { isPlayable } from './sim/levelCheck.ts';
import { resolveLevel } from './sim/levelFormat.ts';

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) throw new Error('Conteneur #app introuvable.');

  const params = new URLSearchParams(window.location.search);
  const mode = parseAppMode(params);
  const code = params.get('code') ?? '';
  const desktopSession = parseDesktopSessionFlag(params);
  const level = parseStartLevel(params);
  const ai = parseAiSkill(params);
  const seed = parseSeed(params);
  const tutorial = parseTutorialFlag(params);

  const customId = params.get(CUSTOM_LEVEL_PARAM);

  if (mode === 'edit') {
    const { EditorApp } = await import('./editor/EditorApp.ts');
    new EditorApp(root, { levelId: customId, seed, desktopSession });
    return;
  }

  const custom = customId && mode !== 'levels' ? findLevel(customId) : null;
  if (mode === 'levels' || (mode && customId && !(custom && isPlayable(resolveLevel(custom.level))))) {
    let notice: string | undefined;
    if (mode !== 'levels') {
      notice = custom
        ? 'Ce niveau n’est pas encore jouable : ouvrez-le dans l’éditeur pour voir ce qui manque.'
        : 'Ce niveau n’existe pas sur cet appareil.';
    }
    const { LevelsApp } = await import('./levels/LevelsApp.ts');
    // Un lien vers une carte personnalisée injouable mène à la catégorie où la corriger.
    const category = notice ? 'custom' : parseMapCategory(params);
    new LevelsApp(root, { desktopSession, notice, category, level });
    return;
  }

  // Chargement à la demande : le téléphone ne télécharge jamais Three.js.
  if (mode === 'mobile') {
    const { MobileApp } = await import('./mobile/MobileApp.ts');
    new MobileApp(root, desktopSession, level, undefined, { ai, seed, custom, tutorial });
    return;
  }
  if (mode === 'play') {
    const { InGameApp } = await import('./ingame/InGameApp.ts');
    new InGameApp(root, code, desktopSession, ai ? { skill: ai, level, seed, custom: custom?.level, tutorial } : null);
    return;
  }

  // Repasser par l'accueil signifie vouloir une nouvelle salle.
  clearSavedGame();
  const { MenuApp } = await import('./menu/MenuApp.ts');
  const menu = new MenuApp(root, { desktopSession });
  // Décor facultatif : sans lui, le menu reste entièrement utilisable.
  menu.startBackdrop().catch((err: unknown) => console.warn('Fond animé indisponible.', err));
}

bootstrap().catch((err: unknown) => {
  console.error(err);
  const root = document.getElementById('app');
  if (root) {
    root.textContent = 'Le chargement du jeu a échoué. Vérifiez la connexion puis rechargez la page.';
  }
});
