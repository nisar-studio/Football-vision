import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { frameBuffer } from "../../store/frameBuffer";
import { useUIStore } from "../../store/useUIStore";
import { MatchEventType } from "../../types/matchContract";
import {
  createCalloutBadgeTexture,
  OVERLAY_PITCH_WIDTH,
  OVERLAY_Y_BASE,
  OVERLAY_Y_UPPER,
} from "./overlayUtils";

const PLANE_HEIGHT = 2.6;
const DEFENDER_COLOR = "#00A3FF";
const ATTACKER_INFRINGEMENT_COLOR = "#EF4444";
const ATTACKER_ONSIDE_COLOR = "#F59E0B";

export function OffsidePlane() {
  const activeIncident = useUIStore((state) => state.activeIncident);
  const showRuleOverlays = useUIStore((state) => state.showRuleOverlays);

  const defLaserMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const attLaserMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

  const isOffsideIncident =
    showRuleOverlays &&
    activeIncident !== null &&
    activeIncident.rule_verdict !== null &&
    (activeIncident.event.event_type === MatchEventType.OFFSIDE ||
      activeIncident.rule_verdict.rule_code === "LAW_11_OFFSIDE");

  const sceneData = useMemo(() => {
    if (!isOffsideIncident || !activeIncident?.rule_verdict) {
      return null;
    }

    const { event, rule_verdict: rv } = activeIncident;
    const defenderLineX = rv.defender_line_x ?? event.position?.x ?? 0;
    const attackerX = rv.attacker_x ?? event.position?.x ?? defenderLineX;
    const marginCm = rv.margin_cm ?? 0;
    const freezeTick = rv.freeze_tick ?? event.tick;
    const attackerColor = rv.is_infringement
      ? ATTACKER_INFRINGEMENT_COLOR
      : ATTACKER_ONSIDE_COLOR;

    const freezeFrame = frameBuffer.getFrameAtTick(freezeTick);
    const attackerId = rv.offending_player_id ?? event.primary_player_id;
    const freezeAttacker = freezeFrame?.players.find(
      (p) => p.player_id === attackerId
    );
    const attackerZ = freezeAttacker?.position.z ?? event.position?.z ?? 0;

    // Locate pass origin at release tick for the dashed trajectory arc
    const passEvent = frameBuffer
      .getEvents()
      .find(
        (ev) =>
          ev.event_type === MatchEventType.PASS &&
          Math.abs(ev.tick - freezeTick) <= 1
      );
    const passerId = passEvent?.primary_player_id ?? rv.offending_player_id;
    const freezePasser =
      passEvent && passerId
        ? freezeFrame?.players.find((p) => p.player_id === passerId)
        : undefined;

    const passOriginX =
      freezePasser?.position.x ??
      passEvent?.position?.x ??
      (typeof rv.key_metrics.ball_x === "number"
        ? rv.key_metrics.ball_x
        : freezeFrame?.ball.position.x ?? defenderLineX - 10);
    const passOriginZ =
      freezePasser?.position.z ??
      passEvent?.position?.z ??
      freezeFrame?.ball.position.z ??
      0;

    const targetX = event.position?.x ?? attackerX;
    const targetZ = event.position?.z ?? attackerZ;

    // Static shared geometries built once per active incident
    const verticalPlaneGeo = new THREE.PlaneGeometry(
      OVERLAY_PITCH_WIDTH,
      PLANE_HEIGHT
    );
    const laserStripGeo = new THREE.PlaneGeometry(0.09, OVERLAY_PITCH_WIDTH);

    const defPlaneMat = new THREE.MeshBasicMaterial({
      color: DEFENDER_COLOR,
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const defLaserMat = new THREE.MeshBasicMaterial({
      color: DEFENDER_COLOR,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const attPlaneMat = new THREE.MeshBasicMaterial({
      color: attackerColor,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const attLaserMat = new THREE.MeshBasicMaterial({
      color: attackerColor,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Build parabolic pass trajectory line
    const arcDist = Math.hypot(targetX - passOriginX, targetZ - passOriginZ);
    let passArcLine: THREE.Line | null = null;
    let arcGeo: THREE.BufferGeometry | null = null;
    let arcMat: THREE.LineDashedMaterial | null = null;

    if (arcDist > 0.75) {
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(passOriginX, 0.16, passOriginZ),
        new THREE.Vector3(
          (passOriginX + targetX) * 0.5,
          0.72,
          (passOriginZ + targetZ) * 0.5
        ),
        new THREE.Vector3(targetX, 0.16, targetZ)
      );
      arcGeo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(32));
      arcMat = new THREE.LineDashedMaterial({
        color: DEFENDER_COLOR,
        dashSize: 0.85,
        gapSize: 0.5,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      passArcLine = new THREE.Line(arcGeo, arcMat);
      passArcLine.computeLineDistances();
    }

    const signedMargin =
      marginCm >= 0 ? `+${marginCm.toFixed(1)}` : marginCm.toFixed(1);
    const title = rv.is_infringement
      ? `${signedMargin} cm OFFSIDE`
      : "ONSIDE · CLEAR";
    const subtitle = `FREEZE TICK ${freezeTick} · LINE X=${defenderLineX.toFixed(2)}m · LAW 11`;

    const badgeTex = createCalloutBadgeTexture({
      title,
      subtitle,
      accentColor: attackerColor,
    });
    const badgeMat = new THREE.SpriteMaterial({
      map: badgeTex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    return {
      defenderLineX,
      attackerX,
      attackerZ,
      verticalPlaneGeo,
      laserStripGeo,
      defPlaneMat,
      defLaserMat,
      attPlaneMat,
      attLaserMat,
      passArcLine,
      arcGeo,
      arcMat,
      badgeTex,
      badgeMat,
    };
  }, [isOffsideIncident, activeIncident]);

  useEffect(() => {
    if (!sceneData) {
      defLaserMatRef.current = null;
      attLaserMatRef.current = null;
      return;
    }
    defLaserMatRef.current = sceneData.defLaserMat;
    attLaserMatRef.current = sceneData.attLaserMat;

    return () => {
      defLaserMatRef.current = null;
      attLaserMatRef.current = null;
      sceneData.verticalPlaneGeo.dispose();
      sceneData.laserStripGeo.dispose();
      sceneData.defPlaneMat.dispose();
      sceneData.defLaserMat.dispose();
      sceneData.attPlaneMat.dispose();
      sceneData.attLaserMat.dispose();
      sceneData.arcGeo?.dispose();
      sceneData.arcMat?.dispose();
      sceneData.badgeTex.dispose();
      sceneData.badgeMat.dispose();
    };
  }, [sceneData]);

  useFrame((state) => {
    if (!defLaserMatRef.current || !attLaserMatRef.current) return;
    const pulse = 0.78 + 0.14 * Math.sin(state.clock.elapsedTime * 3.2);
    defLaserMatRef.current.opacity = pulse;
    attLaserMatRef.current.opacity = pulse;
  });

  if (!sceneData) {
    return null;
  }

  return (
    <group name="var-offside-plane-overlay">
      {/* Defender Last-Line Vertical Plane & Laser */}
      <mesh
        position={[sceneData.defenderLineX, OVERLAY_Y_BASE + PLANE_HEIGHT / 2, 0]}
        rotation={[0, Math.PI / 2, 0]}
        geometry={sceneData.verticalPlaneGeo}
        material={sceneData.defPlaneMat}
      />
      <mesh
        position={[sceneData.defenderLineX, OVERLAY_Y_BASE, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.laserStripGeo}
        material={sceneData.defLaserMat}
      />

      {/* Attacker Margin Vertical Plane & Laser */}
      <mesh
        position={[sceneData.attackerX, OVERLAY_Y_BASE + PLANE_HEIGHT / 2, 0]}
        rotation={[0, Math.PI / 2, 0]}
        geometry={sceneData.verticalPlaneGeo}
        material={sceneData.attPlaneMat}
      />
      <mesh
        position={[sceneData.attackerX, OVERLAY_Y_UPPER, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneData.laserStripGeo}
        material={sceneData.attLaserMat}
      />

      {/* Dashed Pass-Release Trajectory Arc */}
      {sceneData.passArcLine ? (
        <primitive object={sceneData.passArcLine} />
      ) : null}

      {/* Floating Margin Callout Badge */}
      <sprite
        position={[sceneData.attackerX, 2.95, sceneData.attackerZ]}
        scale={[4.0, 1.25, 1]}
        material={sceneData.badgeMat}
      />
    </group>
  );
}
