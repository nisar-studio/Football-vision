import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useUIStore } from "../../store/useUIStore";

const TEX_WIDTH = 525; // 5 px/m across 105m pitch length
const TEX_HEIGHT = 340; // 5 px/m across 68m pitch width
const HEATMAP_Y = 0.03;
const HEATMAP_OPACITY = 0.56;

function sampleThermalColor(
  rawIntensity: number,
  outRgba: [number, number, number, number]
): void {
  if (rawIntensity <= 0.025) {
    outRgba[0] = 0;
    outRgba[1] = 0;
    outRgba[2] = 0;
    outRgba[3] = 0;
    return;
  }

  // Soft response curve lifts mid-traffic zones gently while reserving amber for hotspots
  const t = Math.pow(Math.min(1, (rawIntensity - 0.025) / 0.975), 0.72);

  if (t < 0.42) {
    const k = t / 0.42;
    outRgba[0] = Math.round(0 + k * 0);
    outRgba[1] = Math.round(95 + k * 68);
    outRgba[2] = Math.round(215 + k * 40);
    outRgba[3] = Math.round(k * 165);
  } else if (t < 0.75) {
    const k = (t - 0.42) / 0.33;
    outRgba[0] = Math.round(0 + k * 245);
    outRgba[1] = Math.round(163 + k * (-5));
    outRgba[2] = Math.round(255 - k * 244);
    outRgba[3] = Math.round(165 + k * 55);
  } else {
    const k = (t - 0.75) / 0.25;
    outRgba[0] = Math.round(245 + k * 9);
    outRgba[1] = Math.round(158 + k * 56);
    outRgba[2] = Math.round(11 + k * 74);
    outRgba[3] = Math.round(220 + k * 35);
  }
}

function buildHeatmapTexture(matrix: number[][]): THREE.CanvasTexture {
  const cols = matrix.length;
  const rows = cols > 0 ? matrix[0].length : 0;

  const canvas = document.createElement("canvas");
  canvas.width = TEX_WIDTH;
  canvas.height = TEX_HEIGHT;
  const ctx = canvas.getContext("2d");

  if (ctx && cols > 0 && rows > 0) {
    const imageData = ctx.createImageData(TEX_WIDTH, TEX_HEIGHT);
    const data = imageData.data;
    const rgba: [number, number, number, number] = [0, 0, 0, 0];

    // Rotation [-Math.PI/2, 0, 0] maps py=0 (UV v=1) -> World Z=-34 (iz=0), px=0 -> World X=-52.5 (ix=0)
    for (let py = 0; py < TEX_HEIGHT; py += 1) {
      const v = (py + 0.5) / TEX_HEIGHT;
      const gz = Math.max(0, Math.min(rows - 1, v * rows - 0.5));
      const z0 = Math.floor(gz);
      const z1 = Math.min(rows - 1, z0 + 1);
      const tz = gz - z0;
      const oneMinusTz = 1 - tz;

      for (let px = 0; px < TEX_WIDTH; px += 1) {
        const u = (px + 0.5) / TEX_WIDTH;
        const gx = Math.max(0, Math.min(cols - 1, u * cols - 0.5));
        const x0 = Math.floor(gx);
        const x1 = Math.min(cols - 1, x0 + 1);
        const tx = gx - x0;

        const v00 = matrix[x0][z0] ?? 0;
        const v10 = matrix[x1][z0] ?? 0;
        const v01 = matrix[x0][z1] ?? 0;
        const v11 = matrix[x1][z1] ?? 0;

        const top = v00 * (1 - tx) + v10 * tx;
        const bottom = v01 * (1 - tx) + v11 * tx;
        const interpolated = top * oneMinusTz + bottom * tz;

        sampleThermalColor(interpolated, rgba);

        const offset = (py * TEX_WIDTH + px) * 4;
        data[offset] = rgba[0];
        data[offset + 1] = rgba[1];
        data[offset + 2] = rgba[2];
        data[offset + 3] = rgba[3];
      }
    }

    ctx.putImageData(imageData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function HeatmapOverlay() {
  const enabled = useUIStore((state) => state.tacticalOverlays.heatmap);
  const pitchControlEnabled = useUIStore(
    (state) => state.tacticalOverlays.pitchControl
  );
  const tacticalScope = useUIStore((state) => state.tacticalScope);
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const matchAnalytics = useUIStore((state) => state.matchAnalytics);

  const activeMatrix = useMemo(() => {
    if (!enabled || !matchAnalytics) return null;
    if (tacticalScope === "HOME") {
      return matchAnalytics.heatmaps.home_team;
    }
    if (tacticalScope === "AWAY") {
      return matchAnalytics.heatmaps.away_team;
    }
    if (selectedPlayerId) {
      return matchAnalytics.heatmaps.players[selectedPlayerId] ?? null;
    }
    return null;
  }, [enabled, matchAnalytics, tacticalScope, selectedPlayerId]);

  const pitchLength = matchAnalytics?.heatmaps.pitch_length_m ?? 105.0;
  const pitchWidth = matchAnalytics?.heatmaps.pitch_width_m ?? 68.0;

  const sceneData = useMemo(() => {
    if (!activeMatrix || activeMatrix.length === 0) {
      return null;
    }
    const geometry = new THREE.PlaneGeometry(pitchLength, pitchWidth);
    const texture = buildHeatmapTexture(activeMatrix);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: HEATMAP_OPACITY,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    return { geometry, texture, material };
  }, [activeMatrix, pitchLength, pitchWidth]);

  useEffect(() => {
    if (!sceneData) return;
    sceneData.texture.needsUpdate = true;
    return () => {
      sceneData.geometry.dispose();
      sceneData.material.dispose();
      sceneData.texture.dispose();
    };
  }, [sceneData]);

  useEffect(() => {
    if (!sceneData) return;
    sceneData.material.opacity = pitchControlEnabled ? 0.34 : HEATMAP_OPACITY;
  }, [sceneData, pitchControlEnabled]);

  if (!sceneData) {
    return null;
  }

  return (
    <mesh
      name="tactical-heatmap-overlay"
      position={[0, HEATMAP_Y, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      geometry={sceneData.geometry}
      material={sceneData.material}
      renderOrder={2}
    />
  );
}
