import type { ControllerAim } from '../aim.ts';

/** Casque, clavier-souris ou écran tactile. */
export type ControlScheme = 'xr' | 'keyboard' | 'touch';

export type HandInputKind = 'controller' | 'hand';

export interface HandPose {
  hand: XRHandedness;
  x: number;
  y: number;
  z: number;
  /** Vrai quand la main agrippe (`squeeze` sur manette, poing en suivi des mains). */
  grip: boolean;
  /** Alias explicite de la prise (identique à `grip`). */
  grab?: boolean;
  /** Pincement pouce/index (suivi des mains ; `false` sur manette). */
  pinch?: boolean;
  /** Famille de la source XR ayant produit cette pose. */
  sourceKind?: HandInputKind;
}

/**
 * Intentions du joueur pour une frame, quel que soit l'appareil. La logique de jeu ne lit
 * que cette structure : ajouter un moyen de contrôle revient à la remplir autrement.
 */
export interface PlayerInputFrame {
  moveForward: number;
  moveRight: number;
  yaw: number;
  /** Orientation locale horizontale de la tête dans le repère du rig (rad). */
  headLocalYaw: number;
  /** Position locale X de la caméra dans le repère du rig (m). */
  camLocalX: number;
  /** Position locale Z de la caméra dans le repère du rig (m). */
  camLocalZ: number;
  /** Vrai si `XRViewerPose` a été lue sur la frame XR courante. */
  hasValidXrPose: boolean;
  pitch: number;
  /** Hauteur réelle mesurée du casque (sans repli silencieux vers `standingHeight`). */
  headHeight: number;
  /** Vrai si la hauteur mesurée indique un casque posé (<= 0,60 m ou invalide). */
  headsetResting: boolean;
  /** Confirme le démarrage ou la reprise (gâchette, action). */
  confirmPressed: boolean;
  /** Tir (gâchette de la main armée, clic gauche, bouton de tir). */
  firePressed: boolean;
  /** Front montant de l'action (grip, clic droit, bouton d'action). */
  actionPressed: boolean;
  /** Action maintenue : hors casque, actionne le mécanisme regardé. */
  actionHeld: boolean;
  /** Mains suivies et état de leur grip, dans le repère du rig. */
  hands?: HandPose[];
  /** Visée de la manette armée, ou `null` (jeu à l'écran, manette non suivie). */
  aim: ControllerAim | null;
  /** Bouton B/Y / touche K : calibrage. */
  calibratePressed: boolean;
  /** Touche N (clavier) : active ou coupe le son. */
  toggleAudioPressed?: boolean;
  /** Commande « parler » maintenue (touche T, bouton X de la manette gauche, bouton tactile). */
  talkHeld?: boolean;
  /** VR : une main est portée devant la bouche, comme un talkie-walkie. */
  handNearMouth?: boolean;
  /** Front montant : ouvre ou ferme les réglages « Son et voix ». */
  voiceMenuPressed?: boolean;
  /** Front montant du geste de changement de réglage de confort anti-cinétose. */
  comfortCyclePressed: boolean;
  /** Front montant de la commande de recentrage (clic stick en XR, touche `R` au clavier). */
  recenterPressed: boolean;
  /** Bascule optionnelle d'aperçu du HUD 3D hors casque (`KeyH`). */
  toggleHud3dPressed?: boolean;
  /** Bascule du mode assis au clavier (`KeyM`). */
  toggleSeatedPressed?: boolean;
  /** Incrément discret de rotation (snap-turn) demandé sur cette frame en radians. */
  snapTurnDelta: number;
  /** Vrai uniquement en mode WebXR (la caméra XR contrôle elle-même position et rotation locale). */
  xrActive: boolean;
}

export interface PlayerInputSource {
  /** Moyen de contrôle en cours d'usage : ne sert qu'aux libellés et à l'affichage. */
  readonly scheme: ControlScheme;
  sample(
    dt: number,
    standingHeight: number,
    xrFrame?: XRFrame | null,
    rigYawOffset?: number,
  ): PlayerInputFrame;
  setStandingHeight(height: number): void;
  setYaw?(yaw: number): void;
  /** Active ou désactive la locomotion par pincement en suivi des mains (sans effet hors WebXR). */
  setHandLocomotionEnabled?(enabled: boolean): void;
  /** Retour haptique (sans effet hors manettes VR). */
  pulse(intensity: number, durationMs: number): void;
  /** Capture la souris si c'est le moyen de contrôle courant (à appeler depuis un clic). */
  capturePointer?(): void;
  dispose(): void;
}
