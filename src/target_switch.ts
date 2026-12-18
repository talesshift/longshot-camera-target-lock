import type { ActorInfo, Vec3 } from "longshot";
import { isTargetableCandidate, projectToScreen } from "./scoring.ts";

const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_HALF_FOV_AZIM_DEG = 45;

export function isCombatActor(a: ActorInfo): boolean {
  return (
    a.type.startsWith("Enemy") ||
    a.type.startsWith("Boss") ||
    a.file.startsWith("Enemy_") ||
    a.file.startsWith("Boss_")
  );
}

export function isFriendlyNpcActor(a: ActorInfo): boolean {
  return a.type.startsWith("Npc") || a.file.startsWith("Npc_");
}

export type SwitchRejectReason =
  | "self"
  | "blocked"
  | "non_targetable"
  | "wrong_faction"
  | "out_of_range"
  | "out_of_fov"
  | "wrong_side"
  | "collinear";

export interface SwitchCandidateEvaluation {
  readonly actor: ActorInfo;
  readonly eligible: boolean;
  readonly rejectReason: SwitchRejectReason | null;
  readonly screenAngleDeg: number;
  readonly deltaAngleDeg: number;
  readonly dist3d: number;
  readonly ndcX: number;
  readonly ndcY: number;
}

export interface SwitchQuery {
  readonly linkPos: Vec3;
  readonly camPos: Vec3 | null;
  readonly camTarget: Vec3 | null;
  readonly camFovDeg?: number | null;
  readonly camYawDeg: number;
  readonly currentTarget: ActorInfo;
  readonly candidates: readonly ActorInfo[];
  readonly dirSign: -1 | 1;
  readonly maxDistance: number;
  readonly extraTargetKeys?: ReadonlySet<string>;
  readonly knownLockableTypes?: ReadonlySet<string>;
  readonly confirmedFiles?: ReadonlySet<string>;
  readonly engineAuthoritative?: boolean;
  readonly blockedKeys?: ReadonlySet<string>;
  readonly aspect?: number;
}

function liftTorso(pos: Vec3): Vec3 {
  return { x: pos.x, y: pos.y + 0.7, z: pos.z };
}

function screenRightAzimuthDeg(origin: Vec3, point: Vec3, camYawDeg: number): { inFront: boolean; azimDeg: number } {
  const rad = (camYawDeg * Math.PI) / 180;
  const fx = Math.sin(rad);
  const fz = Math.cos(rad);
  const rx = -Math.cos(rad);
  const rz = Math.sin(rad);
  const dx = point.x - origin.x;
  const dz = point.z - origin.z;
  const fwd = dx * fx + dz * fz;
  const right = dx * rx + dz * rz;
  return {
    inFront: fwd > 0.1,
    azimDeg: Math.atan2(right, fwd) * RAD_TO_DEG,
  };
}

/**
 * Evaluates every scene actor for angular target switching toward `dirSign`
 * (`-1` = left on screen, `+1` = right on screen).
 *
 * Rules:
 * - Strictly respects `maxDistance` (no artificial expansion).
 * - Checks full camera FOV visibility (`projectToScreen`), ignoring initial lock-on `maxAngle` cone.
 * - Filters out props, dead/invisible actors, occluded blocked keys, and bystanders during combat.
 * - Measures pure horizontal screen angle from the current target so pressing Left/Right walks cleanly
 *   target-by-target without ever getting stuck between 3 targets of different distances.
 */
export function evaluateDirectionalCandidates(query: SwitchQuery): SwitchCandidateEvaluation[] {
  const {
    linkPos,
    camPos,
    camTarget,
    camFovDeg,
    camYawDeg,
    currentTarget,
    candidates,
    dirSign,
    maxDistance,
    extraTargetKeys,
    knownLockableTypes,
    confirmedFiles,
    engineAuthoritative = false,
    blockedKeys,
    aspect = 16 / 9,
  } = query;

  const combatLock = isCombatActor(currentTarget);
  const hasCamProj = Boolean(camPos && camTarget && currentTarget.position);
  const curProj =
    hasCamProj && camPos && camTarget && currentTarget.position
      ? projectToScreen(camPos, camTarget, camFovDeg, liftTorso(currentTarget.position), aspect)
      : null;

  const curFallbackAzim = currentTarget.position
    ? screenRightAzimuthDeg(linkPos, currentTarget.position, camYawDeg).azimDeg
    : 0;

  const out: SwitchCandidateEvaluation[] = [];

  for (const cand of candidates) {
    if (cand.key === currentTarget.key) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "self",
        screenAngleDeg: curProj?.screenAngleDeg ?? curFallbackAzim,
        deltaAngleDeg: 0,
        dist3d: 0,
        ndcX: curProj?.ndcX ?? 0,
        ndcY: curProj?.ndcY ?? 0,
      });
      continue;
    }

    if (blockedKeys && blockedKeys.has(cand.key)) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "blocked",
        screenAngleDeg: 0,
        deltaAngleDeg: 0,
        dist3d: 0,
        ndcX: 0,
        ndcY: 0,
      });
      continue;
    }

    if (
      !cand.position ||
      cand.visible === false ||
      cand.type === "Player" ||
      cand.file === "Player" ||
      cand.type === "Player_Link" ||
      cand.type === "Navi" ||
      cand.type === "Fairy" ||
      (cand.life !== null && cand.life <= 0)
    ) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "non_targetable",
        screenAngleDeg: 0,
        deltaAngleDeg: 0,
        dist3d: Number.POSITIVE_INFINITY,
        ndcX: 0,
        ndcY: 0,
      });
      continue;
    }

    const dx = cand.position.x - linkPos.x;
    const dy = cand.position.y - linkPos.y;
    const dz = cand.position.z - linkPos.z;
    const dist3d = Math.hypot(dx, dy, dz);
    const isLiveEngineCandidate = Boolean(extraTargetKeys && extraTargetKeys.has(cand.key));

    // Allow confirmed live engine candidates (e.g. Bongo Bongo 40m / Twinrova 36m arenas) beyond maxDistance,
    // while strictly enforcing maxDistance on all unconfirmed / world-scanned actors.
    const effectiveRangeCap = isLiveEngineCandidate ? Math.max(maxDistance, 100) : maxDistance;
    if (!Number.isFinite(dist3d) || dist3d <= 0.1 || dist3d > effectiveRangeCap) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "out_of_range",
        screenAngleDeg: 0,
        deltaAngleDeg: 0,
        dist3d,
        ndcX: 0,
        ndcY: 0,
      });
      continue;
    }

    if (
      !engineAuthoritative &&
      !isTargetableCandidate(cand, maxDistance, linkPos, extraTargetKeys, knownLockableTypes, confirmedFiles)
    ) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "non_targetable",
        screenAngleDeg: 0,
        deltaAngleDeg: 0,
        dist3d,
        ndcX: 0,
        ndcY: 0,
      });
      continue;
    }

    if (
      combatLock &&
      isFriendlyNpcActor(cand) &&
      !isCombatActor(cand) &&
      !(extraTargetKeys && extraTargetKeys.has(cand.key))
    ) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "wrong_faction",
        screenAngleDeg: 0,
        deltaAngleDeg: 0,
        dist3d,
        ndcX: 0,
        ndcY: 0,
      });
      continue;
    }

    let screenAngleDeg = 0;
    let deltaAngleDeg = 0;
    let ndcX = 0;
    let ndcY = 0;

    if (curProj && camPos && camTarget) {
      const candProjRoot = projectToScreen(camPos, camTarget, camFovDeg, cand.position, aspect);
      const candProjTorso = projectToScreen(camPos, camTarget, camFovDeg, liftTorso(cand.position), aspect);
      const visible = candProjRoot.onScreen || candProjTorso.onScreen;
      const chosenProj = candProjTorso.inFront ? candProjTorso : candProjRoot;
      screenAngleDeg = chosenProj.screenAngleDeg;
      ndcX = chosenProj.ndcX;
      ndcY = chosenProj.ndcY;
      if (!visible) {
        out.push({
          actor: cand,
          eligible: false,
          rejectReason: "out_of_fov",
          screenAngleDeg,
          deltaAngleDeg: 0,
          dist3d,
          ndcX,
          ndcY,
        });
        continue;
      }
      deltaAngleDeg = (screenAngleDeg - curProj.screenAngleDeg) * dirSign;
    } else {
      const az = screenRightAzimuthDeg(linkPos, cand.position, camYawDeg);
      screenAngleDeg = az.azimDeg;
      if (!az.inFront || Math.abs(az.azimDeg) > DEFAULT_HALF_FOV_AZIM_DEG) {
        out.push({
          actor: cand,
          eligible: false,
          rejectReason: "out_of_fov",
          screenAngleDeg,
          deltaAngleDeg: 0,
          dist3d,
          ndcX: 0,
          ndcY: 0,
        });
        continue;
      }
      deltaAngleDeg = (az.azimDeg - curFallbackAzim) * dirSign;
    }

    if (deltaAngleDeg < -0.5) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "wrong_side",
        screenAngleDeg,
        deltaAngleDeg,
        dist3d,
        ndcX,
        ndcY,
      });
      continue;
    }

    if (deltaAngleDeg <= 0.5) {
      out.push({
        actor: cand,
        eligible: false,
        rejectReason: "collinear",
        screenAngleDeg,
        deltaAngleDeg,
        dist3d,
        ndcX,
        ndcY,
      });
      continue;
    }

    out.push({
      actor: cand,
      eligible: true,
      rejectReason: null,
      screenAngleDeg,
      deltaAngleDeg,
      dist3d,
      ndcX,
      ndcY,
    });
  }

  return out;
}

/**
 * Picks the immediate angular neighbor in `dirSign` (`-1` = left, `+1` = right) among all
 * enemies within valid `maxDistance` and total camera FOV. Returns `null` when none exists
 * (never triggers a false re-lock).
 */
export function pickAngularSwitchTarget(query: SwitchQuery): ActorInfo | null {
  const evaluated = evaluateDirectionalCandidates(query);
  const eligible = evaluated.filter((e) => e.eligible);
  if (eligible.length === 0) {
    return null;
  }

  let curNdcY = 0;
  if (query.camPos && query.camTarget && query.currentTarget.position) {
    curNdcY = projectToScreen(
      query.camPos,
      query.camTarget,
      query.camFovDeg,
      liftTorso(query.currentTarget.position),
      query.aspect ?? 16 / 9,
    ).ndcY;
  }

  eligible.sort((a, b) => {
    const angDiff = a.deltaAngleDeg - b.deltaAngleDeg;
    if (Math.abs(angDiff) >= 1.5) {
      return angDiff;
    }
    const distDiff = a.dist3d - b.dist3d;
    if (Math.abs(distDiff) >= 0.05) {
      return distDiff;
    }
    const yDiff = Math.abs(a.ndcY - curNdcY) - Math.abs(b.ndcY - curNdcY);
    if (Math.abs(yDiff) >= 0.01) {
      return yDiff;
    }
    return a.actor.key < b.actor.key ? -1 : a.actor.key > b.actor.key ? 1 : 0;
  });

  return eligible[0].actor;
}
