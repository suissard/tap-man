import { GATE_FROM_LEVEL } from '../sim/constants.ts';
import { gridToWorld } from '../sim/maze.ts';
import { computeTwinRope } from '../sim/rope.ts';
import type { GridCell, SimState, WallMount } from '../sim/types.ts';

export interface MapPainter {
  ctx: CanvasRenderingContext2D;
  /** Pixels par mètre. */
  scale: number;
  nowMs: number;
  toScreen: (x: number, z: number) => { sx: number; sy: number };
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawBlock(p: MapPainter, cell: GridCell, cellSize: number, fill: string, stroke: string): void {
  const center = gridToWorld(cell.col, cell.row, cellSize);
  const { sx, sy } = p.toScreen(center.x, center.z);
  const size = cellSize * p.scale;
  const { ctx } = p;
  const inset = 1.5;
  const half = size / 2 - inset;
  traceRoundedRect(ctx, sx - half, sy - half, half * 2, half * 2, size * 0.24);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawText(p: MapPainter, text: string, sx: number, sy: number, size: number, color: string): void {
  const { ctx } = p;
  ctx.font = `800 ${Math.max(9, Math.floor(size))}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#020617';
  ctx.strokeText(text, sx, sy);
  ctx.fillStyle = color;
  ctx.fillText(text, sx, sy);
}

function drawMount(p: MapPainter, mount: WallMount, icon: string, color: string): void {
  const { sx, sy } = p.toScreen(mount.x + mount.nx * 0.35, mount.z + mount.nz * 0.35);
  drawText(p, icon, sx, sy, p.scale * 0.95, color);
}

/** Portes, murs coulissants et mécanismes, sous les pastilles et les fantômes. */
export function drawGadgets(p: MapPainter, state: SimState): void {
  const { maze, gadgets, level } = state;
  const layout = maze.gadgets;
  if (!layout) return;
  const cs = maze.cellSize;
  const pulse = 0.5 + 0.5 * Math.sin(p.nowMs * 0.006);

  layout.sliders.forEach((slider, i) => {
    const moved = gadgets.sliders[i];
    // Avant l'apparition des murs coulissants, ce sont des murs ordinaires.
    // (dessinés avec le décor).
    if (moved === undefined) return;
    const at = moved ? slider.to : slider.from;
    const goal = moved ? slider.from : slider.to;
    drawBlock(p, at, cs, gadgets.sliderCooldown > 0 ? '#4c1d95' : '#7c3aed', '#c4b5fd');
    const center = gridToWorld(at.col, at.row, cs);
    const { sx, sy } = p.toScreen(center.x, center.z);
    const arrow = goal.col > at.col ? '→' : goal.col < at.col ? '←' : goal.row > at.row ? '↓' : '↑';
    drawText(p, arrow, sx, sy, cs * p.scale * 0.6, '#f5f3ff');
  });

  if (layout.vault && !gadgets.vaultOpen) {
    drawBlock(p, layout.vault.door, cs, '#92400e', '#fbbf24');
    const center = gridToWorld(layout.vault.door.col, layout.vault.door.row, cs);
    const { sx, sy } = p.toScreen(center.x, center.z);
    // Ne jamais afficher le code en clair sur la carte : le joueur VR le lit en chiffres romains.
    drawText(p, '🔒', sx, sy, cs * p.scale * 0.48, '#fef3c7');
  }

  if (layout.crank) drawMount(p, layout.crank, '⚙', '#fde68a');

  if (layout.gate && level >= GATE_FROM_LEVEL && !gadgets.gateOpen) {
    drawBlock(p, layout.gate.door, cs, '#155e75', '#22d3ee');
    drawMount(p, layout.gate.lever, '⏻', gadgets.leverHeld ? '#4ade80' : '#67e8f9');
    const slab = gridToWorld(layout.gate.slab.col, layout.gate.slab.row, cs);
    const { sx, sy } = p.toScreen(slab.x, slab.z);
    const r = cs * p.scale * 0.4;
    const { ctx } = p;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = gadgets.leverHeld
      ? `rgba(74, 222, 128, ${0.3 + pulse * 0.4})`
      : 'rgba(34, 211, 238, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.stroke();
    if (gadgets.gateProgress > 0) {
      ctx.beginPath();
      ctx.arc(sx, sy, r, -Math.PI / 2, -Math.PI / 2 + gadgets.gateProgress * Math.PI * 2);
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 5;
      ctx.stroke();
    }
  }
}

export function drawTwinRope(p: MapPainter, state: SimState): void {
  const rope = computeTwinRope(state.maze, state.ghosts);
  if (rope.length < 2) return;
  const { ctx } = p;
  ctx.beginPath();
  rope.forEach((point, i) => {
    const { sx, sy } = p.toScreen(point.x, point.z);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
  ctx.strokeStyle = 'rgba(244, 114, 182, 0.85)';
  ctx.lineWidth = 2;
  ctx.stroke();
}
