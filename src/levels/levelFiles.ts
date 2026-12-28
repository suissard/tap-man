import { stringifyLevel, type LevelFile } from '../sim/levelFormat.ts';
import { getLevelFileName } from './levelStore.ts';

/** Fait télécharger le niveau, sous un nom utilisable tel quel dans `src/levels/game/`. */
export function downloadLevel(level: LevelFile): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([stringifyLevel(level)], { type: 'application/json' }));
  link.download = getLevelFileName(level);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
