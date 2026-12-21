import type { Vec2 } from '../sim/types.ts';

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
}

/**
 * Contrôleur de gestes tactiles / pointeur à doigt unique.
 * Ne dépend ni de la simulation, ni du réseau, ni du canvas de rendu.
 */
export class PointerGestureController {
  private readonly target: PointerEventTarget;
  private readonly clientToWorld: ClientToWorldFn;
  private readonly canStart: (() => boolean) | undefined;
  private readonly callbacks: PointerGestureCallbacks;
  private activePointerId: number | null = null;

  private readonly onPointerDownBound = (event: Event) => this.handlePointerDown(event);
  private readonly onPointerMoveBound = (event: Event) => this.handlePointerMove(event);
  private readonly onPointerUpBound = (event: Event) => this.handlePointerUp(event);
  private readonly onPointerCancelBound = (event: Event) => this.handlePointerCancel(event);

  constructor(options: PointerGestureOptions) {
    this.target = options.target;
    this.clientToWorld = options.clientToWorld;
    this.canStart = options.canStart;
    this.callbacks = options.callbacks;

    this.target.addEventListener('pointerdown', this.onPointerDownBound);
    this.target.addEventListener('pointermove', this.onPointerMoveBound);
    this.target.addEventListener('pointerup', this.onPointerUpBound);
    this.target.addEventListener('pointercancel', this.onPointerCancelBound);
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
    this.releaseCapture(pointerId);
    this.callbacks.onFingerUp();
  }

  private handlePointerCancel(event: Event): void {
    const e = event as PointerEvent;
    if (this.activePointerId !== e.pointerId) return;
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    this.releaseCapture(pointerId);
    this.callbacks.onFingerCancel();
  }
}
