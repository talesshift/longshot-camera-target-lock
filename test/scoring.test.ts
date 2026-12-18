import type { Tests } from "longshot/testing";
import {
  DEFAULT_SCORING,
  heatColor,
  isoContourPoints,
  isTargetableCandidate,
  nativeAngleFactor,
  nativeDistFactor,
  orderOverlayCandidates,
  priorityParamsForMode,
  projectToScreen,
  scorePoint,
} from "../src/scoring.ts";

export default {
  "middle farther target beats closer side target with Multiply corridor gradient": {
    fake: true,
    run: async (_game, assert) => {
      // Simulate user's exact scenario: 3 targets, middle target is 12m straight ahead,
      // side targets are 4m at +/-35 degrees.
      const camYaw = 0;
      const midAngle = 0;
      const midDist = 12;
      const sideAngle = 35;
      const sideDist = 4;

      // Native OoT score: angleFactor * distFactor
      const nativeMid = nativeAngleFactor(midAngle) * nativeDistFactor(midDist);
      const nativeSide = nativeAngleFactor(sideAngle) * nativeDistFactor(sideDist);
      assert.ok(nativeSide > nativeMid, `expected native side (${nativeSide}) > mid (${nativeMid})`);

      // Multiply gradient (Radial x Center-Line x ConeBlend): distant straight-ahead target beats closer side target
      const mid = scorePoint(0, 0, midDist, camYaw, DEFAULT_SCORING);
      const side = scorePoint(
        Math.sin((sideAngle * Math.PI) / 180) * sideDist,
        0,
        Math.cos((sideAngle * Math.PI) / 180) * sideDist,
        camYaw,
        DEFAULT_SCORING,
      );
      assert.ok(mid.score > side.score, `expected tuned mid (${mid.score}) > side (${side.score})`);

      // Outside maxAngle scores 0 during initial lock-on (`enforceCone=true`),
      // while remaining ranked during lock-on target switching (`enforceCone=false`).
      const outLocked = scorePoint(6, 0, 0, camYaw, DEFAULT_SCORING, 2.0, true); // 90 deg > 60 deg
      assert.equal(outLocked.inCone, false);
      assert.equal(outLocked.score, 0);

      const outSwitch = scorePoint(6, 0, 0, camYaw, DEFAULT_SCORING, 2.0, false);
      assert.ok(outSwitch.score > 0, "off-cone target keeps nonzero priority for switching");

      // Pure reference-image mode (angleWeight=0, enforceCone=false) forms a symmetric radial halo behind Link:
      const pureRef = { ...DEFAULT_SCORING, angleWeight: 0 };
      const backLeft = scorePoint(3, 0, -4, camYaw, pureRef, 2.0, false);
      const backRight = scorePoint(-3, 0, -4, camYaw, pureRef, 2.0, false);
      const backStraight = scorePoint(0, 0, -5, camYaw, pureRef, 2.0, false);
      assert.ok(Math.abs(backLeft.score - backStraight.score) < 1e-6);
      assert.ok(Math.abs(backRight.score - backStraight.score) < 1e-6);
    },
  },

  "heatColor maps 0..1 into valid #rrggbbaa gradient stops": {
    fake: true,
    run: async (_game, assert) => {
      const low = heatColor(0, 180);
      const high = heatColor(1, 240);
      assert.match(low, /^#[0-9a-f]{8}$/);
      assert.match(high, /^#[0-9a-f]{8}$/);
      assert.notEqual(low, high);
    },
  },

  "360-degree isoContourPoints matches scorePoint(d, theta) = level along full loop": {
    fake: true,
    run: async (_game, assert) => {
      const level = 0.5;
      const pts = isoContourPoints(level, DEFAULT_SCORING, 20, 48);
      assert.ok(pts.length >= 24, "360 contour should have full loop samples");
      const front = pts.reduce((a, b) => (Math.abs(a.angleDeg) < Math.abs(b.angleDeg) ? a : b));
      const back = pts.reduce((a, b) => (Math.abs(a.angleDeg) > Math.abs(b.angleDeg) ? a : b));
      assert.ok(front.dist > back.dist * 1.5, `corridor front (${front.dist}m) stretches farther than radial back (${back.dist}m)`);

      for (const pt of pts) {
        if (pt.dist > 0.30 && pt.dist < DEFAULT_SCORING.maxDistance - 0.01) {
          const rad = (pt.angleDeg * Math.PI) / 180;
          const ev = scorePoint(Math.sin(rad) * pt.dist, 0, Math.cos(rad) * pt.dist, 0, DEFAULT_SCORING, 2.0, false);
          assert.ok(Math.abs(ev.score - level) < 0.025, `expected score ~${level}, got ${ev.score} at d=${pt.dist}, a=${pt.angleDeg}`);
        }
      }

      // projectToScreen verifies right-handed screen X (+ = screen right when looking +z)
      const camPos = { x: 0, y: 2, z: -5 };
      const camTarget = { x: 0, y: 1.5, z: 5 };
      const pr = projectToScreen(camPos, camTarget, 55, { x: -3, y: 1, z: 5 });
      const pl = projectToScreen(camPos, camTarget, 55, { x: 3, y: 1, z: 5 });
      assert.ok(pr.onScreen && pr.ndcX > 0.1, "screen-right (-x) should project to positive ndcX");
      assert.ok(pl.onScreen && pl.ndcX < -0.1, "screen-left (+x) should project to negative ndcX");

      // Priority mode parameter mapping
      assert.deepEqual(priorityParamsForMode("balanced"), { nativePriorityWeight: 0.25, hysteresisScale: 0.35 });
      assert.deepEqual(priorityParamsForMode("native"), { nativePriorityWeight: 1.0, hysteresisScale: 1.0 });
      assert.deepEqual(priorityParamsForMode("aim_hysteresis"), { nativePriorityWeight: 0.0, hysteresisScale: 0.25 });
      assert.deepEqual(priorityParamsForMode("pure"), { nativePriorityWeight: 0.0, hysteresisScale: 0.0 });

      // Overlay candidate ranking & live boss-arena (> maxDistance) engine candidate acceptance
      const dummyActor = (key: string, x: number, z: number) => ({
        actor: {} as never,
        key,
        type: "Enemy",
        file: "Enemy_DungeonBoss_BongoBongo",
        position: { x, y: 0, z },
        life: 10,
        maxLife: 10,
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
      });
      const bongoFar = dummyActor("bongo", 0, 34);
      const nearMob = dummyActor("near", 1, 5);
      const extraKeys = new Set<string>(["bongo"]);
      assert.equal(isTargetableCandidate(bongoFar, 22, { x: 0, y: 0, z: 0 }), false);
      assert.equal(isTargetableCandidate(bongoFar, 22, { x: 0, y: 0, z: 0 }, extraKeys), true);

      const mulRanked = [
        { actor: nearMob, position: nearMob.position!, yawDeg: 11, score: 0.85, angleDeg: 11, dist3d: 5.1, dist2d: 5.1 },
        { actor: bongoFar, position: bongoFar.position!, yawDeg: 0, score: 0.27, angleDeg: 0, dist3d: 34, dist2d: 34 },
      ];
      const byEngine = orderOverlayCandidates(mulRanked, [bongoFar, nearMob], "engine");
      assert.equal(byEngine[0].actor.key, "bongo");
      assert.equal(byEngine[0].multiplyRank, 2);
      assert.equal(byEngine[0].engineRank, 1);

      const byMultiply = orderOverlayCandidates(mulRanked, [bongoFar, nearMob], "multiply");
      assert.equal(byMultiply[0].actor.key, "near");
      assert.equal(byMultiply[1].engineRank, 1);
    },
  },
} satisfies Tests;
