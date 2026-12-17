export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CameraLike {
  readonly position: Vec3Like;
  readonly target: Vec3Like;
}

export interface AttentionDecisionInput {
  readonly enabled: boolean;
  readonly hasPlayer: boolean;
  readonly isLockedOn: boolean;
  readonly keepDuringLockOn: boolean;
  readonly camera: CameraLike | null;
}

const MIN_HORIZONTAL_LENGTH = 1e-4;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Computes the horizontal yaw in degrees (0 toward +z, 90 toward +x) from a camera eye and look-at target.
 * Returns null if the vector is non-finite or nearly vertical (straight up/down).
 */
export function horizontalYawFromCamera(eye: Vec3Like, target: Vec3Like): number | null {
  const dx = target.x - eye.x;
  const dz = target.z - eye.z;
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) {
    return null;
  }
  if (Math.hypot(dx, dz) < MIN_HORIZONTAL_LENGTH) {
    return null;
  }
  return Math.atan2(dx, dz) * RAD_TO_DEG;
}

/**
 * Determines the desired horizontal attention yaw for the current frame, or null when the mod should step aside.
 */
export function computeDesiredAttentionYaw(input: AttentionDecisionInput): number | null {
  if (!input.enabled || !input.hasPlayer) {
    return null;
  }
  if (input.isLockedOn && !input.keepDuringLockOn) {
    return null;
  }
  if (!input.camera) {
    return null;
  }
  return horizontalYawFromCamera(input.camera.position, input.camera.target);
}
