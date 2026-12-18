import type { ActorInfo } from "longshot";
import type { Tests } from "longshot/testing";
import {
  DarkSoulsLockController,
  pickDirectionalSwitchTarget,
  type DarkSoulsSettings,
} from "../src/dark_souls_lock.ts";
import { DEFAULT_SCORING } from "../src/scoring.ts";

function fakeActor(key: string, x: number, z: number, life = 4): ActorInfo {
  return {
    actor: {} as ActorInfo["actor"],
    key,
    type: "Enemy_DekuBaba",
    file: "En_Bb",
    position: { x, y: 0, z },
    life,
    maxLife: 4,
    rotation: { yaw: 0, pitch: 0, roll: 0 },
    scale: { x: 1, y: 1, z: 1 },
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
    onGround: true,
    visible: true,
    lift: null,
    target: null,
    behaviour: null,
    frame: 0,
  };
}

const DS_SETTINGS: DarkSoulsSettings = {
  darkSoulsEnabled: true,
  lockCameraDuringLockOn: true,
  stickyToggleEnabled: true,
  switchMode: "elden_ring",
  autoSwitchOnDeath: true,
  flickThreshold: 0.55,
  mouseFlickThreshold: 45,
  switchCooldownMs: 220,
  candidateRange: 20,
};

export default {
  "Elden Ring stick flick and mouse flick switch left and right relative to screen right": {
    fake: true,
    run: async (_game, assert) => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2, z: -5 };
      const camTarget = { x: 0, y: 1.5, z: 5 };
      const mid = fakeActor("mid", 0, 8);
      const rightActor = fakeActor("right", -4, 7); // -x is right on screen when facing +z
      const leftActor = fakeActor("left", 4, 7); // +x is left on screen when facing +z
      // Off-cone wide-angle actor (still visible on screen at ~55 deg / wide FOV or wide angle relative to Link!)
      const offConeRight = fakeActor("offConeRight", -10, 5); // ~63 deg, let's test with narrow maxAngle=30!
      const narrowScoring = { ...DEFAULT_SCORING, maxAngle: 30 };
      const candidates = [leftActor, mid, rightActor, offConeRight];

      assert.equal(
        pickDirectionalSwitchTarget(linkPos, 0, mid, candidates, 1, 20, narrowScoring, camPos, camTarget, 80)?.key,
        "right",
      );
      assert.equal(
        pickDirectionalSwitchTarget(linkPos, 0, rightActor, candidates, 1, 20, narrowScoring, camPos, camTarget, 90)?.key,
        "offConeRight",
        "can switch to any on-screen enemy even far outside the initial lock-on maxAngle cone!",
      );
      assert.equal(
        pickDirectionalSwitchTarget(linkPos, 0, mid, candidates, -1, 20, narrowScoring, camPos, camTarget, 80)?.key,
        "left",
      );

      // Verify controller mouse flick enters prefer-first (3f) -> single release (2f) -> acquire cleanly
      const ctrl = new DarkSoulsLockController();
      // Frame 0 (prefer 1/3): prefers rightActor with ZERO ZL release
      let resMouse = ctrl.tick({
        nowMs: 1000,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 70,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resMouse.preferredActor?.key, "right");
      assert.equal(resMouse.forceReleaseZl, false);
      assert.ok(resMouse.overrideAttentionYaw !== null);

      // Frame 1..2 (prefer 2/3, 3/3): tries preferTarget first before pulsing ZL
      resMouse = ctrl.tick({
        nowMs: 1016,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resMouse.forceReleaseZl, false);

      resMouse = ctrl.tick({
        nowMs: 1032,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resMouse.forceReleaseZl, false);

      // Frame 3 (release): falls back to ONE clean 2-frame ZL release pulse when engine held previous target
      resMouse = ctrl.tick({
        nowMs: 1048,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resMouse.forceReleaseZl, true);
      assert.equal(resMouse.forceHoldZl, false);
      assert.equal(resMouse.isLockedOnContext, true);

      // Frame 4 (acquire): ZL re-engaged while preferring rightActor -> game lands on rightActor
      resMouse = ctrl.tick({
        nowMs: 1064,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: null,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resMouse.forceReleaseZl, false);
      assert.equal(resMouse.forceHoldZl, true);
      assert.equal(resMouse.preferredActor?.key, "right");

      // Stick flick switches left cleanly with zero ZL pulse if engine switches during prefer phase
      let resStick = ctrl.tick({
        nowMs: 1400,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: rightActor,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: -0.8,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resStick.preferredActor?.key, "mid");
      assert.equal(resStick.forceReleaseZl, false);

      resStick = ctrl.tick({
        nowMs: 1416,
        linkPos,
        camPos,
        camTarget,
        camFovDeg: 70,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(resStick.forceReleaseZl, false);
      assert.equal(resStick.preferredActor?.key, "mid");
    },
  },

  "sticky toggle coexists with ZL, releases on empty click, and auto-switches on death": {
    fake: true,
    run: async (_game, assert) => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2, z: -5 };
      const camTarget = { x: 0, y: 1.5, z: 5 };
      const e1 = fakeActor("e1", 0, 6);
      const e2 = fakeActor("e2", -2, 7);
      const ctrl = new DarkSoulsLockController();

      // 1. Click R3 -> sticky forces ZL hold
      let out = ctrl.tick({
        nowMs: 100,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: null,
        nativeZlHeld: false,
        stickyKeyJustPressed: true,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates: [e1, e2],
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceHoldZl, true);

      // 2. Game locks on e1 -> stays sticky without pressing button
      out = ctrl.tick({
        nowMs: 116,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: e1,
        nativeZlHeld: false,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates: [e1, e2],
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceHoldZl, true);
      assert.equal(out.isLockedOnContext, true);

      // 3. e1 dies/vanishes -> Elden Ring auto-switch jumps to e2 while keeping sticky ZL
      out = ctrl.tick({
        nowMs: 200,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: null,
        nativeZlHeld: false,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates: [e2],
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceHoldZl, true);
      assert.equal(out.preferredActor?.key, "e2");

      // 4. Clicking R3 again unlocks immediately
      out = ctrl.tick({
        nowMs: 300,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: e2,
        nativeZlHeld: false,
        stickyKeyJustPressed: true,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates: [e2],
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceHoldZl, false);
    },
  },

  "D-Pad switch consumes D-Pad only during lock-on": {
    fake: true,
    run: async (_game, assert) => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2, z: -5 };
      const camTarget = { x: 0, y: 1.5, z: 5 };
      const e1 = fakeActor("e1", 0, 6);
      const e2 = fakeActor("e2", -3, 6);
      const ctrl = new DarkSoulsLockController();
      const dpadCfg: DarkSoulsSettings = { ...DS_SETTINGS, switchMode: "dpad" };

      const freeOut = ctrl.tick({
        nowMs: 100,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: null,
        nativeZlHeld: false,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: true,
        rightStickX: 0,
        mouseDx: 0,
        candidates: [e1, e2],
        scoring: DEFAULT_SCORING,
        settings: dpadCfg,
      });
      assert.equal(freeOut.consumeDpad, false);
      assert.equal(freeOut.preferredActor, null);

      const lockOut = ctrl.tick({
        nowMs: 200,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: e1,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: true,
        rightStickX: 0,
        mouseDx: 0,
        candidates: [e1, e2],
        scoring: DEFAULT_SCORING,
        settings: dpadCfg,
      });
      assert.equal(lockOut.consumeDpad, true);
      assert.equal(lockOut.consumeRightStick, true);
      assert.equal(lockOut.preferredActor?.key, "e2");
    },
  },

  "uses single clean 2-frame ZL fallback pulse without double retry, debounces snap-back, and supports camera_pos": {
    fake: true,
    run: async (_game, assert) => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2, z: -5 };
      const camTarget = { x: 0, y: 1.5, z: 5 };
      const mid = fakeActor("mid", 0, 8);
      const rightActor = fakeActor("right", -4, 7);
      const farRightActor = fakeActor("farRight", -7, 6);
      const candidates = [mid, rightActor, farRightActor];
      const ctrl = new DarkSoulsLockController();

      // Switch right via Elden Ring flick -> 3 prefer frames (false), then 2-frame release pulse (true, true)
      let out = ctrl.tick({
        nowMs: 1000,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0.8,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.preferredActor?.key, "right");
      assert.equal(out.forceReleaseZl, false);

      for (let f = 1; f <= 2; f++) {
        out = ctrl.tick({
          nowMs: 1000 + f * 16,
          linkPos,
          camPos,
          camTarget,
          camYawDeg: 0,
          currentTarget: mid,
          nativeZlHeld: true,
          stickyKeyJustPressed: false,
          dpadLeftEdge: false,
          dpadRightEdge: false,
          rightStickX: 0.0,
          mouseDx: 0,
          candidates,
          scoring: DEFAULT_SCORING,
          settings: DS_SETTINGS,
        });
        assert.equal(out.forceReleaseZl, false);
      }

      // Frame 3 & 4: single 2-frame release pulse
      out = ctrl.tick({
        nowMs: 1048,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0.0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceReleaseZl, true);

      out = ctrl.tick({
        nowMs: 1064,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: mid,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0.0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceReleaseZl, true);

      // Re-acquire lands on rightActor -> completes swap cleanly (no second retry pulse!)
      out = ctrl.tick({
        nowMs: 1080,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: rightActor,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0.0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.forceReleaseZl, false);
      assert.equal(out.preferredActor?.key, "right", "pinnedTarget stays preferred once landed");

      // Stick was neutralized -> flick switches to farRightActor immediately!
      out = ctrl.tick({
        nowMs: 1350,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: rightActor,
        nativeZlHeld: true,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0.8,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.preferredActor?.key, "farRight");

      // Complete prefer/release onto farRight before releasing ZL
      for (let f = 0; f < 4; f++) {
        ctrl.tick({
          nowMs: 1366 + f * 16,
          linkPos,
          camPos,
          camTarget,
          camYawDeg: 0,
          currentTarget: null,
          nativeZlHeld: true,
          stickyKeyJustPressed: false,
          dpadLeftEdge: false,
          dpadRightEdge: false,
          rightStickX: 0,
          mouseDx: 0,
          candidates,
          scoring: DEFAULT_SCORING,
          settings: DS_SETTINGS,
        });
      }

      // Releasing ZL drops pinnedTarget
      out = ctrl.tick({
        nowMs: 1500,
        linkPos,
        camPos,
        camTarget,
        camYawDeg: 0,
        currentTarget: null,
        nativeZlHeld: false,
        stickyKeyJustPressed: false,
        dpadLeftEdge: false,
        dpadRightEdge: false,
        rightStickX: 0,
        mouseDx: 0,
        candidates,
        scoring: DEFAULT_SCORING,
        settings: DS_SETTINGS,
      });
      assert.equal(out.preferredActor, null);

      // camera_pos mode yields right stick and switches cleanly onto rightActor after 3 confirm frames
      const camPosCfg: DarkSoulsSettings = { ...DS_SETTINGS, switchMode: "camera_pos" };
      const aimRightTarget = { x: -4 * 1.4, y: 1.5, z: 7 * 1.4 };
      for (let f = 0; f < 3; f++) {
        out = ctrl.tick({
          nowMs: 2000 + f * 16,
          linkPos,
          camPos,
          camTarget: aimRightTarget,
          camYawDeg: -30,
          currentTarget: mid,
          nativeZlHeld: true,
          stickyKeyJustPressed: false,
          dpadLeftEdge: false,
          dpadRightEdge: false,
          rightStickX: 0,
          mouseDx: 0,
          candidates,
          scoring: DEFAULT_SCORING,
          settings: camPosCfg,
        });
        assert.equal(out.consumeRightStick, false);
      }
      assert.equal(out.preferredActor?.key, "right");
    },
  },

  "3-target traversal with distant middle target visits all 3 and never re-locks on empty side, props, out-of-range, or off-screen": {
    fake: true,
    run: async (_game, assert) => {
      const linkPos = { x: 0, y: 0, z: 0 };
      const camPos = { x: 0, y: 2, z: -5.5 };
      const camTarget = { x: 0, y: 1.2, z: 10 };
      const left = fakeActor("left", 4, 5);
      const midFar = fakeActor("midFar", 0, 15);
      const right = fakeActor("right", -4, 5);
      const pot: ActorInfo = { ...fakeActor("pot", -8, 6, 1), type: "Pot", file: "Obj_Tubo" };
      const outOfRange = fakeActor("tooFar", -9, 25);
      const offScreen = fakeActor("offScreen", -14, 1);
      const all = [left, midFar, right, pot, outOfRange, offScreen];

      // From left -> midFar -> right, and back right -> midFar -> left without skipping midFar
      assert.equal(
        pickDirectionalSwitchTarget(linkPos, 0, left, all, 1, 20, DEFAULT_SCORING, camPos, camTarget, 85)?.key,
        "midFar",
      );
      assert.equal(
        pickDirectionalSwitchTarget(linkPos, 0, midFar, all, 1, 20, DEFAULT_SCORING, camPos, camTarget, 85)?.key,
        "right",
      );
      assert.equal(
        pickDirectionalSwitchTarget(linkPos, 0, right, all, -1, 20, DEFAULT_SCORING, camPos, camTarget, 85)?.key,
        "midFar",
      );

      // Flicking right from `right` skips pot, out-of-range, and off-screen -> null and 0 forceReleaseZl
      const ctrl = new DarkSoulsLockController();
      for (let f = 0; f < 4; f++) {
        const out = ctrl.tick({
          nowMs: 1000 + f * 16,
          linkPos,
          camPos,
          camTarget,
          camFovDeg: 85,
          camYawDeg: 0,
          currentTarget: right,
          nativeZlHeld: true,
          stickyKeyJustPressed: false,
          dpadLeftEdge: false,
          dpadRightEdge: false,
          rightStickX: f === 0 ? 0.85 : 0,
          mouseDx: 0,
          candidates: all,
          scoring: DEFAULT_SCORING,
          settings: DS_SETTINGS,
        });
        assert.equal(out.forceReleaseZl, false, "must never re-lock when no valid neighbor exists");
      }

      // Live engine candidates (> maxDistance, e.g. Bongo Bongo 40m / Twinrova 36m arena) remain switchable!
      const bongoEye = fakeActor("bongoEye", 0, 34);
      const bongoHand = fakeActor("bongoHand", -10, 28);
      const engineLive = new Set<string>(["bongoEye", "bongoHand"]);
      assert.equal(
        pickDirectionalSwitchTarget(
          linkPos,
          0,
          bongoEye,
          [bongoEye, bongoHand],
          1,
          22,
          DEFAULT_SCORING,
          camPos,
          camTarget,
          85,
          engineLive,
        )?.key,
        "bongoHand",
      );
    },
  },
} satisfies Tests;
