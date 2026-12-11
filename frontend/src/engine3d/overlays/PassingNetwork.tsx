import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useUIStore } from "../../store/useUIStore";
import { TeamSide } from "../../types/matchContract";

const NODE_Y = 0.12;
const EDGE_Y = 0.095;
const UP_VECTOR = new THREE.Vector3(0, 1, 0);

function createNumberBadgeTexture(
  jersey: number,
  bgColor: string,
  textColor: string
): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 26, 0, Math.PI * 2);
    ctx.fillStyle = bgColor;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.font = "700 24px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(jersey), size / 2, size / 2 + 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function PassingNetwork() {
  const enabled = useUIStore((state) => state.tacticalOverlays.passingNetwork);
  const heatmapActive = useUIStore((state) => state.tacticalOverlays.heatmap);
  const tacticalScope = useUIStore((state) => state.tacticalScope);
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const matchAnalytics = useUIStore((state) => state.matchAnalytics);

  const activeTeamNetwork = useMemo(() => {
    if (!enabled || !matchAnalytics) return null;
    if (tacticalScope === "HOME") {
      return matchAnalytics.passing_networks.home;
    }
    if (tacticalScope === "AWAY") {
      return matchAnalytics.passing_networks.away;
    }
    if (selectedPlayerId) {
      const inAway = matchAnalytics.passing_networks.away.nodes.some(
        (n) => n.player_id === selectedPlayerId
      );
      return inAway
        ? matchAnalytics.passing_networks.away
        : matchAnalytics.passing_networks.home;
    }
    return matchAnalytics.passing_networks.home;
  }, [enabled, matchAnalytics, tacticalScope, selectedPlayerId]);

  const dimMultiplier = heatmapActive ? 0.65 : 1.0;

  const sceneData = useMemo(() => {
    if (!activeTeamNetwork || activeTeamNetwork.nodes.length === 0) {
      return null;
    }

    const isHome = activeTeamNetwork.team === TeamSide.HOME;
    const accentHex = isHome ? "#00A3FF" : "#F4F4F5";
    const fillHex = isHome ? "#064E7A" : "#27272A";
    const badgeTextHex = "#FFFFFF";

    const unitDiskGeo = new THREE.CylinderGeometry(1, 1, 0.04, 24);
    const unitRingGeo = new THREE.RingGeometry(0.86, 1.04, 28);
    const unitEdgeGeo = new THREE.CylinderGeometry(1, 1, 1, 10);

    const nodeFillMat = new THREE.MeshBasicMaterial({
      color: fillHex,
      transparent: true,
      opacity: 0.88 * dimMultiplier,
      depthWrite: false,
    });
    const nodeRingMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.95 * dimMultiplier,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const highlightRingMat = new THREE.MeshBasicMaterial({
      color: "#F59E0B",
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const nodeById = new Map(
      activeTeamNetwork.nodes.map((node) => [node.player_id, node])
    );

    const nodes = activeTeamNetwork.nodes.map((node) => {
      const activity = Math.max(
        node.touch_count,
        node.passes_made + node.passes_received
      );
      const radius = 0.56 + Math.sqrt(Math.min(activity, 36) / 36) * 0.76;
      const isHighlighted =
        tacticalScope === "SELECTED_PLAYER" &&
        selectedPlayerId === node.player_id;

      const badgeTex = createNumberBadgeTexture(
        node.jersey_number,
        fillHex,
        badgeTextHex
      );
      const badgeMat = new THREE.SpriteMaterial({
        map: badgeTex,
        transparent: true,
        opacity: 0.95 * dimMultiplier,
        depthTest: false,
        depthWrite: false,
      });

      return {
        node,
        radius,
        isHighlighted,
        badgeTex,
        badgeMat,
      };
    });

    // Lookup reverse pairs so A->B and B->A run cleanly side-by-side without z-fighting
    const pairKeys = new Set(
      activeTeamNetwork.edges.map(
        (e) => `${e.from_player_id}->${e.to_player_id}`
      )
    );
    const maxPassCount = Math.max(
      1,
      ...activeTeamNetwork.edges.map((e) => e.pass_count)
    );

    const edges: Array<{
      key: string;
      position: [number, number, number];
      quaternion: THREE.Quaternion;
      radius: number;
      length: number;
      material: THREE.MeshBasicMaterial;
    }> = [];

    for (const edge of activeTeamNetwork.edges) {
      if (edge.from_player_id === edge.to_player_id) continue;
      const src = nodeById.get(edge.from_player_id);
      const dst = nodeById.get(edge.to_player_id);
      if (!src || !dst) continue;

      const dx = dst.avg_x - src.avg_x;
      const dz = dst.avg_z - src.avg_z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.8) continue;

      const hasReverse = pairKeys.has(
        `${edge.to_player_id}->${edge.from_player_id}`
      );
      const sideOffset = hasReverse ? 0.18 : 0.0;
      const nx = -dz / dist;
      const nz = dx / dist;

      const sx = src.avg_x + nx * sideOffset;
      const sz = src.avg_z + nz * sideOffset;
      const tx = dst.avg_x + nx * sideOffset;
      const tz = dst.avg_z + nz * sideOffset;

      const ratio = edge.pass_count / maxPassCount;
      const isConnectedToSelected =
        tacticalScope === "SELECTED_PLAYER" &&
        selectedPlayerId !== null &&
        (edge.from_player_id === selectedPlayerId ||
          edge.to_player_id === selectedPlayerId);

      const dir = new THREE.Vector3(tx - sx, 0, tz - sz).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(UP_VECTOR, dir);
      const radius = 0.055 + ratio * 0.165;
      const baseOpacity =
        tacticalScope === "SELECTED_PLAYER" && selectedPlayerId
          ? isConnectedToSelected
            ? 0.45 + ratio * 0.5
            : 0.14
          : 0.28 + ratio * 0.62;

      const material = new THREE.MeshBasicMaterial({
        color: isConnectedToSelected ? "#F59E0B" : accentHex,
        transparent: true,
        opacity: Math.min(0.95, baseOpacity * dimMultiplier),
        depthWrite: false,
      });

      edges.push({
        key: `${edge.from_player_id}->${edge.to_player_id}`,
        position: [(sx + tx) * 0.5, EDGE_Y, (sz + tz) * 0.5],
        quaternion: quat,
        radius,
        length: Math.max(0.2, dist - 0.9),
        material,
      });
    }

    return {
      unitDiskGeo,
      unitRingGeo,
      unitEdgeGeo,
      nodeFillMat,
      nodeRingMat,
      highlightRingMat,
      nodes,
      edges,
    };
  }, [activeTeamNetwork, dimMultiplier, tacticalScope, selectedPlayerId]);

  useEffect(() => {
    if (!sceneData) return;
    for (const n of sceneData.nodes) {
      n.badgeTex.needsUpdate = true;
    }
    return () => {
      sceneData.unitDiskGeo.dispose();
      sceneData.unitRingGeo.dispose();
      sceneData.unitEdgeGeo.dispose();
      sceneData.nodeFillMat.dispose();
      sceneData.nodeRingMat.dispose();
      sceneData.highlightRingMat.dispose();
      for (const n of sceneData.nodes) {
        n.badgeTex.dispose();
        n.badgeMat.dispose();
      }
      for (const e of sceneData.edges) {
        e.material.dispose();
      }
    };
  }, [sceneData]);

  if (!sceneData) {
    return null;
  }

  return (
    <group name="tactical-passing-network-overlay">
      {sceneData.edges.map((edge) => (
        <mesh
          key={edge.key}
          position={edge.position}
          quaternion={edge.quaternion}
          scale={[edge.radius, edge.length, edge.radius]}
          geometry={sceneData.unitEdgeGeo}
          material={edge.material}
          renderOrder={3}
        />
      ))}

      {sceneData.nodes.map(({ node, radius, isHighlighted, badgeMat }) => (
        <group key={node.player_id} position={[node.avg_x, NODE_Y, node.avg_z]}>
          <mesh
            scale={[radius, 1, radius]}
            geometry={sceneData.unitDiskGeo}
            material={sceneData.nodeFillMat}
            renderOrder={4}
          />
          <mesh
            position={[0, 0.025, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
            scale={[radius * 1.1, radius * 1.1, 1]}
            geometry={sceneData.unitRingGeo}
            material={
              isHighlighted ? sceneData.highlightRingMat : sceneData.nodeRingMat
            }
            renderOrder={4}
          />
          <sprite
            position={[0, 0.72, 0]}
            scale={[1.05, 1.05, 1]}
            material={badgeMat}
            renderOrder={5}
          />
        </group>
      ))}
    </group>
  );
}
