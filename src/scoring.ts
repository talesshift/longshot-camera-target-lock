import type { ActorInfo, Vec3 } from "longshot";

export type PriorityMode = "balanced" | "native" | "aim_hysteresis" | "pure";
export type ReceiverOwnedModeChoice = "keep" | "expandRange" | "full";
export type OverlayRankMode = "engine" | "multiply";

export interface ScoringConfig {
  readonly lineWeight: number;
  readonly distanceWeight: number;
  readonly angleWeight: number;
  readonly maxAngle: number;
  readonly rangeScale: number;
  readonly maxDistance: number;
  readonly priorityMode: PriorityMode;
  readonly receiverOwnedMode: ReceiverOwnedModeChoice;
}

export const DEFAULT_SCORING: ScoringConfig = {
  lineWeight: 0.40,
  distanceWeight: 0.70,
  angleWeight: 0.25,
  maxAngle: 60,
  rangeScale: 1.8,
  maxDistance: 22,
  priorityMode: "balanced",
  receiverOwnedMode: "keep",
};

export function priorityModeFromChoice(idx: number): PriorityMode {
  switch (idx) {
    case 1:
      return "native";
    case 2:
      return "aim_hysteresis";
    case 3:
      return "pure";
    default:
      return "balanced";
  }
}

export function priorityParamsForMode(mode: PriorityMode): {
  readonly nativePriorityWeight: number;
  readonly hysteresisScale: number;
} {
  switch (mode) {
    case "native":
      return { nativePriorityWeight: 1.0, hysteresisScale: 1.0 };
    case "aim_hysteresis":
      return { nativePriorityWeight: 0.0, hysteresisScale: 0.25 };
    case "pure":
      return { nativePriorityWeight: 0.0, hysteresisScale: 0.0 };
    case "balanced":
    default:
      return { nativePriorityWeight: 0.25, hysteresisScale: 0.35 };
  }
}

export function receiverOwnedModeFromChoice(idx: number): ReceiverOwnedModeChoice {
  switch (idx) {
    case 1:
      return "expandRange";
    case 2:
      return "full";
    default:
      return "keep";
  }
}

export function overlayRankModeFromChoice(idx: number): OverlayRankMode {
  return idx === 1 ? "multiply" : "engine";
}

export interface PointScore {
  readonly score: number;
  readonly angleDeg: number;
  readonly dist3d: number;
  readonly dist2d: number;
  readonly inCone: boolean;
}

export interface ScoredCandidate {
  readonly actor: ActorInfo;
  readonly position: Vec3;
  readonly yawDeg: number;
  readonly score: number;
  readonly angleDeg: number;
  readonly dist3d: number;
  readonly dist2d: number;
  readonly multiplyRank?: number;
  readonly engineRank?: number | null;
}

export interface IsoContourSample {
  readonly angleDeg: number;
  readonly dist: number;
}

export interface ScreenProjection {
  readonly inFront: boolean;
  readonly onScreen: boolean;
  readonly ndcX: number;
  readonly ndcY: number;
  readonly depth: number;
  readonly screenAngleDeg: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_MIN_RANGE_M = 2.0;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrap180(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

/**
 * Native distance decay from `f_807a9200`: `2 ^ (-0.1 * max(0, dist3d - minRange))`.
 */
export function nativeDistFactor(dist3d: number, minRange = DEFAULT_MIN_RANGE_M): number {
  const excess = Math.max(0, dist3d - minRange);
  return Math.pow(2, -0.1 * excess);
}

/**
 * Native angle factor from `f_807a9200`: `(0.45 * cos(theta) + 0.55) ^ 0.1`.
 */
export function nativeAngleFactor(angleDeg: number): number {
  const cos = Math.cos(angleDeg * DEG_TO_RAD);
  return Math.pow(clamp(0.45 * cos + 0.55, 0, 1), 0.1);
}

/**
 * Exact shared Multiply formula matching Rust `game_core::player::compute_attention_score_factor`:
 * `Radial(dist3d) * CenterLine(d_ray) * AngleBlend(cosTheta)`.
 */
export function computeWeightedFactor(
  cosTheta: number,
  nativeDist: number,
  dist2d: number,
  cfg: ScoringConfig,
  enforceCone = true,
): number {
  const c = clamp(cosTheta, -1, 1);
  const thetaDeg = Math.acos(c) * RAD_TO_DEG;
  if (enforceCone && thetaDeg > cfg.maxAngle) {
    return 0;
  }
  const d2 = Number.isFinite(dist2d) && dist2d >= 0 ? dist2d : 0;
  const sinTheta = Math.sqrt(Math.max(0, 1 - c * c));
  const dRay = c >= 0 ? d2 * sinTheta : d2;
  const lineTerm = Math.pow(2, -cfg.lineWeight * dRay);
  const angleTerm = Math.pow(clamp(0.5 * (1 + c), 0, 1), cfg.angleWeight);
  const distTerm = Math.pow(clamp(nativeDist, 0, 1), cfg.distanceWeight);
  return clamp(distTerm * lineTerm * angleTerm, 0, 1);
}

/**
 * Evaluates a world offset `(dx, dy, dz)` relative to Link against `aimYawDeg`.
 * Note: For `enforceCone = true` outside `maxAngle`, `score = 0` for initial lock-on;
 * while switching targets (`enforceCone = false`), full 360 gradient priority is used.
 */
export function scorePoint(
  dx: number,
  dy: number,
  dz: number,
  aimYawDeg: number,
  cfg: ScoringConfig,
  minRange = DEFAULT_MIN_RANGE_M,
  enforceCone = true,
): PointScore {
  const dist2d = Math.hypot(dx, dz);
  const dist3d = Math.hypot(dist2d, dy);
  if (dist2d < 1e-4) {
    return { score: 1, angleDeg: 0, dist3d, dist2d, inCone: true };
  }
  const aimRad = aimYawDeg * DEG_TO_RAD;
  const fx = Math.sin(aimRad);
  const fz = Math.cos(aimRad);
  const cosTheta = clamp((dx * fx + dz * fz) / dist2d, -1, 1);
  const angleDeg = Math.acos(cosTheta) * RAD_TO_DEG;
  const inCone = angleDeg <= cfg.maxAngle;
  const score = computeWeightedFactor(cosTheta, nativeDistFactor(dist3d, minRange), dist2d, cfg, enforceCone);
  return { score, angleDeg, dist3d, dist2d, inCone };
}

/**
 * Solves `S(dist, theta) = level` analytically across all 360 degrees `[-180, +180]`,
 * producing smooth closed iso-priority curves matching the Radial x Center-Line gradient:
 * - Elongated teardrop corridor along the forward aim ray (`theta ~ 0`)
 * - Rounded radial halo around Link at side and rear angles.
 */
export function isoContourPoints(
  level: number,
  cfg: ScoringConfig,
  maxRange: number,
  steps = 48,
): IsoContourSample[] {
  const clampedLevel = clamp(level, 1e-4, 0.999);
  const aw = Math.max(0, cfg.angleWeight);
  const dw = Math.max(0, cfg.distanceWeight);
  const lw = Math.max(0, cfg.lineWeight);
  const capRange = Math.max(0.5, cfg.maxDistance > 0 ? Math.min(maxRange, cfg.maxDistance) : maxRange);

  const n = Math.max(16, steps);
  const kRad = 0.1 * dw;
  const negLogLevel = -Math.log2(clampedLevel);
  const pts: IsoContourSample[] = [];
  let clippedByAngle = false;

  for (let i = 0; i < n; i++) {
    // Cluster samples smoothly near 0 deg (forward corridor tip) while covering all 360 deg.
    const u = (2 * i) / n - 1; // [-1, 1)
    const angleDeg = Math.sign(u) * (0.28 * Math.abs(u) + 0.72 * Math.pow(Math.abs(u), 2.2)) * 180;
    const rad = angleDeg * DEG_TO_RAD;
    const cosT = Math.cos(rad);
    const sinT = Math.sin(rad);

    const angCost = aw > 1e-5 ? -aw * Math.log2(Math.max(1e-9, 0.5 * (1 + cosT))) : 0;
    const budget = negLogLevel - angCost;
    if (budget <= 1e-6) {
      clippedByAngle = true;
      continue;
    }

    const kLine = cosT >= 0 ? lw * Math.abs(sinT) : lw;
    let d: number;
    if (kLine <= 1e-6 && kRad <= 1e-6) {
      d = capRange;
    } else if (kLine * DEFAULT_MIN_RANGE_M >= budget) {
      d = kLine > 1e-6 ? budget / kLine : capRange;
    } else {
      const denom = kRad + kLine;
      d = denom > 1e-6 ? (budget + kRad * DEFAULT_MIN_RANGE_M) / denom : capRange;
    }
    pts.push({ angleDeg, dist: clamp(d, 0.25, capRange) });
  }

  // Reorder monotonically by angleDeg in [-180, 180) and pinch cleanly at the ends if open.
  pts.sort((a, b) => a.angleDeg - b.angleDeg);
  if (clippedByAngle && pts.length >= 2) {
    return [
      { angleDeg: pts[0].angleDeg, dist: 0.25 },
      ...pts,
      { angleDeg: pts[pts.length - 1].angleDeg, dist: 0.25 },
    ];
  }
  return pts;
}

/**
 * Projects a world point onto normalized camera screen coordinates (`[-1, 1]`),
 * matching OoT3D's right-handed world basis where screen right is `fwd x worldUp`.
 */
export function projectToScreen(
  camPos: Vec3,
  camTarget: Vec3,
  camFovDeg: number | null | undefined,
  point: Vec3,
  aspect = 16 / 9,
): ScreenProjection {
  const fdx = camTarget.x - camPos.x;
  const fdy = camTarget.y - camPos.y;
  const fdz = camTarget.z - camPos.z;
  const fLen = Math.hypot(fdx, fdy, fdz);
  if (fLen < 1e-4) {
    return { inFront: false, onScreen: false, ndcX: 0, ndcY: 0, depth: 0, screenAngleDeg: 0 };
  }
  const fx = fdx / fLen;
  const fy = fdy / fLen;
  const fz = fdz / fLen;

  // right = normalize(cross(fwd, (0, 1, 0))) = normalize(-fz, 0, fx)
  let rx = -fz;
  let ry = 0;
  let rz = fx;
  const rLen = Math.hypot(rx, rz);
  if (rLen < 1e-4) {
    rx = -1;
    ry = 0;
    rz = 0;
  } else {
    rx /= rLen;
    rz /= rLen;
  }

  // up = cross(right, fwd)
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const px = point.x - camPos.x;
  const py = point.y - camPos.y;
  const pz = point.z - camPos.z;
  const depth = px * fx + py * fy + pz * fz;
  const inFront = depth > 0.25;
  const d = Math.max(0.25, depth);
  const fovRad = clamp(camFovDeg ?? 52, 20, 120) * DEG_TO_RAD;
  const tanHalf = Math.tan(fovRad * 0.5);
  const projRight = px * rx + py * ry + pz * rz;
  const screenAngleDeg = Math.atan2(projRight, depth) * RAD_TO_DEG;
  const ndcX = projRight / (d * tanHalf * aspect);
  const ndcY = (px * ux + py * uy + pz * uz) / (d * tanHalf);
  const onScreen = inFront && Math.abs(ndcX) <= 1.02 && Math.abs(ndcY) <= 1.15;
  return { inFront, onScreen, ndcX, ndcY, depth, screenAngleDeg };
}

const EXCLUDED_EXACT_TYPES = new Set([
  "Player",
  "Player_Link",
  "Navi",
  "Fairy",
  "Pot",
  "Grass",
  "Kusa",
  "Tubo",
  "Box",
  "Crate",
  "Bush",
  "Tree",
  "Wood",
  "Rock",
  "Stone",
  "Sign",
  "Kanban",
  "Chest",
  "Tbox",
  "Switch",
  "Torch",
  "Door",
  "Demo",
  "Effect",
  "Particle",
  "Camera",
  "BgCheck",
  "Item",
  "DropItem",
  "Weapon",
  "Bullet",
  "Arrow",
  "Bomb",
]);

const EXCLUDED_FILE_PREFIXES = [
  "Obj_",
  "Bg_",
  "Item_",
  "Door_",
  "Demo_",
  "Eff_",
  "En_Kusa",
  "En_Tubo",
  "En_Box",
  "En_Kanban",
  "En_Item",
  "En_Door",
  "En_Wood",
  "En_Wonder",
] as const;

/**
 * Filter for lock-on candidates in the scene. Explicitly confirmed locked/Navi keys,
 * engine-confirmed files, and learned lockable types always pass BEFORE prefix exclusions
 * so lockable `Obj_*` scarecrows/signs are never filtered out, while unconfirmed props/pots/
 * grass/sub-actors never pass.
 */
export function isTargetableCandidate(
  a: ActorInfo,
  maxRange: number,
  linkPos: Vec3,
  extraKeys?: ReadonlySet<string>,
  knownTypes?: ReadonlySet<string>,
  confirmedFiles?: ReadonlySet<string>,
): boolean {
  if (!a.position || a.visible === false) {
    return false;
  }
  if (
    a.type === "Player" ||
    a.file === "Player" ||
    a.type === "Player_Link" ||
    a.type === "Navi" ||
    a.type === "Fairy"
  ) {
    return false;
  }
  if (a.life !== null && a.life <= 0) {
    return false;
  }

  const dx = a.position.x - linkPos.x;
  const dy = a.position.y - linkPos.y;
  const dz = a.position.z - linkPos.z;
  const d = Math.hypot(dx, dy, dz);
  const confirmedByEngine = Boolean(extraKeys && extraKeys.has(a.key));
  if (!Number.isFinite(d) || d <= 0.1 || (!confirmedByEngine && d > maxRange)) {
    return false;
  }

  if (
    confirmedByEngine ||
    (confirmedFiles && a.file !== "" && confirmedFiles.has(a.file)) ||
    (knownTypes && a.type !== "" && knownTypes.has(a.type))
  ) {
    return true;
  }
  if (EXCLUDED_EXACT_TYPES.has(a.type)) {
    return false;
  }
  for (const prefix of EXCLUDED_FILE_PREFIXES) {
    if (a.file.startsWith(prefix) || a.type.startsWith(prefix)) {
      return false;
    }
  }

  return (
    a.type.startsWith("Enemy") ||
    a.type.startsWith("Boss") ||
    a.file.startsWith("Enemy_") ||
    a.file.startsWith("Boss_") ||
    a.type.startsWith("Npc") ||
    a.file.startsWith("Npc_")
  );
}

export function yawFromTo(from: Vec3, to: Vec3): number {
  return Math.atan2(to.x - from.x, to.z - from.z) * RAD_TO_DEG;
}

/**
 * Ranks all targetable actors using the active Multiply gradient curve and camera aim yaw.
 */
export function rankCandidates(
  linkPos: Vec3,
  aimYawDeg: number,
  actors: readonly ActorInfo[],
  cfg: ScoringConfig,
  maxRange: number,
  extraKeys?: ReadonlySet<string>,
  enforceCone = true,
  knownTypes?: ReadonlySet<string>,
  confirmedFiles?: ReadonlySet<string>,
): ScoredCandidate[] {
  const out: ScoredCandidate[] = [];
  for (const actor of actors) {
    if (!isTargetableCandidate(actor, maxRange, linkPos, extraKeys, knownTypes, confirmedFiles) || !actor.position) {
      continue;
    }
    const dx = actor.position.x - linkPos.x;
    const dy = actor.position.y - linkPos.y;
    const dz = actor.position.z - linkPos.z;
    const evald = scorePoint(dx, dy, dz, aimYawDeg, cfg, DEFAULT_MIN_RANGE_M, enforceCone);
    out.push({
      actor,
      position: actor.position,
      yawDeg: Math.atan2(dx, dz) * RAD_TO_DEG,
      score: evald.score,
      angleDeg: evald.angleDeg,
      dist3d: evald.dist3d,
      dist2d: evald.dist2d,
    });
  }
  out.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.dist3d - b.dist3d;
  });
  return out;
}

/**
 * Tags each candidate with its 1-based pure Multiply rank (`multiplyRank`) and live
 * `player.attentionCandidates()` rank (`engineRank`), then returns the ordered list according
 * to `mode` (`"engine"` = engine/Navi real order first, `"multiply"` = pure Multiply order).
 */
export function orderOverlayCandidates(
  multiplyRanked: readonly ScoredCandidate[],
  engineCandidates: readonly ActorInfo[],
  mode: OverlayRankMode,
): ScoredCandidate[] {
  const engineRankByKey = new Map<string, number>();
  for (let i = 0; i < engineCandidates.length; i++) {
    const k = engineCandidates[i].key;
    if (!engineRankByKey.has(k)) {
      engineRankByKey.set(k, i + 1);
    }
  }

  const annotated: ScoredCandidate[] = multiplyRanked.map((c, idx) => ({
    ...c,
    multiplyRank: idx + 1,
    engineRank: engineRankByKey.get(c.actor.key) ?? null,
  }));

  if (mode === "multiply") {
    return annotated;
  }

  return annotated.sort((a, b) => {
    const ra = a.engineRank ?? Number.POSITIVE_INFINITY;
    const rb = b.engineRank ?? Number.POSITIVE_INFINITY;
    if (ra !== rb) return ra - rb;
    return (a.multiplyRank ?? 0) - (b.multiplyRank ?? 0);
  });
}

/**
 * Maps a normalized score in `[0, 1]` to the reference-image palette (`#rrggbbaa`):
 * teal -> emerald -> gold -> coral-red -> royal indigo center corridor.
 */
export function heatColor(score: number, alpha = 210): `#${string}` {
  const t = clamp(score, 0, 1);
  const stops: readonly [number, number, number][] = [
    [16, 144, 139], // 0.00 teal outer field
    [56, 184, 120], // 0.25 emerald ring
    [245, 203, 34], // 0.52 warm gold halo
    [239, 80, 80], // 0.78 coral-red corridor edge
    [75, 94, 168], // 1.00 deep indigo corridor spine
  ];
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const c0 = stops[idx];
  const c1 = stops[idx + 1];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
  const a = clamp(Math.round(alpha), 0, 255);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}${a.toString(16).padStart(2, "0")}`;
}
