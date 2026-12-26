import type { ClientSyncedState } from '../net/protocol.ts';
import { DEFAULT_TUNING, MAX_TUNING_LIVES, cloneTuning } from '../sim/tuning.ts';
import type { GameStatus, HeldItemKind } from '../sim/types.ts';

export interface ConfirmedGameOver {
  roundId: number;
  status: 'victory' | 'defeat';
}

export interface VrHudState {
  roundId: number | null;
  snapshot: ClientSyncedState | null;
  confirmedGameOver: ConfirmedGameOver | null;
  connected: boolean;
  vrReadySent: boolean;
}

export interface VrHudView {
  hasAuthoritativeState: boolean;
  status: GameStatus | null;
  statusLabel: string;
  statusMessage: string;
  lives: number | null;
  maxLives?: number;
  livesText: string;
  pelletsCollected: number;
  pelletsTotal: number;
  pelletsText: string;
  gameOverOverlay: 'victory' | 'defeat' | null;
  showReadyOverlay: boolean;
  isResuming: boolean;
  exitUnlocked: boolean;
  level: number;
  heldItem: HeldItemKind | null;
}

export function createInitialVrHudState(): VrHudState {
  return {
    roundId: null,
    snapshot: null,
    confirmedGameOver: null,
    connected: false,
    vrReadySent: false,
  };
}

/** Réinitialise la vue autoritaire à chaque (re)connexion pour exiger un snapshot frais. */
export function applyPeerConnected(_state: VrHudState): VrHudState {
  return {
    roundId: null,
    snapshot: null,
    confirmedGameOver: null,
    connected: true,
    vrReadySent: false,
  };
}

export function applyPeerDisconnected(state: VrHudState): VrHudState {
  return {
    ...state,
    connected: false,
    vrReadySent: false,
  };
}

function getSnapshotMaxLives(snapshot: ClientSyncedState): number {
  const raw = snapshot.tuning?.lives;
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.max(1, Math.round(raw))
    : DEFAULT_TUNING.lives;
}

export function applyAuthoritativeWelcome(
  _state: VrHudState,
  roundId: number,
  snapshot: ClientSyncedState,
): VrHudState {
  return {
    roundId,
    snapshot: {
      ...snapshot,
      player: { ...snapshot.player },
      finger: { ...snapshot.finger },
      ghosts: snapshot.ghosts.map((g) => ({ ...g })),
      pelletsCollected: [...snapshot.pelletsCollected],
      tuning: cloneTuning(snapshot.tuning),
    },
    confirmedGameOver: null,
    connected: true,
    vrReadySent: false,
  };
}

export function applySnapshotUpdate(
  state: VrHudState,
  snapshot: ClientSyncedState,
): VrHudState {
  if (state.roundId === null || snapshot.roundId !== state.roundId) {
    return state;
  }

  const confirmedForRound =
    state.confirmedGameOver !== null && state.confirmedGameOver.roundId === state.roundId
      ? state.confirmedGameOver
      : null;

  const maxLives = getSnapshotMaxLives(snapshot);
  const nextLives =
    confirmedForRound?.status === 'defeat'
      ? 0
      : Math.max(0, Math.min(maxLives, snapshot.lives));

  const nextStatus: GameStatus = confirmedForRound ? confirmedForRound.status : snapshot.status;

  return {
    ...state,
    snapshot: {
      ...snapshot,
      status: nextStatus,
      lives: nextLives,
      player: { ...snapshot.player },
      finger: { ...snapshot.finger },
      ghosts: snapshot.ghosts.map((g) => ({ ...g })),
      pelletsCollected: [...snapshot.pelletsCollected],
      tuning: cloneTuning(snapshot.tuning),
    },
    vrReadySent: nextStatus === 'playing' ? true : state.vrReadySent,
  };
}

export function applyDamageEvent(state: VrHudState, lives: number): VrHudState {
  if (!state.snapshot) return state;
  const maxLives = getSnapshotMaxLives(state.snapshot);
  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      lives: Math.max(0, Math.min(maxLives, lives)),
    },
  };
}

export function applyPelletEvent(
  state: VrHudState,
  pelletIndex: number,
  energy: number,
): VrHudState {
  if (!state.snapshot) return state;
  if (pelletIndex < 0 || pelletIndex >= state.snapshot.pelletsCollected.length) {
    return state;
  }
  const pelletsCollected = [...state.snapshot.pelletsCollected];
  pelletsCollected[pelletIndex] = true;
  return {
    ...state,
    snapshot: {
      ...state.snapshot,
      pelletsCollected,
      finger: {
        ...state.snapshot.finger,
        energy,
      },
    },
  };
}

/** Décompte immédiatement la munition tirée, sans attendre le prochain snapshot. */
export function applyLaserFired(state: VrHudState): VrHudState {
  if (!state.snapshot) return state;
  const { extras } = state.snapshot;
  return {
    ...state,
    snapshot: { ...state.snapshot, extras: { ...extras, ammo: Math.max(0, extras.ammo - 1) } },
  };
}

/**
 * Enregistre un `gameover_evt` fiable pour la partie en cours.
 * Met à jour atomiquement `status` et `lives` pour garantir la cohérence HUD/overlay.
 */
export function applyGameOverEvent(
  state: VrHudState,
  msg: { roundId: number; status: 'victory' | 'defeat'; lives: number },
): VrHudState {
  if (state.roundId === null || msg.roundId !== state.roundId) {
    return state;
  }

  const maxLives = state.snapshot ? getSnapshotMaxLives(state.snapshot) : MAX_TUNING_LIVES;
  const nextLives =
    msg.status === 'defeat' ? 0 : Math.max(0, Math.min(maxLives, msg.lives));

  return {
    ...state,
    confirmedGameOver: {
      roundId: msg.roundId,
      status: msg.status,
    },
    snapshot: state.snapshot
      ? {
          ...state.snapshot,
          status: msg.status,
          lives: nextLives,
        }
      : state.snapshot,
  };
}

export function markLocalVrReadySent(state: VrHudState): VrHudState {
  return { ...state, vrReadySent: true };
}

export function markLocalVrInactive(state: VrHudState): VrHudState {
  return { ...state, vrReadySent: false };
}

/**
 * Projection pure et unique source de vérité pour le HUD et les overlays VR.
 */
export function deriveVrHudView(state: VrHudState): VrHudView {
  if (!state.snapshot) {
    return {
      hasAuthoritativeState: false,
      status: null,
      statusLabel: state.connected ? 'Synchronisation…' : 'En attente',
      statusMessage: state.connected
        ? 'Réception de l’état initial de l’hôte…'
        : 'En attente de connexion à l’hôte mobile.',
      lives: null,
      maxLives: DEFAULT_TUNING.lives,
      livesText: '—',
      pelletsCollected: 0,
      pelletsTotal: 0,
      pelletsText: 'Pastilles : —',
      gameOverOverlay: null,
      showReadyOverlay: false,
      isResuming: false,
      exitUnlocked: false,
      level: 1,
      heldItem: null,
    };
  }

  const snap = state.snapshot;
  const gameOverOverlay: 'victory' | 'defeat' | null =
    state.confirmedGameOver !== null && state.confirmedGameOver.roundId === state.roundId
      ? state.confirmedGameOver.status
      : null;

  const maxLives = getSnapshotMaxLives(snap);
  const lives = Math.max(0, Math.min(maxLives, snap.lives));
  const livesText = '❤️'.repeat(lives) + '🖤'.repeat(maxLives - lives);

  const pelletsTotal = snap.pelletsCollected.length;
  const pelletsCollected = snap.pelletsCollected.filter(Boolean).length;
  const pelletsText = snap.exitUnlocked
    ? `Sortie ouverte ! (${pelletsCollected}/${pelletsTotal})`
    : `Pastilles : ${pelletsCollected}/${pelletsTotal}`;

  const isResuming = snap.tick > 0;
  const showReadyOverlay =
    state.connected &&
    gameOverOverlay === null &&
    (snap.status === 'waiting' || snap.status === 'ready');

  let statusLabel = 'En cours';
  let statusMessage = '';

  if (gameOverOverlay === 'victory') {
    statusLabel = 'Victoire';
    statusMessage = 'Toutes les pastilles ont été ramassées et vous avez franchi la sortie !';
  } else if (gameOverOverlay === 'defeat') {
    statusLabel = 'Défaite';
    statusMessage =
      maxLives === 1 ? 'Vous avez perdu votre vie.' : `Vous avez perdu vos ${maxLives} vies.`;
  } else if (!state.connected) {
    statusLabel = 'En pause';
    statusMessage = 'En attente de reconnexion avec l’hôte mobile…';
  } else if (snap.status === 'waiting' || snap.status === 'ready') {
    statusLabel = isResuming ? 'En pause' : 'En attente';
    statusMessage = isResuming
      ? 'Partie en pause — votre progression est conservée. Confirmez pour reprendre.'
      : 'En attente du démarrage — cliquez sur « Entrer en VR » ou calibrez pour lancer la partie.';
  } else if (snap.paused) {
    statusLabel = 'Hôte en pause';
    statusMessage = 'L’hôte mobile est en pause.';
  }

  return {
    hasAuthoritativeState: true,
    status: snap.status,
    statusLabel,
    statusMessage,
    lives,
    maxLives,
    livesText,
    pelletsCollected,
    pelletsTotal,
    pelletsText,
    gameOverOverlay,
    showReadyOverlay,
    isResuming,
    exitUnlocked: snap.exitUnlocked,
    level: snap.level,
    heldItem: snap.extras.heldItem,
  };
}
