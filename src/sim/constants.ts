/** Constantes de simulation partagées entre hôte mobile, client VR et tests Node. */

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;
export const NETWORK_SYNC_HZ = 30;
export const NETWORK_SYNC_INTERVAL = 1 / NETWORK_SYNC_HZ;

export const MAZE_COLS = 15;
export const MAZE_ROWS = 15;
export const CELL_SIZE = 2.0;
export const WALL_HEIGHT = 3.2;

export const PLAYER_RADIUS = 0.35;
export const PLAYER_WALK_SPEED = 3.8;
/** Déplacement physique room-scale maximal accepté par frame (< PLAYER_RADIUS pour éviter tout saut de mur). */
export const MAX_PHYSICAL_DELTA_PER_FRAME_M = 0.25;
export const CROUCH_HEIGHT_RATIO = 0.7;
export const CROUCH_SPEED_MULTIPLIER = 0.6;
export const DEFAULT_STANDING_HEIGHT = 1.65;
export const SIM_CROUCH_HEIGHT_RATIO = 0.58;

export const VISION_FOV_RAD = (75 * Math.PI) / 180;
export const VISION_RANGE = 10.0;

export const MAX_LIVES = 3;
export const INVINCIBILITY_SECONDS = 2.0;
export const KNOCKBACK_SPEED = 6.5;
export const KNOCKBACK_DURATION = 0.25;

export const FINGER_RADIUS = 0.9;
export const FINGER_CLEARANCE_Y = 1.25;
export const FINGER_TELEGRAPH_SECONDS = 0.4;
export const FINGER_OVERHEAT_SECONDS = 4.0;

export const MAX_ENERGY = 100;
export const ENERGY_DRAIN_PER_SEC = 25;
export const ENERGY_PELLET_RECHARGE = 18;
export const ENERGY_IDLE_RECHARGE_PER_SEC = 2.0;

export const PELLET_PICKUP_RADIUS = 0.75;
export const EXIT_TRIGGER_RADIUS = 0.95;

export const GHOST_RADIUS = 0.4;
export const STALKER_SPEED = 2.4;
export const SHY_SPEED = 4.6;
export const MIN_GHOST_SPAWN_BFS_DISTANCE = 8;

/** Alphabet sans caractères ambigus (I, O, 0, 1 exclus) pour les codes de salle à 4 caractères. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 4;
