import { MAX_ENERGY } from './constants.ts';
import { endIncident, startIncident } from './gadgets.ts';
import { planLevel, type LevelPlan } from './levelPlan.ts';
import { cellIndex, computeDistanceMap, gridToWorld, worldToGrid } from './maze.ts';
import { cloneTuning, DEFAULT_TUNING, getSimTuning, type Tuning } from './tuning.ts';
import type { SimEvent, SimState, TutorialState, Vec2 } from './types.ts';
import { hasLineOfSight } from './vision.ts';

export type LessonId =
  | 'light'
  | 'crush'
  | 'pellets'
  | 'combo'
  | 'crank'
  | 'vault'
  | 'gate'
  | 'slider'
  | 'blackout'
  | 'lock'
  | 'dark'
  | 'exit';

/** Une interaction à découvrir : chaque joueur lit sa consigne et celle de son partenaire. */
export interface Lesson {
  id: LessonId;
  title: string;
  /** Consigne du joueur qui tient la carte. */
  hand: string;
  /** Consigne du coureur, sans nommer de bouton : ils dépendent de son appareil. */
  runner: string;
  /** Commande du coureur à rappeler avec la consigne. */
  control?: 'move' | 'fire' | 'action';
}

/** Du geste le plus simple aux pannes, qui demandent de se parler. */
export const LESSONS: readonly Lesson[] = [
  {
    id: 'light',
    title: 'Le chemin de lumière',
    hand: 'Glissez le doigt le long des couloirs, du coureur vers une case éloignée : le chemin s’allume chez lui.',
    runner: 'Votre partenaire trace un chemin : suivez les colonnes de lumière jusqu’au bout.',
    control: 'move',
  },
  {
    id: 'crush',
    title: 'Le doigt géant',
    hand: 'Un fantôme arrive ! Maintenez le doigt sur lui pour l’écraser.',
    runner: 'Un fantôme vous cherche : fuyez et dites où il est, le doigt géant va l’écraser.',
  },
  {
    id: 'pellets',
    title: 'Les pastilles',
    hand: 'Votre énergie est presque vide : guidez le coureur vers les pastilles, elles vous rechargent.',
    runner: 'Ramassez 3 pastilles : chacune recharge votre fusil et le doigt de votre partenaire.',
  },
  {
    id: 'combo',
    title: 'L’éclair, puis le doigt',
    hand: 'Attendez que le coureur paralyse le fantôme d’un éclair, puis écrasez-le aussitôt.',
    runner: 'Tirez sur le fantôme : paralysé 3 s, il est facile à écraser. Prévenez votre partenaire !',
    control: 'fire',
  },
  {
    id: 'crank',
    title: 'La manivelle',
    hand: 'Guidez le coureur jusqu’à la manivelle ⚙ : en la tournant, il recharge votre énergie.',
    runner: 'Laissez-vous guider jusqu’à la manivelle et faites un tour : elle recharge le doigt.',
    control: 'action',
  },
  {
    id: 'vault',
    title: 'La porte à code',
    hand: 'Guidez le coureur devant la porte dorée 🔒, puis touchez-la et tapez le code qu’il vous dicte.',
    runner: 'Allez devant la porte dorée et dictez les chiffres romains gravés dessus.',
  },
  {
    id: 'gate',
    title: 'Le double interrupteur',
    hand: 'Guidez le coureur au levier ⏻. Quand il le tient, maintenez le doigt sur la dalle bleue.',
    runner: 'Rejoignez le levier et tenez-le pendant que votre partenaire appuie sur la dalle.',
    control: 'action',
  },
  {
    id: 'slider',
    title: 'Les murs coulissants',
    hand: 'Faites glisser un mur violet dans le sens de sa flèche : vous ouvrez un passage au coureur.',
    runner: 'Votre partenaire peut déplacer les murs violets : demandez-lui de vous ouvrir la voie.',
  },
  {
    id: 'blackout',
    title: 'La panne de courant',
    hand: 'Votre écran est noir : seul le coureur peut le rallumer, au disjoncteur. Encouragez-le !',
    runner: 'L’écran de votre partenaire est noir : suivez le crépitement et relevez le disjoncteur.',
    control: 'action',
  },
  {
    id: 'lock',
    title: 'L’écran verrouillé',
    hand: 'Tapez dans l’ordre les chiffres que le coureur lit dans le ciel.',
    runner: 'Levez les yeux : dictez à votre partenaire les chiffres écrits dans le ciel.',
  },
  {
    id: 'dark',
    title: 'La panne de lampe',
    hand: 'Le coureur est dans le noir : maintenez le doigt près de lui, pas dessus, pour l’éclairer.',
    runner: 'Votre lampe est en panne : le doigt géant éclaire, demandez-le près de vous.',
  },
  {
    id: 'exit',
    title: 'La sortie',
    hand: 'Vous savez tout ! Tracez au coureur le chemin jusqu’à la sortie.',
    runner: 'Vous savez tout ! Laissez-vous guider jusqu’à la sortie.',
    control: 'move',
  },
];

/**
 * Carte d'entraînement : petite, ouverte, et dotée de tous les mécanismes. À rechoisir si le
 * générateur change (`tests/tutorial.test.ts` vérifie qu'elle contient tout).
 */
export const TUTORIAL_SEED = 909;
/** « Niveau suivant » mène donc au niveau 1. */
export const TUTORIAL_LEVEL = 0;
export const TUTORIAL_NAME = 'Tutoriel à deux';

const PRAISE_SECONDS = 2.2;
/** Une IA laisse à son partenaire humain le temps de lire la consigne. */
const READING_SECONDS = 6;
const PELLETS_TO_COLLECT = 3;
const TRACE_MIN_CELLS = 3;
const GOAL_RADIUS = 1.2;
/** La case à rejoindre reste éclairée tant que le coureur n'y est pas. */
const GOAL_LIGHT_SECONDS = 1.5;
const LAMP_RANGE = 6;
const LAMP_SECONDS = 1;
const LOW_ENERGY = 15;
/** Réserve garantie quand la consigne demande d'utiliser le doigt. */
const FINGER_RESERVE = 20;
const TURN = Math.PI * 2;

/** Les murs viennent de la graine, comme partout ; seule la distribution est imposée. */
export function getTutorialPlan(): LevelPlan {
  return { ...planLevel(TUTORIAL_SEED), ghosts: ['stalker'] };
}

/** Réglages par défaut, avec un fantôme ralenti. */
export function getTutorialTuning(): Tuning {
  const tuning = cloneTuning(DEFAULT_TUNING);
  tuning.ghostSpeeds.stalker *= 0.7;
  return tuning;
}

/** Étape en cours, ou `null` hors tutoriel. */
export function getLesson(state: { tutorial?: Pick<TutorialState, 'step'> | null }): Lesson | null {
  return state.tutorial ? (LESSONS[state.tutorial.step] ?? null) : null;
}

/** Le tutoriel garde la porte à code pour son étape : une main IA ne l'ouvre pas avant. */
export function isVaultPlayable(state: Parameters<typeof getLesson>[0]): boolean {
  return !state.tutorial || getLesson(state)?.id === 'vault';
}

/** Vrai tant que la consigne vient d'apparaître : une IA n'agit pas encore. */
export function isReadingLesson(state: SimState): boolean {
  const { tutorial } = state;
  return !!tutorial && tutorial.praise <= 0 && tutorial.age < READING_SECONDS;
}

/** Lieu utile à l'étape, montré sur la carte à celui qui guide. */
export interface LessonMark extends Vec2 {
  /** Qui doit s'y rendre : le coureur, ou le doigt. */
  who: 'runner' | 'hand';
}

export function getLessonMarks(state: SimState): LessonMark[] {
  const { maze, tutorial, gadgets, ghosts } = state;
  const lesson = getLesson(state);
  const layout = maze.gadgets;
  if (!lesson || !layout || tutorial?.praise) return [];
  const at = (cell: { col: number; row: number } | undefined, who: LessonMark['who']): LessonMark[] =>
    cell ? [{ ...gridToWorld(cell.col, cell.row, maze.cellSize), who }] : [];
  switch (lesson.id) {
    case 'crush':
    case 'combo':
      return ghosts.filter((g) => g.mood !== 'gone').map(({ x, z }) => ({ x, z, who: 'hand' }));
    case 'crank':
      return at(layout.crank?.cell, 'runner');
    case 'vault':
      return at(layout.vault?.front.cell, 'runner');
    case 'gate':
      return [...at(layout.gate?.lever.cell, 'runner'), ...at(layout.gate?.slab, 'hand')];
    case 'slider':
      return layout.sliders.flatMap((s, i) => at(gadgets.sliders[i] ? s.to : s.from, 'hand'));
    case 'exit':
      return at(maze.exitCell, 'runner');
    default:
      return [];
  }
}

function countCollected(state: SimState): number {
  return state.pellets.filter((p) => p.collected).length;
}

function readSliders(state: SimState): number {
  return state.gadgets.sliders.reduce((bits, moved, i) => bits | (moved ? 1 << i : 0), 0);
}

/** Faux si l'étape n'a rien à montrer : mécanisme absent, ou déjà utilisé. */
function isUseful(state: SimState, lesson: Lesson): boolean {
  const { gadgets, maze } = state;
  const layout = maze.gadgets;
  switch (lesson.id) {
    case 'pellets':
      return countCollected(state) < state.pellets.length;
    case 'crank':
      return !!layout?.crank;
    case 'vault':
      return !!layout?.vault && !gadgets.vaultOpen;
    case 'gate':
      return !!layout?.gate && !gadgets.gateOpen;
    case 'slider':
      return (layout?.sliders.length ?? 0) > 0;
    case 'blackout':
      return (layout?.breakers.length ?? 0) > 0;
    default:
      return true;
  }
}

/** Écarte les fantômes : ils n'entrent en scène que pour les étapes qui en ont besoin. */
function parkGhosts(state: SimState): void {
  for (const ghost of state.ghosts) {
    ghost.mood = 'gone';
    ghost.stunRemaining = 1;
    ghost.x = ghost.homeX ?? ghost.x;
    ghost.z = ghost.homeZ ?? ghost.z;
  }
}

function enterLesson(state: SimState, from: number): SimEvent[] {
  let step = from;
  while (step < LESSONS.length - 1 && !isUseful(state, LESSONS[step] as Lesson)) step += 1;
  const lesson = LESSONS[step] as Lesson;
  const { gadgets, finger } = state;
  const tutorial: TutorialState = {
    step, age: 0, praise: 0, goal: null, progress: 0, crankAngle: gadgets.crankAngle, stunned: false,
  };
  state.tutorial = tutorial;
  finger.energy = lesson.id === 'pellets' || lesson.id === 'crank' ? LOW_ENERGY : MAX_ENERGY;
  parkGhosts(state);

  const events: SimEvent[] = [{ type: 'tutorial_step', step, done: false }];
  switch (lesson.id) {
    case 'crush':
    case 'combo':
      for (const ghost of state.ghosts) {
        ghost.mood = 'calm';
        ghost.stunRemaining = 0;
      }
      break;
    case 'pellets':
      tutorial.progress = countCollected(state);
      break;
    case 'slider':
      tutorial.progress = readSliders(state);
      break;
    case 'blackout':
    case 'lock':
    case 'dark':
      events.push(startIncident(state, lesson.id));
      break;
    case 'exit':
      state.exitUnlocked = true;
      events.push({ type: 'exit_unlocked' });
      break;
  }
  return events;
}

/** Retient le bout du dernier tracé assez long, et le garde éclairé. */
function followTrace(state: SimState, tutorial: TutorialState): void {
  const { maze, player, extras } = state;
  const last = extras.lights[extras.lights.length - 1];
  const { goal } = tutorial;
  if (last && (last.x !== goal?.x || last.z !== goal.z)) {
    const cell = worldToGrid(last.x, last.z, maze.cellSize);
    const steps = computeDistanceMap(
      maze.cells, maze.cols, maze.rows, worldToGrid(player.x, player.z, maze.cellSize),
    );
    if ((steps[cellIndex(cell.col, cell.row, maze.cols)] ?? -1) >= TRACE_MIN_CELLS) {
      tutorial.goal = { x: last.x, z: last.z };
    }
  }
  const light = extras.lights.find((l) => l.x === tutorial.goal?.x && l.z === tutorial.goal.z);
  if (light) light.remaining = Math.max(light.remaining, GOAL_LIGHT_SECONDS);
}

/** Observe la partie et dit si l'interaction de l'étape vient d'être réussie. */
function isAchieved(state: SimState, tutorial: TutorialState, lesson: Lesson, dt: number): boolean {
  const { gadgets, player, finger, ghosts, maze } = state;
  switch (lesson.id) {
    case 'light':
      followTrace(state, tutorial);
      return (
        tutorial.goal !== null &&
        Math.hypot(player.x - tutorial.goal.x, player.z - tutorial.goal.z) <= GOAL_RADIUS
      );
    case 'crush':
      return ghosts.some((g) => g.mood === 'gone');
    case 'combo': {
      // Écrasé sans avoir été paralysé, le fantôme revient : l'étape continue.
      const wasStunned = tutorial.stunned;
      const crushed = ghosts.some((g) => g.mood === 'gone');
      tutorial.stunned = !crushed && ghosts.some((g) => (g.stunRemaining ?? 0) > 0);
      state.extras.ammo = Math.max(1, state.extras.ammo);
      return crushed && wasStunned;
    }
    case 'pellets': {
      const wanted = Math.min(state.pellets.length, tutorial.progress + PELLETS_TO_COLLECT);
      return countCollected(state) >= wanted;
    }
    case 'crank':
      tutorial.progress += (gadgets.crankAngle - tutorial.crankAngle + TURN) % TURN;
      tutorial.crankAngle = gadgets.crankAngle;
      return tutorial.progress >= TURN;
    case 'vault':
      return gadgets.vaultOpen;
    case 'gate':
      return gadgets.gateOpen;
    case 'slider':
      return readSliders(state) !== tutorial.progress;
    case 'blackout':
    case 'lock':
      return gadgets.incident === null;
    case 'dark': {
      gadgets.incidentRemaining = Math.max(gadgets.incidentRemaining, 2);
      const lit =
        finger.phase === 'active' &&
        Math.hypot(finger.x - player.x, finger.z - player.z) <= LAMP_RANGE &&
        hasLineOfSight(maze, player, finger);
      if (lit) tutorial.progress += dt;
      return tutorial.progress >= LAMP_SECONDS;
    }
    case 'exit':
      return false;
  }
}

/** Lance la première étape. À appeler sur une partie neuve. */
export function startTutorial(state: SimState): void {
  state.level = TUTORIAL_LEVEL;
  enterLesson(state, 0);
}

/**
 * Fait avancer le tutoriel d'un pas. Sans effet dans une partie normale.
 * Ni panne ni bonus au hasard, et les vies reviennent : on y apprend sans pouvoir perdre.
 */
export function stepTutorial(state: SimState, dt: number): SimEvent[] {
  const { tutorial, gadgets, extras, player, finger } = state;
  const lesson = getLesson(state);
  if (!tutorial || !lesson) return [];
  tutorial.age += dt;
  gadgets.incidentCooldown = Math.max(gadgets.incidentCooldown, 10);
  extras.bonusCooldown = Math.max(extras.bonusCooldown, 10);
  if (player.invincibleRemaining <= 0) player.lives = getSimTuning(state).lives;

  if (tutorial.praise > 0) {
    parkGhosts(state);
    tutorial.praise = Math.max(0, tutorial.praise - dt);
    return tutorial.praise > 0 ? [] : enterLesson(state, tutorial.step + 1);
  }

  // Pastilles et manivelle : l'énergie doit remonter grâce au coureur.
  if (lesson.id !== 'pellets' && lesson.id !== 'crank') {
    finger.energy = Math.max(finger.energy, FINGER_RESERVE);
  }
  if (!isAchieved(state, tutorial, lesson, dt)) {
    if (lesson.id !== 'crush' && lesson.id !== 'combo') parkGhosts(state);
    return [];
  }
  tutorial.praise = PRAISE_SECONDS;
  const ended = endIncident(state);
  const done: SimEvent = { type: 'tutorial_step', step: tutorial.step, done: true };
  return ended ? [ended, done] : [done];
}

/** Passe à l'étape suivante sans l'avoir réussie. Sans effet sur la dernière. */
export function skipLesson(state: SimState): SimEvent[] {
  const { tutorial } = state;
  if (!tutorial || state.status !== 'playing' || tutorial.step >= LESSONS.length - 1) return [];
  const ended = endIncident(state);
  const events = enterLesson(state, tutorial.step + 1);
  return ended ? [ended, ...events] : events;
}
