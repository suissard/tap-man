import { isAiSkillName, type AiSkillName } from './ai/skill.ts';
import type { VrInactiveReason } from './net/protocol.ts';
import type { GameStatus } from './sim/types.ts';

export const DESKTOP_SESSION_PARAM = 'desktop';
/** `?tuto=1` : commence par le tutoriel à deux. */
export const TUTORIAL_PARAM = 'tuto';
export const DESKTOP_SESSION_VALUE = '1';
export const DESKTOP_SESSION_BANNER_TEXT =
  'Session de bureau — pause d’arrière-plan désactivée';
export const VR_INACTIVITY_TIMEOUT_MS = 2500;

/** `?custom=ID` : niveau personnalisé, du joueur ou fourni avec le jeu. */
export const CUSTOM_LEVEL_PARAM = 'custom';

/**
 * `mobile` : carte du joueur « Main ». `play` : vue du coureur. `edit` : éditeur de niveaux.
 * `levels` : menu des cartes, classiques et personnalisées.
 */
export type AppMode = 'mobile' | 'play' | 'edit' | 'levels';

/** Catégorie du menu des cartes : graines du catalogue, ou cartes personnalisées (`?cat=perso`). */
export type MapCategory = 'classic' | 'custom';
export const MAP_CATEGORY_PARAM = 'cat';
const CUSTOM_CATEGORY_VALUE = 'perso';

export function parseMapCategory(params: URLSearchParams): MapCategory {
  return params.get(MAP_CATEGORY_PARAM) === CUSTOM_CATEGORY_VALUE ? 'custom' : 'classic';
}

/** Mode demandé par l'URL ; les anciens liens `vr` et `sim` ouvrent la vue commune. */
export function parseAppMode(params: URLSearchParams): AppMode | null {
  const mode = params.get('mode');
  if (mode === 'mobile' || mode === 'edit' || mode === 'levels') return mode;
  return mode === 'play' || mode === 'vr' || mode === 'sim' ? 'play' : null;
}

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

/** Niveau de départ demandé par `?level=N` (1 par défaut) ; borné ensuite par le catalogue. */
export function parseStartLevel(params: URLSearchParams): number {
  const level = Number(params.get('level'));
  return Number.isInteger(level) && level > 0 ? level : 1;
}

export function parseTutorialFlag(params: URLSearchParams): boolean {
  return params.get(TUTORIAL_PARAM) === '1';
}

/** Partenaire IA demandé par `?ai=novice|normal|expert` ; toute autre valeur vaut `normal`. */
export function parseAiSkill(params: URLSearchParams): AiSkillName | null {
  const value = params.get('ai');
  if (value === null) return null;
  return isAiSkillName(value) ? value : 'normal';
}

/** Carte imposée par `?seed=N`, ou `null` pour une carte tirée au hasard. */
export function parseSeed(params: URLSearchParams): number | null {
  return parseSeedText(params.get('seed') ?? '');
}

/** Numéro de carte saisi par le joueur, ou `null` s'il n'est pas valide. */
export function parseSeedText(text: string): number | null {
  const value = text.trim();
  if (!/^\d{1,10}$/.test(value)) return null;
  const seed = Number(value);
  return seed <= 0xffff_ffff ? seed : null;
}

/**
 * Construit une URL de mode (`mobile`, `play`, `edit`, `levels`) en propageant `&desktop=1`
 * uniquement lorsque le mode session de bureau est explicitement activé.
 */
export function buildModeUrl(
  mode: AppMode,
  options?: {
    code?: string;
    ai?: AiSkillName;
    seed?: number | null;
    /** Identifiant d'un niveau personnalisé : il l'emporte sur `seed`. */
    custom?: string | null;
    /** Menu des cartes : catégorie et niveau à montrer d'abord. */
    category?: MapCategory;
    level?: number;
    tutorial?: boolean;
    desktopSession?: boolean;
    basePath?: string;
  },
): string {
  const params = new URLSearchParams();
  params.set('mode', mode);
  if (options?.code) {
    params.set('code', options.code);
  }
  if (options?.ai) {
    params.set('ai', options.ai);
  }
  if (options?.custom) {
    params.set(CUSTOM_LEVEL_PARAM, options.custom);
  } else if (typeof options?.seed === 'number') {
    params.set('seed', String(options.seed));
  }
  if (options?.category === 'custom') {
    params.set(MAP_CATEGORY_PARAM, CUSTOM_CATEGORY_VALUE);
  }
  if (options?.level !== undefined) {
    params.set('level', String(options.level));
  }
  if (options?.tutorial === true) {
    params.set(TUTORIAL_PARAM, '1');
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

  canEmitPose(): boolean {
    if (this.xrSessionActive) {
      return this.xrVisibilityState !== 'hidden';
    }
    return !this.documentHidden || this.desktopSession;
  }
}

/**
 * Garde d'inactivité VR côté hôte mobile basé sur la réception effective de poses (30 Hz).
 * - Hors session de bureau (casque réel) : met en pause si aucune pose n'est reçue
 *   pendant plus de `timeoutMs` (2 500 ms par défaut) lorsque la partie est en `playing`.
 * - En session de bureau (`?desktop=1`) : jamais de pause d'inactivité VR, tout en
 *   conservant le suivi de silence remis à zéro à chaque pose reçue.
 * - Hors statut `playing` (`waiting`, `ready`, `victory`, `defeat`) : aucune pause possible.
 */
export class VrInactivityGuard {
  readonly desktopSession: boolean;
  readonly timeoutMs: number;
  private activeSinceMs: number | null = null;
  private lastPoseAtMs: number | null = null;

  constructor(desktopSession: boolean, timeoutMs = VR_INACTIVITY_TIMEOUT_MS) {
    this.desktopSession = desktopSession;
    this.timeoutMs = timeoutMs;
  }

  onPlayingStarted(nowMs: number): void {
    this.activeSinceMs = nowMs;
    this.lastPoseAtMs = nowMs;
  }

  onPoseReceived(nowMs: number): void {
    this.lastPoseAtMs = nowMs;
  }

  reset(): void {
    this.activeSinceMs = null;
    this.lastPoseAtMs = null;
  }

  getLastPoseAtMs(): number | null {
    return this.lastPoseAtMs;
  }

  getSilenceDurationMs(nowMs: number): number {
    const refMs =
      this.activeSinceMs !== null && this.lastPoseAtMs !== null
        ? Math.max(this.activeSinceMs, this.lastPoseAtMs)
        : (this.lastPoseAtMs ?? this.activeSinceMs);
    return refMs === null ? 0 : Math.max(0, nowMs - refMs);
  }

  shouldPause(status: GameStatus, nowMs: number): boolean {
    if (status !== 'playing') {
      this.activeSinceMs = null;
      return false;
    }
    if (this.activeSinceMs === null) {
      this.activeSinceMs = this.lastPoseAtMs ?? nowMs;
    }
    if (this.desktopSession) {
      return false;
    }
    return this.getSilenceDurationMs(nowMs) > this.timeoutMs;
  }
}
