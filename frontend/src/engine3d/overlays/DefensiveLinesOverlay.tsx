import { useEffect, useMemo, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import { usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import { TeamSide } from "../../types/matchContract";
import { STARTING_TWENTY_TWO } from "../entities/formationPresets";

const RIBBON_Y = 0.08;
const MID_RIBBON_Y = 0.072;
const GUIDE_Y = 0.052;

const CURVE_SAMPLES = 37; // 3 segments x 12 sub-steps + 1
const RIBBON_VERTS = CURVE_SAMPLES * 2;
const RIBBON_INDICES = (CURVE_SAMPLES - 1) * 6;

// 14 dashed segments for deepest defender x-line + 8 dashed segments for vertical block compactness connector = 22 segments (44 vertices)
const DEPTH_LINE_DASHES = 14;
const COMPACTNESS_DASHES = 8;
const TOTAL_GUIDE_SEGMENTS = DEPTH_LINE_DASHES + COMPACTNESS_DASHES;
const GUIDE_VERTS = TOTAL_GUIDE_SEGMENTS * 2;

const DEF_RIBBON_HALF_WIDTH = 0.16;
const MID_RIBBON_HALF_WIDTH = 0.1;
const PITCH_HALF_Z = 33.4;

const HOME_DEF_COLOR = "#00A3FF";
const AWAY_DEF_COLOR = "#E4E4E7";

// Pre-allocated scratch buffers so useFrame performs zero GC allocations
const SCRATCH_HOME_X = new Float32Array(11);
const SCRATCH_HOME_Z = new Float32Array(11);
const SCRATCH_AWAY_X = new Float32Array(11);
const SCRATCH_AWAY_Z = new Float32Array(11);
const SCRATCH_RANK_IDX = new Int32Array(11);
const SCRATCH_UNIT_X = new Float32Array(4);
const SCRATCH_UNIT_Z = new Float32Array(4);
const SCRATCH_DEF_CENTER = { meanX: 0, meanZ: 0 };
const SCRATCH_MID_CENTER = { meanX: 0, meanZ: 0 };

interface CentroidOut {
  meanX: number;
  meanZ: number;
}

interface ElasticRibbonBuffer {
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  posAttr: THREE.BufferAttribute;
}

interface DashedGuideBuffer {
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  posAttr: THREE.BufferAttribute;
}

interface TeamBlockAssets {
  defRibbon: ElasticRibbonBuffer;
  midRibbon: ElasticRibbonBuffer;
  guideLines: DashedGuideBuffer;
  defMat: THREE.MeshBasicMaterial;
  midMat: THREE.MeshBasicMaterial;
  guideMat: THREE.LineBasicMaterial;
}

function createRibbonBuffer(): ElasticRibbonBuffer {
  const positions = new Float32Array(RIBBON_VERTS * 3);
  const indices = new Uint16Array(RIBBON_INDICES);

  for (let i = 0; i < CURVE_SAMPLES - 1; i += 1) {
    const v = i * 2;
    const idx = i * 6;
    indices[idx] = v;
    indices[idx + 1] = v + 1;
    indices[idx + 2] = v + 2;
    indices[idx + 3] = v + 1;
    indices[idx + 4] = v + 3;
    indices[idx + 5] = v + 2;
  }

  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", posAttr);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setDrawRange(0, 0);

  return { geometry, positions, posAttr };
}

function createGuideBuffer(): DashedGuideBuffer {
  const positions = new Float32Array(GUIDE_VERTS * 3);
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", posAttr);
  geometry.setDrawRange(0, 0);

  return { geometry, positions, posAttr };
}

function createTeamAssets(colorHex: string): TeamBlockAssets {
  return {
    defRibbon: createRibbonBuffer(),
    midRibbon: createRibbonBuffer(),
    guideLines: createGuideBuffer(),
    defMat: new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    midMat: new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    guideMat: new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    }),
  };
}

function disposeTeamAssets(assets: TeamBlockAssets): void {
  assets.defRibbon.geometry.dispose();
  assets.midRibbon.geometry.dispose();
  assets.guideLines.geometry.dispose();
  assets.defMat.dispose();
  assets.midMat.dispose();
  assets.guideMat.dispose();
}

function catmullScalar(
  v0: number,
  v1: number,
  v2: number,
  v3: number,
  u: number
): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 *
    (2 * v1 +
      (-v0 + v2) * u +
      (2 * v0 - 5 * v1 + 4 * v2 - v3) * u2 +
      (-v0 + 3 * v1 - 3 * v2 + v3) * u3)
  );
}

// Writes smooth elastic spline ribbon through 2..4 control points (sorted by z) without allocations
function writeElasticRibbon(
  buf: ElasticRibbonBuffer,
  ctrlX: Float32Array,
  ctrlZ: Float32Array,
  count: number,
  yHeight: number,
  maxHalfWidth: number,
  outCenter: CentroidOut
): void {
  if (count < 2) {
    buf.geometry.setDrawRange(0, 0);
    outCenter.meanX = 0;
    outCenter.meanZ = 0;
    return;
  }

  let meanX = 0;
  let meanZ = 0;
  for (let i = 0; i < count; i += 1) {
    meanX += ctrlX[i];
    meanZ += ctrlZ[i];
  }
  meanX /= count;
  meanZ /= count;

  const { positions } = buf;
  const maxCtrl = count - 1;

  for (let s = 0; s < CURVE_SAMPLES; s += 1) {
    const tGlobal = (s / (CURVE_SAMPLES - 1)) * maxCtrl;
    const seg = Math.min(maxCtrl - 1, Math.floor(tGlobal));
    const u = tGlobal - seg;

    const i0 = Math.max(0, seg - 1);
    const i1 = seg;
    const i2 = Math.min(maxCtrl, seg + 1);
    const i3 = Math.min(maxCtrl, seg + 2);

    const cx = catmullScalar(ctrlX[i0], ctrlX[i1], ctrlX[i2], ctrlX[i3], u);
    const cz = catmullScalar(ctrlZ[i0], ctrlZ[i1], ctrlZ[i2], ctrlZ[i3], u);

    // Analytic tangent via slight finite sample along segment for clean lateral normal
    const uNext = Math.min(1, u + 0.02);
    const uPrev = Math.max(0, u - 0.02);
    let tx =
      catmullScalar(ctrlX[i0], ctrlX[i1], ctrlX[i2], ctrlX[i3], uNext) -
      catmullScalar(ctrlX[i0], ctrlX[i1], ctrlX[i2], ctrlX[i3], uPrev);
    let tz =
      catmullScalar(ctrlZ[i0], ctrlZ[i1], ctrlZ[i2], ctrlZ[i3], uNext) -
      catmullScalar(ctrlZ[i0], ctrlZ[i1], ctrlZ[i2], ctrlZ[i3], uPrev);
    const len = Math.hypot(tx, tz);
    if (len > 1e-4) {
      tx /= len;
      tz /= len;
    } else {
      tx = 0;
      tz = 1;
    }

    const nx = -tz;
    const nz = tx;

    // Gentle end-taper near outer fullbacks for crisp broadcast finish
    const endFactor = 0.55 + 0.45 * Math.sin((s / (CURVE_SAMPLES - 1)) * Math.PI);
    const hw = maxHalfWidth * endFactor;

    const vOffset = s * 6;
    positions[vOffset] = cx + nx * hw;
    positions[vOffset + 1] = yHeight;
    positions[vOffset + 2] = cz + nz * hw;

    positions[vOffset + 3] = cx - nx * hw;
    positions[vOffset + 4] = yHeight;
    positions[vOffset + 5] = cz - nz * hw;
  }

  buf.posAttr.needsUpdate = true;
  buf.geometry.setDrawRange(0, RIBBON_INDICES);
  outCenter.meanX = meanX;
  outCenter.meanZ = meanZ;
}

function writeDashedGuides(
  buf: DashedGuideBuffer,
  deepestX: number,
  defMeanX: number,
  defMeanZ: number,
  midMeanX: number,
  midMeanZ: number
): void {
  const { positions } = buf;
  let vFloatIdx = 0;

  // 1. Subtle lateral dashed line along deepest defender's exact x-coordinate
  const totalZ = PITCH_HALF_Z * 2;
  const dashStep = totalZ / DEPTH_LINE_DASHES;
  for (let d = 0; d < DEPTH_LINE_DASHES; d += 1) {
    const zStart = -PITCH_HALF_Z + d * dashStep + dashStep * 0.14;
    const zEnd = zStart + dashStep * 0.58;

    positions[vFloatIdx++] = deepestX;
    positions[vFloatIdx++] = GUIDE_Y;
    positions[vFloatIdx++] = zStart;

    positions[vFloatIdx++] = deepestX;
    positions[vFloatIdx++] = GUIDE_Y;
    positions[vFloatIdx++] = zEnd;
  }

  // 2. Vertical compactness dashed connector between defensive line centroid & midfield line centroid
  for (let d = 0; d < COMPACTNESS_DASHES; d += 1) {
    const u0 = d / COMPACTNESS_DASHES + 0.025;
    const u1 = u0 + 0.065;
    positions[vFloatIdx++] = defMeanX + (midMeanX - defMeanX) * u0;
    positions[vFloatIdx++] = GUIDE_Y;
    positions[vFloatIdx++] = defMeanZ + (midMeanZ - defMeanZ) * u0;

    positions[vFloatIdx++] = defMeanX + (midMeanX - defMeanX) * u1;
    positions[vFloatIdx++] = GUIDE_Y;
    positions[vFloatIdx++] = defMeanZ + (midMeanZ - defMeanZ) * u1;
  }

  buf.posAttr.needsUpdate = true;
  buf.geometry.setDrawRange(0, GUIDE_VERTS);
}

// Sorts player indices in SCRATCH_RANK_IDX[0..count-1] by depth from own goal, then writes unit sorted by z
function updateTeamBlockGeometry(
  assets: TeamBlockAssets,
  xs: Float32Array,
  zs: Float32Array,
  count: number,
  sortAscendingByX: boolean
): void {
  if (count < 4) {
    assets.defRibbon.geometry.setDrawRange(0, 0);
    assets.midRibbon.geometry.setDrawRange(0, 0);
    assets.guideLines.geometry.setDrawRange(0, 0);
    return;
  }

  for (let i = 0; i < count; i += 1) {
    SCRATCH_RANK_IDX[i] = i;
  }

  // Small insertion sort (n <= 11): zero allocations
  for (let i = 1; i < count; i += 1) {
    const keyIdx = SCRATCH_RANK_IDX[i];
    const keyX = xs[keyIdx];
    let j = i - 1;
    while (
      j >= 0 &&
      (sortAscendingByX
        ? xs[SCRATCH_RANK_IDX[j]] > keyX
        : xs[SCRATCH_RANK_IDX[j]] < keyX)
    ) {
      SCRATCH_RANK_IDX[j + 1] = SCRATCH_RANK_IDX[j];
      j -= 1;
    }
    SCRATCH_RANK_IDX[j + 1] = keyIdx;
  }

  const deepestX = xs[SCRATCH_RANK_IDX[0]];

  // Deepest 4 outfield defenders sorted by z coordinate
  const defCount = Math.min(4, count);
  for (let i = 0; i < defCount; i += 1) {
    const idx = SCRATCH_RANK_IDX[i];
    SCRATCH_UNIT_X[i] = xs[idx];
    SCRATCH_UNIT_Z[i] = zs[idx];
  }
  for (let i = 1; i < defCount; i += 1) {
    const kx = SCRATCH_UNIT_X[i];
    const kz = SCRATCH_UNIT_Z[i];
    let j = i - 1;
    while (j >= 0 && SCRATCH_UNIT_Z[j] > kz) {
      SCRATCH_UNIT_X[j + 1] = SCRATCH_UNIT_X[j];
      SCRATCH_UNIT_Z[j + 1] = SCRATCH_UNIT_Z[j];
      j -= 1;
    }
    SCRATCH_UNIT_X[j + 1] = kx;
    SCRATCH_UNIT_Z[j + 1] = kz;
  }
  writeElasticRibbon(
    assets.defRibbon,
    SCRATCH_UNIT_X,
    SCRATCH_UNIT_Z,
    defCount,
    RIBBON_Y,
    DEF_RIBBON_HALF_WIDTH,
    SCRATCH_DEF_CENTER
  );

  // Midfield block (ranks 4..7, or best available remaining 3-4 outfielders) sorted by z
  const midStart = 4;
  const midCount = Math.min(4, Math.max(0, count - midStart));

  if (midCount >= 2) {
    for (let i = 0; i < midCount; i += 1) {
      const idx = SCRATCH_RANK_IDX[midStart + i];
      SCRATCH_UNIT_X[i] = xs[idx];
      SCRATCH_UNIT_Z[i] = zs[idx];
    }
    for (let i = 1; i < midCount; i += 1) {
      const kx = SCRATCH_UNIT_X[i];
      const kz = SCRATCH_UNIT_Z[i];
      let j = i - 1;
      while (j >= 0 && SCRATCH_UNIT_Z[j] > kz) {
        SCRATCH_UNIT_X[j + 1] = SCRATCH_UNIT_X[j];
        SCRATCH_UNIT_Z[j + 1] = SCRATCH_UNIT_Z[j];
        j -= 1;
      }
      SCRATCH_UNIT_X[j + 1] = kx;
      SCRATCH_UNIT_Z[j + 1] = kz;
    }
    writeElasticRibbon(
      assets.midRibbon,
      SCRATCH_UNIT_X,
      SCRATCH_UNIT_Z,
      midCount,
      MID_RIBBON_Y,
      MID_RIBBON_HALF_WIDTH,
      SCRATCH_MID_CENTER
    );
  } else {
    assets.midRibbon.geometry.setDrawRange(0, 0);
    SCRATCH_MID_CENTER.meanX = SCRATCH_DEF_CENTER.meanX;
    SCRATCH_MID_CENTER.meanZ = SCRATCH_DEF_CENTER.meanZ;
  }

  writeDashedGuides(
    assets.guideLines,
    deepestX,
    SCRATCH_DEF_CENTER.meanX,
    SCRATCH_DEF_CENTER.meanZ,
    SCRATCH_MID_CENTER.meanX,
    SCRATCH_MID_CENTER.meanZ
  );
}

export function DefensiveLinesOverlay() {
  const enabled = useUIStore((state) => state.tacticalOverlays.defensiveLines);
  const heatmapEnabled = useUIStore((state) => state.tacticalOverlays.heatmap);
  const activeMatchDetail = usePlaybackStore(
    (state) => state.activeMatchDetail
  );

  const [assets, setAssets] = useState<{
    home: TeamBlockAssets;
    away: TeamBlockAssets;
  } | null>(null);

  const gkPlayerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of STARTING_TWENTY_TWO) {
      if (p.positionCode === "GK") {
        ids.add(p.id);
      }
    }
    if (activeMatchDetail) {
      for (const p of activeMatchDetail.players) {
        if (p.position_role === "GK" || p.jersey_number === 1) {
          ids.add(p.player_id);
        }
      }
    }
    return ids;
  }, [activeMatchDetail]);

  useEffect(() => {
    if (!enabled) {
      setAssets(null);
      return;
    }

    const home = createTeamAssets(HOME_DEF_COLOR);
    const away = createTeamAssets(AWAY_DEF_COLOR);
    setAssets({ home, away });

    return () => {
      disposeTeamAssets(home);
      disposeTeamAssets(away);
      setAssets(null);
    };
  }, [enabled]);

  useEffect(() => {
    if (!assets) return;
    // Slight intensity balance when combined with heatmap/pitch control
    const dim = heatmapEnabled ? 0.72 : 1.0;
    assets.home.defMat.opacity = 0.8 * dim;
    assets.away.defMat.opacity = 0.78 * dim;
  }, [assets, heatmapEnabled]);

  useFrame(() => {
    if (!assets || !enabled) return;

    let homeCount = 0;
    let awayCount = 0;
    let homeGkX = -48.0;
    let awayGkX = 48.0;

    const frame = SHARED_INTERPOLATED_FRAME;
    if (frame.valid && frame.players.size > 0) {
      frame.players.forEach((pf) => {
        const isGk = gkPlayerIds.has(pf.playerId) || pf.jerseyNumber === 1;
        if (pf.team === TeamSide.HOME) {
          if (isGk) {
            homeGkX = pf.x;
          } else if (homeCount < 11) {
            SCRATCH_HOME_X[homeCount] = pf.x;
            SCRATCH_HOME_Z[homeCount] = pf.z;
            homeCount += 1;
          }
        } else if (pf.team === TeamSide.AWAY) {
          if (isGk) {
            awayGkX = pf.x;
          } else if (awayCount < 11) {
            SCRATCH_AWAY_X[awayCount] = pf.x;
            SCRATCH_AWAY_Z[awayCount] = pf.z;
            awayCount += 1;
          }
        }
      });
    } else {
      for (let i = 0; i < STARTING_TWENTY_TWO.length; i += 1) {
        const p = STARTING_TWENTY_TWO[i];
        const isGk = p.positionCode === "GK";
        if (p.team === TeamSide.HOME) {
          if (isGk) {
            homeGkX = p.x;
          } else if (homeCount < 11) {
            SCRATCH_HOME_X[homeCount] = p.x;
            SCRATCH_HOME_Z[homeCount] = p.z;
            homeCount += 1;
          }
        } else {
          if (isGk) {
            awayGkX = p.x;
          } else if (awayCount < 11) {
            SCRATCH_AWAY_X[awayCount] = p.x;
            SCRATCH_AWAY_Z[awayCount] = p.z;
            awayCount += 1;
          }
        }
      }
    }

    updateTeamBlockGeometry(
      assets.home,
      SCRATCH_HOME_X,
      SCRATCH_HOME_Z,
      homeCount,
      homeGkX <= 0
    );
    updateTeamBlockGeometry(
      assets.away,
      SCRATCH_AWAY_X,
      SCRATCH_AWAY_Z,
      awayCount,
      awayGkX <= 0
    );
  });

  if (!enabled || !assets) {
    return null;
  }

  return (
    <group name="tactical-defensive-block-lines">
      {/* Home team back-four & midfield block */}
      <mesh
        geometry={assets.home.defRibbon.geometry}
        material={assets.home.defMat}
        frustumCulled={false}
        renderOrder={6}
      />
      <mesh
        geometry={assets.home.midRibbon.geometry}
        material={assets.home.midMat}
        frustumCulled={false}
        renderOrder={5}
      />
      <lineSegments
        geometry={assets.home.guideLines.geometry}
        material={assets.home.guideMat}
        frustumCulled={false}
        renderOrder={4}
      />

      {/* Away team back-four & midfield block */}
      <mesh
        geometry={assets.away.defRibbon.geometry}
        material={assets.away.defMat}
        frustumCulled={false}
        renderOrder={6}
      />
      <mesh
        geometry={assets.away.midRibbon.geometry}
        material={assets.away.midMat}
        frustumCulled={false}
        renderOrder={5}
      />
      <lineSegments
        geometry={assets.away.guideLines.geometry}
        material={assets.away.guideMat}
        frustumCulled={false}
        renderOrder={4}
      />
    </group>
  );
}
