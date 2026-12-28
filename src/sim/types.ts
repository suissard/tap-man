import type { LevelFile } from './levelFormat.ts';
import type { Tuning } from './tuning.ts';

export interface Vec2 {
  x: number;
  z: number;
}

export interface GridCell {
  col: number;
  row: number;
}

/** 0 = sol praticable, 1 = mur solide. */
export type CellValue = 0 | 1;

export interface MazeData {
  seed: number;
  cols: number;
  rows: number;
  cellSize: number;
  /** Grille aplatie [row * cols + col]. */
  cells: CellValue[];
  playerSpawn: GridCell;
  exitCell: GridCell;
  ghostSpawns: {
    stalker: GridCell;
    shy: GridCell;
  };
  /** Liste déterministe des cellules contenant initialement une pastille. */
  pelletCells: GridCell[];
  /** Identité d'un niveau personnalisé ; absente, la graine suffit à désigner la carte. */
  key?: string;
  /** Emplacement des mécanismes, déduit de la graine (absent des labyrinthes faits main). */
  gadgets?: GadgetLayout;
}

/** Mécanisme fixé sur un mur : centre de sa face et normale dirigée vers le couloir. */
export interface WallMount extends Vec2 {
  nx: number;
  nz: number;
  cell: GridCell;
}

/** Porte occupant une cellule de couloir et fermant une impasse. */
export interface DoorLayout {
  door: GridCell;
  room: GridCell;
  /** Face extérieure de la porte. */
  front: WallMount;
}

/** Mur coulissant : ferme `from` au départ, puis `to` une fois glissé. */
export interface SliderLayout {
  from: GridCell;
  to: GridCell;
}

export interface GadgetLayout {
  crank: WallMount | null;
  breakers: WallMount[];
  vault: DoorLayout | null;
  gate: (DoorLayout & { lever: WallMount; slab: GridCell }) | null;
  sliders: SliderLayout[];
}

export type IncidentKind = 'blackout' | 'lock' | 'dark';

export interface ScreenLock {
  /** Chiffres 1 à 9 mélangés, dans l'ordre des cases (gauche à droite, haut en bas). */
  keys: number[];
  code: number[];
  progress: number;
  /** Dernière case touchée (-1 : aucune) et temps écoulé depuis. */
  tapKey: number;
  tapAge: number;
}

/** Part des mécanismes transmise au casque. */
export interface GadgetsPublicState {
  incident: IncidentKind | null;
  incidentRemaining: number;
  /** Disjoncteur à réarmer pendant la panne de courant. */
  breaker: number;
  lock: ScreenLock | null;
  vaultOpen: boolean;
  /**
   * Chiffres déjà dictés à la main IA, toujours vide à deux. Un code refusé reste affiché
   * en entier jusqu'au chiffre suivant.
   */
  entry: number[];
  gateOpen: boolean;
  gateProgress: number;
  leverHeld: boolean;
  /** Vrai pour chaque mur coulissant déplacé. */
  sliders: boolean[];
  crankAngle: number;
}

export interface GadgetsState extends GadgetsPublicState {
  vaultCode: number[];
  /** Vrai uniquement juste après un téléporteur vers l'intérieur de la salle forte fermée. */
  vaultTeleportRescue: boolean;
  /** Nombre total de tentatives de code saisies sur l'hôte mobile. */
  vaultUnlockedAttempts: number;
  /** Vrai si la dernière tentative de code sur l'hôte mobile a échoué. */
  vaultCodeError: boolean;
  leverRemaining: number;
  sliderCooldown: number;
  crankBudget: number;
  incidentCooldown: number;
  incidentCount: number;
  noiseTimer: number;
  noiseX: number;
  noiseZ: number;
}

export type InteractDevice = 'crank' | 'breaker' | 'keypad' | 'lever';

export type FingerPhase = 'idle' | 'telegraph' | 'active' | 'overheated';

export interface FingerState {
  phase: FingerPhase;
  x: number;
  z: number;
  /** Temps écoulé en phase de préavis (0 -> FINGER_TELEGRAPH_SECONDS). */
  telegraphElapsed: number;
  /** Temps restant en surchauffe (FINGER_OVERHEAT_SECONDS -> 0). */
  overheatRemaining: number;
  /** Jauge d'énergie [0, MAX_ENERGY]. */
  energy: number;
  /** Rayon effectif (doublé par le Doigt Titanesque) ; `FINGER_RADIUS` par défaut. */
  radius?: number;
}

/** `cancel` relâche le doigt sur interruption (pause, perte de capture…). */
export type FingerCommandType = 'down' | 'move' | 'up' | 'cancel';

export interface FingerCommand {
  type: FingerCommandType;
  x: number;
  z: number;
}

export interface PlayerState {
  x: number;
  z: number;
  /** Hauteur courante de la tête / caméra (m). */
  y: number;
  /** Orientation horizontale en radians (0 = -Z, +PI/2 = -X ou selon convention documentée). */
  yaw: number;
  standingHeight: number;
  crouching: boolean;
  /** État interne de confirmation temporelle d'accroupissement. */
  crouchPendingTarget?: boolean | null;
  crouchPendingElapsedMs?: number;
  lives: number;
  invincibleRemaining: number;
  knockbackRemaining: number;
  knockbackVx: number;
  knockbackVz: number;
}

export interface PlayerMoveInput {
  /** -1 (arrière) .. +1 (avant). */
  moveForward: number;
  /** -1 (gauche) .. +1 (droite). */
  moveRight: number;
  yaw: number;
  headHeight: number;
  /** Déplacement physique room-scale en repère monde sur la frame (m). */
  physicalDeltaX?: number;
  physicalDeltaZ?: number;
  /** Mode assis et hauteur de référence assise optionnelle (m). */
  seated?: boolean;
  seatedHeight?: number;
}

export interface RemotePlayerPose {
  x: number;
  z: number;
  y: number;
  yaw: number;
  standingHeight: number;
  crouching: boolean;
}

export type GhostKind =
  | 'stalker'
  | 'shy'
  | 'crawler'
  | 'electric'
  | 'specter'
  | 'balloon'
  | 'blind'
  | 'mimic'
  | 'thief'
  | 'twin';

/**
 * Attitude visible d'un fantôme :
 * - `alert` : Aveugle attiré par un bruit, Mime démasqué ;
 * - `inflated` : jumeau vulnérable ; `peek` : jumeau qui épie à un tournant ;
 * - `disguised` / `hidden` : Mime déguisé, ou en déplacement (absent de la carte) ;
 * - `carry` : Voleur sur le point de lancer une pastille ;
 * - `gone` : éclaté, en attente de réapparition.
 */
export type GhostMood =
  | 'calm'
  | 'alert'
  | 'inflated'
  | 'peek'
  | 'disguised'
  | 'hidden'
  | 'carry'
  | 'gone';

/** Cachette d'un jumeau : point abrité et point d'où il dépasse de l'angle. */
export interface Hideout {
  hide: Vec2;
  peek: Vec2;
}

export interface GhostState {
  id: string;
  kind: GhostKind;
  x: number;
  z: number;
  /** Vrai si le fantôme bute contre le doigt actif. */
  pinned: boolean;
  /** Vrai si le Timide est observé par le joueur VR : il recule lentement. */
  frozen: boolean;
  /** Temps restant d'étourdissement (électrocuté, aveuglé ou absent) : immobile et inoffensif. */
  stunRemaining?: number;
  /** Point de départ où le fantôme est renvoyé quand il est mangé. */
  homeX?: number;
  homeZ?: number;
  /** Cible de patrouille courante de l'Électrique. */
  patrolX?: number;
  patrolZ?: number;
  patrolStep?: number;
  mood?: GhostMood;
  /** Minuterie de l'attitude courante. */
  moodTimer?: number;
  /** Délai avant la prochaine action (Voleur). */
  cooldown?: number;
  /** Nombre d'éclatements du Gonflé : il revient plus rapide. */
  pops?: number;
  /** Dernier bruit entendu par l'Aveugle. */
  heardX?: number;
  heardZ?: number;
  heardHold?: number;
  /** Pastille saisie par le Voleur. */
  pelletIndex?: number;
  /** Vrai pour le jumeau qui fonce ; l'autre épie. */
  rusher?: boolean;
  hideout?: Hideout | null;
  hideoutAge?: number;
}

export type BonusKind = 'power' | 'titan' | 'xray' | 'decoy' | 'teleporter';
/** Bonus conservés en main par le joueur VR jusqu'à leur utilisation. */
export type HeldItemKind = 'decoy' | 'teleporter';

export interface TimedMarker {
  x: number;
  z: number;
  remaining: number;
}

/** Bonus, lumières et effets temporaires. Toutes les durées sont en secondes restantes. */
export interface ExtrasState {
  /** Cases éclairées par le doigt, de la plus ancienne à la plus récente. */
  lights: TimedMarker[];
  /** Appui en cours sur la carte, ou `null`. `struck` : le doigt géant s'est posé pendant cet appui. */
  press: (Vec2 & { startX: number; startZ: number; struck: boolean }) | null;
  decoy: TimedMarker | null;
  bonus: (TimedMarker & { kind: BonusKind }) | null;
  bonusCooldown: number;
  bonusSpawnCount: number;
  heldItem: HeldItemKind | null;
  power: number;
  titan: number;
  xray: number;
  /** Tactile mobile désactivé par une décharge de l'Électrique. */
  touchDisabled: number;
  /** Munitions du fusil laser (une par pastille ramassée). */
  ammo: number;
  /** Dernier tir, affiché brièvement sur la carte mobile. */
  laserShot: { x: number; z: number; toX: number; toZ: number; remaining: number; ghostId: string | null } | null;
}

export interface PelletState {
  x: number;
  z: number;
  collected: boolean;
}

export type GameStatus = 'waiting' | 'ready' | 'playing' | 'victory' | 'defeat';

/** Progression du tutoriel à deux (`tutorial.ts`). */
export interface TutorialState {
  /** Indice de l'étape dans `LESSONS`. */
  step: number;
  /** Temps écoulé depuis le début de l'étape (s). */
  age: number;
  /** Temps restant de félicitations ; 0 tant que l'étape n'est pas réussie. */
  praise: number;
  /** Case que le coureur doit rejoindre : le bout du chemin tracé. */
  goal: Vec2 | null;
  /** Mesure propre à l'étape : pastilles au départ, angle tourné, temps éclairé… */
  progress: number;
  crankAngle: number;
  /** Vrai si le fantôme était paralysé au pas précédent. */
  stunned: boolean;
}

export interface SimState {
  seed: number;
  roundId: number;
  /** Difficulté de la graine (1 à MAX_LEVEL), mesurée ou estimée (`difficulty.ts`). */
  level: number;
  /**
   * Incrémenté chaque fois que l'hôte impose une position au joueur (resynchronisation,
   * téléporteur). Les poses portant une époque antérieure sont ignorées.
   */
  poseEpoch: number;
  tick: number;
  elapsedTime: number;
  status: GameStatus;
  maze: MazeData;
  player: PlayerState;
  finger: FingerState;
  ghosts: GhostState[];
  pellets: PelletState[];
  exitUnlocked: boolean;
  extras: ExtrasState;
  gadgets: GadgetsState;
  /** Niveau personnalisé en cours : l'autre joueur en a besoin pour recréer la carte. */
  custom?: LevelFile;
  /** Pannes possibles dans un niveau personnalisé ; sinon la graine en décide. */
  incidents?: readonly IncidentKind[];
  /** Présent uniquement dans le tutoriel. */
  tutorial?: TutorialState | null;
  /** Réglages d'équilibrage de la partie (toujours initialisés par `createSimState`). */
  tuning?: Tuning;
}

export type SimEvent =
  | { type: 'pellet_collected'; pelletIndex: number; collectedCount: number; totalCount: number; energy: number }
  | { type: 'exit_unlocked' }
  | { type: 'player_damaged'; lives: number; knockbackVx: number; knockbackVz: number; duration: number; invincibleSeconds: number }
  | { type: 'finger_changed'; phase: FingerPhase; x: number; z: number }
  | { type: 'finger_appear'; x: number; z: number }
  | { type: 'finger_retract'; x: number; z: number }
  | { type: 'finger_shock' }
  | { type: 'bonus_collected'; kind: BonusKind }
  | { type: 'ghost_eaten'; ghostId: string }
  | { type: 'ghost_popped'; ghostId: string }
  | { type: 'pellet_thrown'; pelletIndex: number }
  | { type: 'incident_started'; kind: IncidentKind }
  | { type: 'incident_ended'; kind: IncidentKind }
  | { type: 'door_opened'; door: 'vault' | 'gate' }
  | { type: 'tutorial_step'; step: number; done: boolean }
  | { type: 'game_over'; status: 'victory' | 'defeat' };

export interface Rng {
  /** Retourne un flottant pseudo-aléatoire déterministe dans [0, 1). */
  next: () => number;
  /** Retourne un entier déterministe dans [0, max). */
  nextInt: (max: number) => number;
  /** Mélange un tableau sur place (Fisher-Yates) de façon déterministe. */
  shuffle: <T>(items: T[]) => T[];
}

/** Malus restant à développer (voir cahier des charges §4.2). */
export type FutureMalusKind = 'ink_splatter' | 'glue_puddle' | 'cone_jamming';
