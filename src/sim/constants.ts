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

/* --- Resynchronisation hôte / client VR --- */
/** Distance (m) que le client peut rattraper d'un coup : recul, coin coupé, gigue réseau. */
export const POSE_BURST_METERS = 3.5;
/** Durée de rejets consécutifs au-delà de laquelle l'hôte impose sa position au client. */
export const POSE_CORRECTION_AFTER_MS = 400;

/* --- Balise de guidage (tap rapide) --- */
export const BEACON_TAP_MAX_SECONDS = 0.25;
export const BEACON_DURATION_SECONDS = 3.0;

/* --- Fantômes des niveaux 2 et 3 --- */
export const MAX_LEVEL = 3;
export const CRAWLER_SPEED_STRAIGHT = 3.6;
export const CRAWLER_SPEED_TURN = 1.9;
export const CRAWLER_CRUSH_RATIO = 0.7;
export const CRAWLER_STUN_SECONDS = 3.0;
export const ELECTRIC_SPEED = 2.6;
export const ELECTRIC_SHOCK_SECONDS = 3.0;
export const SPECTER_SPEED = 1.3;

/* --- Fusil laser --- */
export const AMMO_PER_PELLET = 1;
/** Immobilisation ajoutée par chaque tir au but (les tirs se cumulent). */
export const LASER_STUN_SECONDS = 3.0;
export const LASER_RANGE = 25;
/** Tolérance (m) autour du fantôme : compense la latence entre le casque et l'hôte. */
export const LASER_AIM_ASSIST = 0.15;
/** Écart maximal (m) accepté entre le joueur et le fusil : bras tendu + latence. */
export const LASER_MAX_ORIGIN_OFFSET = 1.5;
/** Durée d'affichage du tir sur la carte mobile. */
export const LASER_SHOT_VISIBLE_SECONDS = 0.3;

/* --- Bonus --- */
export const BONUS_FIRST_SPAWN_SECONDS = 12;
export const BONUS_RESPAWN_SECONDS = 15;
export const BONUS_LIFETIME_SECONDS = 25;
export const BONUS_PICKUP_RADIUS = 0.9;
export const BONUS_MIN_PLAYER_CELLS = 4;
export const POWER_SECONDS = 10;
export const POWER_GHOST_SPEED_MULTIPLIER = 0.7;
export const POWER_EAT_ENERGY = 15;
export const TITAN_SECONDS = 10;
export const TITAN_RADIUS_MULTIPLIER = 2;
export const XRAY_SECONDS = 8;
export const DECOY_SECONDS = 5;
export const DECOY_THROW_RANGE = 6;
export const DECOY_ATTRACT_RANGE = 10;
export const DECOY_BLIND_RANGE = 6;
export const DECOY_BLIND_SECONDS = 2.5;
export const TELEPORT_MAX_CELLS = 3;
