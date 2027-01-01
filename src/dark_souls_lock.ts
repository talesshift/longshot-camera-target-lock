import type { ActorInfo, Vec3 } from "longshot";
import {
  clamp,
  projectToScreen,
  rankCandidates,
  type ScoringConfig,
  yawFromTo,
} from "./scoring.ts";
import { evaluateDirectionalCandidates, pickAngularSwitchTarget } from "./target_switch.ts";

export type SwitchMode = "elden_ring" | "stick_flick" | "camera_pos" | "dpad";

export interface DarkSoulsSettings {
  readonly darkSoulsEnabled: boolean;
  readonly switchOffscreenTargets: boolean;
  readonly lockCameraDuringLockOn: boolean;
  readonly stickyToggleEnabled: boolean;
  readonly switchMode: SwitchMode;
  readonly autoSwitchOnDeath: boolean;
  readonly flickThreshold: number;
  readonly mouseFlickThreshold: number;
  readonly switchCooldownMs: number;
  readonly candidateRange: number;
}

export interface LockTickInput {
  readonly nowMs: number;
  readonly linkPos: Vec3 | null;
  readonly camPos: Vec3 | null;
  readonly camTarget: Vec3 | null;
  readonly camFovDeg?: number | null;
  readonly camYawDeg: number | null;
  readonly currentTarget: ActorInfo | null;
  readonly nativeZlHeld: boolean;
  readonly stickyKeyJustPressed: boolean;
  readonly dpadLeftEdge: boolean;
  readonly dpadRightEdge: boolean;
  readonly rightStickX: number;
  readonly mouseDx: number;
  readonly candidates: readonly ActorInfo[];
  readonly extraTargetKeys?: ReadonlySet<string>;
  readonly knownLockableTypes?: ReadonlySet<string>;
  readonly confirmedFiles?: ReadonlySet<string>;
  readonly engineAuthoritative?: boolean;
  readonly scoring: ScoringConfig;
  readonly settings: DarkSoulsSettings;
}

export interface LockTickOutput {
  readonly forceHoldZl: boolean;
  readonly forceReleaseZl: boolean;
  readonly consumeDpad: boolean;
  readonly consumeRightStick: boolean;
  readonly preferredActor: ActorInfo | null;
  readonly overrideAttentionYaw: number | null;
  readonly stickyActive: boolean;
  readonly isLockedOnContext: boolean;
  readonly debugEvent: string | null;
}

export function switchModeFromChoice(idx: number): SwitchMode {
  switch (idx) {
    case 1:
      return "stick_flick";
    case 2:
      return "camera_pos";
    case 3:
      return "dpad";
    default:
      return "elden_ring";
  }
}

/**
 * Selects the immediate angular neighbor in `dirSign` (`-1` = left on screen, `+1` = right on screen)
 * within `maxRange` and the full camera FOV (ignoring the initial `maxAngle` cone).
 */
export function pickDirectionalSwitchTarget(
  linkPos: Vec3,
  camYawDeg: number,
  currentTarget: ActorInfo,
  candidates: readonly ActorInfo[],
  dirSign: -1 | 1,
  maxRange: number,
  _scoring: ScoringConfig,
  camPos?: Vec3 | null,
  camTarget?: Vec3 | null,
  camFovDeg?: number | null,
  extraTargetKeys?: ReadonlySet<string>,
  knownLockableTypes?: ReadonlySet<string>,
  blockedKeys?: ReadonlySet<string>,
  confirmedFiles?: ReadonlySet<string>,
  engineAuthoritative?: boolean,
  allowOffscreen?: boolean,
): ActorInfo | null {
  return pickAngularSwitchTarget({
    linkPos,
    camPos: camPos ?? null,
    camTarget: camTarget ?? null,
    camFovDeg,
    camYawDeg,
    currentTarget,
    candidates,
    dirSign,
    maxDistance: maxRange,
    allowOffscreen,
    extraTargetKeys,
    knownLockableTypes,
    confirmedFiles,
    engineAuthoritative,
    blockedKeys,
  });
}

const STICKY_GRACE_FRAMES = 14;
const PREFER_FRAMES_IN_LIST = 6;
const PREFER_FRAMES_OUT_OF_LIST = 2;
const RELEASE_MIN_NULL_FRAMES = 2;
const RELEASE_MAX_FRAMES = 6;
const ACQUIRE_TIMEOUT_FRAMES = 12;
const UNREACHABLE_BLOCK_MS = 800;
const STICK_SETTLE_FRAMES = 2;
const CAMERA_POS_HYSTERESIS = 0.12;
const CAMERA_POS_CONFIRM_FRAMES = 3;

type SwapPhase = "prefer" | "release" | "acquire";

interface SwapState {
  actor: ActorInfo;
  fromKey: string | null;
  phase: SwapPhase;
  phaseFrames: number;
  preferBudget: number;
  releasedSeenNullFrames: number;
  dirYaw: number;
}

function actorLabel(a: ActorInfo): string {
  return a.file || a.type || a.key;
}

/**
 * Smooth Dark Souls / Elden Ring lock controller:
 * 1) Coexisting classic ZL hold + Dark Souls R3/key sticky toggle lock-on
 * 2) Pure angular neighbor switching within valid `maxDistance` and total camera FOV
 * 3) Prefer-first swap (`PREFER_FRAMES=3`, zero ZL release if game accepts promotion in
 *    `f_807a9200` + `site_pick`), falling back to ONE clean 2-frame `ZL` pulse (no retry bounce)
 * 4) Strict no-op when no eligible target exists in the requested direction (never re-locks)
 */
export class DarkSoulsLockController {
  private stickyActive = false;
  private stickyGraceFrames = 0;
  private stickArmed = true;
  private stickNeutralFrames = STICK_SETTLE_FRAMES;
  private mousePulseDx = 0;
  private lastMousePulseMs = 0;
  private lastSwitchMs = -10_000;
  private hadTargetLastFrame = false;
  private lastTargetKey: string | null = null;
  private lastTargetPos: Vec3 | null = null;

  private pinnedTarget: ActorInfo | null = null;
  private pendingSwap: SwapState | null = null;
  private camPosCandidate: { key: string; streak: number } | null = null;
  private unreachableUntilMs = new Map<string, number>();

  reset(): void {
    this.stickyActive = false;
    this.stickyGraceFrames = 0;
    this.stickArmed = true;
    this.stickNeutralFrames = STICK_SETTLE_FRAMES;
    this.mousePulseDx = 0;
    this.lastMousePulseMs = 0;
    this.lastSwitchMs = -10_000;
    this.hadTargetLastFrame = false;
    this.lastTargetKey = null;
    this.lastTargetPos = null;
    this.pinnedTarget = null;
    this.pendingSwap = null;
    this.camPosCandidate = null;
    this.unreachableUntilMs.clear();
  }

  isStickyActive(): boolean {
    return this.stickyActive;
  }

  private activeBlockedKeys(nowMs: number): Set<string> | undefined {
    if (this.unreachableUntilMs.size === 0) return undefined;
    const blocked = new Set<string>();
    for (const [key, until] of this.unreachableUntilMs) {
      if (until > nowMs) {
        blocked.add(key);
      } else {
        this.unreachableUntilMs.delete(key);
      }
    }
    return blocked.size > 0 ? blocked : undefined;
  }

  tick(input: LockTickInput): LockTickOutput {
    const { settings, linkPos, camYawDeg, currentTarget } = input;

    if (!linkPos) {
      this.reset();
      return {
        forceHoldZl: false,
        forceReleaseZl: false,
        consumeDpad: false,
        consumeRightStick: false,
        preferredActor: null,
        overrideAttentionYaw: null,
        stickyActive: false,
        isLockedOnContext: false,
        debugEvent: null,
      };
    }

    let debugEvent: string | null = null;
    const blockedKeys = this.activeBlockedKeys(input.nowMs);

    // 1. Handle R3 / keybind sticky lock toggle
    if (!settings.stickyToggleEnabled) {
      this.stickyActive = false;
      this.stickyGraceFrames = 0;
    } else if (input.stickyKeyJustPressed) {
      if (this.stickyActive || currentTarget !== null) {
        this.stickyActive = false;
        this.stickyGraceFrames = 0;
        this.pinnedTarget = null;
        this.pendingSwap = null;
      } else {
        this.stickyActive = true;
        this.stickyGraceFrames = STICKY_GRACE_FRAMES;
      }
    }

    if (!input.nativeZlHeld && !this.stickyActive) {
      this.pinnedTarget = null;
      this.pendingSwap = null;
    }

    if (currentTarget !== null) {
      this.stickyGraceFrames = 0;
    } else if (this.stickyActive && this.stickyGraceFrames > 0) {
      this.stickyGraceFrames -= 1;
      if (this.stickyGraceFrames === 0 && !this.pendingSwap) {
        this.stickyActive = false;
        this.pinnedTarget = null;
      }
    }

    // 2. Detect target death / disappearance while locked -> seamless Elden Ring auto-switch
    if (this.hadTargetLastFrame && currentTarget === null && !this.pendingSwap) {
      const wantAuto =
        settings.darkSoulsEnabled &&
        settings.autoSwitchOnDeath &&
        (this.stickyActive || input.nativeZlHeld);
      if (wantAuto && camYawDeg !== null) {
        const refYaw = this.lastTargetPos !== null ? yawFromTo(linkPos, this.lastTargetPos) : camYawDeg;
        const pool = input.candidates.filter(
          (c) => c.key !== this.lastTargetKey && !(blockedKeys && blockedKeys.has(c.key)),
        );
        const ranked = rankCandidates(
          linkPos,
          refYaw,
          pool,
          input.scoring,
          settings.candidateRange,
          input.extraTargetKeys,
          false,
          input.knownLockableTypes,
          input.confirmedFiles,
        );
        const onScreenFirst =
          ranked.find((r) =>
            input.camPos && input.camTarget
              ? projectToScreen(input.camPos, input.camTarget, input.camFovDeg, {
                  x: r.position.x,
                  y: r.position.y + 0.7,
                  z: r.position.z,
                }).onScreen
              : true,
          ) ?? ranked[0];
        const next = onScreenFirst?.actor ?? null;
        if (next && next.position) {
          const dirYaw = clamp(yawFromTo(linkPos, next.position), -180, 180);
          this.pinnedTarget = next;
          this.pendingSwap = {
            actor: next,
            fromKey: this.lastTargetKey,
            phase: "acquire",
            phaseFrames: 0,
            preferBudget: PREFER_FRAMES_IN_LIST,
            releasedSeenNullFrames: RELEASE_MIN_NULL_FRAMES,
            dirYaw,
          };
          if (this.stickyActive) {
            this.stickyGraceFrames = STICKY_GRACE_FRAMES;
          }
        } else {
          this.stickyActive = false;
          this.pinnedTarget = null;
        }
      } else {
        this.stickyActive = false;
        this.pinnedTarget = null;
      }
    }

    if (currentTarget) {
      this.hadTargetLastFrame = true;
      this.lastTargetKey = currentTarget.key;
      this.lastTargetPos = currentTarget.position;
    } else if (!this.pendingSwap) {
      this.hadTargetLastFrame = false;
      this.lastTargetKey = null;
      this.lastTargetPos = null;
    }

    // Advance prefer-first 3-phase swap (`prefer` -> `release` -> `acquire`)
    if (this.pendingSwap) {
      const liveSnap = input.candidates.find((c) => c.key === this.pendingSwap!.actor.key);
      if (liveSnap?.position) {
        this.pendingSwap.dirYaw = clamp(yawFromTo(linkPos, liveSnap.position), -180, 180);
      }

      if (this.pendingSwap.phase === "prefer") {
        if (currentTarget && currentTarget.key === this.pendingSwap.actor.key) {
          // Zero-pulse preferTarget switch succeeded!
          debugEvent = `landed_prefer -> ${actorLabel(currentTarget)}`;
          this.pinnedTarget = currentTarget;
          this.pendingSwap = null;
          this.unreachableUntilMs.clear();
        } else {
          this.pendingSwap.phaseFrames += 1;
          if (this.pendingSwap.phaseFrames >= this.pendingSwap.preferBudget) {
            this.pendingSwap.phase = "release";
            this.pendingSwap.phaseFrames = 0;
            this.pendingSwap.releasedSeenNullFrames = 0;
            debugEvent = `release_zl -> ${actorLabel(this.pendingSwap.actor)}`;
          }
        }
      } else if (this.pendingSwap.phase === "release") {
        if (currentTarget && currentTarget.key === this.pendingSwap.actor.key) {
          debugEvent = `landed_acquire -> ${actorLabel(currentTarget)}`;
          this.pinnedTarget = currentTarget;
          this.pendingSwap = null;
          this.unreachableUntilMs.clear();
        } else {
          this.pendingSwap.phaseFrames += 1;
          if (currentTarget === null) {
            this.pendingSwap.releasedSeenNullFrames += 1;
          }
          // Wait until target(+0xb68) is observed null for at least 1 full follow-up frame so OoT3D catches the ZL rising edge.
          if (
            this.pendingSwap.releasedSeenNullFrames >= RELEASE_MIN_NULL_FRAMES ||
            this.pendingSwap.phaseFrames >= RELEASE_MAX_FRAMES
          ) {
            this.pendingSwap.phase = "acquire";
            this.pendingSwap.phaseFrames = 0;
          }
        }
      } else {
        if (currentTarget && currentTarget.key === this.pendingSwap.actor.key) {
          debugEvent = `landed_acquire -> ${actorLabel(currentTarget)}`;
          this.pinnedTarget = currentTarget;
          this.pendingSwap = null;
          this.unreachableUntilMs.clear();
        } else {
          this.pendingSwap.phaseFrames += 1;
          if (this.pendingSwap.phaseFrames >= ACQUIRE_TIMEOUT_FRAMES) {
            // Unreachable/rejected by engine: temporarily block and revert without extra ZL pulse
            this.unreachableUntilMs.set(this.pendingSwap.actor.key, input.nowMs + UNREACHABLE_BLOCK_MS);
            debugEvent = `timeout -> blocked ${actorLabel(this.pendingSwap.actor)}`;
            this.pendingSwap = null;
            this.pinnedTarget = currentTarget;
          }
        }
      }
    }

    // Keep pinnedTarget snapshot fresh while alive
    if (this.pinnedTarget) {
      const livePinned =
        currentTarget && currentTarget.key === this.pinnedTarget.key
          ? currentTarget
          : input.candidates.find((c) => c.key === this.pinnedTarget!.key);
      if (livePinned && livePinned.life !== null && livePinned.life <= 0) {
        this.pinnedTarget = null;
      } else if (livePinned) {
        this.pinnedTarget = livePinned;
      }
    }

    // 3. Re-arm stick only after 2 consecutive neutral frames (blocks spring snap-back double-switches!)
    const absStick = Math.abs(input.rightStickX);
    if (absStick < Math.min(0.20, settings.flickThreshold * 0.4)) {
      this.stickNeutralFrames += 1;
      if (this.stickNeutralFrames >= STICK_SETTLE_FRAMES) {
        this.stickArmed = true;
      }
    } else {
      this.stickNeutralFrames = 0;
    }

    if (
      input.nowMs - this.lastMousePulseMs > 140 ||
      (input.mouseDx !== 0 && this.mousePulseDx !== 0 && Math.sign(input.mouseDx) !== Math.sign(this.mousePulseDx))
    ) {
      this.mousePulseDx = 0;
    }
    if (input.mouseDx !== 0) {
      this.mousePulseDx += input.mouseDx;
      this.lastMousePulseMs = input.nowMs;
    }

    const activeLockActor = currentTarget ?? this.pendingSwap?.actor ?? null;
    const isLockedOnContext = activeLockActor !== null || this.stickyActive;
    const consumeDpad = settings.darkSoulsEnabled && settings.switchMode === "dpad" && isLockedOnContext;
    const consumeRightStick =
      isLockedOnContext &&
      settings.lockCameraDuringLockOn &&
      !(settings.darkSoulsEnabled && settings.switchMode === "camera_pos");

    // 4. Trigger angular switching within valid distance & full camera FOV when locked on
    if (settings.darkSoulsEnabled && currentTarget !== null && camYawDeg !== null && !this.pendingSwap) {
      const canSwitchNow = input.nowMs - this.lastSwitchMs >= settings.switchCooldownMs;
      let swapTarget: ActorInfo | null = null;

      if (settings.switchMode === "elden_ring" || settings.switchMode === "stick_flick") {
        let dirSign: -1 | 1 | 0 = 0;
        if (this.stickArmed && absStick >= settings.flickThreshold) {
          dirSign = input.rightStickX > 0 ? 1 : -1;
          this.stickArmed = false;
          this.stickNeutralFrames = 0;
        } else if (
          settings.switchMode === "elden_ring" &&
          Math.abs(this.mousePulseDx) >= settings.mouseFlickThreshold
        ) {
          dirSign = this.mousePulseDx > 0 ? 1 : -1;
          this.mousePulseDx = 0;
        }
        if (dirSign !== 0 && canSwitchNow) {
          swapTarget = pickDirectionalSwitchTarget(
            linkPos,
            camYawDeg,
            currentTarget,
            input.candidates,
            dirSign,
            settings.candidateRange,
            input.scoring,
            input.camPos,
            input.camTarget,
            input.camFovDeg,
            input.extraTargetKeys,
            input.knownLockableTypes,
            blockedKeys,
            input.confirmedFiles,
            input.engineAuthoritative,
            settings.switchOffscreenTargets,
          );
          if (!swapTarget) {
            const evals = evaluateDirectionalCandidates({
              linkPos,
              camPos: input.camPos,
              camTarget: input.camTarget,
              camFovDeg: input.camFovDeg,
              camYawDeg,
              currentTarget,
              candidates: input.candidates,
              dirSign,
              maxDistance: settings.candidateRange,
              allowOffscreen: settings.switchOffscreenTargets,
              extraTargetKeys: input.extraTargetKeys,
              knownLockableTypes: input.knownLockableTypes,
              confirmedFiles: input.confirmedFiles,
              engineAuthoritative: input.engineAuthoritative,
              blockedKeys,
            });
            const topRej = evals
              .filter((e) => !e.eligible && e.rejectReason !== "self")
              .slice(0, 3)
              .map(
                (e) =>
                  `${actorLabel(e.actor)}:${e.rejectReason}(d=${e.dist3d.toFixed(1)},da=${e.deltaAngleDeg.toFixed(1)},nx=${e.ndcX.toFixed(2)},b=${e.behindPlayer ? 1 : 0})`,
              )
              .join(",");
            debugEvent = `noop dir=${dirSign > 0 ? "R" : "L"} cur=${actorLabel(currentTarget)} rej=[${topRej}]`;
          }
        }
      } else if (settings.switchMode === "dpad") {
        const dirSign: -1 | 1 | 0 = input.dpadRightEdge ? 1 : input.dpadLeftEdge ? -1 : 0;
        if (dirSign !== 0 && canSwitchNow) {
          swapTarget = pickDirectionalSwitchTarget(
            linkPos,
            camYawDeg,
            currentTarget,
            input.candidates,
            dirSign,
            settings.candidateRange,
            input.scoring,
            input.camPos,
            input.camTarget,
            input.camFovDeg,
            input.extraTargetKeys,
            input.knownLockableTypes,
            blockedKeys,
            input.confirmedFiles,
            input.engineAuthoritative,
            settings.switchOffscreenTargets,
          );
          if (!swapTarget) {
            const evals = evaluateDirectionalCandidates({
              linkPos,
              camPos: input.camPos,
              camTarget: input.camTarget,
              camFovDeg: input.camFovDeg,
              camYawDeg,
              currentTarget,
              candidates: input.candidates,
              dirSign,
              maxDistance: settings.candidateRange,
              allowOffscreen: settings.switchOffscreenTargets,
              extraTargetKeys: input.extraTargetKeys,
              knownLockableTypes: input.knownLockableTypes,
              confirmedFiles: input.confirmedFiles,
              engineAuthoritative: input.engineAuthoritative,
              blockedKeys,
            });
            const topRej = evals
              .filter((e) => !e.eligible && e.rejectReason !== "self")
              .slice(0, 3)
              .map(
                (e) =>
                  `${actorLabel(e.actor)}:${e.rejectReason}(d=${e.dist3d.toFixed(1)},da=${e.deltaAngleDeg.toFixed(1)},nx=${e.ndcX.toFixed(2)},b=${e.behindPlayer ? 1 : 0})`,
              )
              .join(",");
            debugEvent = `noop dir=${dirSign > 0 ? "R" : "L"} cur=${actorLabel(currentTarget)} rej=[${topRej}]`;
          }
        }
      } else if (settings.switchMode === "camera_pos") {
        const pool = blockedKeys
          ? input.candidates.filter((c) => !blockedKeys.has(c.key))
          : input.candidates;
        const visibleCands =
          input.camPos && input.camTarget
            ? pool.filter(
                (c) =>
                  c.position !== null &&
                  (projectToScreen(input.camPos!, input.camTarget!, input.camFovDeg, c.position).onScreen ||
                    projectToScreen(input.camPos!, input.camTarget!, input.camFovDeg, {
                      x: c.position.x,
                      y: c.position.y + 0.7,
                      z: c.position.z,
                    }).onScreen),
              )
            : pool;
        const ranked = rankCandidates(
          linkPos,
          camYawDeg,
          visibleCands,
          input.scoring,
          settings.candidateRange,
          input.extraTargetKeys,
          false,
          input.knownLockableTypes,
          input.confirmedFiles,
        );
        const top = ranked[0];
        const curScored = ranked.find((c) => c.actor.key === currentTarget.key);
        const curScore = curScored ? curScored.score : 0;
        if (top && top.actor.key !== currentTarget.key && top.score >= curScore + CAMERA_POS_HYSTERESIS) {
          if (this.camPosCandidate && this.camPosCandidate.key === top.actor.key) {
            this.camPosCandidate.streak += 1;
          } else {
            this.camPosCandidate = { key: top.actor.key, streak: 1 };
          }
          if (canSwitchNow && this.camPosCandidate.streak >= CAMERA_POS_CONFIRM_FRAMES) {
            swapTarget = top.actor;
            this.camPosCandidate = null;
          }
        } else {
          this.camPosCandidate = null;
        }
      }

      if (swapTarget && swapTarget.position) {
        const dirYaw = clamp(yawFromTo(linkPos, swapTarget.position), -180, 180);
        const inEngineList = Boolean(input.extraTargetKeys && input.extraTargetKeys.has(swapTarget.key));
        this.lastSwitchMs = input.nowMs;
        this.pinnedTarget = swapTarget;
        this.pendingSwap = {
          actor: swapTarget,
          fromKey: currentTarget.key,
          phase: "prefer",
          phaseFrames: 0,
          preferBudget: inEngineList ? PREFER_FRAMES_IN_LIST : PREFER_FRAMES_OUT_OF_LIST,
          releasedSeenNullFrames: 0,
          dirYaw,
        };
        debugEvent = `start ${actorLabel(currentTarget)} -> ${actorLabel(swapTarget)} (inList=${inEngineList})`;
        if (this.stickyActive) {
          this.stickyGraceFrames = STICKY_GRACE_FRAMES;
        }
      }
    } else if (!currentTarget) {
      this.camPosCandidate = null;
    }

    const preferredActor = this.pendingSwap ? this.pendingSwap.actor : this.pinnedTarget;
    let overrideAttentionYaw: number | null = null;
    if (this.pendingSwap) {
      overrideAttentionYaw = this.pendingSwap.dirYaw;
    } else if (this.pinnedTarget?.position) {
      overrideAttentionYaw = clamp(yawFromTo(linkPos, this.pinnedTarget.position), -180, 180);
    }

    const forceReleaseZl = this.pendingSwap?.phase === "release";
    const forceHoldZl =
      !forceReleaseZl &&
      (this.stickyActive || (this.pendingSwap?.phase === "acquire" && input.nativeZlHeld));

    return {
      forceHoldZl,
      forceReleaseZl,
      consumeDpad,
      consumeRightStick,
      preferredActor,
      overrideAttentionYaw,
      stickyActive: this.stickyActive,
      isLockedOnContext,
      debugEvent,
    };
  }
}
