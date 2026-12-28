import { UNNAMED_LEVEL } from '../sim/levelFormat.ts';
import type { StoredLevel } from './levelStore.ts';


/** Remplit une liste déroulante de niveaux personnalisés ; le premier choix n'en désigne aucun. */
export function fillLevelSelect(select: HTMLSelectElement, levels: readonly StoredLevel[]): void {
  const choices = [
    { id: '', name: '—' },
    ...levels.map(({ id, level }) => ({ id, name: level.name || UNNAMED_LEVEL })),
  ];
  select.replaceChildren(
    ...choices.map(({ id, name }) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = name;
      return option;
    }),
  );
}
