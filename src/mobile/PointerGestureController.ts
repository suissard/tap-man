import type { Vec2 } from '../sim/types.ts';

export const DEFAULT_STALE_POINTER_TIMEOUT_MS = 10_000;

export interface PointerEventTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  hasPointerCapture?(pointerId: number): boolean;
}

export type ClientToWorldFn = (clientX: number, clientY: number) => Vec2 | null;

export interface PointerGestureCallbacks {
  onFingerDown: (worldPoint: Vec2) => void;
  onFingerMove: (worldPoint: Vec2) => void;
  onFingerUp: () => void;
  onFingerCancel: () => void;
}

export interface PointerGestureOptions {
  target: PointerEventTarget;
  clientToWorld: ClientToWorldFn;
  canStart?: () => boolean;
  callbacks: PointerGestureCallbacks;
  staleTimeoutMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * Contrôleur de gestes tactiles / pointeur à doigt unique.
 * Ne dépend ni de la simulation, ni du réseau, ni du canvas de rendu.
 * Protège contre les pointeurs bloqués via `lostpointercapture`, `pointercancel`
 * et un garde-fou temporel.
 */
export class PointerGestureController {
  private readonly target: PointerEventTarget;
  private readonly clientToWorld: ClientToWorldFn;
  private readonly canStart: (() => boolean) | undefined;
  private readonly callbacks: PointerGestureCallbacks;
  private readonly staleTimeoutMs: number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => void;

  private activePointerId: number | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly onPointerDownBound = (event: Event) => this.handlePointerDown(event);
  private readonly onPointerMoveBound = (event: Event) => this.handlePointerMove(event);
  private readonly onPointerUpBound = (event: Event) => this.handlePointerUp(event);
  private readonly onPointerCancelBound = (event: Event) => this.handlePointerCancel(event);
  private readonly onLostPointerCaptureBound = (event: Event) => this.handleLostPointerCapture(event);

  constructor(options: PointerGestureOptions) {
    this.target = options.target;
    this.clientToWorld = options.clientToWorld;
    this.canStart = options.canStart;
    this.callbacks = options.callbacks;
    this.staleTimeoutMs = options.staleTimeoutMs ?? DEFAULT_STALE_POINTER_TIMEOUT_MS;
    this.setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));

    this.target.addEventListener('pointerdown', this.onPointerDownBound);
    this.target.addEventListener('pointermove', this.onPointerMoveBound);
    this.target.addEventListener('pointerup', this.onPointerUpBound);
    this.target.addEventListener('pointercancel', this.onPointerCancelBound);
    this.target.addEventListener('lostpointercapture', this.onLostPointerCaptureBound);
  }

  getActivePointerId(): number | null {
    return this.activePointerId;
  }

  isActive(): boolean {
    return this.activePointerId !== null;
  }

  reset(): void {
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    this.clearWatchdog();
    if (pointerId !== null) {
      this.releaseCapture(pointerId);
    }
  }

  destroy(): void {
    this.reset();
    this.target.removeEventListener('pointerdown', this.onPointerDownBound);
    this.target.removeEventListener('pointermove', this.onPointerMoveBound);
    this.target.removeEventListener('pointerup', this.onPointerUpBound);
    this.target.removeEventListener('pointercancel', this.onPointerCancelBound);
    this.target.removeEventListener('lostpointercapture', this.onLostPointerCaptureBound);
  }

  private armWatchdog(pointerId: number): void {
    this.clearWatchdog();
    if (this.staleTimeoutMs <= 0) return;
    this.watchdogTimer = this.setTimeoutFn(() => {
      if (this.activePointerId !== pointerId) return;
      this.watchdogTimer = null;
      this.activePointerId = null;
      this.releaseCapture(pointerId);
      console.warn(
        `[PointerGestureController] Pointeur #${pointerId} actif depuis ${this.staleTimeoutMs} ms sans pointerup/cancel : relâchement automatique.`,
      );
      this.callbacks.onFingerUp();
    }, this.staleTimeoutMs);
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer === null) return;
    this.clearTimeoutFn(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  private capturePointer(pointerId: number): void {
    if (typeof this.target.setPointerCapture !== 'function') return;
    try {
      this.target.setPointerCapture(pointerId);
    } catch {
      // Capture non supportée ou pointeur déjà terminé.
    }
  }

  private releaseCapture(pointerId: number): void {
    if (typeof this.target.releasePointerCapture !== 'function') return;
    try {
      this.target.releasePointerCapture(pointerId);
    } catch {
      // Déjà relâché.
    }
  }

  private handlePointerDown(event: Event): void {
    const e = event as PointerEvent;
    if (this.canStart && !this.canStart()) return;
    if (this.activePointerId !== null) return;
    const pt = this.clientToWorld(e.clientX, e.clientY);
    if (!pt) return;
    this.activePointerId = e.pointerId;
    this.capturePointer(e.pointerId);
    this.armWatchdog(e.pointerId);
    this.callbacks.onFingerDown(pt);
  }

  private handlePointerMove(event: Event): void {
    const e = event as PointerEvent;
    if (this.activePointerId !== e.pointerId) return;
    const pt = this.clientToWorld(e.clientX, e.clientY);
    if (!pt) return;
    this.callbacks.onFingerMove(pt);
  }

  private handlePointerUp(event: Event): void {
    const e = event as PointerEvent;
    if (this.activePointerId !== e.pointerId) return;
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    this.clearWatchdog();
    this.releaseCapture(pointerId);
    this.callbacks.onFingerUp();
  }

  private handlePointerCancel(event: Event): void {
    const e = event as PointerEvent;
    if (this.activePointerId !== e.pointerId) return;
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    this.clearWatchdog();
    this.releaseCapture(pointerId);
    this.callbacks.onFingerCancel();
  }

  private handleLostPointerCapture(event: Event): void {
    const e = event as PointerEvent;
    if (this.activePointerId !== e.pointerId) return;
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    this.clearWatchdog();
    this.releaseCapture(pointerId);
    this.callbacks.onFingerCancel();
  }
}
