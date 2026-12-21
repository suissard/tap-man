import type { VrInactiveReason } from './net/protocol.ts';

export const DESKTOP_SESSION_PARAM = 'desktop';
export const DESKTOP_SESSION_VALUE = '1';
export const DESKTOP_SESSION_BANNER_TEXT =
  'Session de bureau — pause d’arrière-plan désactivée';

export type AppMode = 'mobile' | 'vr' | 'sim';
export type XrSessionVisibility = 'visible' | 'visible-blurred' | 'hidden';

export interface HostVisibilityTransition {
  shouldPauseNow: boolean;
  needsBackgroundTicker: boolean;
  showReturnedBanner: boolean;
}

export interface VrVisibilityTransition {
  inactiveReason: VrInactiveReason | null;
  needsBackgroundKeepalive: boolean;
}

/**
 * Lit exclusivement le paramètre d'URL explicite `?desktop=1`.
 * Ne déduit jamais le mode depuis la taille d'écran, le user-agent ou `visibilityState`.
 */
export function parseDesktopSessionFlag(
  search: string | URLSearchParams | null | undefined,
): boolean {
  if (!search) return false;
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  return params.get(DESKTOP_SESSION_PARAM) === DESKTOP_SESSION_VALUE;
}

/**
 * Construit une URL de mode (`mobile`, `vr`, `sim`) en propageant `&desktop=1`
 * uniquement lorsque le mode session de bureau est explicitement activé.
 */
export function buildModeUrl(
  mode: AppMode,
  options?: { code?: string; desktopSession?: boolean; basePath?: string },
): string {
  const params = new URLSearchParams();
  params.set('mode', mode);
  if (options?.code) {
    params.set('code', options.code);
  }
  if (options?.desktopSession === true) {
    params.set(DESKTOP_SESSION_PARAM, DESKTOP_SESSION_VALUE);
  }
  const basePath = options?.basePath ?? '';
  return `${basePath}?${params.toString()}`;
}

/**
 * Garde de visibilité côté hôte mobile.
 * - Hors session de bureau : `document.hidden` ou `pagehide` mettent la simulation en pause.
 * - En session de bureau (`?desktop=1`) : la pause d'arrière-plan est désactivée et un
 *   ticker de secours prend le relais tant que l'onglet est masqué.
 */
export class HostBackgroundGuard {
  readonly desktopSession: boolean;
  private pausedForBackground = false;
  private documentHidden = false;

  constructor(desktopSession: boolean) {
    this.desktopSession = desktopSession;
  }

  isPausedForBackground(): boolean {
    return this.pausedForBackground;
  }

  isDocumentHidden(): boolean {
    return this.documentHidden;
  }

  canSimulate(): boolean {
    return !this.pausedForBackground;
  }

  onVisibilityChange(hidden: boolean): HostVisibilityTransition {
    this.documentHidden = hidden;

    if (hidden) {
      if (this.desktopSession) {
        return {
          shouldPauseNow: false,
          needsBackgroundTicker: true,
          showReturnedBanner: false,
        };
      }
      if (!this.pausedForBackground) {
        this.pausedForBackground = true;
        return {
          shouldPauseNow: true,
          needsBackgroundTicker: false,
          showReturnedBanner: false,
        };
      }
      return {
        shouldPauseNow: false,
        needsBackgroundTicker: false,
        showReturnedBanner: false,
      };
    }

    return {
      shouldPauseNow: false,
      needsBackgroundTicker: false,
      showReturnedBanner: this.pausedForBackground,
    };
  }

  onPageHide(): { shouldPauseNow: boolean } {
    if (!this.desktopSession && !this.pausedForBackground) {
      this.pausedForBackground = true;
      return { shouldPauseNow: true };
    }
    return { shouldPauseNow: false };
  }

  resume(): void {
    this.pausedForBackground = false;
  }
}

/**
 * Garde d'activité côté client VR / simulateur bureau.
 * - En session WebXR active : `document.visibilityState`, `window.blur` et `pagehide`
 *   ne mettent pas la partie en pause ; seuls `xrSession.visibilityState === 'hidden'`
 *   et la fin de session XR déclenchent `vr_inactive`.
 * - En session de bureau (`?desktop=1`) hors WebXR : `document.hidden` et `pagehide`
 *   ne mettent pas la partie en pause et un keepalive réseau reste actif.
 * - Hors mode bureau et hors WebXR : comportement de sécurité conservé.
 */
export class VrActivityGuard {
  readonly desktopSession: boolean;
  private xrSessionActive = false;
  private xrVisibilityState: XrSessionVisibility | null = null;
  private documentHidden = false;
  private windowFocused = true;

  constructor(desktopSession: boolean) {
    this.desktopSession = desktopSession;
  }

  isXrSessionActive(): boolean {
    return this.xrSessionActive;
  }

  getXrVisibilityState(): XrSessionVisibility | null {
    return this.xrVisibilityState;
  }

  isWindowFocused(): boolean {
    return this.windowFocused;
  }

  isDocumentHidden(): boolean {
    return this.documentHidden;
  }

  onDocumentVisibilityChange(hidden: boolean): VrVisibilityTransition {
    this.documentHidden = hidden;

    if (!hidden) {
      return { inactiveReason: null, needsBackgroundKeepalive: false };
    }

    if (this.xrSessionActive) {
      return { inactiveReason: null, needsBackgroundKeepalive: false };
    }

    if (this.desktopSession) {
      return { inactiveReason: null, needsBackgroundKeepalive: true };
    }

    return { inactiveReason: 'hidden', needsBackgroundKeepalive: false };
  }

  onWindowBlur(): VrInactiveReason | null {
    this.windowFocused = false;
    return null;
  }

  onWindowFocus(): void {
    this.windowFocused = true;
  }

  onPageHide(): VrInactiveReason | null {
    if (this.desktopSession || this.xrSessionActive) {
      return null;
    }
    return 'pagehide';
  }

  onXrSessionStart(initialVisibilityState: XrSessionVisibility = 'visible'): void {
    this.xrSessionActive = true;
    this.xrVisibilityState = initialVisibilityState;
  }

  onXrVisibilityChange(state: XrSessionVisibility): VrInactiveReason | null {
    this.xrVisibilityState = state;
    if (!this.xrSessionActive) {
      return null;
    }
    if (state === 'hidden') {
      return 'xr_hidden';
    }
    return null;
  }

  onXrSessionEnd(): VrInactiveReason | null {
    if (!this.xrSessionActive) {
      return null;
    }
    this.xrSessionActive = false;
    this.xrVisibilityState = null;
    return 'xr_ended';
  }
}
