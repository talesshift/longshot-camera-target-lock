import type { Vec3 } from "longshot";
import { clamp, wrap180 } from "./scoring.ts";

export type FollowPreset = "botw" | "elden_ring" | "mario_odyssey" | "custom";

export interface FollowCameraSettings {
  readonly followCameraEnabled: boolean;
  readonly followPreset: FollowPreset;
  readonly followSpeed: number;
  readonly followAntiWhipAngle: number;
  readonly followManualYieldSec: number;
  readonly followMinSpeed: number;
  readonly followPitchReturn: number;
}

export const FOLLOW_PRESETS: Record<
  Exclude<FollowPreset, "custom">,
  Omit<FollowCameraSettings, "followCameraEnabled" | "followPreset">
> = {
  botw: {
    followSpeed: 75,
    followAntiWhipAngle: 35,
    followManualYieldSec: 1.2,
    followMinSpeed: 0.8,
    followPitchReturn: 0.0,
  },
  elden_ring: {
    followSpeed: 50,
    followAntiWhipAngle: 45,
    followManualYieldSec: 1.6,
    followMinSpeed: 1.0,
    followPitchReturn: 0.0,
  },
  mario_odyssey: {
    followSpeed: 110,
    followAntiWhipAngle: 25,
    followManualYieldSec: 0.9,
    followMinSpeed: 0.6,
    followPitchReturn: 0.15,
  },
};

export function followPresetFromChoice(idx: number): FollowPreset {
  switch (idx) {
    case 1:
      return "elden_ring";
    case 2:
      return "mario_odyssey";
    case 3:
      return "custom";
    default:
      return "botw";
  }
}

export interface FollowTickInput {
  readonly dt: number;
  readonly camPos: Vec3 | null;
  readonly camTarget: Vec3 | null;
  readonly playerVel: Vec3 | null;
  readonly isLockedOn: boolean;
  readonly freeCamera: boolean;
  readonly stickActive: boolean;
  readonly mouseDx: number;
  readonly mouseDy: number;
  readonly lastManualMs: number;
  readonly settings: FollowCameraSettings;
}

export interface FollowNudgeResult {
  readonly yaw: number;
  readonly pitch: number;
}

const EASE_IN_SEC = 0.6;
const ANTI_WHIP_FEATHER_DEG = 15;
const REST_DOWN_PITCH_DEG = 12;

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Modern third-person movement follow camera modeled after Breath of the Wild / Elden Ring / Mario Odyssey:
 * - Steers proportionally to `sin(delta)` (peaks at 90 deg perpendicular movement, fades to 0 aligned)
 * - Anti-whip deadzone when walking straight toward the camera (`180 - |delta| <= antiWhipAngle`)
 * - Immediately yields to stick/mouse input and eases smoothly back in after `manualYieldSec`
 */
export class FollowCameraController {
  private easeRamp = 0;

  reset(): void {
    this.easeRamp = 0;
  }

  step(input: FollowTickInput): FollowNudgeResult | null {
    const s = input.settings;
    const dt = Number.isFinite(input.dt) && input.dt > 0 ? Math.min(input.dt, 0.1) : 0;
    if (!s.followCameraEnabled || dt <= 0 || !input.camPos || !input.camTarget || !input.playerVel) {
      this.easeRamp = 0;
      return null;
    }

    if (input.isLockedOn || !input.freeCamera) {
      this.easeRamp = 0;
      return null;
    }

    const yieldMs = s.followManualYieldSec * 1000;
    if (input.stickActive || input.mouseDx !== 0 || input.mouseDy !== 0 || input.lastManualMs < yieldMs) {
      this.easeRamp = 0;
      return null;
    }

    const horizSpeed = Math.hypot(input.playerVel.x, input.playerVel.z);
    if (!Number.isFinite(horizSpeed) || horizSpeed < s.followMinSpeed) {
      this.easeRamp = Math.max(0, this.easeRamp - dt * 2.5);
      return null;
    }

    const camDx = input.camTarget.x - input.camPos.x;
    const camDy = input.camTarget.y - input.camPos.y;
    const camDz = input.camTarget.z - input.camPos.z;
    const camHoriz = Math.hypot(camDx, camDz);
    if (camHoriz < 1e-4) {
      return null;
    }

    this.easeRamp = clamp(this.easeRamp + dt / EASE_IN_SEC, 0, 1);
    const ramp = smoothstep(this.easeRamp);

    const camYawDeg = (Math.atan2(camDx, camDz) * 180) / Math.PI;
    const moveYawDeg = (Math.atan2(input.playerVel.x, input.playerVel.z) * 180) / Math.PI;
    const delta = wrap180(moveYawDeg - camYawDeg);
    const absDelta = Math.abs(delta);

    // Anti-whip protection when walking toward the camera (|delta| near 180 deg)
    const towardMargin = 180 - absDelta;
    if (towardMargin <= s.followAntiWhipAngle) {
      return null;
    }
    const antiWhipFactor = clamp((towardMargin - s.followAntiWhipAngle) / ANTI_WHIP_FEATHER_DEG, 0, 1);

    // Smooth lateral curve: sin(delta) peaks at 90 deg and vanishes cleanly at 0 and 180 deg.
    const sinFactor = Math.sin((absDelta * Math.PI) / 180);
    const speedFactor = clamp((horizSpeed - s.followMinSpeed) / 4.0, 0.2, 1.0);

    let yawMag = s.followSpeed * dt * sinFactor * antiWhipFactor * speedFactor * ramp;
    yawMag = Math.min(yawMag, absDelta, 30);
    const stepYaw = delta === 0 ? 0 : Math.sign(delta) * yawMag;

    let stepPitch = 0;
    if (s.followPitchReturn > 0) {
      const curDownPitchDeg = (-Math.atan2(camDy, camHoriz) * 180) / Math.PI;
      const pitchErr = REST_DOWN_PITCH_DEG - curDownPitchDeg;
      stepPitch = clamp(pitchErr * s.followPitchReturn * 1.5 * dt * speedFactor * ramp, -5, 5);
    }

    if (Math.abs(stepYaw) < 1e-4 && Math.abs(stepPitch) < 1e-4) {
      return null;
    }

    return {
      yaw: clamp(stepYaw, -30, 30),
      pitch: clamp(stepPitch, -30, 30),
    };
  }
}
