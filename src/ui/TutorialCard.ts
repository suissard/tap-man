import { LESSONS } from '../sim/tutorial.ts';

export interface TutorialCardOptions {
  /** Rôle de celui qui lit cet écran. */
  role: 'hand' | 'runner';
  /** Passe l'étape ; absent quand c'est à l'autre joueur d'en décider. */
  onSkip?: () => void;
}

export interface TutorialCardState {
  step: number;
  done: boolean;
}

/**
 * Consigne de l'étape en cours, identique sur les deux écrans : ce que je dois faire, et ce que
 * lit mon partenaire, pour comprendre ce que chacun attend de l'autre.
 */
export class TutorialCard {
  private readonly el: HTMLElement;
  private readonly options: TutorialCardOptions;
  private signature = '';

  constructor(el: HTMLElement, options: TutorialCardOptions) {
    this.el = el;
    this.options = options;
    el.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.tuto-skip')) options.onSkip?.();
    });
  }

  /** `control` : commande de l'appareil à rappeler au coureur. N'écrit que si quelque chose change. */
  update(state: TutorialCardState | null, control = ''): void {
    const signature = state ? `${state.step}|${state.done}|${control}` : '';
    if (signature === this.signature) return;
    this.signature = signature;
    const lesson = state ? LESSONS[state.step] : undefined;
    this.el.classList.toggle('hidden', !lesson);
    if (!state || !lesson) return;

    const { role, onSkip } = this.options;
    const [mine, theirs] = role === 'hand' ? [lesson.hand, lesson.runner] : [lesson.runner, lesson.hand];
    const canSkip = onSkip !== undefined && !state.done && state.step < LESSONS.length - 1;
    this.el.classList.toggle('done', state.done);
    this.el.innerHTML = `
      <div class="tuto-head">
        <span class="tuto-step">${state.step + 1}/${LESSONS.length}</span>
        <strong>${state.done ? 'Réussi à deux !' : lesson.title}</strong>
        ${canSkip ? '<button class="tuto-skip" type="button">Passer</button>' : ''}
      </div>
      <p class="tuto-mine">${mine}${control ? ` <kbd>${control}</kbd>` : ''}</p>
      <p class="tuto-theirs">${role === 'hand' ? 'Le coureur' : 'Votre partenaire'} lit : « ${theirs} »</p>`;
  }
}
