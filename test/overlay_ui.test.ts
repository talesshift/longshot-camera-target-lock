import type { Tests } from "longshot/testing";

export default {
  "applies scoring weights to game, auto-suppresses follow centering, and nudges camera on lateral movement": {
    fake: true,
    run: async (game, assert) => {
      game.grant("camera.write", "input.read", "input.write", "gfx.world", "ui.window");
      game.enterMap("test-field").setPlayer({
        position: { x: 0, y: 0, z: 0 },
      });
      game.camera.set({ position: { x: 0, y: 2, z: -5 }, target: { x: 0, y: 1.5, z: 0 } });
      game.camera.setLookDelta({
        mouseDx: 0,
        mouseDy: 0,
        stickActive: false,
        freeCamera: true,
        lastManualMs: 5000,
      });

      for (let i = 1; i <= 12; i++) {
        game.setPlayer({ position: { x: i * 0.1, y: 0, z: 0 } });
        await game.frames(1);
      }

      // Attention scoring applied from Jogo Completo defaults:
      // lineWeight=0.40, distanceWeight=0.70, angleWeight=0.25, maxAngle=60, rangeScale=1.8, maxDistance=22,
      // priorityMode="balanced" (0.25 / 0.35), receiverOwnedMode="keep"
      assert.notEqual(game.attentionScoring, null);
      assert.ok(Math.abs(game.attentionScoring!.lineWeight - 0.40) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.distanceWeight - 0.70) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.angleWeight - 0.25) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.maxAngle - 60) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.rangeScale - 1.8) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.maxDistance - 22) < 1e-3);
      assert.ok(Math.abs((game.attentionScoring as { nativePriorityWeight: number }).nativePriorityWeight - 0.25) < 1e-3);
      assert.ok(Math.abs((game.attentionScoring as { hysteresisScale: number }).hysteresisScale - 0.35) < 1e-3);
      assert.equal((game.attentionScoring as { receiverOwnedMode: string }).receiverOwnedMode, "keep");

      // Updating sliders and priority/receiverOwned choices updates live attention scoring immediately
      game.setSetting("lineWeight", 0.8);
      game.setSetting("angleWeight", 4.0);
      game.setSetting("maxAngle", 45);
      game.setSetting("rangeScale", 2.5);
      game.setSetting("maxDistance", 28);
      game.setSetting("priorityMode", 3); // Gradiente puro -> 0.0 / 0.0
      game.setSetting("receiverOwnedMode", 2); // Aplicado a zonas proprias -> "full"
      await game.frames(2);
      assert.ok(Math.abs(game.attentionScoring!.lineWeight - 0.8) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.angleWeight - 4.0) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.maxAngle - 45) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.rangeScale - 2.5) < 1e-3);
      assert.ok(Math.abs(game.attentionScoring!.maxDistance - 28) < 1e-3);
      assert.ok(Math.abs((game.attentionScoring as { nativePriorityWeight: number }).nativePriorityWeight - 0.0) < 1e-3);
      assert.ok(Math.abs((game.attentionScoring as { hysteresisScale: number }).hysteresisScale - 0.0) < 1e-3);
      assert.equal((game.attentionScoring as { receiverOwnedMode: string }).receiverOwnedMode, "full");

      // Native auto-centering suppressed while BotW follow camera is active (#4786 autoTurn or legacy suppressAutoCenter)
      const camAny = game.camera as Record<string, unknown>;
      if ("autoTurn" in camAny) {
        assert.equal(camAny.autoTurn, false);
      } else {
        assert.equal(camAny.autoCenterSuppressed, true);
      }
      assert.ok(game.camera.nudges.length > 0, "follow camera nudged laterally moving Link");

      // Turning off follow camera releases auto-turn suppression cleanly
      game.setSetting("followCameraEnabled", false);
      await game.frames(2);
      if ("autoTurn" in camAny) {
        assert.equal(camAny.autoTurn, true);
      } else {
        assert.equal(camAny.autoCenterSuppressed, false);
      }

      // Locking onto a target widens native maxAngle to 180 for on-screen switching and suppresses lock-on camera look
      // (#4388 input.pad.transform or legacy suppressLockOnLook), then restores user maxAngle (45) and releases cleanly!
      game.setActor("baba", { type: "Enemy_DekuBaba", file: "En_Bb", position: { x: 0, y: 0, z: 6 }, life: 4 });
      await game.frames(1);
      game.setTarget("baba");
      await game.frames(2);
      const readsLocked = game.input.gameReads as Record<string, unknown>;
      if ("transform" in readsLocked) {
        const tf = readsLocked.transform as { mouse: { x: number; y: number } } | null;
        assert.notEqual(tf, null, "pad.transform active during lock-on");
        assert.deepEqual(tf!.mouse, { x: 0, y: 0 });
      } else {
        assert.equal(camAny.lockOnLookSuppressed, true);
      }
      assert.ok(Math.abs(game.attentionScoring!.maxAngle - 180) < 1e-3, "widened native cone to 180 while locked on");

      game.setSetting("lockCameraDuringLockOn", false);
      await game.frames(2);
      const readsUnlocked = game.input.gameReads as Record<string, unknown>;
      if ("transform" in readsUnlocked) {
        assert.equal(readsUnlocked.transform, null, "pad.transform released when lockCameraDuringLockOn is off");
      } else {
        assert.equal(camAny.lockOnLookSuppressed, false);
      }

      game.setTarget(null);
      await game.frames(2);
      assert.ok(Math.abs(game.attentionScoring!.maxAngle - 45) < 1e-3, "restored user initial cone maxAngle after unlock");
    },
  },

  "allocates 0 world shapes when overlay hidden and creates bounded heatmap pool when enabled": {
    fake: true,
    run: async (game, assert) => {
      game.grant("camera.write", "input.read", "input.write", "gfx.world", "ui.window");
      game.enterMap("test-field").setPlayer({ position: { x: 0, y: 0, z: 0 } });
      game.setActor("e1", { type: "Enemy_DekuBaba", file: "En_Bb", position: { x: 0, y: 0, z: 8 }, life: 4 });
      game.camera.set({ position: { x: 0, y: 2, z: -5 }, target: { x: 0, y: 1.5, z: 0 } });
      await game.frames(2);

      // Hidden by default -> zero shapes allocated
      assert.equal(game.gfx.world.shapes.length, 0);

      // Turn on 3D overlay -> cone wireframe + arc + circles + 10*48 iso-contour lines + 12 labels (0 square heatmap dots!)
      game.setSetting("showOverlay", true);
      await game.frames(2);
      const nonTextBillboards = game.gfx.world.shapes.filter((s) => s.kind === "billboard" && !s.text);
      assert.equal(nonTextBillboards.length, 0, "no ugly square heatmap billboards should exist");
      assert.ok(game.gfx.world.shapes.length > 480 && game.gfx.world.shapes.length <= 540,
        `unexpected iso-contour pool size: ${game.gfx.world.shapes.length}`);

      // Turning overlay off releases all shapes back to 0
      game.setSetting("showOverlay", false);
      await game.frames(2);
      assert.equal(game.gfx.world.shapes.length, 0);
    },
  },

  "pressing F7 toggles the live tuning window without faults": {
    fake: true,
    run: async (game, assert) => {
      game.grant("camera.write", "input.read", "input.write", "gfx.world", "ui.window");
      game.enterMap("test-field").setPlayer({ position: { x: 0, y: 0, z: 0 } });
      await game.frames(2);

      game.input.holdKey("F7");
      await game.frames(1);
      game.input.releaseKey("F7");
      await game.frames(2);
      assert.equal(game.faults.length, 0, JSON.stringify(game.faults));
    },
  },
} satisfies Tests;
