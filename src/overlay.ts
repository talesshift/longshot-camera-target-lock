import type { Model, Vec3, WorldShape } from "longshot";
import gfx from "longshot/gfx";
import {
  heatColor,
  isoContourPoints,
  type OverlayRankMode,
  type ScoredCandidate,
  type ScoringConfig,
} from "./scoring.ts";

export type ConeVisualStyle = "planes_and_lines" | "lines" | "planes";

export function coneStyleFromChoice(idx: number): ConeVisualStyle {
  switch (idx) {
    case 1:
      return "lines";
    case 2:
      return "planes";
    default:
      return "planes_and_lines";
  }
}

export const ISO_LEVELS_3D = [0.90, 0.80, 0.70, 0.60, 0.50, 0.40, 0.30, 0.20, 0.12, 0.06] as const;
const CONTOUR_STEPS = 48;
const ARC_STEPS = 24;
const MAX_CANDIDATE_LABELS = 12;
const DEG_TO_RAD = Math.PI / 180;
const CONE_CURTAIN_HEIGHT = 2.2;

export interface OverlayUpdateInput {
  readonly visible: boolean;
  readonly coneStyle: ConeVisualStyle;
  readonly overlayRankMode: OverlayRankMode;
  readonly linkPos: Vec3 | null;
  readonly aimYawDeg: number | null;
  readonly scoring: ScoringConfig;
  readonly rangeM: number;
  readonly candidates: readonly ScoredCandidate[];
  readonly lockedKey: string | null;
}

/**
 * 3D iso-priority heatmap (360-degree closed Radial x Center-Line contour rings) + initial lock-on cone (`+/- maxAngle`):
 * - Zero ugly square billboards or jagged origin spokes
 * - Smooth reference-image gradient contour loops around Link and extending along the camera forward axis
 * - Optional translucent glTF boundary planes (`assets/cone_plane.glb`)
 * - Candidate score labels above enemies/targets
 */
export class WorldOverlay {
  private centerLine: WorldShape | null = null;
  private leftLine: WorldShape | null = null;
  private rightLine: WorldShape | null = null;
  private leftTopLine: WorldShape | null = null;
  private rightTopLine: WorldShape | null = null;
  private leftPostLine: WorldShape | null = null;
  private rightPostLine: WorldShape | null = null;
  private arcLines: WorldShape[] = [];
  private circles: WorldShape[] = [];
  private circleRange = 0;
  private contourLines: WorldShape[] = [];
  private candidateTags: WorldShape[] = [];

  private coneModel: Model | null = null;
  private coneModelPromise: Promise<void> | null = null;
  private coneModelFailed = false;
  private leftPlane: WorldShape | null = null;
  private rightPlane: WorldShape | null = null;
  private lastSignature = "";

  activeShapeCount(): number {
    let n = 0;
    if (this.centerLine) n += 1;
    if (this.leftLine) n += 1;
    if (this.rightLine) n += 1;
    if (this.leftTopLine) n += 1;
    if (this.rightTopLine) n += 1;
    if (this.leftPostLine) n += 1;
    if (this.rightPostLine) n += 1;
    if (this.leftPlane) n += 1;
    if (this.rightPlane) n += 1;
    n += this.arcLines.length + this.circles.length + this.contourLines.length + this.candidateTags.length;
    return n;
  }

  dispose(): void {
    this.centerLine?.release();
    this.centerLine = null;
    this.leftLine?.release();
    this.leftLine = null;
    this.rightLine?.release();
    this.rightLine = null;
    this.leftTopLine?.release();
    this.leftTopLine = null;
    this.rightTopLine?.release();
    this.rightTopLine = null;
    this.leftPostLine?.release();
    this.leftPostLine = null;
    this.rightPostLine?.release();
    this.rightPostLine = null;
    for (const a of this.arcLines) a.release();
    this.arcLines = [];
    for (const c of this.circles) c.release();
    this.circles = [];
    this.circleRange = 0;
    for (const l of this.contourLines) l.release();
    this.contourLines = [];
    for (const t of this.candidateTags) t.release();
    this.candidateTags = [];
    this.leftPlane?.release();
    this.leftPlane = null;
    this.rightPlane?.release();
    this.rightPlane = null;
    this.lastSignature = "";
  }

  disposeAll(): void {
    this.dispose();
    this.coneModel?.release();
    this.coneModel = null;
  }

  private maybeLoadPlaneModel(): void {
    if (this.coneModel || this.coneModelPromise || this.coneModelFailed) return;
    if (typeof gfx.model !== "function") {
      this.coneModelFailed = true;
      return;
    }
    this.coneModelPromise = gfx
      .model("assets/cone_plane.glb")
      .then((m) => {
        this.coneModel = m;
      })
      .catch(() => {
        this.coneModelFailed = true;
      });
  }

  private ensurePool(linkPos: Vec3, rangeM: number, wantPlanes: boolean): void {
    const lineStyle = (color: string, width: number) => ({
      color,
      width,
      occlude: "none" as const,
      maxDistance: 80,
    });

    if (!this.centerLine) this.centerLine = gfx.world.line(linkPos, linkPos, lineStyle("#ffffffbb", 2.0));
    if (!this.leftLine) this.leftLine = gfx.world.line(linkPos, linkPos, lineStyle("#facc15dd", 2.2));
    if (!this.rightLine) this.rightLine = gfx.world.line(linkPos, linkPos, lineStyle("#facc15dd", 2.2));
    if (!this.leftTopLine) this.leftTopLine = gfx.world.line(linkPos, linkPos, lineStyle("#facc1555", 1.4));
    if (!this.rightTopLine) this.rightTopLine = gfx.world.line(linkPos, linkPos, lineStyle("#facc1555", 1.4));
    if (!this.leftPostLine) this.leftPostLine = gfx.world.line(linkPos, linkPos, lineStyle("#facc1577", 1.4));
    if (!this.rightPostLine) this.rightPostLine = gfx.world.line(linkPos, linkPos, lineStyle("#facc1577", 1.4));

    while (this.arcLines.length < ARC_STEPS) {
      this.arcLines.push(gfx.world.line(linkPos, linkPos, lineStyle("#facc1588", 1.6)));
    }

    if (this.circles.length === 0 || this.circleRange !== rangeM) {
      for (const c of this.circles) c.release();
      this.circles = [0.5, 1.0].map((frac, idx) =>
        gfx.world.circle(linkPos, rangeM * frac, {
          color: idx === 1 ? "#38bdf844" : "#ffffff22",
          width: 1.2,
          occlude: "none",
          maxDistance: 80,
        }),
      );
      this.circleRange = rangeM;
    }

    const totalContours = ISO_LEVELS_3D.length * CONTOUR_STEPS;
    if (this.contourLines.length < totalContours) {
      for (let levelIdx = 0; levelIdx < ISO_LEVELS_3D.length; levelIdx++) {
        const level = ISO_LEVELS_3D[levelIdx];
        const alpha = Math.round(140 + level * 105);
        const col = heatColor(level, alpha);
        const w = level >= 0.7 ? 2.8 : 2.0;
        for (let seg = 0; seg < CONTOUR_STEPS; seg++) {
          if (this.contourLines.length >= totalContours) break;
          this.contourLines.push(gfx.world.line(linkPos, linkPos, lineStyle(col, w)));
        }
      }
    }

    while (this.candidateTags.length < MAX_CANDIDATE_LABELS) {
      this.candidateTags.push(
        gfx.world.billboard(linkPos, {
          text: " ",
          size: 0.34,
          color: "#ffffff",
          background: "#000000b8",
          occlude: "none",
          maxDistance: 80,
        }),
      );
    }

    if (wantPlanes) {
      this.maybeLoadPlaneModel();
      if (this.coneModel) {
        if (!this.leftPlane) {
          this.leftPlane = gfx.world.model(this.coneModel, linkPos, {
            scale: rangeM,
            color: "#facc1536",
            occlude: "none",
            maxDistance: 80,
          });
        }
        if (!this.rightPlane) {
          this.rightPlane = gfx.world.model(this.coneModel, linkPos, {
            scale: rangeM,
            color: "#facc1536",
            occlude: "none",
            maxDistance: 80,
          });
        }
      }
    }
  }

  update(input: OverlayUpdateInput): void {
    if (!input.visible || !input.linkPos || input.aimYawDeg === null) {
      if (this.activeShapeCount() > 0) {
        this.dispose();
      }
      return;
    }

    const { linkPos, aimYawDeg, scoring, rangeM, candidates, lockedKey, coneStyle, overlayRankMode } = input;
    const showLines = coneStyle === "lines" || coneStyle === "planes_and_lines";
    const showPlanes = coneStyle === "planes" || coneStyle === "planes_and_lines";

    this.ensurePool(linkPos, rangeM, showPlanes);

    const groundY = linkPos.y + 0.08;
    const origin: Vec3 = { x: linkPos.x, y: groundY + 0.03, z: linkPos.z };
    const pt = (yawDeg: number, r: number, yOff = 0.03): Vec3 => {
      const rad = yawDeg * DEG_TO_RAD;
      return {
        x: linkPos.x + Math.sin(rad) * r,
        y: groundY + yOff,
        z: linkPos.z + Math.cos(rad) * r,
      };
    };

    const leftYaw = aimYawDeg + scoring.maxAngle;
    const rightYaw = aimYawDeg - scoring.maxAngle;

    // 1. Initial lock-on cone wireframe + arc + range circles
    this.centerLine?.setPoints(origin, pt(aimYawDeg, rangeM));
    this.centerLine?.setVisible(showLines);
    this.leftLine?.setPoints(origin, pt(leftYaw, rangeM));
    this.leftLine?.setVisible(showLines);
    this.rightLine?.setPoints(origin, pt(rightYaw, rangeM));
    this.rightLine?.setVisible(showLines);

    const topOrigin: Vec3 = { x: origin.x, y: groundY + CONE_CURTAIN_HEIGHT, z: origin.z };
    this.leftTopLine?.setPoints(topOrigin, pt(leftYaw, rangeM, CONE_CURTAIN_HEIGHT));
    this.leftTopLine?.setVisible(showLines);
    this.rightTopLine?.setPoints(topOrigin, pt(rightYaw, rangeM, CONE_CURTAIN_HEIGHT));
    this.rightTopLine?.setVisible(showLines);
    this.leftPostLine?.setPoints(pt(leftYaw, rangeM), pt(leftYaw, rangeM, CONE_CURTAIN_HEIGHT));
    this.leftPostLine?.setVisible(showLines);
    this.rightPostLine?.setPoints(pt(rightYaw, rangeM), pt(rightYaw, rangeM, CONE_CURTAIN_HEIGHT));
    this.rightPostLine?.setVisible(showLines);

    for (let i = 0; i < this.arcLines.length; i++) {
      const a0 = -scoring.maxAngle + (i / ARC_STEPS) * (2 * scoring.maxAngle);
      const a1 = -scoring.maxAngle + ((i + 1) / ARC_STEPS) * (2 * scoring.maxAngle);
      this.arcLines[i].setPoints(pt(aimYawDeg + a0, rangeM), pt(aimYawDeg + a1, rangeM));
      this.arcLines[i].setVisible(showLines);
    }

    for (const c of this.circles) {
      c.moveTo({ x: linkPos.x, y: groundY, z: linkPos.z });
    }

    // 2. Translucent 3D boundary curtain planes
    if (this.leftPlane && this.rightPlane) {
      this.leftPlane.moveTo(origin);
      this.leftPlane.setRotation({ yaw: leftYaw, pitch: 0, roll: 0 });
      this.leftPlane.setScale(rangeM);
      this.leftPlane.setVisible(showPlanes);

      this.rightPlane.moveTo(origin);
      this.rightPlane.setRotation({ yaw: rightYaw, pitch: 0, roll: 0 });
      this.rightPlane.setScale(rangeM);
      this.rightPlane.setVisible(showPlanes);
    }

    // 3. 10 closed 360-degree iso-priority contour rings (zero origin spokes)
    const sig = `${aimYawDeg.toFixed(1)}:${scoring.lineWeight}:${scoring.distanceWeight}:${scoring.angleWeight}:${scoring.maxAngle}:${scoring.maxDistance}:${rangeM}:${linkPos.x.toFixed(2)},${linkPos.y.toFixed(2)},${linkPos.z.toFixed(2)}`;
    if (sig !== this.lastSignature) {
      this.lastSignature = sig;
      let lineIdx = 0;
      for (const level of ISO_LEVELS_3D) {
        const samples = isoContourPoints(level, scoring, rangeM, CONTOUR_STEPS);
        const segCount = Math.min(CONTOUR_STEPS, samples.length);
        for (let i = 0; i < CONTOUR_STEPS; i++) {
          const seg = this.contourLines[lineIdx++];
          if (!seg) continue;
          if (i < segCount && samples.length >= 3) {
            const s0 = samples[i];
            const s1 = samples[(i + 1) % samples.length];
            seg.setPoints(pt(aimYawDeg + s0.angleDeg, s0.dist), pt(aimYawDeg + s1.angleDeg, s1.dist));
            seg.setVisible(true);
          } else {
            seg.setVisible(false);
          }
        }
      }
    }

    // 4. Candidate score labels above real actors
    for (let i = 0; i < MAX_CANDIDATE_LABELS; i++) {
      const tag = this.candidateTags[i];
      if (i < candidates.length) {
        const c = candidates[i];
        const isLocked = lockedKey !== null && c.actor.key === lockedKey;
        const prefix = isLocked ? `[LOCK #${i + 1}]` : `#${i + 1}`;
        const tagName = c.actor.file || c.actor.type;
        let diverge = "";
        if (overlayRankMode === "engine" && c.multiplyRank && c.multiplyRank !== i + 1) {
          diverge = ` [M#${c.multiplyRank}]`;
        } else if (overlayRankMode === "multiply" && c.engineRank === 1 && i !== 0) {
          diverge = " [NAVI]";
        }
        const suffix = tagName ? ` ${tagName}` : "";
        tag.moveTo({ x: c.position.x, y: c.position.y + 1.9, z: c.position.z });
        tag.setText(
          `${prefix} ${c.score.toFixed(2)} (${c.dist3d.toFixed(1)}m ${Math.round(c.angleDeg)}°)${diverge}${suffix}`,
        );
        tag.setStyle({
          color: isLocked ? "#f87171" : i === 0 ? "#fde047" : "#7dd3fc",
        });
        tag.setVisible(true);
      } else {
        tag.setVisible(false);
      }
    }
  }
}
