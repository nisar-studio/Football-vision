import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useUIStore } from "../../store/useUIStore";
import type { ShotOutcome } from "../../types/analytics";
import { TeamSide } from "../../types/matchContract";

const SHOT_Y = 0.052;
const TRAJECTORY_Y = 0.048;

const OUTCOME_COLORS: Record<ShotOutcome, string> = {
  GOAL: "#22C55E",
  SAVED: "#00A3FF",
  OFF_TARGET: "#71717A",
};

export function ShotMapOverlay() {
  const enabled = useUIStore((state) => state.tacticalOverlays.shotMap);
  const tacticalScope = useUIStore((state) => state.tacticalScope);
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const matchAnalytics = useUIStore((state) => state.matchAnalytics);

  const visibleShots = useMemo(() => {
    if (!enabled || !matchAnalytics || matchAnalytics.shot_map.length === 0) {
      return [];
    }
    return matchAnalytics.shot_map.filter((shot) => {
      if (tacticalScope === "HOME") return shot.team === TeamSide.HOME;
      if (tacticalScope === "AWAY") return shot.team === TeamSide.AWAY;
      if (selectedPlayerId) return shot.player_id === selectedPlayerId;
      return false;
    });
  }, [enabled, matchAnalytics, tacticalScope, selectedPlayerId]);

  const sceneData = useMemo(() => {
    if (visibleShots.length === 0) {
      return null;
    }

    const unitDiskGeo = new THREE.CircleGeometry(1, 28);
    const unitRingGeo = new THREE.RingGeometry(0.84, 1.05, 32);
    const unitGoalBeaconGeo = new THREE.CylinderGeometry(0.055, 0.055, 1.0, 10);

    const diskMats: Record<ShotOutcome, THREE.MeshBasicMaterial> = {
      GOAL: new THREE.MeshBasicMaterial({
        color: OUTCOME_COLORS.GOAL,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      SAVED: new THREE.MeshBasicMaterial({
        color: OUTCOME_COLORS.SAVED,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      OFF_TARGET: new THREE.MeshBasicMaterial({
        color: OUTCOME_COLORS.OFF_TARGET,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    };

    const ringMats: Record<ShotOutcome, THREE.MeshBasicMaterial> = {
      GOAL: new THREE.MeshBasicMaterial({
        color: OUTCOME_COLORS.GOAL,
        transparent: true,
        opacity: 0.96,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      SAVED: new THREE.MeshBasicMaterial({
        color: OUTCOME_COLORS.SAVED,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      OFF_TARGET: new THREE.MeshBasicMaterial({
        color: "#A1A1AA",
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    };

    const beaconMat = new THREE.MeshBasicMaterial({
      color: OUTCOME_COLORS.GOAL,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });

    // Build all trajectory vectors toward target goal mouth in a single LineSegments draw call
    const linePositions = new Float32Array(visibleShots.length * 6);
    const lineColors = new Float32Array(visibleShots.length * 6);
    const cTemp = new THREE.Color();

    const markers = visibleShots.map((shot, idx) => {
      const targetGoalX = shot.team === TeamSide.HOME ? 52.5 : -52.5;
      const radius = 0.44 + Math.sqrt(Math.max(0.01, shot.xg)) * 1.15;

      cTemp.set(OUTCOME_COLORS[shot.outcome]);
      const base = idx * 6;
      linePositions[base] = shot.x;
      linePositions[base + 1] = TRAJECTORY_Y;
      linePositions[base + 2] = shot.z;
      linePositions[base + 3] = targetGoalX;
      linePositions[base + 4] = TRAJECTORY_Y;
      linePositions[base + 5] = 0;

      const tailScale = shot.is_goal ? 1.0 : shot.is_on_target ? 0.72 : 0.42;
      lineColors[base] = cTemp.r * tailScale;
      lineColors[base + 1] = cTemp.g * tailScale;
      lineColors[base + 2] = cTemp.b * tailScale;
      lineColors[base + 3] = cTemp.r * tailScale * 0.65;
      lineColors[base + 4] = cTemp.g * tailScale * 0.65;
      lineColors[base + 5] = cTemp.b * tailScale * 0.65;

      return { shot, radius };
    });

    const linesGeo = new THREE.BufferGeometry();
    linesGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(linePositions, 3)
    );
    linesGeo.setAttribute("color", new THREE.BufferAttribute(lineColors, 3));

    const linesMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
    });

    return {
      unitDiskGeo,
      unitRingGeo,
      unitGoalBeaconGeo,
      diskMats,
      ringMats,
      beaconMat,
      linesGeo,
      linesMat,
      markers,
    };
  }, [visibleShots]);

  useEffect(() => {
    if (!sceneData) return;
    return () => {
      sceneData.unitDiskGeo.dispose();
      sceneData.unitRingGeo.dispose();
      sceneData.unitGoalBeaconGeo.dispose();
      sceneData.linesGeo.dispose();
      sceneData.linesMat.dispose();
      sceneData.beaconMat.dispose();
      for (const m of Object.values(sceneData.diskMats)) m.dispose();
      for (const m of Object.values(sceneData.ringMats)) m.dispose();
    };
  }, [sceneData]);

  if (!sceneData) {
    return null;
  }

  return (
    <group name="tactical-shot-map-overlay">
      <lineSegments
        geometry={sceneData.linesGeo}
        material={sceneData.linesMat}
        renderOrder={3}
      />

      {sceneData.markers.map(({ shot, radius }) => (
        <group key={shot.event_id} position={[shot.x, SHOT_Y, shot.z]}>
          <mesh
            rotation={[-Math.PI / 2, 0, 0]}
            scale={[radius, radius, 1]}
            geometry={sceneData.unitDiskGeo}
            material={sceneData.diskMats[shot.outcome]}
            renderOrder={4}
          />
          <mesh
            position={[0, 0.004, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
            scale={[radius, radius, 1]}
            geometry={sceneData.unitRingGeo}
            material={sceneData.ringMats[shot.outcome]}
            renderOrder={4}
          />
          {shot.is_goal ? (
            <mesh
              position={[0, 0.45, 0]}
              scale={[1, 0.9, 1]}
              geometry={sceneData.unitGoalBeaconGeo}
              material={sceneData.beaconMat}
              renderOrder={5}
            />
          ) : null}
        </group>
      ))}
    </group>
  );
}
