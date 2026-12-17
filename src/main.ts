import { has } from "longshot";
import camera from "longshot/camera";
import { update } from "longshot/game";
import log from "longshot/log";
import player from "longshot/player";
import settings, { changed } from "longshot/settings";
import { computeDesiredAttentionYaw } from "./camera_direction.ts";

let activeOverride = false;
let warnedMissingFeature = false;

function featuresSupported(): boolean {
  return has("player.setAttentionDirection") && has("player.clearAttentionDirection");
}

function clearIfActive(): void {
  if (!activeOverride) {
    return;
  }
  if (featuresSupported()) {
    player.clearAttentionDirection();
  }
  activeOverride = false;
}

function syncAttentionDirection(): void {
  if (!featuresSupported()) {
    if (!warnedMissingFeature) {
      warnedMissingFeature = true;
      log.warn("player.setAttentionDirection is not available in this Longshot build; Camera Target Lock is inactive.");
    }
    return;
  }

  const enabled = Boolean(settings.get("enabled"));
  if (!enabled) {
    clearIfActive();
    return;
  }

  const p = player.state();
  const locked = p !== null ? player.target() !== null : false;
  const keepDuringLockOn = Boolean(settings.get("keepDuringLockOn"));
  const cam = p !== null ? camera.state() : null;

  const yaw = computeDesiredAttentionYaw({
    enabled,
    hasPlayer: p !== null,
    isLockedOn: locked,
    keepDuringLockOn,
    camera: cam,
  });

  if (yaw === null) {
    clearIfActive();
    return;
  }

  player.setAttentionDirection(yaw);
  activeOverride = true;
}

changed.on(() => {
  if (!Boolean(settings.get("enabled"))) {
    clearIfActive();
  }
});

update.on(syncAttentionDirection);
