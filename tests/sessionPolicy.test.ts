import { describe, expect, it } from 'vitest';
import {
  DESKTOP_SESSION_BANNER_TEXT,
  HostBackgroundGuard,
  VrActivityGuard,
  buildModeUrl,
  parseAppMode,
  parseAiSkill,
  parseDesktopSessionFlag,
  parseSeed,
} from '../src/sessionPolicy.ts';
import {
  FixedStepRunner,
  createSimState,
  markVrConnected,
  markVrReady,
  stepSimulation,
} from '../src/sim/engine.ts';

describe('Politique de session de bureau et cycle de vie WebXR', () => {
  it('en mode bureau, onglet masqué ne met pas l’hôte en pause et la simulation continue ; hors mode, pause garantie (non-régression)', () => {
    // 1. Mode bureau activé explicitement.
    const desktopGuard = new HostBackgroundGuard(true);
    const desktopState = createSimState(2026);
    markVrConnected(desktopState);
    markVrReady(desktopState);
    const initialGhosts = desktopState.ghosts.map((g) => ({ x: g.x, z: g.z }));

    const desktopTransition = desktopGuard.onVisibilityChange(true);
    expect(desktopTransition).toEqual({
      shouldPauseNow: false,
      needsBackgroundTicker: true,
      showReturnedBanner: false,
    });
    expect(desktopGuard.canSimulate()).toBe(true);
    expect(desktopGuard.isPausedForBackground()).toBe(false);
    expect(desktopGuard.onPageHide()).toEqual({ shouldPauseNow: false });

    const desktopRunner = new FixedStepRunner();
    for (let i = 0; i < 60; i += 1) {
      if (desktopGuard.canSimulate()) {
        desktopRunner.advance(1 / 60, (dt) => {
          stepSimulation(desktopState, dt);
        });
      }
    }
    expect(desktopState.tick).toBe(60);
    expect(
      desktopState.ghosts.some((g, i) => {
        const prev = initialGhosts[i];
        return prev !== undefined && (g.x !== prev.x || g.z !== prev.z);
      }),
    ).toBe(true);

    // Retour au premier plan en mode bureau : coupe le ticker de secours, pas de bannière de pause.
    expect(desktopGuard.onVisibilityChange(false)).toEqual({
      shouldPauseNow: false,
      needsBackgroundTicker: false,
      showReturnedBanner: false,
    });

    // 2. Hors mode bureau (comportement mobile réel) : onglet masqué => pause immédiate.
    const mobileGuard = new HostBackgroundGuard(false);
    const mobileState = createSimState(2026);
    markVrConnected(mobileState);
    markVrReady(mobileState);

    const mobileTransition = mobileGuard.onVisibilityChange(true);
    expect(mobileTransition).toEqual({
      shouldPauseNow: true,
      needsBackgroundTicker: false,
      showReturnedBanner: false,
    });
    expect(mobileGuard.canSimulate()).toBe(false);
    expect(mobileGuard.isPausedForBackground()).toBe(true);

    // Un second événement hidden ne redéclenche pas la pause.
    expect(mobileGuard.onVisibilityChange(true)).toEqual({
      shouldPauseNow: false,
      needsBackgroundTicker: false,
      showReturnedBanner: false,
    });

    // Tant que la pause est active, la simulation n'avance pas.
    const mobileRunner = new FixedStepRunner();
    for (let i = 0; i < 60; i += 1) {
      if (mobileGuard.canSimulate()) {
        mobileRunner.advance(1 / 60, (dt) => {
          stepSimulation(mobileState, dt);
        });
      }
    }
    expect(mobileState.tick).toBe(0);

    // Retour au premier plan : reste en pause avec bannière jusqu'à reprise manuelle.
    expect(mobileGuard.onVisibilityChange(false)).toEqual({
      shouldPauseNow: false,
      needsBackgroundTicker: false,
      showReturnedBanner: true,
    });
    expect(mobileGuard.canSimulate()).toBe(false);

    mobileGuard.resume();
    expect(mobileGuard.canSimulate()).toBe(true);
    expect(mobileGuard.onPageHide()).toEqual({ shouldPauseNow: true });
    expect(mobileGuard.isPausedForBackground()).toBe(true);
  });

  it('n’active jamais le drapeau session de bureau par défaut ni depuis un état de visibilité', () => {
    expect(DESKTOP_SESSION_BANNER_TEXT).toContain('Session de bureau');

    expect(parseDesktopSessionFlag(undefined)).toBe(false);
    expect(parseDesktopSessionFlag(null)).toBe(false);
    expect(parseDesktopSessionFlag('')).toBe(false);
    expect(parseDesktopSessionFlag('?mode=mobile')).toBe(false);
    expect(parseDesktopSessionFlag('?mode=sim')).toBe(false);
    expect(parseDesktopSessionFlag('?mode=vr')).toBe(false);
    expect(parseDesktopSessionFlag('?desktop=0')).toBe(false);
    expect(parseDesktopSessionFlag('?desktop=false')).toBe(false);
    expect(parseDesktopSessionFlag('?desktop=true')).toBe(false);
    expect(parseDesktopSessionFlag('?desktop=')).toBe(false);

    expect(parseDesktopSessionFlag('?desktop=1')).toBe(true);
    expect(parseDesktopSessionFlag('?mode=mobile&desktop=1')).toBe(true);
    expect(parseDesktopSessionFlag(new URLSearchParams('mode=sim&code=ABCD&desktop=1'))).toBe(true);

    expect(buildModeUrl('mobile')).toBe('?mode=mobile');
    expect(buildModeUrl('play', { code: 'ABCD' })).toBe('?mode=play&code=ABCD');
    expect(buildModeUrl('play', { code: 'ABCD', desktopSession: false })).toBe('?mode=play&code=ABCD');
    expect(buildModeUrl('play', { code: 'ABCD', desktopSession: true })).toBe(
      '?mode=play&code=ABCD&desktop=1',
    );
    expect(buildModeUrl('play', { desktopSession: true, basePath: 'https://example.test/' })).toBe(
      'https://example.test/?mode=play&desktop=1',
    );

    expect(buildModeUrl('play', { ai: 'expert', desktopSession: true })).toBe(
      '?mode=play&ai=expert&desktop=1',
    );

    // Aucun changement de visibilité ne peut activer desktopSession.
    const hostGuard = new HostBackgroundGuard(false);
    const vrGuard = new VrActivityGuard(false);
    for (let i = 0; i < 5; i += 1) {
      hostGuard.onVisibilityChange(true);
      hostGuard.onVisibilityChange(false);
      vrGuard.onDocumentVisibilityChange(true);
      vrGuard.onDocumentVisibilityChange(false);
      vrGuard.onWindowBlur();
      vrGuard.onWindowFocus();
    }
    expect(hostGuard.desktopSession).toBe(false);
    expect(vrGuard.desktopSession).toBe(false);
  });

  it('lit le partenaire IA et la carte imposés par l’adresse', () => {
    const ai = (search: string) => parseAiSkill(new URLSearchParams(search));
    expect(ai('mode=mobile')).toBeNull();
    expect(ai('ai=expert')).toBe('expert');
    expect(ai('ai=1')).toBe('normal');

    const seed = (search: string) => parseSeed(new URLSearchParams(search));
    expect(seed('seed=0')).toBe(0);
    expect(seed('seed=4294967295')).toBe(4294967295);
    for (const bad of ['', 'seed=', 'seed=-1', 'seed=1.5', 'seed=4294967296', 'seed=abc']) {
      expect(seed(bad)).toBeNull();
    }
  });

  it('client VR en session WebXR simulée : la perte de focus et document.hidden ne mettent pas en pause, mais la mise en veille/fin XR oui', () => {
    const vrGuard = new VrActivityGuard(false);

    // Hors XR et hors mode bureau : document.hidden et pagehide déclenchent la pause.
    expect(vrGuard.onDocumentVisibilityChange(true)).toEqual({
      inactiveReason: 'hidden',
      needsBackgroundKeepalive: false,
    });
    expect(vrGuard.onPageHide()).toBe('pagehide');

    // Entrée en session WebXR active.
    vrGuard.onXrSessionStart('visible');
    expect(vrGuard.isXrSessionActive()).toBe(true);
    expect(vrGuard.getXrVisibilityState()).toBe('visible');

    // Perte de focus de l'onglet : jamais de pause.
    expect(vrGuard.onWindowBlur()).toBeNull();
    expect(vrGuard.isWindowFocused()).toBe(false);
    vrGuard.onWindowFocus();
    expect(vrGuard.isWindowFocused()).toBe(true);

    // document.hidden / pagehide en immersive : jamais de pause.
    expect(vrGuard.onDocumentVisibilityChange(true)).toEqual({
      inactiveReason: null,
      needsBackgroundKeepalive: false,
    });
    expect(vrGuard.onPageHide()).toBeNull();

    // Superposition système XR (visible-blurred) : reste actif.
    expect(vrGuard.onXrVisibilityChange('visible-blurred')).toBeNull();
    expect(vrGuard.getXrVisibilityState()).toBe('visible-blurred');

    // Mise en veille / retrait du casque (xrSession.visibilityState === 'hidden') => pause.
    expect(vrGuard.onXrVisibilityChange('hidden')).toBe('xr_hidden');
    expect(vrGuard.getXrVisibilityState()).toBe('hidden');

    // Perte de session XR => pause.
    expect(vrGuard.onXrSessionEnd()).toBe('xr_ended');
    expect(vrGuard.isXrSessionActive()).toBe(false);
    expect(vrGuard.onXrSessionEnd()).toBeNull();

    // Une fois la session XR terminée, la protection document.hidden redevient active.
    expect(vrGuard.onDocumentVisibilityChange(true)).toEqual({
      inactiveReason: 'hidden',
      needsBackgroundKeepalive: false,
    });

    // En mode bureau (hors XR), document.hidden ne met pas en pause et active le keepalive.
    const desktopVrGuard = new VrActivityGuard(true);
    expect(desktopVrGuard.onDocumentVisibilityChange(true)).toEqual({
      inactiveReason: null,
      needsBackgroundKeepalive: true,
    });
    expect(desktopVrGuard.onPageHide()).toBeNull();
    expect(desktopVrGuard.onDocumentVisibilityChange(false)).toEqual({
      inactiveReason: null,
      needsBackgroundKeepalive: false,
    });
  });
});

describe('Mode demandé par l’URL', () => {
  it('ouvre la vue commune pour play et pour les anciens liens vr et sim', () => {
    const mode = (query: string) => parseAppMode(new URLSearchParams(query));
    expect(['mode=play', 'mode=vr', 'mode=sim'].map(mode)).toEqual(['play', 'play', 'play']);
    expect(mode('mode=mobile')).toBe('mobile');
    expect(mode('mode=edit')).toBe('edit');
    expect(mode('mode=levels')).toBe('levels');
    expect(mode('')).toBeNull();
    expect(mode('mode=autre')).toBeNull();
  });
});
