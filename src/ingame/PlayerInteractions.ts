import type { ClientSyncedState } from '../net/protocol.ts';
import { castLaser, type LaserImpact, type LaserRay } from '../sim/laser.ts';
import { isVaultPlayable } from '../sim/tutorial.ts';
import type { BonusKind, InteractDevice, MazeData, PlayerState, Vec2 } from '../sim/types.ts';
import { computeCameraRay, computeControllerRay, rigToWorld } from './aim.ts';
import {
  GadgetInteraction,
  dispatchGrabUseAction,
  type GadgetInteractionResult,
} from './gadgetInteraction.ts';
import type { PlayerInputFrame } from './input/types.ts';

export interface InteractionWorld {
  maze: MazeData | null;
  player: PlayerState | null;
  snapshot: ClientSyncedState | null;
  /** Vrai seulement quand la partie tourne : aucune action n'est possible sinon. */
  playing: boolean;
  /** Repère du casque dans le monde (sans effet à l'écran). */
  rig: Vec2 & { yaw: number };
  /**
   * Partenaire IA : rend le chiffre visé dans le ciel, et permet de dicter les codes en les
   * visant. Absent à deux : on se parle.
   */
  pickSkyDigit?: ((ray: LaserRay) => number | null) | null;
}

/** Ce que ferait le bouton d'action maintenant, pour l'annoncer au joueur. */
export type ActionTarget =
  | { kind: 'gadget'; device: InteractDevice }
  | { kind: 'item'; item: BonusKind };

export interface ActionResult {
  /** Gestes à transmettre à l'hôte. */
  gestures: GadgetInteractionResult['sends'];
  /** Mécanisme à portée. */
  focus: InteractDevice | null;
  crankHandAngle: number | null;
  /** Chiffre que dicterait un tir, ou `null`. */
  aimedDigit: number | null;
  /** L'objet tenu doit être utilisé. */
  useItem: boolean;
  /** Un tir est demandé : à confirmer par `resolveShot` après le déplacement. */
  fire: boolean;
  target: ActionTarget | null;
}

export interface ShotResult {
  ray: LaserRay | null;
  impact: LaserImpact | null;
  onGhost: boolean;
  ammo: number;
  outcome: 'none' | 'empty' | 'fired';
}

/** Rayon de visée : fusil tenu par la manette, ou centre de l'écran hors casque. */
export function computeAimRay(input: PlayerInputFrame, world: InteractionWorld): LaserRay | null {
  const { player, rig } = world;
  if (!player) return null;
  if (input.aim) return computeControllerRay(input.aim, rig.x, rig.z, rig.yaw);
  if (input.xrActive) return null;
  return computeCameraRay(player.x, input.headHeight, player.z, player.yaw, input.pitch);
}

/**
 * Règles d'interaction communes au casque, au clavier-souris et au tactile : décide de ce que
 * provoquent les intentions du joueur. N'envoie rien et n'affiche rien ; l'hôte arbitre ensuite.
 */
export class PlayerInteractions {
  private readonly gadgets = new GadgetInteraction();

  /**
   * Action et mécanismes, avant le déplacement de la frame.
   * `locked` : la commande sert à autre chose (calibrage), ni tir ni objet.
   */
  resolveAction(
    input: PlayerInputFrame,
    world: InteractionWorld,
    dt: number,
    locked = false,
  ): ActionResult {
    const { maze, player, snapshot, playing, rig } = world;
    const result: ActionResult = {
      gestures: [],
      focus: null,
      crankHandAngle: null,
      aimedDigit: null,
      useItem: false,
      fire: input.firePressed && !locked,
      target: null,
    };
    if (!maze || !player || !snapshot || !playing) return result;

    const ray = computeAimRay(input, world);
    const { pickSkyDigit } = world;
    const gadget = this.gadgets.update({
      maze,
      gadgets: snapshot.gadgets,
      player,
      ray,
      fire: result.fire,
      actionHeld: input.actionHeld,
      hands: (input.hands ?? []).map((hand) => ({
        ...hand,
        ...rigToWorld(hand, rig.x, rig.z, rig.yaw),
      })),
      xrActive: input.xrActive,
      dt,
      dictation:
        pickSkyDigit && !locked
          ? {
              skyDigit: snapshot.gadgets.lock && ray ? pickSkyDigit(ray) : null,
              vaultPlayable: isVaultPlayable(snapshot),
            }
          : null,
    });
    result.gestures = gadget.sends;
    result.focus = gadget.focus;
    result.crankHandAngle = gadget.crankHandAngle;
    result.aimedDigit = gadget.aimedDigit;
    if (gadget.consumesFire) result.fire = false;

    const item = snapshot.extras.heldItem;
    if (item && !locked) {
      dispatchGrabUseAction(input.actionPressed, gadget.consumesUse, () => {
        result.useItem = true;
      });
    }
    // Le clavier de porte se lit, il ne s'actionne pas : l'objet tenu reste utilisable.
    if (gadget.focus && gadget.focus !== 'keypad') {
      result.target = { kind: 'gadget', device: gadget.focus };
    } else if (item) {
      result.target = { kind: 'item', item };
    }
    return result;
  }

  /** Visée et tir, après le déplacement de la frame. */
  resolveShot(input: PlayerInputFrame, world: InteractionWorld, fire: boolean): ShotResult {
    const { maze, player, snapshot, playing } = world;
    const ammo = snapshot?.extras.ammo ?? 0;
    const ray = computeAimRay(input, world);
    const impact =
      ray && maze && player && snapshot && playing
        ? castLaser(maze, player, ray, snapshot.ghosts)
        : null;
    let outcome: ShotResult['outcome'] = 'none';
    if (fire && impact) outcome = ammo > 0 ? 'fired' : 'empty';
    return { ray, impact, onGhost: impact !== null && impact.ghostId !== null, ammo, outcome };
  }
}
