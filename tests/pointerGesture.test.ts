// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STALE_POINTER_TIMEOUT_MS,
  PointerGestureController,
} from '../src/mobile/PointerGestureController.ts';
import type { Vec2 } from '../src/sim/types.ts';

function makePointerEvent(
  type: string,
  init: { pointerId: number; clientX?: number; clientY?: number },
): Event {
  const clientX = init.clientX ?? 100;
  const clientY = init.clientY ?? 100;
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId },
    clientX: { value: clientX },
    clientY: { value: clientY },
  });
  return event;
}

function createTarget() {
  const el = document.createElement('div');
  const setPointerCapture = vi.fn<(pointerId: number) => void>();
  const releasePointerCapture = vi.fn<(pointerId: number) => void>();
  Object.defineProperties(el, {
    setPointerCapture: { value: setPointerCapture, configurable: true },
    releasePointerCapture: { value: releasePointerCapture, configurable: true },
  });
  return { el, setPointerCapture, releasePointerCapture };
}

function createCallbacks() {
  const order: string[] = [];
  return {
    order,
    onFingerDown: vi.fn((pt: Vec2) => {
      order.push(`down:${pt.x},${pt.z}`);
    }),
    onFingerMove: vi.fn((pt: Vec2) => {
      order.push(`move:${pt.x},${pt.z}`);
    }),
    onFingerUp: vi.fn(() => {
      order.push('up');
    }),
    onFingerCancel: vi.fn(() => {
      order.push('cancel');
    }),
  };
}

describe('PointerGestureController', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exécute le geste nominal down -> move -> up et libère proprement sur reset()', () => {
    const { el, setPointerCapture, releasePointerCapture } = createTarget();
    const callbacks = createCallbacks();
    const controller = new PointerGestureController({
      target: el,
      clientToWorld: (cx, cy) => ({ x: cx / 10, z: cy / 10 }),
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 20, clientY: 30 }));
    expect(controller.isActive()).toBe(true);
    expect(controller.getActivePointerId()).toBe(1);
    expect(setPointerCapture).toHaveBeenCalledWith(1);

    el.dispatchEvent(makePointerEvent('pointermove', { pointerId: 1, clientX: 40, clientY: 50 }));
    el.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 40, clientY: 50 }));

    expect(callbacks.order).toEqual(['down:2,3', 'move:4,5', 'up']);
    expect(releasePointerCapture).toHaveBeenCalledWith(1);
    expect(controller.isActive()).toBe(false);
    expect(controller.getActivePointerId()).toBeNull();

    // reset() en plein geste libère la capture et autorise un geste suivant.
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, clientX: 10, clientY: 10 }));
    expect(controller.getActivePointerId()).toBe(2);
    controller.reset();
    expect(controller.isActive()).toBe(false);
    expect(releasePointerCapture).toHaveBeenCalledWith(2);

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 3, clientX: 60, clientY: 70 }));
    expect(controller.getActivePointerId()).toBe(3);
    expect(callbacks.onFingerDown).toHaveBeenLastCalledWith({ x: 6, z: 7 });

    controller.destroy();
  });

  it('rejette un appui lorsque canStart() est faux ou clientToWorld renvoie null, et ignore un move null', () => {
    const { el, setPointerCapture } = createTarget();
    const callbacks = createCallbacks();
    let allowed = false;
    let mapped: Vec2 | null = { x: 1, z: 1 };

    const controller = new PointerGestureController({
      target: el,
      canStart: () => allowed,
      clientToWorld: () => mapped,
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1 }));
    expect(controller.isActive()).toBe(false);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(callbacks.onFingerDown).not.toHaveBeenCalled();

    allowed = true;
    mapped = null;
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1 }));
    expect(controller.isActive()).toBe(false);
    expect(setPointerCapture).not.toHaveBeenCalled();

    mapped = { x: 3, z: 4 };
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1 }));
    expect(controller.isActive()).toBe(true);

    mapped = null;
    el.dispatchEvent(makePointerEvent('pointermove', { pointerId: 1 }));
    expect(callbacks.onFingerMove).not.toHaveBeenCalled();
    expect(controller.isActive()).toBe(true);

    controller.destroy();
  });

  it('ignore un second doigt pendant un geste actif et laisse le premier continuer', () => {
    const { el, setPointerCapture, releasePointerCapture } = createTarget();
    const callbacks = createCallbacks();
    const controller = new PointerGestureController({
      target: el,
      clientToWorld: (cx, cy) => ({ x: cx, z: cy }),
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 1, clientY: 2 }));
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 2, clientX: 99, clientY: 99 }));
    el.dispatchEvent(makePointerEvent('pointermove', { pointerId: 2, clientX: 88, clientY: 88 }));
    el.dispatchEvent(makePointerEvent('pointerup', { pointerId: 2, clientX: 88, clientY: 88 }));
    el.dispatchEvent(makePointerEvent('pointercancel', { pointerId: 2 }));
    el.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 2 }));

    expect(controller.getActivePointerId()).toBe(1);
    expect(setPointerCapture).toHaveBeenCalledTimes(1);
    expect(releasePointerCapture).not.toHaveBeenCalled();
    expect(callbacks.order).toEqual(['down:1,2']);

    el.dispatchEvent(makePointerEvent('pointermove', { pointerId: 1, clientX: 5, clientY: 6 }));
    el.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 5, clientY: 6 }));
    expect(callbacks.order).toEqual(['down:1,2', 'move:5,6', 'up']);
    expect(releasePointerCapture).toHaveBeenCalledWith(1);

    controller.destroy();
  });

  it('libère l’état sur lostpointercapture sans pointerup et autorise un geste suivant', () => {
    const { el, releasePointerCapture } = createTarget();
    const callbacks = createCallbacks();
    const controller = new PointerGestureController({
      target: el,
      clientToWorld: (cx, cy) => ({ x: cx, z: cy }),
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 7, clientX: 3, clientY: 4 }));
    el.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 7 }));

    expect(controller.isActive()).toBe(false);
    expect(controller.getActivePointerId()).toBeNull();
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
    expect(callbacks.onFingerCancel).toHaveBeenCalledTimes(1);

    // Geste suivant doit fonctionner normalement.
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 8, clientX: 11, clientY: 12 }));
    el.dispatchEvent(makePointerEvent('pointerup', { pointerId: 8, clientX: 11, clientY: 12 }));
    expect(callbacks.order).toEqual(['down:3,4', 'cancel', 'down:11,12', 'up']);

    // Un lostpointercapture déclenché par releasePointerCapture pendant pointerup ne doit pas doubler.
    releasePointerCapture.mockImplementationOnce((id: number) => {
      el.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: id }));
    });
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 9, clientX: 1, clientY: 1 }));
    el.dispatchEvent(makePointerEvent('pointerup', { pointerId: 9, clientX: 1, clientY: 1 }));
    expect(callbacks.onFingerCancel).toHaveBeenCalledTimes(1);
    expect(callbacks.onFingerUp).toHaveBeenCalledTimes(2);

    controller.destroy();
  });

  it('appelle onFingerCancel et libère l’état sur pointercancel', () => {
    const { el, releasePointerCapture } = createTarget();
    const callbacks = createCallbacks();
    const controller = new PointerGestureController({
      target: el,
      clientToWorld: (cx, cy) => ({ x: cx, z: cy }),
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 4, clientX: 2, clientY: 2 }));
    el.dispatchEvent(makePointerEvent('pointercancel', { pointerId: 4 }));

    expect(controller.isActive()).toBe(false);
    expect(releasePointerCapture).toHaveBeenCalledWith(4);
    expect(callbacks.onFingerCancel).toHaveBeenCalledTimes(1);

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 5, clientX: 9, clientY: 9 }));
    expect(controller.getActivePointerId()).toBe(5);

    controller.destroy();
  });

  it('relâche automatiquement un pointeur bloqué après le délai du garde-fou avec un unique warning', () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { el, releasePointerCapture } = createTarget();
    const callbacks = createCallbacks();
    const controller = new PointerGestureController({
      target: el,
      clientToWorld: (cx, cy) => ({ x: cx, z: cy }),
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 10, clientX: 1, clientY: 1 }));
    vi.advanceTimersByTime(DEFAULT_STALE_POINTER_TIMEOUT_MS - 1);
    expect(controller.isActive()).toBe(true);
    expect(callbacks.onFingerUp).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(controller.isActive()).toBe(false);
    expect(releasePointerCapture).toHaveBeenCalledWith(10);
    expect(callbacks.onFingerUp).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Geste suivant terminé avant le délai : le timer est annulé.
    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 11, clientX: 2, clientY: 2 }));
    vi.advanceTimersByTime(2_000);
    el.dispatchEvent(makePointerEvent('pointerup', { pointerId: 11, clientX: 2, clientY: 2 }));
    vi.advanceTimersByTime(DEFAULT_STALE_POINTER_TIMEOUT_MS + 5_000);

    expect(callbacks.onFingerUp).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    controller.destroy();
  });

  it('détache les écouteurs et libère une capture active lors de destroy()', () => {
    const { el, releasePointerCapture } = createTarget();
    const callbacks = createCallbacks();
    const controller = new PointerGestureController({
      target: el,
      clientToWorld: (cx, cy) => ({ x: cx, z: cy }),
      callbacks,
    });

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 12, clientX: 5, clientY: 5 }));
    controller.destroy();

    expect(controller.isActive()).toBe(false);
    expect(releasePointerCapture).toHaveBeenCalledWith(12);

    el.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 13, clientX: 5, clientY: 5 }));
    expect(callbacks.onFingerDown).toHaveBeenCalledTimes(1);
  });
});
