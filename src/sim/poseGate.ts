import {
  POSE_BURST_METERS,
  POSE_CORRECTION_AFTER_MS,
} from './constants.ts';
import { REMOTE_POSE_SPEED_TOLERANCE, acceptRemotePose } from './poseValidation.ts';
import { getSimTuning } from './tuning.ts';
import type { RemotePlayerPose, SimState } from './types.ts';

export type PoseVerdict = 'ignored' | 'stale' | 'accepted' | 'rejected' | 'corrected';

/** Au-delà, une coupure n'ouvre plus de crédit supplémentaire (s). */
const MAX_CREDITED_GAP_SECONDS = 10;

/**
 * Porte d'entrée des poses VR côté hôte.
 *
 * - Budget de déplacement : le temps écoulé depuis la dernière pose crédite la distance
 *   que le joueur a pu parcourir, y compris pendant une coupure réseau.
 * - Correction : si le client reste trop loin malgré tout, l'hôte incrémente
 *   `state.poseEpoch`. Le snapshot suivant porte la nouvelle époque et le client se
 *   replace sur la position hôte : les deux côtés ne peuvent plus diverger durablement.
 */
export class RemotePoseGate {
  private budget = POSE_BURST_METERS;
  private lastPoseMs: number | null = null;
  private rejectedSinceMs: number | null = null;

  reset(): void {
    this.budget = POSE_BURST_METERS;
    this.lastPoseMs = null;
    this.rejectedSinceMs = null;
  }

  submit(state: SimState, pose: RemotePlayerPose, epoch: number, nowMs: number): PoseVerdict {
    if (state.status !== 'playing') return 'ignored';
    if (epoch !== state.poseEpoch) return 'stale';

    const elapsed =
      this.lastPoseMs === null ? 0 : Math.max(0, (nowMs - this.lastPoseMs) / 1000);
    this.lastPoseMs = nowMs;
    const walkSpeed = getSimTuning(state).playerWalkSpeed;
    this.budget =
      Math.min(this.budget, POSE_BURST_METERS) +
      walkSpeed *
        REMOTE_POSE_SPEED_TOLERANCE *
        Math.min(elapsed, MAX_CREDITED_GAP_SECONDS);

    const player = state.player;
    const result = acceptRemotePose(player, pose, 0, state.maze, this.budget, walkSpeed);
    if (result.accepted) {
      this.budget -= Math.hypot(result.x - player.x, result.z - player.z);
      this.rejectedSinceMs = null;
      player.x = result.x;
      player.z = result.z;
      player.y = result.y;
      player.yaw = result.yaw;
      player.standingHeight = result.standingHeight;
      player.crouching = result.crouching;
      return 'accepted';
    }

    this.rejectedSinceMs ??= nowMs;
    if (nowMs - this.rejectedSinceMs < POSE_CORRECTION_AFTER_MS) return 'rejected';
    state.poseEpoch += 1;
    this.reset();
    return 'corrected';
  }
}
