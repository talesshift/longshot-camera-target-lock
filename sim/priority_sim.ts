import assert from "node:assert/strict";
import {
  DEFAULT_SCORING,
  computeWeightedFactor,
  nativeDistFactor,
  priorityParamsForMode,
  type PriorityMode,
  type ReceiverOwnedModeChoice,
  type ScoringConfig,
} from "../src/scoring.ts";

interface SimTarget {
  readonly name: string;
  readonly category: "Boss" | "Enemy" | "NPC" | "Sign" | "Scarecrow" | "Prop";
  readonly dist3d: number;
  readonly angleDeg: number;
  /** Native [s1, s2] priority band on LockOn clients. */
  readonly s1: number;
  readonly s2: number;
  /** Additive hysteresis bonus `s15` when candidate == current attended actor. */
  readonly isCurrentAttended?: boolean;
  readonly s15Bonus?: number;
  /** Client native radius (from AttentionClientParam .bgyml). */
  readonly nativeRadius: number;
  /** Client native half-angle cone deg. */
  readonly nativeConeDeg: number;
  /** true = exp=True (`receiver_owned == 1`), false = exp=False (`receiver_owned == 0`). */
  readonly receiverOwned: boolean;
  /** Client `PriorityDistanceOffset` (from .bgyml, e.g. BigOcto=10m, GanonLeg=0.5m). */
  readonly priorityDistOffset?: number;
  /** Client `LockOnPriorityMinOffset` (from .bgyml, e.g. BongoRightHand=0.002, Dekubaba=0.05). */
  readonly lockOnMinOffset?: number;
  readonly isLockOn?: boolean;
}

const DEG_TO_RAD = Math.PI / 180;

function applyBossSafeRange(
  nativeRadius: number,
  rangeScale: number,
  maxDistance: number,
  receiverOwned: boolean,
  mode: ReceiverOwnedModeChoice,
): number {
  if (receiverOwned) {
    const s = nativeRadius * rangeScale;
    if (maxDistance > 0) {
      const ceiling = rangeScale >= 1.0 ? Math.max(maxDistance, nativeRadius) : maxDistance;
      return Math.min(s, ceiling);
    }
    return s;
  }
  if (mode === "keep") return nativeRadius;
  if (mode === "expandRange") {
    const effScale = Math.min(1.5, Math.max(1.0, rangeScale));
    const s = nativeRadius * effScale;
    return maxDistance > 0 ? Math.min(s, Math.max(maxDistance, nativeRadius)) : s;
  }
  const s = nativeRadius * rangeScale;
  if (maxDistance > 0) {
    const ceiling = rangeScale >= 1.0 ? Math.max(maxDistance, nativeRadius) : maxDistance;
    return Math.min(s, ceiling);
  }
  return s;
}

function applySafeCone(
  nativeConeDeg: number,
  maxAngle: number,
  receiverOwned: boolean,
  mode: ReceiverOwnedModeChoice,
): number {
  if (receiverOwned) return maxAngle;
  if (mode === "full") return Math.max(nativeConeDeg, maxAngle);
  return nativeConeDeg;
}

function evaluateCandidate(
  t: SimTarget,
  cfg: ScoringConfig,
): {
  readonly eligible: boolean;
  readonly effectiveRadius: number;
  readonly effectiveConeDeg: number;
  readonly multiplyFactor: number;
  readonly finalScore: number;
} {
  const effectiveRadius = applyBossSafeRange(
    t.nativeRadius,
    cfg.rangeScale,
    cfg.maxDistance,
    t.receiverOwned,
    cfg.receiverOwnedMode,
  );
  const effectiveConeDeg = applySafeCone(t.nativeConeDeg, cfg.maxAngle, t.receiverOwned, cfg.receiverOwnedMode);
  const { nativePriorityWeight: alpha, hysteresisScale: beta } = priorityParamsForMode(cfg.priorityMode);
  const isLockOn = t.isLockOn ?? true;

  if (t.dist3d > effectiveRadius) {
    return {
      eligible: false,
      effectiveRadius,
      effectiveConeDeg,
      multiplyFactor: 0,
      finalScore: 0,
    };
  }

  const cosT = Math.cos(t.angleDeg * DEG_TO_RAD);
  const distOffset = t.priorityDistOffset ?? 0;
  // Engine computes native_dist from (dist3d - 2.0 - PriorityDistanceOffset).max(0) before player.attentionScoreWeight
  const natDist = nativeDistFactor(Math.max(0, t.dist3d - distOffset), 2.0);
  const dist2d = t.dist3d; // horizontal projection match for tabletop tests
  const f = computeWeightedFactor(cosT, natDist, dist2d, cfg, true);

  const rawS1 = t.s1 + (t.lockOnMinOffset ?? 0);
  const rawS2 = t.s2;
  const rawS15 = t.isCurrentAttended ? (t.s15Bonus ?? 0.22) : 0;

  let finalScore: number;
  if (isLockOn && (alpha < 1 - 1e-4 || beta < 1 - 1e-4)) {
    if (f <= 0) {
      finalScore = 0;
    } else {
      const span = Math.max(0, rawS2 - rawS1);
      const newS1 = alpha * rawS1;
      const newS2 = newS1 + (1 - alpha) + alpha * span;
      const newS15 = beta * rawS15;
      finalScore = f * (newS2 - newS1) + (newS1 + newS15);
    }
  } else {
    finalScore = f * (rawS2 - rawS1) + (rawS1 + rawS15);
  }

  return {
    eligible: true,
    effectiveRadius,
    effectiveConeDeg,
    multiplyFactor: f,
    finalScore,
  };
}

function rankScene(
  targets: readonly SimTarget[],
  cfg: ScoringConfig,
): { target: SimTarget; score: number; multiply: number; eligible: boolean }[] {
  return targets
    .map((target) => {
      const r = evaluateCandidate(target, cfg);
      return { target, score: r.finalScore, multiply: r.multiplyFactor, eligible: r.eligible };
    })
    .filter((x) => x.eligible && x.score > 0)
    .sort((a, b) => b.score - a.score);
}

const PRESET_JOGO_COMPLETO: ScoringConfig = { ...DEFAULT_SCORING };
const PRESET_GRADIENTE_PURO: ScoringConfig = {
  lineWeight: 0.45,
  distanceWeight: 0.75,
  angleWeight: 0,
  maxAngle: 65,
  rangeScale: 2.0,
  maxDistance: 20,
  priorityMode: "pure",
  receiverOwnedMode: "keep",
};
const PRESET_CLASSICO_SEGURO: ScoringConfig = {
  lineWeight: 0.25,
  distanceWeight: 1.0,
  angleWeight: 0.5,
  maxAngle: 70,
  rangeScale: 1.3,
  maxDistance: 18,
  priorityMode: "native",
  receiverOwnedMode: "keep",
};

interface ScenarioResult {
  readonly id: string;
  readonly name: string;
  readonly checks: string[];
  readonly summary: string;
}

const results: ScenarioResult[] = [];

function runScenario(id: string, name: string, fn: () => { checks: string[]; summary: string }): void {
  const res = fn();
  results.push({ id, name, ...res });
}

// 1. Kokiri Forest (User's screenshot): Kokiri NPC + Sign + Middle Scarecrow + Right Scarecrow
runScenario("1", "Kokiri Forest (NPC + Placa + 2 Espantalhos)", () => {
  const kokiriTargets: SimTarget[] = [
    {
      name: "Npc_Kokiri_Boy",
      category: "NPC",
      dist3d: 6.1,
      angleDeg: 18,
      s1: 0.45,
      s2: 0.90,
      nativeRadius: 3.5, // wait: at 6.1m with 1.8x => 6.3m
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "Obj_SignBoard",
      category: "Sign",
      dist3d: 9.2,
      angleDeg: 22,
      s1: 0.15,
      s2: 0.55,
      nativeRadius: 20.0,
      nativeConeDeg: 180,
      receiverOwned: false,
    },
    {
      name: "Mid_Scarecrow",
      category: "Scarecrow",
      dist3d: 6.5,
      angleDeg: 2,
      s1: 0.05,
      s2: 0.45,
      nativeRadius: 4.0, // with 1.8x => 7.2m
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "Right_Scarecrow",
      category: "Scarecrow",
      dist3d: 3.8,
      angleDeg: 58,
      s1: 0.05,
      s2: 0.45,
      nativeRadius: 4.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
  ];
  const rNative = rankScene(kokiriTargets, { ...PRESET_JOGO_COMPLETO, priorityMode: "native" });
  const rBal = rankScene(kokiriTargets, PRESET_JOGO_COMPLETO);
  const rPure = rankScene(kokiriTargets, PRESET_GRADIENTE_PURO);

  assert.equal(rNative[0].target.name, "Npc_Kokiri_Boy", "Native band gets hijacked by off-center NPC");
  assert.equal(rBal[0].target.name, "Mid_Scarecrow", "Balanced lets center-aimed Scarecrow win");
  assert.equal(rPure[0].target.name, "Mid_Scarecrow", "Pure matches Multiply center target");
  return {
    checks: ["native=Npc_Kokiri_Boy", "balanced=Mid_Scarecrow", "pure=Mid_Scarecrow"],
    summary: `Native=#1 ${rNative[0].target.name} (${rNative[0].score.toFixed(2)}) | Bal=#1 ${rBal[0].target.name} (${rBal[0].score.toFixed(2)}) vs NPC (${rBal[1].score.toFixed(2)}) | Pure=#1 ${rPure[0].target.name}`,
  };
});

// 2. Combat safety vs Sign/NPC nearby + Deliberate Sign aim
runScenario("2", "Combate perto de Placa/NPC vs Mira deliberada na Placa", () => {
  const fightNearSign: SimTarget[] = [
    {
      name: "Enemy_DekuBaba",
      category: "Enemy",
      dist3d: 5.5,
      angleDeg: 14,
      s1: 0.55,
      s2: 1.0,
      nativeRadius: 6.0,
      nativeConeDeg: 180,
      receiverOwned: true,
      lockOnMinOffset: 0.05,
    },
    {
      name: "Obj_SignBoard",
      category: "Sign",
      dist3d: 4.8,
      angleDeg: 10,
      s1: 0.05,
      s2: 0.45,
      nativeRadius: 20.0,
      nativeConeDeg: 180,
      receiverOwned: false,
    },
  ];
  const rFightBal = rankScene(fightNearSign, PRESET_JOGO_COMPLETO);
  const rFightPure = rankScene(fightNearSign, PRESET_GRADIENTE_PURO);
  assert.equal(rFightBal[0].target.name, "Enemy_DekuBaba", "Balanced protects combat over slightly closer sign");
  assert.equal(rFightPure[0].target.name, "Obj_SignBoard", "Pure ignores combat tier & grabs sign mid-fight");

  // Now Link turns directly toward Sign (2 deg) while enemy is off to side (40 deg)
  const aimSign: SimTarget[] = [
    { ...fightNearSign[0], angleDeg: 40 },
    { ...fightNearSign[1], angleDeg: 2 },
  ];
  const rAimSignBal = rankScene(aimSign, PRESET_JOGO_COMPLETO);
  assert.equal(rAimSignBal[0].target.name, "Obj_SignBoard", "Balanced still allows reading sign when aimed straight at it");
  return {
    checks: ["mid-fight balanced=Enemy_DekuBaba", "mid-fight pure=Obj_SignBoard", "center-aim-sign balanced=Obj_SignBoard"],
    summary: `Luta equilibrada: Baba ${rFightBal[0].score.toFixed(2)} > Placa ${rFightBal[1].score.toFixed(2)} | Mirando na placa: ${rAimSignBal[0].target.name} ${rAimSignBal[0].score.toFixed(2)}`,
  };
});

// 3. Bongo Bongo 40m Drum Arena (Boss-Safe Ceiling test)
runScenario("3", "Bongo Bongo (Arena 40m: Olho vs Maos)", () => {
  const bongo: SimTarget[] = [
    {
      name: "BongoBongo_Eye",
      category: "Boss",
      dist3d: 34.0,
      angleDeg: 3,
      s1: 0.65,
      s2: 1.0,
      nativeRadius: 40.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "BongoBongo_RightHand",
      category: "Boss",
      dist3d: 26.0,
      angleDeg: 22,
      s1: 0.65,
      s2: 1.0,
      nativeRadius: 40.0,
      nativeConeDeg: 180,
      receiverOwned: true,
      lockOnMinOffset: 0.002,
    },
  ];
  const evEye = evaluateCandidate(bongo[0], PRESET_JOGO_COMPLETO);
  assert.equal(evEye.eligible, true, "Boss-safe ceiling must keep Bongo Bongo 40m reachable (not truncated to 22m!)");
  assert.equal(evEye.effectiveRadius, 40.0);
  const ranked = rankScene(bongo, PRESET_JOGO_COMPLETO);
  assert.equal(ranked[0].target.name, "BongoBongo_Eye", "Center aim picks Bongo Eye at 34m cleanly over off-axis Hand");
  return {
    checks: ["40m preserved", "Eye at 34m > Hand at 26m"],
    summary: `Raio efetivo=${evEye.effectiveRadius}m | #1=${ranked[0].target.name} (${ranked[0].score.toFixed(3)}) vs Hand (${ranked[1].score.toFixed(3)})`,
  };
});

// 4. Twinrova 36m Platform Arena
runScenario("4", "Twinrova (Arena 36m: Koume vs Kotake)", () => {
  const twin: SimTarget[] = [
    {
      name: "Twinrova_Kotake",
      category: "Boss",
      dist3d: 30.0,
      angleDeg: 4,
      s1: 0.65,
      s2: 1.0,
      nativeRadius: 36.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "Twinrova_Koume",
      category: "Boss",
      dist3d: 24.0,
      angleDeg: 28,
      s1: 0.65,
      s2: 1.0,
      nativeRadius: 36.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
  ];
  const ranked = rankScene(twin, PRESET_JOGO_COMPLETO);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].target.name, "Twinrova_Kotake");
  return {
    checks: ["36m preserved", "Kotake 30m reachable"],
    summary: `#1=${ranked[0].target.name} (${ranked[0].score.toFixed(3)}), #2=${ranked[1].target.name} (${ranked[1].score.toFixed(3)})`,
  };
});

// 5. Ganon Final Battle (Ganon_LockOn 145 deg exp=False)
runScenario("5", "Ganon Final (Cone proprio 145° exp=False)", () => {
  const ganon: SimTarget = {
    name: "Ganon_LockOn",
    category: "Boss",
    dist3d: 14.0,
    angleDeg: 85, // dodging sideways behind legs inside Ganon's 145° cone
    s1: 0.65,
    s2: 1.0,
    nativeRadius: 20.0,
    nativeConeDeg: 145.0,
    receiverOwned: false,
    priorityDistOffset: 0.5,
  };
  const keepEv = evaluateCandidate(ganon, PRESET_JOGO_COMPLETO);
  const fullNarrowEv = evaluateCandidate(ganon, {
    ...PRESET_JOGO_COMPLETO,
    maxAngle: 45,
    receiverOwnedMode: "full",
  });
  assert.equal(keepEv.effectiveConeDeg, 145.0);
  assert.equal(fullNarrowEv.effectiveConeDeg, 145.0, "Even full mode must NEVER shrink Ganon 145° down to 45°");
  return {
    checks: ["keep cone=145°", "full never shrinks below 145°"],
    summary: `Cone efetivo: keep=${keepEv.effectiveConeDeg}°, full(maxAngle=45)=${fullNarrowEv.effectiveConeDeg}°`,
  };
});

// 6. Dead Hand (Head vs Grabbing Hand)
runScenario("6", "Dead Hand (Cabeca vs Mao agarradora)", () => {
  const deadHand: SimTarget[] = [
    {
      name: "DeadHand_Body",
      category: "Boss",
      dist3d: 8.5,
      angleDeg: 4,
      s1: 0.6,
      s2: 1.0,
      nativeRadius: 12.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "DeadHand_Hand",
      category: "Enemy",
      dist3d: 4.0,
      angleDeg: 35,
      s1: 0.6,
      s2: 1.0,
      nativeRadius: 8.0,
      nativeConeDeg: 180,
      receiverOwned: true,
      lockOnMinOffset: 0.012,
    },
  ];
  const rNative = rankScene(deadHand, { ...PRESET_JOGO_COMPLETO, priorityMode: "native" });
  const rBal = rankScene(deadHand, PRESET_JOGO_COMPLETO);
  assert.equal(rBal[0].target.name, "DeadHand_Body");
  return {
    checks: ["balanced aims at DeadHand_Body", `native picked ${rNative[0].target.name}`],
    summary: `Native=${rNative[0].target.name} vs Balanced=${rBal[0].target.name} (${rBal[0].score.toFixed(2)})`,
  };
});

// 7. Big Octo (PriorityDistanceOffset = 10.0m)
runScenario("7", "Big Octo (PriorityDistanceOffset = 10.0m)", () => {
  const octoWithOffset: SimTarget = {
    name: "BigOcto_Body",
    category: "Boss",
    dist3d: 12.0,
    angleDeg: 10,
    s1: 0.6,
    s2: 1.0,
    nativeRadius: 16.0,
    nativeConeDeg: 180,
    receiverOwned: true,
    priorityDistOffset: 10.0,
  };
  const octoNoOffset: SimTarget = { ...octoWithOffset, priorityDistOffset: 0 };
  const evWith = evaluateCandidate(octoWithOffset, PRESET_JOGO_COMPLETO);
  const evWithout = evaluateCandidate(octoNoOffset, PRESET_JOGO_COMPLETO);
  assert.ok(evWith.finalScore > evWithout.finalScore, "BigOcto PriorityDistanceOffset=10m preserved via native_dist");
  return {
    checks: ["PriorityDistanceOffset preserved"],
    summary: `Score com offset 10m=${evWith.finalScore.toFixed(3)} vs sem offset=${evWithout.finalScore.toFixed(3)}`,
  };
});

// 8. Shop counter & Sign backside safety (exp=False)
runScenario("8", "Balcao de Loja / Placa por tras / King Zora (exp=False)", () => {
  const shopkeeper: SimTarget = {
    name: "NpcShop_Counter",
    category: "NPC",
    dist3d: 3.5,
    angleDeg: 0,
    s1: 0.4,
    s2: 0.8,
    nativeRadius: 3.5,
    nativeConeDeg: 45,
    receiverOwned: false,
  };
  const evKeep = evaluateCandidate(shopkeeper, PRESET_JOGO_COMPLETO);
  const evExpand = evaluateCandidate(shopkeeper, { ...PRESET_JOGO_COMPLETO, receiverOwnedMode: "expandRange" });
  assert.equal(evKeep.effectiveRadius, 3.5);
  assert.equal(evKeep.effectiveConeDeg, 45);
  assert.equal(evExpand.effectiveRadius, 3.5 * 1.5);
  assert.equal(evExpand.effectiveConeDeg, 45, "expandRange keeps actor-owned 45° shop cone intact");
  return {
    checks: ["keep preserves 3.5m/45°", "expandRange grows radius to 5.25m, keeps 45° cone"],
    summary: `Keep=${evKeep.effectiveRadius}m/${evKeep.effectiveConeDeg}° | Expand=${evExpand.effectiveRadius.toFixed(2)}m/${evExpand.effectiveConeDeg}°`,
  };
});

// 9. Out-of-cone high-tier steal prevention
runScenario("9", "Inimigo fora do cone (75° > 60°) nao rouba mira de alvo no centro", () => {
  const mixed: SimTarget[] = [
    {
      name: "Side_Stalfos_OutCone",
      category: "Enemy",
      dist3d: 3.0,
      angleDeg: 75,
      s1: 0.7,
      s2: 1.0,
      nativeRadius: 8.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "Center_Scarecrow",
      category: "Scarecrow",
      dist3d: 7.0,
      angleDeg: 5,
      s1: 0.05,
      s2: 0.45,
      nativeRadius: 4.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
  ];
  const ranked = rankScene(mixed, PRESET_JOGO_COMPLETO);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].target.name, "Center_Scarecrow", "Out-of-cone high-tier enemy scores 0 and never steals lock");
  return {
    checks: ["out-of-cone score=0", "Center_Scarecrow wins"],
    summary: `Elegiveis=${ranked.length}/2 -> #1 ${ranked[0].target.name} (${ranked[0].score.toFixed(3)})`,
  };
});

// 10. Non-LockOn (A) Talk / Ocarina triggers stay untouched
runScenario("10", "Acoes (A) / Ocarina (AttentionType != LockOn) preservadas", () => {
  const ocarinaTrigger: SimTarget = {
    name: "TimeBlock_OcarinaZone",
    category: "Prop",
    dist3d: 4.0,
    angleDeg: 80,
    s1: 0.85,
    s2: 0.95,
    nativeRadius: 4.0,
    nativeConeDeg: 180,
    receiverOwned: false,
    isLockOn: false,
  };
  const ev = evaluateCandidate(ocarinaTrigger, PRESET_GRADIENTE_PURO);
  assert.ok(ev.finalScore >= 0.85, "Non-LockOn action keeps its native [s1, s2] band even in Pure Multiply mode");
  return {
    checks: ["non-LockOn [s1,s2] untouched"],
    summary: `Score TimeBlock (isLockOn=false) no modo Puro=${ev.finalScore.toFixed(3)} (>=0.85)`,
  };
});

// 11. Hysteresis anti-jitter stability vs deliberate sweep
runScenario("11", "Estabilidade de histerese s15 (anti-tremor vs troca intencional)", () => {
  const makePair = (jitterDeg: number): SimTarget[] => [
    {
      name: "Enemy_Left",
      category: "Enemy",
      dist3d: 7.0,
      angleDeg: 15 - jitterDeg,
      s1: 0.55,
      s2: 1.0,
      isCurrentAttended: true,
      s15Bonus: 0.22,
      nativeRadius: 8.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
    {
      name: "Enemy_Right",
      category: "Enemy",
      dist3d: 7.0,
      angleDeg: 15 + jitterDeg,
      s1: 0.55,
      s2: 1.0,
      isCurrentAttended: false,
      nativeRadius: 8.0,
      nativeConeDeg: 180,
      receiverOwned: true,
    },
  ];
  // Small +1 deg camera micro-jitter toward Enemy_Right:
  const pureFlips = rankScene(makePair(-1.0), PRESET_GRADIENTE_PURO)[0].target.name;
  const balHolds = rankScene(makePair(-1.0), PRESET_JOGO_COMPLETO)[0].target.name;
  assert.equal(pureFlips, "Enemy_Right", "Pure (hysteresis=0) flips immediately on 1 deg micro-jitter");
  assert.equal(balHolds, "Enemy_Left", "Balanced (hysteresis=0.35) resists micro-jitter cleanly");

  // Deliberate sweep aiming straight at Enemy_Right (3 deg vs 27 deg):
  const sweep: SimTarget[] = [
    { ...makePair(0)[0], angleDeg: 27 },
    { ...makePair(0)[1], angleDeg: 3 },
  ];
  const balSwitches = rankScene(sweep, PRESET_JOGO_COMPLETO)[0].target.name;
  assert.equal(balSwitches, "Enemy_Right", "Balanced still switches decisively on deliberate aim sweep");
  return {
    checks: ["1° jitter: balanced holds Left", "pure flips on 1°", "sweep: balanced switches Right"],
    summary: `Jitter 1°: Puro->${pureFlips}, Bal->${balHolds} | Sweep 27°->3°: Bal->${balSwitches}`,
  };
});

// Sweep parameter comparison summary (Preset comparison matrix)
console.log("=== OoT3D Priority & Progression Simulation Report ===");
for (const r of results) {
  console.log(`[PASS] #${r.id.padStart(2, "0")} ${r.name}`);
  console.log(`       ${r.summary}`);
}
console.log(`\nALL ${results.length} priority simulation scenarios PASSED.`);
