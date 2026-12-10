import { useEffect, useMemo } from "react";
import * as THREE from "three";

export const PITCH_LENGTH = 105.0;
export const PITCH_WIDTH = 68.0;
export const HALF_LENGTH = PITCH_LENGTH / 2; // 52.5m
export const HALF_WIDTH = PITCH_WIDTH / 2; // 34.0m
export const LINE_WIDTH = 0.12;
export const LINE_Y = 0.015;

const CENTER_CIRCLE_RADIUS = 9.15;
const PENALTY_AREA_DEPTH = 16.5;
const PENALTY_AREA_HALF_WIDTH = 20.16; // 40.32m / 2
const GOAL_AREA_DEPTH = 5.5;
const GOAL_AREA_HALF_WIDTH = 9.16; // 18.32m / 2
const PENALTY_SPOT_X = HALF_LENGTH - 11.0; // 41.5m
const CORNER_ARC_RADIUS = 1.0;

const GOAL_WIDTH = 7.32;
const GOAL_HALF_WIDTH = GOAL_WIDTH / 2; // 3.66m
const GOAL_HEIGHT = 2.44;
const GOAL_DEPTH = 2.0;
const POST_RADIUS = 0.06;

const PENALTY_ARC_HALF_ANGLE = Math.acos(
  (PENALTY_SPOT_X - (HALF_LENGTH - PENALTY_AREA_DEPTH)) / CENTER_CIRCLE_RADIUS
);

function createPitchTurfTexture(): THREE.CanvasTexture {
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // 20 alternating stripes across 105m (5.25m per band; halfway line x=0 sits on stripe boundary)
    const stripeCount = 20;
    const stripeWidth = width / stripeCount;

    for (let i = 0; i < stripeCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? "#184627" : "#1d532f";
      ctx.fillRect(i * stripeWidth, 0, Math.ceil(stripeWidth), height);
    }

    // Subtle organic grass blade variation to avoid flat plastic look without noisy artifacts
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    let seed = 1337;
    for (let idx = 0; idx < data.length; idx += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const jitter = ((seed >>> 24) / 255 - 0.5) * 9;
      data[idx] = Math.max(0, Math.min(255, data[idx] + jitter * 0.6));
      data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + jitter));
      data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + jitter * 0.5));
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function createGoalNetTexture(repeatX: number, repeatY: number): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = "rgba(235, 240, 245, 0.72)";
    ctx.lineWidth = 4;

    // Crisp woven diamond / square net grid
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(size, size);
    ctx.moveTo(size, 0);
    ctx.lineTo(0, size);
    ctx.stroke();

    ctx.strokeStyle = "rgba(235, 240, 245, 0.35)";
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, size, size);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

interface LineRectProps {
  x: number;
  z: number;
  lengthX: number;
  lengthZ: number;
}

function LineRect({ x, z, lengthX, lengthZ }: LineRectProps) {
  return (
    <mesh position={[x, LINE_Y, z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[lengthX, lengthZ]} />
      <meshStandardMaterial
        color="#eef2f6"
        roughness={0.78}
        metalness={0.02}
        polygonOffset
        polygonOffsetFactor={-1}
      />
    </mesh>
  );
}

interface ArcMarkingProps {
  x: number;
  z: number;
  radius: number;
  thetaStart: number;
  thetaLength: number;
  segments?: number;
}

function ArcMarking({
  x,
  z,
  radius,
  thetaStart,
  thetaLength,
  segments = 48,
}: ArcMarkingProps) {
  const halfStroke = LINE_WIDTH / 2;
  return (
    <mesh position={[x, LINE_Y, z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <ringGeometry
        args={[
          radius - halfStroke,
          radius + halfStroke,
          segments,
          1,
          thetaStart,
          thetaLength,
        ]}
      />
      <meshStandardMaterial
        color="#eef2f6"
        roughness={0.78}
        metalness={0.02}
        polygonOffset
        polygonOffsetFactor={-1}
      />
    </mesh>
  );
}

interface PenaltyBoxProps {
  side: -1 | 1;
}

function PenaltyBoxMarkings({ side }: PenaltyBoxProps) {
  const goalLineX = side * HALF_LENGTH;
  const penaltyFrontX = side * (HALF_LENGTH - PENALTY_AREA_DEPTH);
  const penaltyMidX = (goalLineX + penaltyFrontX) / 2;
  const goalAreaFrontX = side * (HALF_LENGTH - GOAL_AREA_DEPTH);
  const goalAreaMidX = (goalLineX + goalAreaFrontX) / 2;
  const penaltySpotX = side * PENALTY_SPOT_X;
  const arcThetaStart =
    side === -1 ? -PENALTY_ARC_HALF_ANGLE : Math.PI - PENALTY_ARC_HALF_ANGLE;

  return (
    <group>
      {/* 18-yard penalty area */}
      <LineRect
        x={penaltyFrontX}
        z={0}
        lengthX={LINE_WIDTH}
        lengthZ={PENALTY_AREA_HALF_WIDTH * 2 + LINE_WIDTH}
      />
      <LineRect
        x={penaltyMidX}
        z={-PENALTY_AREA_HALF_WIDTH}
        lengthX={PENALTY_AREA_DEPTH}
        lengthZ={LINE_WIDTH}
      />
      <LineRect
        x={penaltyMidX}
        z={PENALTY_AREA_HALF_WIDTH}
        lengthX={PENALTY_AREA_DEPTH}
        lengthZ={LINE_WIDTH}
      />

      {/* 6-yard goal area */}
      <LineRect
        x={goalAreaFrontX}
        z={0}
        lengthX={LINE_WIDTH}
        lengthZ={GOAL_AREA_HALF_WIDTH * 2 + LINE_WIDTH}
      />
      <LineRect
        x={goalAreaMidX}
        z={-GOAL_AREA_HALF_WIDTH}
        lengthX={GOAL_AREA_DEPTH}
        lengthZ={LINE_WIDTH}
      />
      <LineRect
        x={goalAreaMidX}
        z={GOAL_AREA_HALF_WIDTH}
        lengthX={GOAL_AREA_DEPTH}
        lengthZ={LINE_WIDTH}
      />

      {/* Penalty spot (11m from goal line) */}
      <mesh
        position={[penaltySpotX, LINE_Y, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
      >
        <circleGeometry args={[0.18, 24]} />
        <meshStandardMaterial color="#eef2f6" roughness={0.75} />
      </mesh>

      {/* Penalty arc (D) outside 18-yard box */}
      <ArcMarking
        x={penaltySpotX}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={arcThetaStart}
        thetaLength={PENALTY_ARC_HALF_ANGLE * 2}
        segments={40}
      />
    </group>
  );
}

interface RegulationGoalProps {
  side: -1 | 1;
}

function RegulationGoal({ side }: RegulationGoalProps) {
  const lineX = side * HALF_LENGTH;
  const backX = side * (HALF_LENGTH + GOAL_DEPTH);
  const midX = (lineX + backX) / 2;
  const postZ = GOAL_HALF_WIDTH + POST_RADIUS;
  const crossbarY = GOAL_HEIGHT + POST_RADIUS;
  const postHeight = crossbarY;
  const crossbarSpan = GOAL_WIDTH + POST_RADIUS * 4;
  const stanchionRadius = 0.032;

  const backNetTex = useMemo(() => createGoalNetTexture(26, 9), []);
  const topNetTex = useMemo(() => createGoalNetTexture(26, 7), []);
  const sideNetTex = useMemo(() => createGoalNetTexture(7, 9), []);

  useEffect(() => {
    return () => {
      backNetTex.dispose();
      topNetTex.dispose();
      sideNetTex.dispose();
    };
  }, [backNetTex, topNetTex, sideNetTex]);

  return (
    <group name={side === -1 ? "goal-home" : "goal-away"}>
      {/* Regulation front goalposts (7.32m inner clearance) */}
      <mesh position={[lineX, postHeight / 2, -postZ]} castShadow receiveShadow>
        <cylinderGeometry args={[POST_RADIUS, POST_RADIUS, postHeight, 20]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.28} metalness={0.35} />
      </mesh>
      <mesh position={[lineX, postHeight / 2, postZ]} castShadow receiveShadow>
        <cylinderGeometry args={[POST_RADIUS, POST_RADIUS, postHeight, 20]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.28} metalness={0.35} />
      </mesh>

      {/* Crossbar (2.44m inner height) */}
      <mesh
        position={[lineX, crossbarY, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        castShadow
        receiveShadow
      >
        <cylinderGeometry args={[POST_RADIUS, POST_RADIUS, crossbarSpan, 20]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.28} metalness={0.35} />
      </mesh>

      {/* Rear stanchion frame */}
      {([-postZ, postZ] as const).map((zPos, idx) => (
        <group key={idx}>
          {/* Top depth bar */}
          <mesh
            position={[midX, crossbarY, zPos]}
            rotation={[0, 0, Math.PI / 2]}
            castShadow
          >
            <cylinderGeometry
              args={[stanchionRadius, stanchionRadius, GOAL_DEPTH, 12]}
            />
            <meshStandardMaterial color="#cbd5e1" roughness={0.4} metalness={0.5} />
          </mesh>
          {/* Back vertical stanchion */}
          <mesh position={[backX, postHeight / 2, zPos]} castShadow>
            <cylinderGeometry
              args={[stanchionRadius, stanchionRadius, postHeight, 12]}
            />
            <meshStandardMaterial color="#cbd5e1" roughness={0.4} metalness={0.5} />
          </mesh>
          {/* Base ground bar */}
          <mesh
            position={[midX, stanchionRadius, zPos]}
            rotation={[0, 0, Math.PI / 2]}
            receiveShadow
          >
            <cylinderGeometry
              args={[stanchionRadius, stanchionRadius, GOAL_DEPTH, 12]}
            />
            <meshStandardMaterial color="#94a3b8" roughness={0.5} metalness={0.45} />
          </mesh>
        </group>
      ))}

      {/* Back top and base cross-ties */}
      <mesh
        position={[backX, crossbarY, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        castShadow
      >
        <cylinderGeometry
          args={[stanchionRadius, stanchionRadius, crossbarSpan, 12]}
        />
        <meshStandardMaterial color="#cbd5e1" roughness={0.4} metalness={0.5} />
      </mesh>
      <mesh
        position={[backX, stanchionRadius, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        receiveShadow
      >
        <cylinderGeometry
          args={[stanchionRadius, stanchionRadius, crossbarSpan, 12]}
        />
        <meshStandardMaterial color="#94a3b8" roughness={0.5} metalness={0.45} />
      </mesh>

      {/* Semi-transparent net mesh panels */}
      {/* Back net */}
      <mesh
        position={[backX, crossbarY / 2, 0]}
        rotation={[0, side === -1 ? Math.PI / 2 : -Math.PI / 2, 0]}
      >
        <planeGeometry args={[postZ * 2, crossbarY]} />
        <meshStandardMaterial
          map={backNetTex}
          transparent
          alphaTest={0.05}
          side={THREE.DoubleSide}
          depthWrite={false}
          roughness={0.85}
        />
      </mesh>
      {/* Top net */}
      <mesh position={[midX, crossbarY, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[GOAL_DEPTH, postZ * 2]} />
        <meshStandardMaterial
          map={topNetTex}
          transparent
          alphaTest={0.05}
          side={THREE.DoubleSide}
          depthWrite={false}
          roughness={0.85}
        />
      </mesh>
      {/* Side nets */}
      {([-postZ, postZ] as const).map((zPos, idx) => (
        <mesh key={idx} position={[midX, crossbarY / 2, zPos]}>
          <planeGeometry args={[GOAL_DEPTH, crossbarY]} />
          <meshStandardMaterial
            map={sideNetTex}
            transparent
            alphaTest={0.05}
            side={THREE.DoubleSide}
            depthWrite={false}
            roughness={0.85}
          />
        </mesh>
      ))}
    </group>
  );
}

export function Pitch() {
  const turfTexture = useMemo(() => createPitchTurfTexture(), []);

  useEffect(() => {
    return () => {
      turfTexture.dispose();
    };
  }, [turfTexture]);

  return (
    <group name="fifa-regulation-pitch">
      {/* Outer dark stadium apron */}
      <mesh position={[0, -0.04, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[144, 102]} />
        <meshStandardMaterial color="#090a0d" roughness={0.95} metalness={0.05} />
      </mesh>

      {/* Pitch perimeter grass run-off */}
      <mesh position={[0, -0.015, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[118, 80]} />
        <meshStandardMaterial color="#122e1b" roughness={0.94} metalness={0.0} />
      </mesh>

      {/* Exact 105m x 68m FIFA regulation turf centered at (0,0,0) */}
      <mesh position={[0, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[PITCH_LENGTH, PITCH_WIDTH]} />
        <meshStandardMaterial
          map={turfTexture}
          roughness={0.88}
          metalness={0.02}
        />
      </mesh>

      {/* Touchlines (Z = -34m, +34m) */}
      <LineRect
        x={0}
        z={-HALF_WIDTH}
        lengthX={PITCH_LENGTH + LINE_WIDTH}
        lengthZ={LINE_WIDTH}
      />
      <LineRect
        x={0}
        z={HALF_WIDTH}
        lengthX={PITCH_LENGTH + LINE_WIDTH}
        lengthZ={LINE_WIDTH}
      />

      {/* Goal lines (X = -52.5m, +52.5m) & Halfway line (X = 0) */}
      <LineRect x={-HALF_LENGTH} z={0} lengthX={LINE_WIDTH} lengthZ={PITCH_WIDTH} />
      <LineRect x={HALF_LENGTH} z={0} lengthX={LINE_WIDTH} lengthZ={PITCH_WIDTH} />
      <LineRect x={0} z={0} lengthX={LINE_WIDTH} lengthZ={PITCH_WIDTH} />

      {/* Center spot & 9.15m Center circle */}
      <mesh
        position={[0, LINE_Y, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
      >
        <circleGeometry args={[0.22, 24]} />
        <meshStandardMaterial color="#eef2f6" roughness={0.75} />
      </mesh>
      <ArcMarking
        x={0}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={0}
        thetaLength={Math.PI * 2}
        segments={96}
      />

      {/* Both penalty boxes, goal areas, penalty spots, and penalty arcs */}
      <PenaltyBoxMarkings side={-1} />
      <PenaltyBoxMarkings side={1} />

      {/* Four 1.0m Corner arcs */}
      <ArcMarking
        x={-HALF_LENGTH}
        z={HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={0}
        thetaLength={Math.PI / 2}
        segments={20}
      />
      <ArcMarking
        x={HALF_LENGTH}
        z={HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={Math.PI / 2}
        thetaLength={Math.PI / 2}
        segments={20}
      />
      <ArcMarking
        x={HALF_LENGTH}
        z={-HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={Math.PI}
        thetaLength={Math.PI / 2}
        segments={20}
      />
      <ArcMarking
        x={-HALF_LENGTH}
        z={-HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={(Math.PI * 3) / 2}
        thetaLength={Math.PI / 2}
        segments={20}
      />

      {/* Regulation 7.32m x 2.44m 3D goals at X = -52.5m and X = +52.5m */}
      <RegulationGoal side={-1} />
      <RegulationGoal side={1} />
    </group>
  );
}
