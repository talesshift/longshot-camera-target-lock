import type { FakeGame, Tests } from "longshot/testing";

function setCameraLooking(game: FakeGame, yawDeg: number, pitchDeg = 0): void {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const cp = Math.cos(pitch);
  game.camera.set({
    position: { x: 0, y: 2, z: 0 },
    target: {
      x: Math.sin(yaw) * cp * 10,
      y: 2 + Math.sin(pitch) * 10,
      z: Math.cos(yaw) * cp * 10,
    },
  });
}

function angularDiff(a: number, b: number): number {
  let d = ((a - b + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return Math.abs(d);
}

export default {
  "aligns attention direction with horizontal camera yaw across cardinal angles": {
    fake: true,
    run: async (game, assert) => {
      game.enterMap("test-field").setPlayer({ position: { x: 0, y: 0, z: 0 } });
      for (const yaw of [0, 90, -90, 180, -45]) {
        setCameraLooking(game, yaw);
        await game.frames(2);
        assert.notEqual(game.attentionDirection, null, `expected direction for yaw=${yaw}`);
        assert.ok(
          angularDiff(game.attentionDirection!, yaw) < 0.05,
          `expected yaw ~${yaw}, got ${game.attentionDirection}`,
        );
      }
    },
  },

  "clears while locked on by default and keeps updating when keepDuringLockOn is enabled": {
    fake: true,
    run: async (game, assert) => {
      game.enterMap("test-field").setPlayer({ position: { x: 0, y: 0, z: 0 } });
      game.setActor("baba", { type: "Enemy", file: "Enemy_DekuBaba", position: { x: 3, y: 0, z: 0 } });
      setCameraLooking(game, 90);
      await game.frames(2);
      assert.ok(angularDiff(game.attentionDirection!, 90) < 0.05);

      game.setTarget("baba");
      setCameraLooking(game, -135);
      await game.frames(2);
      assert.equal(game.attentionDirection, null, "cleared while locked on by default");

      game.setSetting("keepDuringLockOn", true);
      await game.frames(2);
      assert.notEqual(game.attentionDirection, null);
      assert.ok(angularDiff(game.attentionDirection!, -135) < 0.05, "tracks camera during lock-on when enabled");

      game.setTarget(null);
      game.setSetting("keepDuringLockOn", false);
      await game.frames(2);
      assert.ok(angularDiff(game.attentionDirection!, -135) < 0.05, "active again once lock-on ends");
    },
  },

  "clears cleanly when camera looks straight down, player is absent, or mod is disabled": {
    fake: true,
    run: async (game, assert) => {
      game.enterMap("test-field").setPlayer({ position: { x: 0, y: 0, z: 0 } });
      setCameraLooking(game, 60);
      await game.frames(2);
      assert.ok(angularDiff(game.attentionDirection!, 60) < 0.05);

      // Straight-down camera (zero horizontal vector) steps aside cleanly.
      game.camera.set({ position: { x: 0, y: 10, z: 0 }, target: { x: 0, y: 0, z: 0 } });
      await game.frames(2);
      assert.equal(game.attentionDirection, null, "straight-down camera clears direction");

      setCameraLooking(game, 60);
      await game.frames(2);
      assert.ok(angularDiff(game.attentionDirection!, 60) < 0.05);

      // Disabled toggle clears immediately.
      game.setSetting("enabled", false);
      await game.frames(2);
      assert.equal(game.attentionDirection, null, "disabled setting clears direction");

      game.setSetting("enabled", true);
      await game.frames(2);
      assert.ok(angularDiff(game.attentionDirection!, 60) < 0.05);

      // Paused / non-play state (no player.state()) clears direction.
      game.setState({ mode: "paused" });
      await game.frames(2);
      assert.equal(game.attentionDirection, null, "paused state clears direction");
    },
  },
} satisfies Tests;
