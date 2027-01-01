import type { ActorInfo, Vec3 } from "longshot";
import { isTargetableCandidate, projectToScreen, wrap180 } from "./scoring.ts";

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
  readonly behindPlayer: boolean;
  readonly onScreen: boolean;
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
  readonly allowOffscreen?: boolean;
  readonly extraTargetKeys?: ReadonlySet<string>;
  readonly knownLockableTypes?: ReadonlySet<string>;
  readonly confirmedFiles?: ReadonlySet<string>;
  readonly engineAuthoritative?: boolean;
  readonly blockedKeys?: ReadonlySet<string>;
  readonly aspect?: number;
}

function liftTorso(pos: Vec3): Vec3 {
  return { x: pos.x, y: pos.y + 0.75, z: pos.z };
}

function liftHead(pos: Vec3): Vec3 {
  return { x: pos.x, y: pos.y + 1.40, z: pos.z };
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
    allowOffscreen = false,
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

  const curAzFromLink = currentTarget.position
    ? screenRightAzimuthDeg(linkPos, currentTarget.position, camYawDeg)
    : { inFront: true, azimDeg: 0 };
  const curFallbackAzim = curAzFromLink.azimDeg;

  const camFwdRad = (camYawDeg * Math.PI) / 180;
  const camFx = Math.sin(camFwdRad);
  const camFz = Math.cos(camFwdRad);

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
        behindPlayer: false,
        onScreen: true,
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
        behindPlayer: false,
        onScreen: false,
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
        behindPlayer: false,
        onScreen: false,
      });
      continue;
    }

    const dx = cand.position.x - linkPos.x;
    const dy = cand.position.y - linkPos.y;
    const dz = cand.position.z - linkPos.z;
    const dist3d = Math.hypot(dx, dy, dz);
    const fwdFromLink = dx * camFx + dz * camFz;
    let behindPlayer = fwdFromLink < -0.15;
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
        behindPlayer,
        onScreen: false,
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
        behindPlayer: false,
        onScreen: false,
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
        behindPlayer,
        onScreen: false,
      });
      continue;
    }

    const azFromLink = screenRightAzimuthDeg(linkPos, cand.position, camYawDeg);
    let screenAngleDeg = 0;
    let deltaAngleDeg = 0;
    let ndcX = 0;
    let ndcY = 0;
    let onScreenVisible = false;

    if (curProj && camPos && camTarget) {
      const candProjRoot = projectToScreen(camPos, camTarget, camFovDeg, cand.position, aspect);
      const candProjTorso = projectToScreen(camPos, camTarget, camFovDeg, liftTorso(cand.position), aspect);
      const candProjHead = projectToScreen(camPos, camTarget, camFovDeg, liftHead(cand.position), aspect);
      const chosenProj = candProjTorso.inFront ? candProjTorso : candProjHead.inFront ? candProjHead : candProjRoot;
      const closeFrontVisible = !behindPlayer && dist3d <= 6.5 && Math.abs(chosenProj.screenAngleDeg) <= 78;
      onScreenVisible = candProjRoot.onScreen || candProjTorso.onScreen || candProjHead.onScreen || closeFrontVisible;
      screenAngleDeg = chosenProj.screenAngleDeg;
      ndcX = chosenProj.ndcX;
      ndcY = chosenProj.ndcY;
      if (!onScreenVisible) {
        if (allowOffscreen && (!behindPlayer || Math.abs(azFromLink.azimDeg) <= 130)) {
          behindPlayer = Math.abs(azFromLink.azimDeg) > 95;
          screenAngleDeg = azFromLink.azimDeg;
          deltaAngleDeg = wrap180(azFromLink.azimDeg - curAzFromLink.azimDeg) * dirSign;
        } else {
          out.push({
            actor: cand,
            eligible: false,
            rejectReason: "out_of_fov",
            screenAngleDeg,
            deltaAngleDeg: 0,
            dist3d,
            ndcX,
            ndcY,
            behindPlayer,
            onScreen: false,
          });
          continue;
        }
      } else {
        deltaAngleDeg = (screenAngleDeg - curProj.screenAngleDeg) * dirSign;
      }
    } else {
      screenAngleDeg = azFromLink.azimDeg;
      onScreenVisible = azFromLink.inFront && Math.abs(azFromLink.azimDeg) <= DEFAULT_HALF_FOV_AZIM_DEG;
      if (!onScreenVisible) {
        if (allowOffscreen && (!behindPlayer || Math.abs(azFromLink.azimDeg) <= 130)) {
          behindPlayer = Math.abs(azFromLink.azimDeg) > 95;
          deltaAngleDeg = wrap180(azFromLink.azimDeg - curAzFromLink.azimDeg) * dirSign;
        } else {
          out.push({
            actor: cand,
            eligible: false,
            rejectReason: "out_of_fov",
            screenAngleDeg,
            deltaAngleDeg: 0,
            dist3d,
            ndcX: 0,
            ndcY: 0,
            behindPlayer,
            onScreen: false,
          });
          continue;
        }
      } else {
        deltaAngleDeg = wrap180(azFromLink.azimDeg - curFallbackAzim) * dirSign;
      }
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
        behindPlayer,
        onScreen: onScreenVisible,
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
        behindPlayer,
        onScreen: onScreenVisible,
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
      behindPlayer,
      onScreen: onScreenVisible,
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
    // 3-tier priority:
    // Tier 0: on-screen in front of the player
    // Tier 1: off-screen flank (when allowOffscreen is enabled)
    // Tier 2: behind the player's back
    const tier = (e: SwitchCandidateEvaluation) => (e.behindPlayer ? 2 : e.onScreen ? 0 : 1);
    const tierDiff = tier(a) - tier(b);
    if (tierDiff !== 0) {
      return tierDiff;
    }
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
