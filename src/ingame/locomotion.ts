import { MAX_PHYSICAL_DELTA_PER_FRAME_M } from '../sim/constants.ts';
import { isWallAtCell } from '../sim/maze.ts';
import type { MazeData, Vec2 } from '../sim/types.ts';
import { normalizeAngle } from '../sim/vision.ts';
import type { KeyValueStorage } from './comfort.ts';

export { MAX_PHYSICAL_DELTA_PER_FRAME_M };

/** Clé `localStorage` locale du mode assis (jamais incluse dans la seed ni le protocole réseau). */
export const SEATED_MODE_STORAGE_KEY = 'tapman.vr.seatedMode';

/** Charge la préférence locale de mode assis (défaut : `false`). */
export function loadSeatedMode(storage?: KeyValueStorage | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(SEATED_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Persiste la préférence locale de mode assis sans jamais lever si le stockage est bloqué. */
export function saveSeatedMode(seated: boolean, storage?: KeyValueStorage | null): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SEATED_MODE_STORAGE_KEY, seated ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
}

/**
 * Décalage résiduel maximal entre la tête physique et la position simulée (m).
 * Strictement inférieur à `PLAYER_RADIUS - CAMERA_NEAR` (0,35 - 0,08 = 0,27 m)
 * pour éviter que le plan proche de la caméra ne pénètre un mur.
 */
export const MAX_RESIDUAL_OFFSET_M = 0.12;

export const DEFAULT_PLAY_AREA_RADIUS_M = 2.0;
export const MIN_PLAY_AREA_RADIUS_M = 0.8;
export const MAX_PLAY_AREA_RADIUS_M = 5.0;
/** Fraction du rayon de la zone physique à partir de laquelle le résiduel commence à décroître fortement. */
export const PLAY_AREA_SOFT_RATIO = 0.65;

/** Taux de décroissance exponentielle du résiduel au centre de la pièce (1/s). */
export const RESIDUAL_BASE_DECAY_RATE = 4.0;
/** Taux de décroissance exponentielle du résiduel à la limite de la zone physique (1/s). */
export const RESIDUAL_BOUNDARY_DECAY_RATE = 14.0;

export interface RoomScaleState {
  initialized: boolean;
  prevCamLocalX: number;
  prevCamLocalZ: number;
  residualX: number;
  residualZ: number;
  playAreaRadius: number;
  rigYawOffset: number;
}

export interface RoomScaleDeltaResult {
  worldDx: number;
  worldDz: number;
  clamped: boolean;
  state: RoomScaleState;
}

export interface RoomScaleRigUpdateParams {
  playerBeforeX: number;
  playerBeforeZ: number;
  playerAfterX: number;
  playerAfterZ: number;
  joystickDx: number;
  joystickDz: number;
  appliedPhysDx: number;
  appliedPhysDz: number;
  wasClamped: boolean;
  camLocalX: number;
  camLocalZ: number;
  dt: number;
}

export interface RoomScaleRigResult {
  rigX: number;
  rigZ: number;
  rigYaw: number;
  residualX: number;
  residualZ: number;
  state: RoomScaleState;
}

export function createRoomScaleState(
  playAreaRadius = DEFAULT_PLAY_AREA_RADIUS_M,
): RoomScaleState {
  const safeRadius = Number.isFinite(playAreaRadius)
    ? Math.max(MIN_PLAY_AREA_RADIUS_M, Math.min(MAX_PLAY_AREA_RADIUS_M, playAreaRadius))
    : DEFAULT_PLAY_AREA_RADIUS_M;
  return {
    initialized: false,
    prevCamLocalX: 0,
    prevCamLocalZ: 0,
    residualX: 0,
    residualZ: 0,
    playAreaRadius: safeRadius,
    rigYawOffset: 0,
  };
}

/**
 * Réinitialise la référence de tracking room-scale (début/fin de session, reset Guardian,
 * chargement d'une manche) en conservant `playAreaRadius` et `rigYawOffset`.
 */
export function resetRoomScaleReference(state: RoomScaleState): RoomScaleState {
  return {
    ...state,
    initialized: false,
    residualX: 0,
    residualZ: 0,
  };
}

/** Rotation horizontale autour de Y compatible Three.js (`local` -> `world`). */
export function rotateLocalToWorld(lx: number, lz: number, rigYaw: number): Vec2 {
  const cos = Math.cos(rigYaw);
  const sin = Math.sin(rigYaw);
  return {
    x: lx * cos + lz * sin,
    z: -lx * sin + lz * cos,
  };
}

/** Borne la norme d'un delta physique horizontal par frame ; rejette toute valeur non finie. */
export function clampPhysicalDelta(
  dx: number,
  dz: number,
  maxDelta = MAX_PHYSICAL_DELTA_PER_FRAME_M,
): { x: number; z: number; clamped: boolean } {
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || !Number.isFinite(maxDelta) || maxDelta < 0) {
    return { x: 0, z: 0, clamped: true };
  }
  const mag = Math.hypot(dx, dz);
  if (mag <= maxDelta) {
    return { x: dx, z: dz, clamped: false };
  }
  if (mag <= 1e-12) {
    return { x: 0, z: 0, clamped: false };
  }
  const scale = maxDelta / mag;
  return {
    x: dx * scale,
    z: dz * scale,
    clamped: true,
  };
}

function distanceOriginToSegment2D(ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-12) {
    return Math.hypot(ax, az);
  }
  const t = Math.max(0, Math.min(1, -(ax * abx + az * abz) / lenSq));
  return Math.hypot(ax + abx * t, az + abz * t);
}

/**
 * Calcule le rayon horizontal inscrit de la zone physique à partir de `boundsGeometry`.
 * Retourne `DEFAULT_PLAY_AREA_RADIUS_M` si la géométrie est absente ou invalide.
 */
export function computePlayAreaRadius(
  boundsGeometry?: ReadonlyArray<{ x: number; z: number }> | null,
): number {
  if (!boundsGeometry || boundsGeometry.length < 3) {
    return DEFAULT_PLAY_AREA_RADIUS_M;
  }

  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < boundsGeometry.length; i += 1) {
    const a = boundsGeometry[i];
    const b = boundsGeometry[(i + 1) % boundsGeometry.length];
    if (!a || !b) continue;
    if (!Number.isFinite(a.x) || !Number.isFinite(a.z) || !Number.isFinite(b.x) || !Number.isFinite(b.z)) {
      return DEFAULT_PLAY_AREA_RADIUS_M;
    }
    const dist = distanceOriginToSegment2D(a.x, a.z, b.x, b.z);
    if (dist < minDist) minDist = dist;
  }

  if (!Number.isFinite(minDist)) {
    return DEFAULT_PLAY_AREA_RADIUS_M;
  }
  return Math.max(MIN_PLAY_AREA_RADIUS_M, Math.min(MAX_PLAY_AREA_RADIUS_M, minDist));
}

/**
 * Progression linéaire dans `[0, 1]` à l'approche des limites de la zone physique :
 * `0` dans le disque interne (`<= playAreaRadius * PLAY_AREA_SOFT_RATIO`),
 * `1` sur ou au-delà de `playAreaRadius`.
 */
export function computeBoundaryProgress(
  camLocalX: number,
  camLocalZ: number,
  playAreaRadius = DEFAULT_PLAY_AREA_RADIUS_M,
): number {
  if (!Number.isFinite(camLocalX) || !Number.isFinite(camLocalZ)) return 0;
  const safeRadius = Math.max(MIN_PLAY_AREA_RADIUS_M, playAreaRadius);
  const softRadius = safeRadius * PLAY_AREA_SOFT_RATIO;
  const dist = Math.hypot(camLocalX, camLocalZ);
  if (dist <= softRadius) return 0;
  if (dist >= safeRadius) return 1;
  return (dist - softRadius) / Math.max(1e-6, safeRadius - softRadius);
}

/** Applique une rotation discrète (snap-turn) au `rigYawOffset`. */
export function applySnapTurn(state: RoomScaleState, snapTurnDelta: number): RoomScaleState {
  if (!Number.isFinite(snapTurnDelta) || snapTurnDelta === 0) return state;
  return {
    ...state,
    rigYawOffset: normalizeAngle(state.rigYawOffset + snapTurnDelta),
  };
}

/**
 * Calcule le pas physique horizontal dans le repère monde à partir de la pose locale courante.
 * La première frame initialise uniquement la référence sans déplacer le joueur.
 */
export function computeRoomScaleDelta(
  state: RoomScaleState,
  camLocalX: number,
  camLocalZ: number,
  maxDelta = MAX_PHYSICAL_DELTA_PER_FRAME_M,
): RoomScaleDeltaResult {
  if (!Number.isFinite(camLocalX) || !Number.isFinite(camLocalZ)) {
    return { worldDx: 0, worldDz: 0, clamped: false, state };
  }

  if (!state.initialized) {
    return {
      worldDx: 0,
      worldDz: 0,
      clamped: false,
      state: {
        ...state,
        initialized: true,
        prevCamLocalX: camLocalX,
        prevCamLocalZ: camLocalZ,
      },
    };
  }

  const localDx = camLocalX - state.prevCamLocalX;
  const localDz = camLocalZ - state.prevCamLocalZ;
  const rotated = rotateLocalToWorld(localDx, localDz, state.rigYawOffset);
  const clamped = clampPhysicalDelta(rotated.x, rotated.z, maxDelta);

  return {
    worldDx: clamped.x,
    worldDz: clamped.z,
    clamped: clamped.clamped,
    state: {
      ...state,
      prevCamLocalX: camLocalX,
      prevCamLocalZ: camLocalZ,
    },
  };
}

/**
 * Met à jour le décalage résiduel et calcule la position finale du rig XR.
 * En espace libre (aucune collision ni résiduel), `rig` reste fixe pendant que le joueur
 * marche physiquement : aucune compensation absolue n'annule son déplacement.
 */
export function updateRoomScaleRig(
  state: RoomScaleState,
  params: RoomScaleRigUpdateParams,
): RoomScaleRigResult {
  let resX = Number.isFinite(state.residualX) ? state.residualX : 0;
  let resZ = Number.isFinite(state.residualZ) ? state.residualZ : 0;

  const physMag = Math.hypot(params.appliedPhysDx, params.appliedPhysDz);
  if (!params.wasClamped && physMag > 1e-6) {
    const rawUnmetX = params.playerBeforeX + params.joystickDx + params.appliedPhysDx - params.playerAfterX;
    const rawUnmetZ = params.playerBeforeZ + params.joystickDz + params.appliedPhysDz - params.playerAfterZ;
    const unmetMag = Math.hypot(rawUnmetX, rawUnmetZ);
    if (unmetMag > 1e-6) {
      const scale = unmetMag > physMag ? physMag / unmetMag : 1;
      resX += rawUnmetX * scale;
      resZ += rawUnmetZ * scale;
    }
  }

  const boundaryProgress = computeBoundaryProgress(
    params.camLocalX,
    params.camLocalZ,
    state.playAreaRadius,
  );
  const decayRate =
    RESIDUAL_BASE_DECAY_RATE +
    boundaryProgress * (RESIDUAL_BOUNDARY_DECAY_RATE - RESIDUAL_BASE_DECAY_RATE);
  const safeDt = Number.isFinite(params.dt) ? Math.max(0, params.dt) : 0;
  const decay = Math.exp(-decayRate * safeDt);
  resX *= decay;
  resZ *= decay;

  const effectiveMax = MAX_RESIDUAL_OFFSET_M * (1 - boundaryProgress);
  const resMag = Math.hypot(resX, resZ);
  if (effectiveMax <= 1e-4 || resMag < 1e-4) {
    resX = 0;
    resZ = 0;
  } else if (resMag > effectiveMax) {
    const scale = effectiveMax / resMag;
    resX *= scale;
    resZ *= scale;
  }

  const safeCamX = Number.isFinite(params.camLocalX) ? params.camLocalX : 0;
  const safeCamZ = Number.isFinite(params.camLocalZ) ? params.camLocalZ : 0;
  const camRot = rotateLocalToWorld(safeCamX, safeCamZ, state.rigYawOffset);
  const rigX = params.playerAfterX + resX - camRot.x;
  const rigZ = params.playerAfterZ + resZ - camRot.z;

  const nextState: RoomScaleState = {
    ...state,
    residualX: resX,
    residualZ: resZ,
  };

  return {
    rigX,
    rigZ,
    rigYaw: state.rigYawOffset,
    residualX: resX,
    residualZ: resZ,
    state: nextState,
  };
}

/**
 * Synchronise le rig hors phase `playing` (attente/pause/fin) sans accumuler
 * de delta physique fantôme à la reprise.
 */
export function syncRoomScaleIdle(
  state: RoomScaleState,
  camLocalX: number,
  camLocalZ: number,
  playerX: number,
  playerZ: number,
): RoomScaleRigResult {
  const safeCamX = Number.isFinite(camLocalX) ? camLocalX : 0;
  const safeCamZ = Number.isFinite(camLocalZ) ? camLocalZ : 0;
  const camRot = rotateLocalToWorld(safeCamX, safeCamZ, state.rigYawOffset);
  const nextState: RoomScaleState = {
    ...state,
    initialized: Number.isFinite(camLocalX) && Number.isFinite(camLocalZ),
    prevCamLocalX: safeCamX,
    prevCamLocalZ: safeCamZ,
    residualX: 0,
    residualZ: 0,
  };
  return {
    rigX: playerX - camRot.x,
    rigZ: playerZ - camRot.z,
    rigYaw: state.rigYawOffset,
    residualX: 0,
    residualZ: 0,
    state: nextState,
  };
}

const CORRIDOR_DIRECTIONS: ReadonlyArray<{ dc: number; dr: number; yaw: number }> = [
  { dc: 0, dr: -1, yaw: 0 }, // Nord (-Z)
  { dc: 1, dr: 0, yaw: -Math.PI / 2 }, // Est (+X)
  { dc: -1, dr: 0, yaw: Math.PI / 2 }, // Ouest (-X)
  { dc: 0, dr: 1, yaw: Math.PI }, // Sud (+Z)
];

/**
 * Détermine l'axe du couloir de départ le plus ouvert depuis `maze.playerSpawn`.
 * Ordre de priorité en cas d'égalité : Nord (0), Est (-π/2), Ouest (+π/2), Sud (π).
 */
export function computeInitialCorridorYaw(maze: MazeData): number {
  const { col, row } = maze.playerSpawn;
  let bestYaw = 0;
  let bestDepth = -1;

  for (const dir of CORRIDOR_DIRECTIONS) {
    let depth = 0;
    let c = col + dir.dc;
    let r = row + dir.dr;
    while (!isWallAtCell(maze, c, r)) {
      depth += 1;
      c += dir.dc;
      r += dir.dr;
    }
    if (depth > bestDepth) {
      bestDepth = depth;
      bestYaw = dir.yaw;
    }
  }

  return normalizeAngle(bestYaw);
}

/** Calcule le `rigYawOffset` réalignant l'orientation locale de la tête sur `targetYaw`. */
export function computeRecenterRigYaw(headLocalYaw: number, targetYaw: number): number {
  const safeHead = Number.isFinite(headLocalYaw) ? headLocalYaw : 0;
  const safeTarget = Number.isFinite(targetYaw) ? targetYaw : 0;
  return normalizeAngle(safeTarget - safeHead);
}

/**
 * Recentre le rig room-scale sur `targetYaw` sans modifier `prevCamLocal`
 * (aucun déplacement parasite dans le labyrinthe).
 */
export function recenterRoomScale(
  state: RoomScaleState,
  headLocalYaw: number,
  targetYaw: number,
): RoomScaleState {
  return {
    ...state,
    rigYawOffset: computeRecenterRigYaw(headLocalYaw, targetYaw),
    residualX: 0,
    residualZ: 0,
  };
}
