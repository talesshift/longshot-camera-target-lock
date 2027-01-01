import { has, stopping } from "longshot";
import type { ActorInfo, Handle } from "longshot";
import { list } from "longshot/actors";
import camera from "longshot/camera";
import { mapLoaded, update } from "longshot/game";
import { action, pad } from "longshot/input";
import log from "longshot/log";
import permissions from "longshot/permissions";
import player from "longshot/player";
import settings, { changed } from "longshot/settings";
import { computeDesiredAttentionYaw, horizontalYawFromCamera } from "./camera_direction.ts";
import {
  DarkSoulsLockController,
  type DarkSoulsSettings,
  switchModeFromChoice,
} from "./dark_souls_lock.ts";
import {
  FOLLOW_PRESETS,
  type FollowCameraSettings,
  FollowCameraController,
  followPresetFromChoice,
} from "./follow_camera.ts";
import { coneStyleFromChoice, WorldOverlay } from "./overlay.ts";
import {
  DEFAULT_SCORING,
  orderOverlayCandidates,
  overlayRankModeFromChoice,
  priorityModeFromChoice,
  priorityParamsForMode,
  rankCandidates,
  receiverOwnedModeFromChoice,
  type ScoringConfig,
} from "./scoring.ts";
import { isCombatActor } from "./target_switch.ts";
import { isPanelOpen, mountTuningPanel, publishUiSnapshot, togglePanel } from "./ui.tsx";

const lockCtrl = new DarkSoulsLockController();
const followCtrl = new FollowCameraController();
const overlay = new WorldOverlay();
const confirmedCandidateKeys = new Set<string>();
const confirmedCandidateFiles = new Set<string>();
const knownLockableTypes = new Set<string>();

let activeAttentionDir = false;
let activeScoringSig = "";
let activeAutoTurnDisabled = false;
let activeLockOnTransform: Handle | null = null;
let activeSuppressAutoCenter: Handle | null = null;
let activeSuppressLockOnLook: Handle | null = null;

type LegacyCamera = typeof camera & {
  suppressAutoCenter?: () => Handle;
  suppressLockOnLook?: () => Handle;
};
type UpstreamCamera = typeof camera & {
  setAutoTurn?: (enabled: boolean) => void;
};
type UpstreamPad = typeof pad & {
  transform?: (options: {
    left?: { x?: number; y?: number };
    right?: { x?: number; y?: number };
    mouse?: { x?: number; y?: number };
    when?: "always" | "play";
  }) => Handle;
};
let preferredActorActive = false;
let warnedMissing = false;
let applyingPreset = false;

let simTimeMs = 0;
let lastWallMs = 0;
let lastMouseDx = 0;

// Raw player pad values captured inside pad.intercept BEFORE mutating `draft`
let rawZlHeld = false;
let rawRightX = 0;
let rawRightY = 0;
let hasRawPad = false;

let forceHoldZl = false;
let forceReleaseZl = false;
let consumeDpad = false;
let consumeRightStick = false;
let stickyJustPressed = false;
let dpadLeftEdge = false;
let dpadRightEdge = false;
let prevDpadLeft = false;
let prevDpadRight = false;
let prevLinkPos: { x: number; y: number; z: number } | null = null;

function readScoringConfig(): ScoringConfig {
  return {
    lineWeight: Number(settings.get("lineWeight") ?? DEFAULT_SCORING.lineWeight),
    distanceWeight: Number(settings.get("distanceWeight") ?? DEFAULT_SCORING.distanceWeight),
    angleWeight: Number(settings.get("angleWeight") ?? DEFAULT_SCORING.angleWeight),
    maxAngle: Number(settings.get("maxAngle") ?? DEFAULT_SCORING.maxAngle),
    rangeScale: Number(settings.get("rangeScale") ?? DEFAULT_SCORING.rangeScale),
    maxDistance: Number(settings.get("maxDistance") ?? DEFAULT_SCORING.maxDistance),
    priorityMode: priorityModeFromChoice(Number(settings.get("priorityMode") ?? 0)),
    receiverOwnedMode: receiverOwnedModeFromChoice(Number(settings.get("receiverOwnedMode") ?? 0)),
  };
}

function readDarkSoulsSettings(scoring: ScoringConfig): DarkSoulsSettings {
  return {
    darkSoulsEnabled: Boolean(settings.get("darkSoulsEnabled")),
    switchOffscreenTargets: Boolean(settings.get("switchOffscreenTargets") ?? true),
    lockCameraDuringLockOn: Boolean(settings.get("lockCameraDuringLockOn") ?? true),
    stickyToggleEnabled: Boolean(settings.get("stickyToggleEnabled")),
    switchMode: switchModeFromChoice(Number(settings.get("switchMode") ?? 0)),
    autoSwitchOnDeath: Boolean(settings.get("autoSwitchOnDeath")),
    flickThreshold: Number(settings.get("flickThreshold") ?? 0.55),
    mouseFlickThreshold: Number(settings.get("mouseFlickThreshold") ?? 45),
    switchCooldownMs: Number(settings.get("switchCooldownMs") ?? 260),
    candidateRange: Math.max(8, scoring.maxDistance),
  };
}

function readFollowSettings(): FollowCameraSettings {
  return {
    followCameraEnabled: Boolean(settings.get("followCameraEnabled")),
    followPreset: followPresetFromChoice(Number(settings.get("followPreset") ?? 0)),
    followSpeed: Number(settings.get("followSpeed") ?? 75),
    followAntiWhipAngle: Number(settings.get("followAntiWhipAngle") ?? 35),
    followManualYieldSec: Number(settings.get("followManualYieldSec") ?? 1.2),
    followMinSpeed: Number(settings.get("followMinSpeed") ?? 0.8),
    followPitchReturn: Number(settings.get("followPitchReturn") ?? 0.0),
  };
}

function syncAttentionScoring(widenForLockSwitch = false): void {
  if (!has("player.setAttentionScoring") || !has("player.clearAttentionScoring")) {
    return;
  }
  const enabled = Boolean(settings.get("enabled"));
  if (!enabled) {
    if (activeScoringSig !== "") {
      player.clearAttentionScoring();
      activeScoringSig = "";
    }
    return;
  }
  const cfg = readScoringConfig();
  const { nativePriorityWeight, hysteresisScale } = priorityParamsForMode(cfg.priorityMode);
  // During Dark Souls lock-on, widen ONLY native cone to 180 deg so any on-screen enemy within valid distance stays selectable!
  const effectiveMaxAngle = widenForLockSwitch ? 180 : cfg.maxAngle;
  const effectiveRangeScale = cfg.rangeScale;
  const effectiveMaxDist = cfg.maxDistance;
  const sig = `${cfg.lineWeight}:${cfg.distanceWeight}:${cfg.angleWeight}:${effectiveMaxAngle}:${effectiveRangeScale}:${effectiveMaxDist}:${cfg.priorityMode}:${cfg.receiverOwnedMode}`;
  if (sig === activeScoringSig) {
    return;
  }
  player.setAttentionScoring({
    lineWeight: cfg.lineWeight,
    distanceWeight: cfg.distanceWeight,
    angleWeight: cfg.angleWeight,
    maxAngle: effectiveMaxAngle,
    rangeScale: effectiveRangeScale,
    maxDistance: effectiveMaxDist,
    ...(nativePriorityWeight !== undefined ? { nativePriorityWeight, hysteresisScale } : {}),
    receiverOwnedMode: cfg.receiverOwnedMode,
  } as Parameters<typeof player.setAttentionScoring>[0]);
  activeScoringSig = sig;
}

function syncAutoCenterSuppression(): void {
  if (!permissions.has("camera.write")) return;
  const want = Boolean(settings.get("followCameraEnabled"));
  const upCam = camera as UpstreamCamera;
  if (has("camera.setAutoTurn") && typeof upCam.setAutoTurn === "function") {
    if (want && !activeAutoTurnDisabled) {
      upCam.setAutoTurn(false);
      activeAutoTurnDisabled = true;
    } else if (!want && activeAutoTurnDisabled) {
      upCam.setAutoTurn(true);
      activeAutoTurnDisabled = false;
    }
    return;
  }
  const legacyCam = camera as LegacyCamera;
  if (!has("camera.suppressAutoCenter") || typeof legacyCam.suppressAutoCenter !== "function") return;
  if (want && !activeSuppressAutoCenter) {
    activeSuppressAutoCenter = legacyCam.suppressAutoCenter();
  } else if (!want && activeSuppressAutoCenter) {
    activeSuppressAutoCenter.release();
    activeSuppressAutoCenter = null;
  }
}

function syncLockOnCameraSuppression(want: boolean): void {
  const upPad = pad as UpstreamPad;
  if (
    has("input.pad.transform") &&
    permissions.has("input.write") &&
    typeof upPad.transform === "function"
  ) {
    if (want && !activeLockOnTransform) {
      activeLockOnTransform = upPad.transform({
        right: { x: 0, y: 0 },
        mouse: { x: 0, y: 0 },
        when: "play",
      });
    } else if (!want && activeLockOnTransform) {
      activeLockOnTransform.release();
      activeLockOnTransform = null;
    }
    return;
  }
  const legacyCam = camera as LegacyCamera;
  if (
    !has("camera.suppressLockOnLook") ||
    !permissions.has("camera.write") ||
    typeof legacyCam.suppressLockOnLook !== "function"
  ) {
    return;
  }
  if (want && !activeSuppressLockOnLook) {
    activeSuppressLockOnLook = legacyCam.suppressLockOnLook();
  } else if (!want && activeSuppressLockOnLook) {
    activeSuppressLockOnLook.release();
    activeSuppressLockOnLook = null;
  }
}

function syncSettingLocks(): void {
  if (!has("settings.setLocked")) return;
  const enabled = Boolean(settings.get("enabled"));
  const dsEnabled = Boolean(settings.get("darkSoulsEnabled"));
  const switchMode = Number(settings.get("switchMode") ?? 0);
  const stickyEnabled = Boolean(settings.get("stickyToggleEnabled"));
  const followEnabled = Boolean(settings.get("followCameraEnabled"));
  const overlayEnabled =
    Boolean(settings.get("showOverlay")) || Boolean(settings.get("autoOverlayWhileTuning"));

  const aimWhy = enabled ? null : "Ative 'Mira pela direcao da camera' para ajustar.";
  for (const id of [
    "lineWeight",
    "distanceWeight",
    "angleWeight",
    "maxAngle",
    "rangeScale",
    "maxDistance",
    "priorityMode",
    "receiverOwnedMode",
    "keepDuringLockOn",
  ] as const) {
    settings.setLocked(id, aimWhy);
  }

  const dsWhy = dsEnabled ? null : "Ative 'Modo Dark Souls (troca de alvo)' para ajustar.";
  for (const id of ["switchOffscreenTargets", "switchMode", "autoSwitchOnDeath", "switchCooldownMs"] as const) {
    settings.setLocked(id, dsWhy);
  }

  settings.setLocked(
    "flickThreshold",
    !dsEnabled
      ? "Ative 'Modo Dark Souls (troca de alvo)' para ajustar."
      : switchMode !== 0 && switchMode !== 1
        ? "Disponivel apenas nos modos 'Elden Ring' ou 'Toque no Analogico'."
        : null,
  );
  settings.setLocked(
    "mouseFlickThreshold",
    !dsEnabled
      ? "Ative 'Modo Dark Souls (troca de alvo)' para ajustar."
      : switchMode !== 0
        ? "Disponivel apenas no modo 'Elden Ring (Analogico + Mouse)'."
        : null,
  );
  settings.setLocked(
    "lockCameraDuringLockOn",
    dsEnabled && switchMode === 2
      ? "No modo 'Posicao da Camera', a camera precisa permanecer livre durante o lock-on."
      : null,
  );
  settings.setLocked(
    "stickyLockKey",
    stickyEnabled ? null : "Ative 'Lock-On fixo (R3 / atalho)' para configurar o botao.",
  );

  const followWhy = followEnabled ? null : "Ative 'Camera adaptativa ao movimento' para ajustar.";
  for (const id of [
    "followPreset",
    "followSpeed",
    "followAntiWhipAngle",
    "followManualYieldSec",
    "followMinSpeed",
    "followPitchReturn",
  ] as const) {
    settings.setLocked(id, followWhy);
  }

  const overlayWhy = overlayEnabled
    ? null
    : "Ative o heatmap 3D (ou auto-ativar com painel aberto) para ajustar.";
  settings.setLocked("coneStyle", overlayWhy);
  settings.setLocked("overlayRange", overlayWhy);
  settings.setLocked("overlayRankMode", overlayWhy);
}

function clearAttentionDir(): void {
  if (activeAttentionDir && has("player.clearAttentionDirection")) {
    player.clearAttentionDirection();
  }
  activeAttentionDir = false;
}

function clearPreferred(): void {
  if (preferredActorActive && has("player.clearPreferredTarget")) {
    player.clearPreferredTarget();
  }
  preferredActorActive = false;
}

// Actions
const panelAction = action("panelKey");
panelAction.pressed.on(() => togglePanel());

let stickyAction = action("stickyLockKey");
let stickyActionConsuming = false;
let stickySub = stickyAction.pressed.on(() => {
  stickyJustPressed = true;
});

const panelHandle = mountTuningPanel();

// Input intercept (attached dynamically while input.write is granted)
let padSub: { off: () => void } | null = null;

function syncPermissions(): void {
  panelHandle.ensureMounted();

  const canWriteInput = permissions.has("input.write");
  if (canWriteInput && !stickyActionConsuming) {
    stickySub.off();
    stickyAction.release();
    stickyAction = action("stickyLockKey", { consume: true });
    stickyActionConsuming = true;
    stickySub = stickyAction.pressed.on(() => {
      stickyJustPressed = true;
    });
  } else if (!canWriteInput && stickyActionConsuming) {
    stickySub.off();
    stickyAction.release();
    stickyAction = action("stickyLockKey");
    stickyActionConsuming = false;
    stickySub = stickyAction.pressed.on(() => {
      stickyJustPressed = true;
    });
  }

  if (canWriteInput && has("input.pad.intercept") && !padSub) {
    padSub = pad.intercept((draft) => {
      rawZlHeld = draft.buttons.zl;
      rawRightX = draft.right.x;
      rawRightY = draft.right.y;
      hasRawPad = true;

      const leftEdge = draft.buttons.dpadLeft && !prevDpadLeft;
      const rightEdge = draft.buttons.dpadRight && !prevDpadRight;
      prevDpadLeft = draft.buttons.dpadLeft;
      prevDpadRight = draft.buttons.dpadRight;
      if (leftEdge) dpadLeftEdge = true;
      if (rightEdge) dpadRightEdge = true;

      if (forceReleaseZl) {
        draft.buttons.zl = false;
      } else if (forceHoldZl) {
        draft.buttons.zl = true;
      }
      if (consumeDpad) {
        draft.buttons.dpadLeft = false;
        draft.buttons.dpadRight = false;
      }
      if (consumeRightStick) {
        draft.right.x = 0;
        draft.right.y = 0;
      }
    });
  } else if (!canWriteInput && padSub) {
    padSub.off();
    padSub = null;
    hasRawPad = false;
  }
}

syncPermissions();

// Preset syncing on settings change
const PRESET_FOLLOW_KEYS = new Set([
  "followSpeed",
  "followAntiWhipAngle",
  "followManualYieldSec",
  "followMinSpeed",
  "followPitchReturn",
]);

changed.on((ev) => {
  const id = ev?.id ?? "";
  if (id === "followPreset" && !applyingPreset) {
    const preset = followPresetFromChoice(Number(settings.get("followPreset") ?? 0));
    if (preset !== "custom") {
      applyingPreset = true;
      const vals = FOLLOW_PRESETS[preset];
      settings.set("followSpeed", vals.followSpeed);
      settings.set("followAntiWhipAngle", vals.followAntiWhipAngle);
      settings.set("followManualYieldSec", vals.followManualYieldSec);
      settings.set("followMinSpeed", vals.followMinSpeed);
      settings.set("followPitchReturn", vals.followPitchReturn);
      applyingPreset = false;
    }
  } else if (PRESET_FOLLOW_KEYS.has(id) && !applyingPreset) {
    const cur = followPresetFromChoice(Number(settings.get("followPreset") ?? 0));
    if (cur !== "custom") {
      applyingPreset = true;
      settings.set("followPreset", 3);
      applyingPreset = false;
    }
  }

  syncAttentionScoring(false);
  syncAutoCenterSuppression();
  syncSettingLocks();
});

syncAttentionScoring(false);
syncAutoCenterSuppression();
syncSettingLocks();

function onFrameUpdate(frame?: { readonly dt?: number }): void {
  const wallMs = Date.now();
  const wallDt = lastWallMs > 0 ? (wallMs - lastWallMs) / 1000 : 1 / 60;
  lastWallMs = wallMs;
  const rawDt = frame && typeof frame.dt === "number" && frame.dt > 0 ? frame.dt : wallDt;
  const dt = Math.min(0.1, Math.max(0.001, rawDt));
  simTimeMs += dt * 1000;
  const nowMs = simTimeMs;

  if (!has("player.setAttentionDirection") || !has("player.clearAttentionDirection")) {
    if (!warnedMissing) {
      warnedMissing = true;
      log.warn("player.setAttentionDirection is not available in this Longshot build; Camera Target Lock limited.");
    }
    return;
  }

  syncPermissions();
  syncAutoCenterSuppression();

  const p = player.state();
  const cam = p !== null ? camera.state() : null;
  const currentTarget = p !== null ? player.target() : null;
  const currentAttention = p !== null && has("player.attention") ? player.attention() : null;
  const scoring = readScoringConfig();
  const dsSettings = readDarkSoulsSettings(scoring);
  const followSettings = readFollowSettings();

  const visualRange = Number(settings.get("overlayRange") ?? 0);
  const overlayRange = visualRange > 0 ? visualRange : Math.max(8, scoring.maxDistance);
  const queryRadius = Math.max(overlayRange, dsSettings.candidateRange) + 2;

  const camYawDeg = cam ? horizontalYawFromCamera(cam.position, cam.target) : null;
  const linkPos = p?.position ?? null;

  const actors: ActorInfo[] = linkPos ? [...list({ near: { position: linkPos, within: queryRadius } })] : [];
  const seenKeys = new Set<string>(actors.map((a) => a.key));
  const extraTargetKeys = new Set<string>();
  const engineCandidates: readonly ActorInfo[] =
    p !== null && has("player.attentionCandidates") ? player.attentionCandidates() : [];

  const recordConfirmed = (a: ActorInfo) => {
    extraTargetKeys.add(a.key);
    confirmedCandidateKeys.add(a.key);
    if (a.file) confirmedCandidateFiles.add(a.file);
    if (a.type) knownLockableTypes.add(a.type);
    if (!seenKeys.has(a.key)) {
      actors.push(a);
      seenKeys.add(a.key);
    }
  };
  for (const ec of engineCandidates) {
    recordConfirmed(ec);
  }
  if (currentTarget) {
    recordConfirmed(currentTarget);
  }
  if (currentAttention?.target) {
    recordConfirmed(currentAttention.target);
  }

  let effectiveCandidates: readonly ActorInfo[] = actors;
  let engineAuthoritative = false;
  if (engineCandidates.length > 0 || confirmedCandidateKeys.size > 0 || confirmedCandidateFiles.size > 0) {
    engineAuthoritative = true;
    const pool: ActorInfo[] = [];
    const poolKeys = new Set<string>();
    const addToPool = (a: ActorInfo) => {
      if (poolKeys.has(a.key)) return;
      poolKeys.add(a.key);
      pool.push(a);
    };
    for (const ec of engineCandidates) addToPool(ec);
    if (currentTarget) addToPool(currentTarget);
    if (currentAttention?.target) addToPool(currentAttention.target);
    for (const a of actors) {
      if (!a.position || a.visible === false || (a.life !== null && a.life <= 0)) continue;
      if (
        confirmedCandidateKeys.has(a.key) ||
        (a.file !== "" && confirmedCandidateFiles.has(a.file)) ||
        isCombatActor(a)
      ) {
        addToPool(a);
      }
    }
    effectiveCandidates = pool;
  }

  const canReadInput = permissions.has("input.read");
  const padState = canReadInput && has("input.pad") ? pad.state() : null;
  const lookDelta = canReadInput && has("camera.lookDelta") ? camera.lookDelta() : null;
  const mouseDx = lookDelta?.mouseDx ?? 0;
  const mouseDy = lookDelta?.mouseDy ?? 0;
  if (mouseDx !== 0) lastMouseDx = mouseDx;
  else lastMouseDx = 0;

  const zlHeld = hasRawPad ? rawZlHeld : Boolean(padState?.buttons.zl);
  const stickX = hasRawPad ? rawRightX : (padState?.right.x ?? 0);
  const stickY = hasRawPad ? rawRightY : (padState?.right.y ?? 0);

  // 1. Dark Souls / Elden Ring Lock & On-Screen Switching + Sticky Toggle
  const dsOut = lockCtrl.tick({
    nowMs,
    linkPos,
    camPos: cam?.position ?? null,
    camTarget: cam?.target ?? null,
    camFovDeg: cam && "fov" in cam ? (cam.fov as number | null) : null,
    camYawDeg,
    currentTarget,
    nativeZlHeld: zlHeld,
    stickyKeyJustPressed: stickyJustPressed,
    dpadLeftEdge,
    dpadRightEdge,
    rightStickX: stickX,
    mouseDx: lookDelta ? lookDelta.mouseDx : lastMouseDx,
    candidates: effectiveCandidates,
    extraTargetKeys,
    knownLockableTypes,
    confirmedFiles: confirmedCandidateFiles,
    engineAuthoritative,
    scoring,
    settings: dsSettings,
  });
  stickyJustPressed = false;
  dpadLeftEdge = false;
  dpadRightEdge = false;

  if (dsOut.debugEvent) {
    const tgtName = currentTarget ? `${currentTarget.file || currentTarget.type}(${currentTarget.key})` : "none";
    const naviName = currentAttention?.target
      ? `${currentAttention.target.file || currentAttention.target.type}(${currentAttention.target.key})`
      : "none";
    const liveList = engineCandidates
      .slice(0, 6)
      .map((a) => a.file || a.type || a.key)
      .join(",");
    log.info(
      `[DS-SWITCH] ${dsOut.debugEvent} | target(+0xb68)=${tgtName} | navi=${naviName} | engine=[${liveList}] | relZL=${dsOut.forceReleaseZl} | stickX=${stickX.toFixed(2)} mouseDx=${mouseDx} zl=${zlHeld}`,
    );
  }

  forceHoldZl = dsOut.forceHoldZl;
  forceReleaseZl = dsOut.forceReleaseZl;
  consumeDpad = dsOut.consumeDpad;
  consumeRightStick = dsOut.consumeRightStick;

  // Widen native attention cone to 180 deg while locked on in Dark Souls mode so ANY on-screen target stays switchable
  const widenConeForLock = dsSettings.darkSoulsEnabled && dsOut.isLockedOnContext;
  syncAttentionScoring(widenConeForLock);

  // Lock camera against mouse look during lock-on when lockCameraDuringLockOn is active (unless camera_pos mode)
  const wantLockCamSuppress =
    p !== null &&
    dsSettings.lockCameraDuringLockOn &&
    !(dsSettings.darkSoulsEnabled && dsSettings.switchMode === "camera_pos") &&
    dsOut.isLockedOnContext;
  syncLockOnCameraSuppression(wantLockCamSuppress);

  if (dsOut.preferredActor && has("player.preferTarget")) {
    player.preferTarget(dsOut.preferredActor.actor);
    preferredActorActive = true;
  } else {
    clearPreferred();
  }

  // 2. Attention Direction (explicit switch direction takes priority, else camera direction)
  const enabled = Boolean(settings.get("enabled"));
  const keepDuringLockOn = Boolean(settings.get("keepDuringLockOn"));
  let desiredYaw: number | null = dsOut.overrideAttentionYaw;
  if (desiredYaw === null) {
    desiredYaw = computeDesiredAttentionYaw({
      enabled,
      hasPlayer: p !== null,
      isLockedOn: currentTarget !== null,
      keepDuringLockOn,
      camera: cam,
    });
  }

  if (desiredYaw === null) {
    clearAttentionDir();
  } else {
    player.setAttentionDirection(desiredYaw);
    activeAttentionDir = true;
  }

  // 3. Modern BotW Adaptive Follow Camera
  let effectiveVel = p?.velocity ?? null;
  if (p && linkPos && prevLinkPos && effectiveVel && Math.hypot(effectiveVel.x, effectiveVel.z) < 1e-4) {
    const vx = (linkPos.x - prevLinkPos.x) / dt;
    const vz = (linkPos.z - prevLinkPos.z) / dt;
    if (Math.hypot(vx, vz) < 25) {
      effectiveVel = { x: vx, y: (linkPos.y - prevLinkPos.y) / dt, z: vz };
    }
  }
  prevLinkPos = linkPos ? { x: linkPos.x, y: linkPos.y, z: linkPos.z } : null;

  if (has("camera.nudge") && permissions.has("camera.write")) {
    const nudge = followCtrl.step({
      dt,
      camPos: cam?.position ?? null,
      camTarget: cam?.target ?? null,
      playerVel: effectiveVel,
      isLockedOn: dsOut.isLockedOnContext,
      freeCamera: lookDelta ? lookDelta.freeCamera : true,
      stickActive: lookDelta ? lookDelta.stickActive : Math.hypot(stickX, stickY) > 0.08,
      mouseDx,
      mouseDy,
      lastManualMs: lookDelta ? lookDelta.lastManualMs : 5000,
      settings: followSettings,
    });
    if (nudge) {
      camera.nudge({ yaw: nudge.yaw, pitch: nudge.pitch });
    }
  }

  // 4. Ranked candidates + Live Iso-Contour Overlay + 2D Radar
  const showOverlay =
    Boolean(settings.get("showOverlay")) ||
    (Boolean(settings.get("autoOverlayWhileTuning")) && isPanelOpen());
  const needSnapshot = showOverlay || isPanelOpen();
  const overlayRankMode = overlayRankModeFromChoice(Number(settings.get("overlayRankMode") ?? 0));
  const multiplyRanked =
    needSnapshot && linkPos && camYawDeg !== null
      ? rankCandidates(
          linkPos,
          camYawDeg,
          effectiveCandidates,
          scoring,
          overlayRange,
          extraTargetKeys,
          !dsOut.isLockedOnContext,
          knownLockableTypes,
          confirmedCandidateFiles,
        )
      : [];
  const ranked = needSnapshot
    ? orderOverlayCandidates(multiplyRanked, engineCandidates, overlayRankMode)
    : [];

  if (has("gfx.world") && permissions.has("gfx.world")) {
    overlay.update({
      visible: showOverlay,
      coneStyle: coneStyleFromChoice(Number(settings.get("coneStyle") ?? 0)),
      overlayRankMode,
      linkPos,
      aimYawDeg: camYawDeg,
      scoring,
      rangeM: overlayRange,
      candidates: ranked,
      lockedKey: currentTarget?.key ?? null,
    });
  }

  publishUiSnapshot({
    linkPos,
    aimYawDeg: camYawDeg,
    rangeM: overlayRange,
    scoring,
    candidates: ranked,
    lockedKey: currentTarget?.key ?? null,
    stickyActive: dsOut.stickyActive,
  });
}

if (has("game.mapLoaded")) {
  mapLoaded.on(() => {
    confirmedCandidateKeys.clear();
  });
}

update.on(onFrameUpdate);

stopping.on(() => {
  clearAttentionDir();
  if (activeScoringSig !== "" && has("player.clearAttentionScoring")) {
    player.clearAttentionScoring();
    activeScoringSig = "";
  }
  clearPreferred();
  if (activeAutoTurnDisabled) {
    const upCam = camera as UpstreamCamera;
    upCam.setAutoTurn?.(true);
    activeAutoTurnDisabled = false;
  }
  activeLockOnTransform?.release();
  activeLockOnTransform = null;
  activeSuppressAutoCenter?.release();
  activeSuppressAutoCenter = null;
  activeSuppressLockOnLook?.release();
  activeSuppressLockOnLook = null;
  overlay.disposeAll();
  padSub?.off();
  panelAction.release();
  stickySub.off();
  stickyAction.release();
  panelHandle.dispose();
  confirmedCandidateKeys.clear();
  confirmedCandidateFiles.clear();
  knownLockableTypes.clear();
  prevLinkPos = null;
});
