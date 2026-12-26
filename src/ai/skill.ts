/** Niveau de jeu d'une IA. Les stats de difficulté n'ont de sens qu'à niveau donné. */
export type AiSkillName = 'novice' | 'normal' | 'expert';

export interface AiSkill {
  /** Temps de réaction moyen du coureur entre deux décisions (s). */
  runnerThinkSeconds: number;
  /** Temps de réaction moyen de la main entre deux gestes (s). */
  handThinkSeconds: number;
  /** Probabilité, à chaque décision, de connaître la position à jour d'un fantôme hors de vue. */
  attention: number;
  /** Vitesse de rotation du regard (rad/s). */
  turnSpeed: number;
  /** Erreur maximale de visée du fusil (rad). */
  aimError: number;
  /** Erreur maximale d'appui sur la carte (m). */
  tapError: number;
  /** Avance (s) que le coureur veut garder sur les fantômes. */
  safetySeconds: number;
  /** Temps pour lire un code et le transmettre à l'autre joueur (s). */
  readSeconds: number;
}

export const AI_SKILLS: Readonly<Record<AiSkillName, AiSkill>> = {
  novice: {
    runnerThinkSeconds: 0.7,
    handThinkSeconds: 1.6,
    attention: 0.45,
    turnSpeed: 2.5,
    aimError: 0.2,
    tapError: 0.9,
    safetySeconds: 0.1,
    readSeconds: 6,
  },
  normal: {
    runnerThinkSeconds: 0.35,
    handThinkSeconds: 0.8,
    attention: 0.75,
    turnSpeed: 4.5,
    aimError: 0.09,
    tapError: 0.5,
    safetySeconds: 0.3,
    readSeconds: 3.5,
  },
  expert: {
    runnerThinkSeconds: 0.12,
    handThinkSeconds: 0.3,
    attention: 1,
    turnSpeed: 9,
    aimError: 0.02,
    tapError: 0.15,
    safetySeconds: 0.5,
    readSeconds: 2,
  },
};

export const AI_SKILL_LABELS: Readonly<Record<AiSkillName, string>> = {
  novice: 'Débutant',
  normal: 'Normal',
  expert: 'Expert',
};

export function isAiSkillName(value: unknown): value is AiSkillName {
  return typeof value === 'string' && Object.hasOwn(AI_SKILLS, value);
}
