import { getLessonMarks } from '../sim/tutorial.ts';
import type { SimState } from '../sim/types.ts';
import type { MapPainter } from './gadgetPainter.ts';

/** Vert : le coureur doit s'y rendre. Jaune : le doigt doit s'y poser. */
const MARK_COLORS = { runner: '74, 222, 128', hand: '253, 224, 71' } as const;

/** Anneaux battants autour des lieux utiles à l'étape du tutoriel. */
export function drawTutorialMarks(p: MapPainter, state: SimState): void {
  const { ctx } = p;
  const radius = state.maze.cellSize * p.scale * 0.6;
  const beat = (p.nowMs % 1200) / 1200;
  for (const mark of getLessonMarks(state)) {
    const { sx, sy } = p.toScreen(mark.x, mark.z);
    const color = MARK_COLORS[mark.who];
    for (const [size, alpha] of [[1, 0.95], [1 + beat * 0.9, 0.8 * (1 - beat)]] as const) {
      ctx.beginPath();
      ctx.arc(sx, sy, radius * size, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${color}, ${alpha})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }
}
