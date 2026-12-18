import type { Tests } from "longshot/testing";
import { FOLLOW_PRESETS, FollowCameraController, type FollowCameraSettings } from "../src/follow_camera.ts";

const BOTW: FollowCameraSettings = {
  followCameraEnabled: true,
  followPreset: "botw",
  ...FOLLOW_PRESETS.botw,
};

export default {
  "steers behind lateral movement, resists whip when walking toward camera, and yields to manual look": {
    fake: true,
    run: async (_game, assert) => {
      const ctrl = new FollowCameraController();
      const base = {
        dt: 1 / 60,
        camPos: { x: 0, y: 2, z: -5 },
        camTarget: { x: 0, y: 1.5, z: 0 }, // looking toward +z (camYaw = 0)
        isLockedOn: false,
        freeCamera: true,
        stickActive: false,
        mouseDx: 0,
        mouseDy: 0,
        lastManualMs: 5000,
        settings: BOTW,
      };

      // 1. Running perpendicular toward +x (+90 deg) nudges camera yaw positive (+x from +z)
      let nudge = null;
      for (let i = 0; i < 40; i++) {
        nudge = ctrl.step({ ...base, playerVel: { x: 5.0, y: 0, z: 0 } });
      }
      assert.ok(nudge !== null && nudge.yaw > 0.2, `expected positive yaw nudge, got ${JSON.stringify(nudge)}`);

      // 2. Walking straight toward the camera (-z, delta = 180 deg) triggers anti-whip deadzone (null)
      const whip = ctrl.step({ ...base, playerVel: { x: 0, y: 0, z: -5.0 } });
      assert.equal(whip, null, "anti-whip prevents 180-deg flip when walking toward screen");

      // 3. Touching right stick yields immediately and cools down for manualYieldSec
      const yielded = ctrl.step({
        ...base,
        playerVel: { x: 5.0, y: 0, z: 0 },
        stickActive: true,
        lastManualMs: 0,
      });
      assert.equal(yielded, null);

      const cooling = ctrl.step({
        ...base,
        playerVel: { x: 5.0, y: 0, z: 0 },
        stickActive: false,
        lastManualMs: 500, // < 1200ms
      });
      assert.equal(cooling, null);

      // 4. Pauses cleanly during lock-on or slow idle shuffle
      assert.equal(ctrl.step({ ...base, playerVel: { x: 5.0, y: 0, z: 0 }, isLockedOn: true }), null);
      assert.equal(ctrl.step({ ...base, playerVel: { x: 0.2, y: 0, z: 0 } }), null);
    },
  },
} satisfies Tests;
