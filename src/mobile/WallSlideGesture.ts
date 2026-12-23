import { gridToWorld } from '../sim/maze.ts';
import type { GridCell, SimState, Vec2 } from '../sim/types.ts';

export interface WallSlideOptions {
  toPlane: (clientX: number, clientY: number) => Vec2 | null;
  getState: () => SimState;
  onSlide: (index: number) => void;
}

/** Part du trajet à parcourir pour que le mur bascule. */
const SLIDE_THRESHOLD = 0.35;

/** Mur coulissant sous le point, avec la direction de son trajet. */
export function findSliderAt(state: SimState, point: Vec2): { index: number; path: Vec2 } | null {
  const { maze, gadgets } = state;
  const center = (cell: GridCell): Vec2 => gridToWorld(cell.col, cell.row, maze.cellSize);
  const half = maze.cellSize * 0.5;
  for (const [index, moved] of gadgets.sliders.entries()) {
    const slider = maze.gadgets?.sliders[index];
    if (!slider) continue;
    const at = center(moved ? slider.to : slider.from);
    const goal = center(moved ? slider.from : slider.to);
    if (Math.abs(point.x - at.x) > half || Math.abs(point.z - at.z) > half) continue;
    return { index, path: { x: goal.x - at.x, z: goal.z - at.z } };
  }
  return null;
}

/** Glisser un mur violet sur la carte. Un geste commencé ailleurs revient au doigt géant. */
export class WallSlideGesture {
  private readonly target: HTMLElement;
  private readonly options: WallSlideOptions;
  private active: { pointerId: number; index: number; from: Vec2; path: Vec2 } | null = null;

  private readonly onDown = (event: PointerEvent): void => {
    const state = this.options.getState();
    const from = this.options.toPlane(event.clientX, event.clientY);
    if (this.active || state.status !== 'playing' || !from) return;
    const hit = findSliderAt(state, from);
    if (!hit) return;
    event.stopImmediatePropagation();
    this.active = { pointerId: event.pointerId, from, ...hit };
  };

  private readonly onMove = (event: PointerEvent): void => {
    const { active } = this;
    if (active?.pointerId !== event.pointerId) return;
    const point = this.options.toPlane(event.clientX, event.clientY);
    if (!point) return;
    const { from, path, index } = active;
    const travel =
      ((point.x - from.x) * path.x + (point.z - from.z) * path.z) /
      (path.x * path.x + path.z * path.z);
    if (travel < SLIDE_THRESHOLD) return;
    this.active = null;
    this.options.onSlide(index);
  };

  private readonly onEnd = (event: PointerEvent): void => {
    if (this.active?.pointerId === event.pointerId) this.active = null;
  };

  constructor(target: HTMLElement, options: WallSlideOptions) {
    this.target = target;
    this.options = options;
    target.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onEnd);
    window.addEventListener('pointercancel', this.onEnd);
  }

  destroy(): void {
    this.target.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onEnd);
    window.removeEventListener('pointercancel', this.onEnd);
  }
}
