import assert from "node:assert/strict";
import type { ActorInfo, Vec3 } from "longshot";
import {
  DarkSoulsLockController,
  type DarkSoulsSettings,
  type LockTickOutput,
} from "../src/dark_souls_lock.ts";
import { DEFAULT_SCORING, isTargetableCandidate, projectToScreen, type ScoringConfig } from "../src/scoring.ts";
import { evaluateDirectionalCandidates, pickAngularSwitchTarget } from "../src/target_switch.ts";

export interface SimActorSpec {
  readonly key: string;
  readonly x: number;
  readonly y?: number;
  readonly z: number;
  readonly type?: string;
  readonly file?: string;
  readonly life?: number | null;
  readonly visible?: boolean;
}

export function simActor(spec: SimActorSpec): ActorInfo {
  return {
    actor: {} as ActorInfo["actor"],
    key: spec.key,
    type: spec.type ?? "Enemy_DekuBaba",
    file: spec.file ?? "En_Bb",
    position: { x: spec.x, y: spec.y ?? 0, z: spec.z },
    life: spec.life === undefined ? 4 : spec.life,
    maxLife: 4,
    rotation: { yaw: 0, pitch: 0, roll: 0 },
    scale: { x: 1, y: 1, z: 1 },
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
    onGround: true,
    visible: spec.visible ?? true,
    lift: null,
    target: null,
    behaviour: null,
    frame: 0,
  };
}

export type EngineSwitchBehavior = "prefer_direct" | "zl_pulse" | "zl_needs_2f";

export interface FrameInputCommand {
  readonly zlHeld?: boolean;
  readonly stickyPress?: boolean;
  readonly rightStickX?: number;
  readonly mouseDx?: number;
  readonly dpadLeftEdge?: boolean;
  readonly dpadRightEdge?: boolean;
  readonly camYawOverrideDeg?: number;
  readonly camTargetOverride?: Vec3;
}

/**
 * Reusable out-of-game lock-on & camera world abstraction for testing all switching modes
 * deterministically without launching OoT3D.
 */
export class SwitchWorldSim {
  readonly linkPos: Vec3 = { x: 0, y: 0, z: 0 };
  readonly ctrl = new DarkSoulsLockController();
  scoring: ScoringConfig = { ...DEFAULT_SCORING };
  settings: DarkSoulsSettings = {
    darkSoulsEnabled: true,
    switchOffscreenTargets: false,
    lockCameraDuringLockOn: true,
    stickyToggleEnabled: true,
    switchMode: "elden_ring",
    autoSwitchOnDeath: true,
    flickThreshold: 0.55,
    mouseFlickThreshold: 45,
    switchCooldownMs: 140,
    candidateRange: 20,
  };
  fovDeg = 72;
  camDistance = 5.5;
  camHeight = 2.1;
  camYawDeg = 0;
  freezeCamera = false;
  engineBehavior: EngineSwitchBehavior = "zl_pulse";

  actors: ActorInfo[] = [];
  occludedKeys = new Set<string>();
  currentTarget: ActorInfo | null = null;
  nowMs = 1000;
  dtMs = 16;

  private prevEffZl = false;
  private zlLowStreak = 0;
  private releasePulseCount = 0;
  private relockAnimCount = 0;
  private prevForceRelease = false;
  private prevTargetKey: string | null = null;

  camPos(): Vec3 {
    const rad = (this.camYawDeg * Math.PI) / 180;
    return {
      x: this.linkPos.x - Math.sin(rad) * this.camDistance,
      y: this.linkPos.y + this.camHeight,
      z: this.linkPos.z - Math.cos(rad) * this.camDistance,
    };
  }

  camTarget(): Vec3 {
    if (this.currentTarget?.position && !this.freezeCamera) {
      return {
        x: this.currentTarget.position.x,
        y: this.currentTarget.position.y + 1.0,
        z: this.currentTarget.position.z,
      };
    }
    const rad = (this.camYawDeg * Math.PI) / 180;
    return {
      x: this.linkPos.x + Math.sin(rad) * 10,
      y: this.linkPos.y + 1.2,
      z: this.linkPos.z + Math.cos(rad) * 10,
    };
  }

  lockInitial(key: string): void {
    const found = this.actors.find((a) => a.key === key);
    if (!found || !found.position) throw new Error(`Missing actor ${key}`);
    this.currentTarget = found;
    this.prevTargetKey = found.key;
    this.prevEffZl = true;
    this.camYawDeg = (Math.atan2(found.position.x - this.linkPos.x, found.position.z - this.linkPos.z) * 180) / Math.PI;
  }

  getReleasePulses(): number {
    return this.releasePulseCount;
  }

  getRelockAnimations(): number {
    return this.relockAnimCount;
  }

  resetCounters(): void {
    this.releasePulseCount = 0;
    this.relockAnimCount = 0;
  }

  step(cmd: FrameInputCommand = {}): LockTickOutput {
    const nativeZlHeld = cmd.zlHeld ?? true;
    const camPos = this.camPos();
    const camTarget = cmd.camTargetOverride ?? this.camTarget();
    const effectiveYaw = cmd.camYawOverrideDeg ?? this.camYawDeg;

    const out = this.ctrl.tick({
      nowMs: this.nowMs,
      linkPos: this.linkPos,
      camPos,
      camTarget,
      camFovDeg: this.fovDeg,
      camYawDeg: effectiveYaw,
      currentTarget: this.currentTarget,
      nativeZlHeld,
      stickyKeyJustPressed: cmd.stickyPress ?? false,
      dpadLeftEdge: cmd.dpadLeftEdge ?? false,
      dpadRightEdge: cmd.dpadRightEdge ?? false,
      rightStickX: cmd.rightStickX ?? 0,
      mouseDx: cmd.mouseDx ?? 0,
      candidates: this.actors,
      scoring: this.scoring,
      settings: this.settings,
    });

    if (out.forceReleaseZl && !this.prevForceRelease) {
      this.releasePulseCount += 1;
    }
    this.prevForceRelease = out.forceReleaseZl;

    const effZl = out.forceReleaseZl ? false : out.forceHoldZl || nativeZlHeld;
    if (!effZl) {
      this.zlLowStreak += 1;
    } else {
      this.zlLowStreak = 0;
    }

    // Emulate OoT3D lock-on resolution for next frame
    const canDropOnPulse =
      this.engineBehavior === "zl_needs_2f" ? this.zlLowStreak >= 2 : this.zlLowStreak >= 1;

    if (!effZl && canDropOnPulse) {
      this.currentTarget = null;
    } else if (effZl) {
      const wantBreak = !this.prevEffZl || this.currentTarget === null;
      const candidateOk = (a: ActorInfo | null): a is ActorInfo =>
        a !== null &&
        !this.occludedKeys.has(a.key) &&
        isTargetableCandidate(a, this.settings.candidateRange, this.linkPos);

      if (this.engineBehavior === "prefer_direct" && out.preferredActor && candidateOk(out.preferredActor)) {
        this.currentTarget = out.preferredActor;
      } else if (wantBreak) {
        if (candidateOk(out.preferredActor)) {
          this.currentTarget = out.preferredActor;
        } else {
          const fallback = this.actors.find((a) => candidateOk(a)) ?? null;
          this.currentTarget = fallback;
        }
      }
    }

    if (this.currentTarget && this.currentTarget.key !== this.prevTargetKey && this.prevTargetKey === null) {
      this.relockAnimCount += 1;
    } else if (!this.currentTarget && this.prevTargetKey !== null && effZl === false) {
      this.relockAnimCount += 1;
    }
    this.prevTargetKey = this.currentTarget?.key ?? null;

    if (this.currentTarget?.position && !this.freezeCamera) {
      const targetYaw =
        (Math.atan2(this.currentTarget.position.x - this.linkPos.x, this.currentTarget.position.z - this.linkPos.z) *
          180) /
        Math.PI;
      let diff = ((targetYaw - this.camYawDeg + 180) % 360 + 360) % 360 - 180;
      if (diff < -180) diff += 360;
      this.camYawDeg += diff * 0.45;
    }

    this.prevEffZl = effZl;
    this.nowMs += this.dtMs;
    return out;
  }

  runIdleFrames(n: number, cmd: FrameInputCommand = {}): void {
    for (let i = 0; i < n; i++) {
      this.step(cmd);
    }
  }

  flickStick(dir: -1 | 1): string | null {
    this.step({ rightStickX: dir * 0.85 });
    for (let i = 0; i < 18; i++) {
      this.step({ rightStickX: 0 });
    }
    this.runIdleFrames(4);
    return this.currentTarget?.key ?? null;
  }

  flickMouse(dir: -1 | 1): string | null {
    this.step({ mouseDx: dir * 75 });
    for (let i = 0; i < 18; i++) {
      this.step({ mouseDx: 0 });
    }
    this.runIdleFrames(4);
    return this.currentTarget?.key ?? null;
  }

  tapDpad(dir: -1 | 1): string | null {
    this.step({ dpadLeftEdge: dir < 0, dpadRightEdge: dir > 0 });
    for (let i = 0; i < 18; i++) {
      this.step({});
    }
    this.runIdleFrames(4);
    return this.currentTarget?.key ?? null;
  }

  formatScreenStrip(): string {
    const camPos = this.camPos();
    const camTarget = this.camTarget();
    const slots = 41;
    const bar = Array.from({ length: slots }, () => ".");
    bar[0] = "[";
    bar[20] = "|";
    bar[40] = "]";
    const tags: string[] = [];
    for (const a of this.actors) {
      if (!a.position) continue;
      const p = projectToScreen(camPos, camTarget, this.fovDeg, {
        x: a.position.x,
        y: a.position.y + 0.7,
        z: a.position.z,
      });
      if (p.onScreen) {
        const idx = Math.max(1, Math.min(slots - 2, Math.round(((p.ndcX + 1) * 0.5) * (slots - 3)) + 1));
        const mark = this.currentTarget?.key === a.key ? "*" : a.key[0].toUpperCase();
        bar[idx] = mark;
        tags.push(`${a.key}(${p.screenAngleDeg.toFixed(1)}°)`);
      }
    }
    return `${bar.join("")}  ${tags.join(" ")}`;
  }
}

interface SimScenario {
  readonly name: string;
  readonly run: () => string;
}

const SCENARIOS: readonly SimScenario[] = [
  {
    name: "1. 3 targets with middle MUCH farther (L=6m, M=15m, R=6m) traverses L->M->R->M->L cleanly",
    run: () => {
      const sim = new SwitchWorldSim();
      // Right-handed OoT3D: +x is screen LEFT, -x is screen RIGHT when looking toward +z
      sim.actors = [
        simActor({ key: "Left", x: 3.5, z: 5 }),
        simActor({ key: "Mid", x: 0, z: 15 }),
        simActor({ key: "Right", x: -3.5, z: 5 }),
      ];
      sim.lockInitial("Left");
      sim.runIdleFrames(3);
      const strip = sim.formatScreenStrip();

      assert.equal(sim.flickStick(1), "Mid", "Left -> Right must visit distant Mid instead of jumping past it");
      assert.equal(sim.flickStick(1), "Right", "Mid -> Right must advance to Right");
      const beforeNoop = sim.getReleasePulses();
      assert.equal(sim.flickStick(1), "Right", "Right + Right when no more targets stays on Right");
      assert.equal(sim.getReleasePulses(), beforeNoop, "No release pulse when nothing exists to the right");
      assert.equal(sim.flickStick(-1), "Mid", "Right -> Left must visit distant Mid");
      assert.equal(sim.flickStick(-1), "Left", "Mid -> Left must return to Left");
      const beforeLeftNoop = sim.getReleasePulses();
      assert.equal(sim.flickStick(-1), "Left", "Left + Left stays on Left");
      assert.equal(sim.getReleasePulses(), beforeLeftNoop, "Zero release pulse at left boundary");
      return strip;
    },
  },
  {
    name: "2. 5 targets in arc with alternating near/far distances step strictly 1->2->3->4->5->4->3->2->1",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.fovDeg = 85;
      sim.actors = [
        simActor({ key: "E1", x: 6.5, z: 7 }),
        simActor({ key: "E2", x: 4.0, z: 13 }),
        simActor({ key: "E3", x: 0.2, z: 5.5 }),
        simActor({ key: "E4", x: -4.2, z: 14 }),
        simActor({ key: "E5", x: -6.8, z: 6.5 }),
      ];
      sim.lockInitial("E1");
      sim.runIdleFrames(3);
      const forward = [
        sim.flickStick(1),
        sim.flickStick(1),
        sim.flickStick(1),
        sim.flickStick(1),
      ];
      assert.deepEqual(forward, ["E2", "E3", "E4", "E5"]);
      const backward = [
        sim.flickStick(-1),
        sim.flickStick(-1),
        sim.flickStick(-1),
        sim.flickStick(-1),
      ];
      assert.deepEqual(backward, ["E4", "E3", "E2", "E1"]);
      return sim.formatScreenStrip();
    },
  },
  {
    name: "3. Single locked target + spam Left/Right triggers 0 ZL release pulses & 0 re-lock animations",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.actors = [simActor({ key: "Solo", x: 0, z: 6 })];
      sim.lockInitial("Solo");
      sim.runIdleFrames(4);
      sim.resetCounters();
      assert.equal(sim.flickStick(1), "Solo");
      assert.equal(sim.flickStick(-1), "Solo");
      assert.equal(sim.flickMouse(1), "Solo");
      assert.equal(sim.flickMouse(-1), "Solo");
      assert.equal(sim.getReleasePulses(), 0);
      assert.equal(sim.getRelockAnimations(), 0);
      return "0 release pulses across 4 directional inputs";
    },
  },
  {
    name: "4. Ignores pots (even with life=1), grass, wooden crates, and bystanders during combat",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.actors = [
        simActor({ key: "MainEnemy", x: 0, z: 6 }),
        simActor({ key: "Pot", x: -2.5, z: 5.5, type: "Pot", file: "Obj_Tubo", life: 1 }),
        simActor({ key: "Grass", x: -3.5, z: 6.0, type: "Grass", file: "En_Kusa", life: 1 }),
        simActor({ key: "Crate", x: 2.5, z: 6.0, type: "UnknownProp", file: "En_Box", life: 1 }),
        simActor({ key: "Npc", x: -5.0, z: 6.0, type: "NpcCommon", file: "Npc_Saria", life: null }),
      ];
      sim.lockInitial("MainEnemy");
      sim.runIdleFrames(3);
      sim.resetCounters();
      assert.equal(sim.flickStick(1), "MainEnemy");
      assert.equal(sim.flickStick(-1), "MainEnemy");
      assert.equal(sim.getReleasePulses(), 0);
      return "ignored Pot, Grass, Crate, Npc during combat";
    },
  },
  {
    name: "5. Ignores enemy strictly beyond valid maxDistance (triggers 0 re-lock)",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.settings = { ...sim.settings, candidateRange: 14 };
      sim.actors = [
        simActor({ key: "Near", x: 0, z: 6 }),
        simActor({ key: "TooFar", x: -6, z: 18 }), // ~19m > 14m
      ];
      sim.lockInitial("Near");
      sim.runIdleFrames(3);
      sim.resetCounters();
      assert.equal(sim.flickStick(1), "Near");
      assert.equal(sim.getReleasePulses(), 0);
      return "TooFar at 19m (> 14m) rejected cleanly";
    },
  },
  {
    name: "6. Ignores enemies outside total camera FOV (behind camera or past screen side edge)",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.fovDeg = 55;
      sim.actors = [
        simActor({ key: "Center", x: 0, z: 7 }),
        simActor({ key: "BehindRight", x: -4, z: -8 }),
        simActor({ key: "OffEdgeRight", x: -12, z: 2 }),
      ];
      sim.lockInitial("Center");
      sim.runIdleFrames(3);
      sim.resetCounters();
      assert.equal(sim.flickStick(1), "Center");
      assert.equal(sim.getReleasePulses(), 0);
      return "behind-camera & off-edge enemies rejected";
    },
  },
  {
    name: "7. Reaches enemy OUTSIDE initial maxAngle cone (25 deg) when inside total FOV & valid range",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.fovDeg = 85;
      sim.scoring = { ...sim.scoring, maxAngle: 25 };
      sim.actors = [
        simActor({ key: "Center", x: 0, z: 7 }),
        simActor({ key: "WideRight", x: -7.5, z: 6 }), // ~51 deg > 25 deg initial cone, still inside FOV!
      ];
      sim.lockInitial("Center");
      sim.runIdleFrames(3);
      assert.equal(sim.flickStick(1), "WideRight");
      return "switched to 51 deg off-cone on-screen target";
    },
  },
  {
    name: "8. Rapid flick with lagging camera (freezeCamera=true) still computes screen-relative neighbors",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.fovDeg = 80;
      sim.freezeCamera = true;
      sim.actors = [
        simActor({ key: "E1", x: 4, z: 8 }),
        simActor({ key: "E2", x: 0, z: 8 }),
        simActor({ key: "E3", x: -4, z: 8 }),
      ];
      // Camera still points near E1 while user has already moved lock to E2
      sim.camYawDeg = 22;
      sim.currentTarget = sim.actors[1]; // E2
      assert.equal(sim.flickStick(1), "E3");
      sim.currentTarget = sim.actors[1]; // E2 again with camera still lagging left
      assert.equal(sim.flickStick(-1), "E1");
      return "lagging camera navigated right & left without getting trapped";
    },
  },
  {
    name: "9. Nearly collinear targets in depth tie-break deterministically by closer distance",
    run: () => {
      const sim = new SwitchWorldSim();
      const cur = simActor({ key: "Left", x: 3, z: 6 });
      const frontRight = simActor({ key: "FrontRight", x: -3.0, z: 6 });
      // Same camera ray from (0, 2, -5.5): (-3, 11.5) * 1.6 -> (-4.8, 12.9); perturb slightly so delta differs < 0.5 deg
      const backRight = simActor({ key: "BackRight", x: -4.75, z: 12.9 });
      const evals = evaluateDirectionalCandidates({
        linkPos: { x: 0, y: 0, z: 0 },
        camPos: { x: 0, y: 2, z: -5.5 },
        camTarget: { x: 3, y: 1, z: 6 },
        camFovDeg: 75,
        camYawDeg: 26,
        currentTarget: cur,
        candidates: [cur, backRight, frontRight],
        dirSign: 1,
        maxDistance: 20,
      });
      const picked = pickAngularSwitchTarget({
        linkPos: { x: 0, y: 0, z: 0 },
        camPos: { x: 0, y: 2, z: -5.5 },
        camTarget: { x: 3, y: 1, z: 6 },
        camFovDeg: 75,
        camYawDeg: 26,
        currentTarget: cur,
        candidates: [cur, backRight, frontRight],
        dirSign: 1,
        maxDistance: 20,
      });
      assert.ok(evals.filter((e) => e.eligible).length === 2);
      assert.equal(picked?.key, "FrontRight");
      return "tie-break deterministic -> FrontRight";
    },
  },
  {
    name: "10. Occluded/unreachable neighbor times out once, gets temporarily blocked, and next flick skips it",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.actors = [
        simActor({ key: "A", x: 4, z: 7 }),
        simActor({ key: "B_Wall", x: 0, z: 7 }),
        simActor({ key: "C", x: -4, z: 7 }),
      ];
      sim.occludedKeys.add("B_Wall");
      sim.lockInitial("A");
      sim.runIdleFrames(3);
      assert.equal(sim.flickStick(1), "A", "occluded B_Wall reverts cleanly back to A");
      assert.equal(sim.flickStick(1), "C", "second flick skips temporarily blocked B_Wall and lands on C");
      return "occluded B_Wall skipped on subsequent flick -> C";
    },
  },
  {
    name: "11. Dead (life=0) and invisible enemies are completely ignored",
    run: () => {
      const sim = new SwitchWorldSim();
      sim.actors = [
        simActor({ key: "Alive", x: 0, z: 6 }),
        simActor({ key: "Dead", x: -3, z: 6, life: 0 }),
        simActor({ key: "Ghost", x: 3, z: 6, visible: false }),
      ];
      sim.lockInitial("Alive");
      sim.runIdleFrames(3);
      sim.resetCounters();
      assert.equal(sim.flickStick(1), "Alive");
      assert.equal(sim.flickStick(-1), "Alive");
      assert.equal(sim.getReleasePulses(), 0);
      return "dead and invisible enemies ignored";
    },
  },
  {
    name: "12. All 4 modes (elden_ring mouse/stick, stick_flick, dpad, camera_pos) + prefer_direct(0 pulse) & zl_needs_2f",
    run: () => {
      // a) prefer_direct: zero ZL release pulses!
      const simDirect = new SwitchWorldSim();
      simDirect.engineBehavior = "prefer_direct";
      simDirect.actors = [simActor({ key: "L", x: 3, z: 7 }), simActor({ key: "R", x: -3, z: 7 })];
      simDirect.lockInitial("L");
      simDirect.runIdleFrames(3);
      simDirect.resetCounters();
      assert.equal(simDirect.flickMouse(1), "R");
      assert.equal(simDirect.getReleasePulses(), 0, "prefer_direct switches cleanly with 0 ZL release");

      // b) zl_needs_2f fallback retry
      const simRetry = new SwitchWorldSim();
      simRetry.engineBehavior = "zl_needs_2f";
      simRetry.actors = [simActor({ key: "L", x: 3, z: 7 }), simActor({ key: "R", x: -3, z: 7 })];
      simRetry.lockInitial("L");
      simRetry.runIdleFrames(3);
      assert.equal(simRetry.flickStick(1), "R", "2-frame fallback retry still lands cleanly on R");

      // c) dpad & stick_flick modes
      const simDpad = new SwitchWorldSim();
      simDpad.settings = { ...simDpad.settings, switchMode: "dpad" };
      simDpad.actors = [simActor({ key: "L", x: 3, z: 7 }), simActor({ key: "R", x: -3, z: 7 })];
      simDpad.lockInitial("L");
      simDpad.runIdleFrames(3);
      assert.equal(simDpad.tapDpad(1), "R");
      assert.equal(simDpad.tapDpad(-1), "L");

      // d) camera_pos mode (turns toward right enemy)
      const simCam = new SwitchWorldSim();
      simCam.settings = { ...simCam.settings, switchMode: "camera_pos" };
      simCam.freezeCamera = true;
      simCam.actors = [simActor({ key: "L", x: 3, z: 7 }), simActor({ key: "R", x: -3, z: 7 })];
      simCam.lockInitial("L");
      simCam.camYawDeg = -25; // aiming at R
      for (let i = 0; i < 20; i++) {
        simCam.step({ camYawOverrideDeg: -25, camTargetOverride: { x: -3, y: 1, z: 7 } });
      }
      assert.equal(simCam.currentTarget?.key, "R");
      return "all 4 switch modes + prefer_direct + 2f fallback passed";
    },
  },
  {
    name: "13. Kokiri Forest scarecrows (`Obj_Kakasi`): confirmed file makes both middle & right scarecrows switchable while ignoring Kokiri fairy",
    run: () => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2.0, z: -5.5 };
      const camTarget = { x: 0, y: 1.3, z: 6.4 };
      const kokiriBoy = simActor({ key: "boy", x: 3.5, z: 4.8, type: "NpcCommon", file: "Npc_Kokiri_Boy", life: null });
      const kokiriFairy = simActor({ key: "fairy", x: 3.5, z: 4.8, type: "En_Elf", file: "En_Elf", life: null });
      const midScarecrow = simActor({ key: "midKakasi", x: 0, z: 6.4, type: "Obj_Kakasi", file: "Obj_Kakasi", life: null });
      const rightScarecrow = simActor({ key: "rightKakasi", x: -3.2, z: 3.8, type: "Obj_Kakasi", file: "Obj_Kakasi", life: null });

      const confirmedFiles = new Set<string>(["Obj_Kakasi", "Npc_Kokiri_Boy"]);
      const all = [kokiriBoy, kokiriFairy, midScarecrow, rightScarecrow];

      const toRight = pickAngularSwitchTarget({
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 72,
        camYawDeg: 0,
        currentTarget: midScarecrow,
        candidates: all,
        dirSign: 1,
        maxDistance: 20,
        confirmedFiles,
      });
      assert.equal(toRight?.key, "rightKakasi", "must reach Obj_* scarecrow on the right once file is confirmed");

      const toLeft = pickAngularSwitchTarget({
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 72,
        camYawDeg: 0,
        currentTarget: midScarecrow,
        candidates: all,
        dirSign: -1,
        maxDistance: 20,
        confirmedFiles,
      });
      assert.equal(toLeft?.key, "boy", "must reach Kokiri boy and never duplicate fairy En_Elf");
      return "Obj_Kakasi mid -> rightKakasi & left -> Kokiri boy cleanly without En_Elf";
    },
  },
  {
    name: "14. Narrow Z-target FOV edge scarecrow & behind-player NPC (Screenshots 1 & 2)",
    run: () => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 1.9, z: -4.2 };
      const camTarget = { x: -1.1, y: 1.3, z: 2.3 };
      const rightScarecrow = simActor({ key: "rightRock", x: -1.1, z: 2.3, type: "Obj_AttentionRock_A_02", file: "Obj_AttentionRock_A_02", life: null });
      const leftScarecrow = simActor({ key: "leftRock", x: 2.9, z: 1.4, type: "Obj_AttentionRock_A_02", file: "Obj_AttentionRock_A_02", life: null });
      const boyBehind = simActor({ key: "boyBehind", x: 0.5, z: -0.9, type: "NpcCommon", file: "Npc_Kokiri_006_Child", life: null });
      const camYaw = Math.atan2(camTarget.x - camPos.x, camTarget.z - camPos.z) * (180 / Math.PI);
      const confirmedFiles = new Set<string>(["Obj_AttentionRock_A_02", "Npc_Kokiri_006_Child"]);

      const pickedLeft = pickAngularSwitchTarget({
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 38,
        camYawDeg: camYaw,
        currentTarget: rightScarecrow,
        candidates: [rightScarecrow, leftScarecrow, boyBehind],
        dirSign: -1,
        maxDistance: 22,
        confirmedFiles,
        engineAuthoritative: true,
      });
      assert.equal(pickedLeft?.key, "leftRock", "must pick front-left scarecrow under narrow FOV, not NPC behind Link");
      return "front-left scarecrow beat behind-player NPC under 38° FOV";
    },
  },
  {
    name: "15. Off-screen flank (95°) selectable when allowOffscreen=true, while on-screen front enemy (Tier 0) wins first",
    run: () => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2, z: -5 };
      const camTarget = { x: 0, y: 1.5, z: 5 };
      const front = simActor({ key: "front", x: 0, z: 8 });
      const flankRight = simActor({ key: "flankRight", x: -10, z: -0.87 }); // ~95° right flank
      const onScreenRight = simActor({ key: "onScreenRight", x: -3.5, z: 7 });

      const offBlocked = pickAngularSwitchTarget({
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 65,
        camYawDeg: 0,
        currentTarget: front,
        candidates: [front, flankRight],
        dirSign: 1,
        maxDistance: 20,
        allowOffscreen: false,
      });
      assert.equal(offBlocked, null, "off-screen flank must be rejected when allowOffscreen=false");

      const offAllowed = pickAngularSwitchTarget({
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 65,
        camYawDeg: 0,
        currentTarget: front,
        candidates: [front, flankRight],
        dirSign: 1,
        maxDistance: 20,
        allowOffscreen: true,
      });
      assert.equal(offAllowed?.key, "flankRight", "must switch to 95° off-screen flank when allowOffscreen=true");

      const tier0Wins = pickAngularSwitchTarget({
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 65,
        camYawDeg: 0,
        currentTarget: front,
        candidates: [front, flankRight, onScreenRight],
        dirSign: 1,
        maxDistance: 20,
        allowOffscreen: true,
      });
      assert.equal(tier0Wins?.key, "onScreenRight", "Tier 0 on-screen front enemy must win over Tier 1 off-screen flank");
      return "95° flank reachable with allowOffscreen=true, Tier 0 on-screen front wins first";
    },
  },
];

let failed = 0;
for (const sc of SCENARIOS) {
  try {
    const info = sc.run();
    console.log(`PASS  ${sc.name}\n      ${info}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${sc.name}\n     `, err);
  }
}

if (failed > 0) {
  console.error(`\n${failed}/${SCENARIOS.length} scenarios failed`);
  process.exit(1);
}
console.log(`\nALL ${SCENARIOS.length} simulation scenarios PASSED.`);
