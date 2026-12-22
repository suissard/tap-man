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
}

export type FingerCommandType = 'down' | 'move' | 'up';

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

export type GhostKind = 'stalker' | 'shy';

export interface GhostState {
  id: string;
  kind: GhostKind;
  x: number;
  z: number;
  /** Vrai si le Traqueur est bloqué / plaqué par le doigt actif. */
  pinned: boolean;
  /** Vrai si le Timide est dans le cône de vision du joueur VR. */
  frozen: boolean;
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
  tick: number;
  elapsedTime: number;
  status: GameStatus;
  maze: MazeData;
  player: PlayerState;
  finger: FingerState;
  ghosts: GhostState[];
  pellets: PelletState[];
  exitUnlocked: boolean;
}

export type SimEvent =
  | { type: 'pellet_collected'; pelletIndex: number; collectedCount: number; totalCount: number; energy: number }
  | { type: 'exit_unlocked' }
  | { type: 'player_damaged'; lives: number; knockbackVx: number; knockbackVz: number; duration: number; invincibleSeconds: number }
  | { type: 'finger_changed'; phase: FingerPhase; x: number; z: number }
  | { type: 'game_over'; status: 'victory' | 'defeat' };

export interface Rng {
  /** Retourne un flottant pseudo-aléatoire déterministe dans [0, 1). */
  next: () => number;
  /** Retourne un entier déterministe dans [0, max). */
  nextInt: (max: number) => number;
  /** Mélange un tableau sur place (Fisher-Yates) de façon déterministe. */
  shuffle: <T>(items: T[]) => T[];
}

/* ============================================================================
 * Points d'extension réservés au Jalon 3 (non implémentés aux jalons 1 et 2).
 * ============================================================================ */

export type FutureGhostKind = 'crawler' | 'electric' | 'specter';

export interface GhostBehaviorExtension {
  readonly kind: FutureGhostKind;
  readonly ignoresBarrierFinger?: boolean;
  readonly visibleOnMobileMap: boolean;
  step: (ghost: GhostState, state: SimState, dt: number) => void;
}

export interface BonusEffectHook {
  readonly id: string;
  readonly kind: 'power_pellet' | 'titan_finger' | 'flash_grenade' | 'xray_vision' | 'emergency_teleport';
  readonly durationSeconds: number;
  onActivate?: (state: SimState) => void;
  onExpire?: (state: SimState) => void;
}

export interface MalusEffectHook {
  readonly id: string;
  readonly kind: 'ink_splatter' | 'glue_puddle' | 'cone_jamming';
  readonly durationSeconds: number;
  onActivate?: (state: SimState) => void;
  onExpire?: (state: SimState) => void;
}

export interface BeaconMarkerHook {
  readonly x: number;
  readonly z: number;
  readonly remainingSeconds: number;
}
