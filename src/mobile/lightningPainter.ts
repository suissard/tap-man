/** Variation pseudo-aléatoire stable [-1, 1] : la forme ne change qu'avec `seed`. */
function jitter(seed: number): number {
  const v = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}

/** Durée (ms) d'une forme d'éclair avant la suivante. */
const RESHAPE_MS = 60;

function strokeJagged(
  ctx: CanvasRenderingContext2D,
  x1: number, y1: number, x2: number, y2: number,
  jag: number, seed: number, width: number,
): void {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.min(14, Math.round(length / 9)));
  const nx = -(y2 - y1) / (length || 1);
  const ny = (x2 - x1) / (length || 1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const offset = jitter(seed + i) * jag;
    ctx.lineTo(x1 + (x2 - x1) * t + nx * offset, y1 + (y2 - y1) * t + ny * offset);
  }
  ctx.lineTo(x2, y2);
  for (const [w, color] of [[width * 3, 'rgba(34, 211, 238, 0.4)'], [width, '#ecfeff']] as const) {
    ctx.lineWidth = w;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
}

/** Éclair du fusil VR vu de dessus, avec deux ramifications. `strength` : 1 au tir, 0 éteint. */
export function drawLightning(
  ctx: CanvasRenderingContext2D,
  from: { sx: number; sy: number },
  to: { sx: number; sy: number },
  strength: number,
  nowMs: number,
): void {
  const seed = Math.floor(nowMs / RESHAPE_MS) * 31;
  const dx = to.sx - from.sx;
  const dy = to.sy - from.sy;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, strength));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  strokeJagged(ctx, from.sx, from.sy, to.sx, to.sy, 7, seed, 2.5);
  for (const [t, side] of [[0.4, 1], [0.7, -1]] as const) {
    const x = from.sx + dx * t;
    const y = from.sy + dy * t;
    strokeJagged(ctx, x, y, x + dx * 0.16 - dy * 0.2 * side, y + dy * 0.16 + dx * 0.2 * side, 4, seed + 50 * side, 1.2);
  }
  ctx.restore();
}

/** Arcs crépitant autour d'un fantôme électrocuté. */
export function drawElectrocution(
  ctx: CanvasRenderingContext2D, sx: number, sy: number, radius: number, nowMs: number,
): void {
  const frame = Math.floor(nowMs / RESHAPE_MS);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < 4; i += 1) {
    const angle = (i / 4) * Math.PI * 2 + jitter(frame * 7 + i) * 0.7;
    const end = angle + 0.9;
    strokeJagged(
      ctx,
      sx + Math.cos(angle) * radius, sy + Math.sin(angle) * radius,
      sx + Math.cos(end) * radius * 1.25, sy + Math.sin(end) * radius * 1.25,
      radius * 0.22, frame * 13 + i * 97, 1.4,
    );
  }
  ctx.restore();
}
