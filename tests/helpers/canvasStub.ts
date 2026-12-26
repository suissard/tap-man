const GRADIENT = { addColorStop: () => {} };

/** Contexte 2D inerte : toute méthode est acceptée ; `onText` reçoit les textes dessinés. */
export function createCanvas2DStub(onText?: (text: string) => void): CanvasRenderingContext2D {
  const values: Record<string, unknown> = {
    createLinearGradient: () => GRADIENT,
    createRadialGradient: () => GRADIENT,
    fillText: (text: string) => onText?.(text),
  };
  return new Proxy(values, {
    get: (target, key) => target[key as string] ?? (() => {}),
  }) as unknown as CanvasRenderingContext2D;
}
