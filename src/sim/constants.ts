/** Constantes de simulation partagées entre hôte mobile, client VR et tests Node. */

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;
export const NETWORK_SYNC_HZ = 30;
export const NETWORK_SYNC_INTERVAL = 1 / NETWORK_SYNC_HZ;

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
export const FINGER_TELEGRAPH_SECONDS = 0.2;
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
/** Distance minimale à vol d'oiseau (cellules) : le Spectre traverse les murs. */
export const MIN_GHOST_SPAWN_STRAIGHT_DISTANCE = 5;

/** Alphabet sans caractères ambigus (I, O, 0, 1 exclus) pour les codes de salle à 4 caractères. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 4;

/* --- Resynchronisation hôte / client VR --- */
/** Distance (m) que le client peut rattraper d'un coup : recul, coin coupé, gigue réseau. */
export const POSE_BURST_METERS = 3.5;
/** Durée de rejets consécutifs au-delà de laquelle l'hôte impose sa position au client. */
export const POSE_CORRECTION_AFTER_MS = 400;

/* --- Colonnes de lumière (trace du doigt) --- */
/** Durée pendant laquelle une case touchée reste éclairée, en s'estompant. */
export const LIGHT_SECONDS = 5.0;
/** Nombre maximal de colonnes : au-delà, la plus ancienne s'éteint. */
export const MAX_LIGHTS = 24;
/** Glissement (m) à partir duquel un appui devient un tracé : le doigt géant ne tombe pas. */
export const TRACE_START_METERS = 0.7;

/** Paliers de difficulté mesurée, de 1 à `MAX_LEVEL` (`difficulty.ts`). */
export const MAX_LEVEL = 5;

/* --- Rampant, Électrique et Spectre --- */
export const CRAWLER_SPEED_STRAIGHT = 3.6;
export const CRAWLER_SPEED_TURN = 1.9;
/** Absence d'un fantôme écrasé par le doigt avant sa réapparition au point de départ. */
export const CRUSH_RESPAWN_SECONDS = 4.0;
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
export const LASER_SHOT_VISIBLE_SECONDS = 0.4;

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

/* --- Timide observé --- */
export const SHY_RETREAT_SPEED = 0.8;

/* --- Gonflé --- */
export const BALLOON_SPEED = 2.1;
/** Accélération à chaque éclatement, plafonnée par `BALLOON_MAX_SPEED`. */
export const BALLOON_SPEED_STEP = 0.25;
export const BALLOON_MAX_SPEED = 3.2;
export const BALLOON_RESPAWN_SECONDS = 3.0;

/* --- Aveugle --- */
export const BLIND_WANDER_SPEED = 1.3;
export const BLIND_ALERT_SPEED = 3.0;
export const BLIND_LINGER_SECONDS = 1.2;
export const NOISE_STEP_RANGE = 9;
export const NOISE_LASER_RANGE = 22;
export const NOISE_TAP_RANGE = 16;
export const NOISE_CRANK_RANGE = 12;
/** Durée pendant laquelle un tap du mobile retient l'attention malgré les pas du joueur. */
export const NOISE_TAP_HOLD_SECONDS = 2.0;
export const NOISE_STEP_MIN_SPEED = 0.8;
export const NOISE_SAMPLE_SECONDS = 0.25;

/* --- Mime --- */
export const MIMIC_TRIGGER_RANGE = 4.5;
export const MIMIC_ATTACK_SPEED = 3.4;
export const MIMIC_ATTACK_SECONDS = 3.0;
export const MIMIC_TRAVEL_SPEED = 2.4;

/* --- Voleur --- */
export const THIEF_SPEED = 2.6;
export const THIEF_WINDUP_SECONDS = 0.8;
export const THIEF_COOLDOWN_SECONDS = 9;
export const THIEF_FLEE_RANGE = 3.5;
export const THIEF_THROW_MIN_CELLS = 6;
/** En dessous, le Voleur ne touche plus aux pastilles : la fin de niveau reste atteignable. */
export const THIEF_MIN_PELLETS = 4;

/* --- Jumeaux --- */
export const TWIN_RUSH_SPEED = 2.7;
export const TWIN_HIDE_SPEED = 2.9;
export const TWIN_INFLATED_SPEED_MULTIPLIER = 0.6;
/** Fenêtre pendant laquelle le second jumeau, gonflé, peut être éclaté. */
export const TWIN_WINDOW_SECONDS = 4.0;
export const TWIN_RESPAWN_SECONDS = 12;
export const TWIN_HIDE_MIN_CELLS = 4;
export const TWIN_HIDE_MAX_CELLS = 9;
export const TWIN_HIDE_SECONDS = 2.2;
export const TWIN_PEEK_SECONDS = 1.8;
export const TWIN_HIDEOUT_REFRESH_SECONDS = 0.3;

/* --- Mécanismes du labyrinthe --- */
/** Nombre maximal de murs coulissants dans un niveau. */
export const SLIDER_COUNT = 3;
export const SLIDER_ENERGY_COST = 10;
export const SLIDER_COOLDOWN_SECONDS = 2.0;
export const INTERACT_RANGE = 2.6;
export const CRANK_ENERGY_PER_TURN = 15;
export const CRANK_MAX_TURNS_PER_SEC = 2;
export const VAULT_CODE_LENGTH = 4;
export const VAULT_BONUS_SECONDS = 45;
export const GATE_HOLD_SECONDS = 1.5;
/** Le casque répète son signal tant que le levier est tenu ; au-delà, il est relâché. */
export const LEVER_HOLD_TIMEOUT_SECONDS = 0.5;

/* --- Pannes --- */
export const INCIDENT_FIRST_SECONDS = 40;
export const INCIDENT_PAUSE_SECONDS = 30;
/** Une panne non réparée finit par se lever d'elle-même. */
export const INCIDENT_MAX_SECONDS = 90;
export const DARK_SECONDS = 20;
export const LOCK_CODE_LENGTH = 4;
export const INCIDENT_GHOST_SPEED_MULTIPLIER = 0.6;
