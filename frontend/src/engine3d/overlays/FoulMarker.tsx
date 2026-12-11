import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { frameBuffer } from "../../store/frameBuffer";
import { useUIStore } from "../../store/useUIStore";
import { MatchEventType } from "../../types/matchContract";
import {
  createCalloutBadgeTexture,
  OVERLAY_Y_BASE,
  OVERLAY_Y_UPPER,
  PENALTY_BOX_HALF_Z,
  PENALTY_BOX_X_MAX,
  PENALTY_BOX_X_MIN,
} from "./overlayUtils";

function resolveSanctionAccent(sanction: string): string {
  if (sanction === "RED_CARD") return "#EF4444";
  if (sanction === "YELLOW_CARD") return "#F59E0B";
  return "#00A3FF";
}

function formatDecisionLabel(decision: string, sanction: string): string {
  const cleanDecision = decision.replace(/_/g, " ");
  if (sanction === "RED_CARD") return `${cleanDecision} · RED CARD`;
  if (sanction === "YELLOW_CARD") return `${cleanDecision} · YELLOW CARD`;
  return cleanDecision;
}

export function FoulMarker() {
  const activeIncident = useUIStore((state) => state.activeIncident);
  const showRuleOverlays = useUIStore((state) => state.showRuleOverlays);

  const pulseRingRef = useRef<THREE.Mesh | null>(null);
  const pulseMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

  const isFoulOrHandballIncident =
    showRuleOverlays &&
    activeIncident !== null &&
    activeIncident.rule_verdict !== null &&
    (activeIncident.event.event_type === MatchEventType.FOUL ||
      activeIncident.event.event_type === MatchEventType.PENALTY ||
      activeIncident.rule_verdict.rule_code === "LAW_12_TACKLE" ||
      activeIncident.rule_verdict.rule_code === "LAW_12_HANDBALL");

  const sceneData = useMemo(() => {
    if (!isFoulOrHandballIncident || !activeIncident?.rule_verdict) {
      return null;
    }

    const { event, rule_verdict: rv } = activeIncident;
    const contactX = rv.contact_x ?? event.position?.x ?? 0;
    const contactZ = rv.contact_z ?? event.position?.z ?? 0;
    const inBox =
      rv.in_penalty_area ??
      (Math.abs(contactX) >= PENALTY_BOX_X_MIN &&
        Math.abs(contactZ) <= PENALTY_BOX_HALF_Z);

    const accentColor = resolveSanctionAccent(rv.sanction);
    const boxHighlightColor = inBox ? accentColor : "#00A3FF";

    // Approach orientation derived from offending player's velocity/yaw at freeze tick
    const freezeFrame = frameBuffer.getFrameAtTick(rv.freeze_tick ?? event.tick);
    const offenderId =
      rv.offending_player_id ??
      event.secondary_player_id ??
      event.primary_player_id;
    const offenderFrame = freezeFrame?.players.find(
      (p) => p.player_id === offenderId
    );
    const approachYaw =
      offenderFrame?.facing_yaw_rad ??
      (contactX >= 0 ? Math.PI / 2 : -Math.PI / 2);

    // Impact geometries & materials
    const outerPulseGeo = new THREE.RingGeometry(0.85, 1.06, 48);
    const innerRingGeo = new THREE.RingGeometry(0.36, 0.5, 36);
    const centerDotGeo = new THREE.CircleGeometry(0.18, 24);

    // Directional approach arrow stem + arrowhead chevron
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 1.35);
    arrowShape.lineTo(0.36, 0.72);
    arrowShape.lineTo(0.12, 0.72);
    arrowShape.lineTo(0.12, 0.15);
    arrowShape.lineTo(-0.12, 0.15);
    arrowShape.lineTo(-0.12, 0.72);
    arrowShape.lineTo(-0.36, 0.72);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);

    const pulseMat = new THREE.MeshBasicMaterial({
      color: accentColor,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const innerMat = new THREE.MeshBasicMaterial({
      color: accentColor,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const arrowMat = new THREE.MeshBasicMaterial({
      color: "#FFFFFF",
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Relevant 16.5m penalty box perimeter strips (zero Z-fighting at y = OVERLAY_Y_BASE)
    const sideSign = contactX >= 0 ? 1 : -1;
    const boxMinX =
      sideSign > 0 ? PENALTY_BOX_X_MIN : -PENALTY_BOX_X_MAX;
    const boxMaxX =
      sideSign > 0 ? PENALTY_BOX_X_MAX : -PENALTY_BOX_X_MIN;
    const boxCenterX = (boxMinX + boxMaxX) * 0.5;
    const boxDepth = PENALTY_BOX_X_MAX - PENALTY_BOX_X_MIN; // 16.5m
    const boxWidth = PENALTY_BOX_HALF_Z * 2; // 40.32m

    const boxFillGeo = new THREE.PlaneGeometry(boxDepth, boxWidth);
    const boxEdgeDepthGeo = new THREE.PlaneGeometry(boxDepth, 0.1);
    const boxEdgeWidthGeo = new THREE.PlaneGeometry(0.1, boxWidth);

    const boxFillMat = new THREE.MeshBasicMaterial({
      color: boxHighlightColor,
      transparent: true,
      opacity: inBox ? 0.065 : 0.02,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const boxEdgeMat = new THREE.MeshBasicMaterial({
      color: boxHighlightColor,
      transparent: true,
      opacity: inBox ? 0.78 : 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const isHandball = rv.rule_code === "LAW_12_HANDBALL";
    const headline = formatDecisionLabel(rv.decision, rv.sanction);
    const zoneNote = inBox ? "INSIDE 16.5m BOX" : "OUTSIDE BOX";
    const subtitle = isHandball
      ? `HANDBALL · ${zoneNote} · (${contactX.toFixed(1)}m, ${contactZ.toFixed(1)}m)`
      : `${zoneNote} · (${contactX.toFixed(1)}m, ${contactZ.toFixed(1)}m) · ${rv.ifab_laws.join(" & ").replace(/_/g, " ")}`;

    const badgeTex = createCalloutBadgeTexture({
      title: headline,
      subtitle,
      accentColor,
    });
    const badgeMat = new THREE.SpriteMaterial({
      map: badgeTex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    return {
      contactX,
      contactZ,
      approachYaw,
      boxMinX,
      boxMaxX,
      boxCenterX,
      outerPulseGeo,
      innerRingGeo,
      centerDotGeo,
      arrowGeo,
      pulseMat,
      innerMat,
      arrowMat,
      boxFillGeo,
      boxEdgeDepthGeo,
      boxEdgeWidthGeo,
      boxFillMat,
      boxEdgeMat,
      badgeTex,
      badgeMat,
    };
  }, [isFoulOrHandballIncident, activeIncident]);

  useEffect(() => {
    if (!sceneData) {
      pulseMatRef.current = null;
      return;
    }
    pulseMatRef.current = sceneData.pulseMat;

    return () => {
      pulseMatRef.current = null;
      sceneData.outerPulseGeo.dispose();
      sceneData.innerRingGeo.dispose();
      sceneData.centerDotGeo.dispose();
      sceneData.arrowGeo.dispose();
      sceneData.pulseMat.dispose();
      sceneData.innerMat.dispose();
      sceneData.arrowMat.dispose();
      sceneData.boxFillGeo.dispose();
      sceneData.boxEdgeDepthGeo.dispose();
      sceneData.boxEdgeWidthGeo.dispose();
      sceneData.boxFillMat.dispose();
      sceneData.boxEdgeMat.dispose();
      sceneData.badgeTex.dispose();
      sceneData.badgeMat.dispose();
    };
  }, [sceneData]);

  useFrame((state) => {
    const ring = pulseRingRef.current;
    const mat = pulseMatRef.current;
    if (!ring || !mat) return;

    const cycle = (state.clock.elapsedTime * 0.9) % 1;
    const scale = 1.0 + cycle * 0.65;
    ring.scale.set(scale, scale, 1);
    mat.opacity = 0.78 * (1 - cycle);
  });

  if (!sceneData) {
    return null;
  }

  return (
    <group name="var-foul-marker-overlay">
      {/* 16.5m Penalty Area Reference Boundary Highlight */}
      <mesh
        position={[sceneData.boxCenterX, OVERLAY_Y_BASE - 0.004, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.boxFillGeo}
        material={sceneData.boxFillMat}
      />
      <mesh
        position={[sceneData.boxMinX, OVERLAY_Y_BASE, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.boxEdgeWidthGeo}
        material={sceneData.boxEdgeMat}
      />
      <mesh
        position={[sceneData.boxMaxX, OVERLAY_Y_BASE, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.boxEdgeWidthGeo}
        material={sceneData.boxEdgeMat}
      />
      <mesh
        position={[sceneData.boxCenterX, OVERLAY_Y_BASE, PENALTY_BOX_HALF_Z]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.boxEdgeDepthGeo}
        material={sceneData.boxEdgeMat}
      />
      <mesh
        position={[sceneData.boxCenterX, OVERLAY_Y_BASE, -PENALTY_BOX_HALF_Z]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.boxEdgeDepthGeo}
        material={sceneData.boxEdgeMat}
      />

      {/* Concentric Foul / Handball Impact Marker at (contact_x, 0.043, contact_z) */}
      <mesh
        ref={pulseRingRef}
        position={[sceneData.contactX, OVERLAY_Y_UPPER, sceneData.contactZ]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.outerPulseGeo}
        material={sceneData.pulseMat}
      />
      <mesh
        position={[sceneData.contactX, OVERLAY_Y_UPPER + 0.002, sceneData.contactZ]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.innerRingGeo}
        material={sceneData.innerMat}
      />
      <mesh
        position={[sceneData.contactX, OVERLAY_Y_UPPER + 0.003, sceneData.contactZ]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.centerDotGeo}
        material={sceneData.innerMat}
      />

      {/* Directional Approach Chevron */}
      <mesh
        position={[sceneData.contactX, OVERLAY_Y_UPPER + 0.005, sceneData.contactZ]}
        rotation={[-Math.PI / 2, 0, sceneData.approachYaw - Math.PI]}
        geometry={sceneData.arrowGeo}
        material={sceneData.arrowMat}
      />

      {/* Floating Decision & Law Callout Sprite */}
      <sprite
        position={[sceneData.contactX, 3.45, sceneData.contactZ]}
        scale={[5.0, 1.32, 1]}
        material={sceneData.badgeMat}
      />
    </group>
  );
}
