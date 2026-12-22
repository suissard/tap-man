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
}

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

/** `cancel` relâche le doigt sans jamais poser de balise (pause, perte de capture…). */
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

export type GhostKind = 'stalker' | 'shy' | 'crawler' | 'electric' | 'specter';

export interface GhostState {
  id: string;
  kind: GhostKind;
  x: number;
  z: number;
  /** Vrai si le Traqueur est bloqué / plaqué par le doigt actif. */
  pinned: boolean;
  /** Vrai si le Timide est dans le cône de vision du joueur VR. */
  frozen: boolean;
  /** Temps restant d'étourdissement (écrasé ou aveuglé) : immobile et inoffensif. */
  stunRemaining?: number;
  /** Point de départ où le fantôme est renvoyé quand il est mangé. */
  homeX?: number;
  homeZ?: number;
  /** Cible de patrouille courante de l'Électrique. */
  patrolX?: number;
  patrolZ?: number;
  patrolStep?: number;
}

export type BonusKind = 'power' | 'titan' | 'xray' | 'decoy' | 'teleporter';
/** Bonus conservés en main par le joueur VR jusqu'à leur utilisation. */
export type HeldItemKind = 'decoy' | 'teleporter';

export interface TimedMarker {
  x: number;
  z: number;
  remaining: number;
}

/** Bonus, balise et effets temporaires. Toutes les durées sont en secondes restantes. */
export interface ExtrasState {
  beacon: TimedMarker | null;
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
  laserShot: { x: number; z: number; toX: number; toZ: number; remaining: number } | null;
}

export interface PelletState {
  x: number;
  z: number;
  collected: boolean;
}

export type GameStatus = 'waiting' | 'ready' | 'playing' | 'victory' | 'defeat';

export interface SimState {
  seed: number;
  roundId: number;
  /** Niveau de difficulté (1 à MAX_LEVEL) : détermine les fantômes présents. */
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
}

export type SimEvent =
  | { type: 'pellet_collected'; pelletIndex: number; collectedCount: number; totalCount: number; energy: number }
  | { type: 'exit_unlocked' }
  | { type: 'player_damaged'; lives: number; knockbackVx: number; knockbackVz: number; duration: number; invincibleSeconds: number }
  | { type: 'finger_changed'; phase: FingerPhase; x: number; z: number }
  | { type: 'finger_shock' }
  | { type: 'bonus_collected'; kind: BonusKind }
  | { type: 'ghost_eaten'; ghostId: string }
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
