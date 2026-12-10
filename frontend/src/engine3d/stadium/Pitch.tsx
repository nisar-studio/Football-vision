import { useEffect, useMemo, useRef } from "react";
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

interface LineSegmentSpec {
  x: number;
  z: number;
  lengthX: number;
  lengthZ: number;
}

interface CylinderSpec {
  position: [number, number, number];
  rotation: [number, number, number];
  radius: number;
  length: number;
  color: string;
}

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

    // Subtle organic grass blade variation to avoid flat plastic look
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

interface GoalNetsProps {
  side: -1 | 1;
  backNetTex: THREE.CanvasTexture;
  topNetTex: THREE.CanvasTexture;
  sideNetTex: THREE.CanvasTexture;
}

function GoalNets({ side, backNetTex, topNetTex, sideNetTex }: GoalNetsProps) {
  const lineX = side * HALF_LENGTH;
  const backX = side * (HALF_LENGTH + GOAL_DEPTH);
  const midX = (lineX + backX) / 2;
  const postZ = GOAL_HALF_WIDTH + POST_RADIUS;
  const crossbarY = GOAL_HEIGHT + POST_RADIUS;

  return (
    <group name={side === -1 ? "goal-nets-home" : "goal-nets-away"}>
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
  const lineSegmentsRef = useRef<THREE.InstancedMesh | null>(null);
  const spotsRef = useRef<THREE.InstancedMesh | null>(null);
  const goalCylindersRef = useRef<THREE.InstancedMesh | null>(null);

  const turfTexture = useMemo(() => createPitchTurfTexture(), []);
  const backNetTex = useMemo(() => createGoalNetTexture(26, 9), []);
  const topNetTex = useMemo(() => createGoalNetTexture(26, 7), []);
  const sideNetTex = useMemo(() => createGoalNetTexture(7, 9), []);

  const linePlaneGeo = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const spotCircleGeo = useMemo(() => new THREE.CircleGeometry(0.2, 24), []);
  const unitCylinderGeo = useMemo(() => new THREE.CylinderGeometry(1, 1, 1, 16), []);

  const lineSegments = useMemo<LineSegmentSpec[]>(() => {
    const segments: LineSegmentSpec[] = [
      // Touchlines & goal lines & halfway line
      { x: 0, z: -HALF_WIDTH, lengthX: PITCH_LENGTH + LINE_WIDTH, lengthZ: LINE_WIDTH },
      { x: 0, z: HALF_WIDTH, lengthX: PITCH_LENGTH + LINE_WIDTH, lengthZ: LINE_WIDTH },
      { x: -HALF_LENGTH, z: 0, lengthX: LINE_WIDTH, lengthZ: PITCH_WIDTH },
      { x: HALF_LENGTH, z: 0, lengthX: LINE_WIDTH, lengthZ: PITCH_WIDTH },
      { x: 0, z: 0, lengthX: LINE_WIDTH, lengthZ: PITCH_WIDTH },
    ];

    for (const side of [-1, 1] as const) {
      const goalLineX = side * HALF_LENGTH;
      const penaltyFrontX = side * (HALF_LENGTH - PENALTY_AREA_DEPTH);
      const penaltyMidX = (goalLineX + penaltyFrontX) / 2;
      const goalAreaFrontX = side * (HALF_LENGTH - GOAL_AREA_DEPTH);
      const goalAreaMidX = (goalLineX + goalAreaFrontX) / 2;

      segments.push(
        // 18-yard penalty area
        {
          x: penaltyFrontX,
          z: 0,
          lengthX: LINE_WIDTH,
          lengthZ: PENALTY_AREA_HALF_WIDTH * 2 + LINE_WIDTH,
        },
        {
          x: penaltyMidX,
          z: -PENALTY_AREA_HALF_WIDTH,
          lengthX: PENALTY_AREA_DEPTH,
          lengthZ: LINE_WIDTH,
        },
        {
          x: penaltyMidX,
          z: PENALTY_AREA_HALF_WIDTH,
          lengthX: PENALTY_AREA_DEPTH,
          lengthZ: LINE_WIDTH,
        },
        // 6-yard goal area
        {
          x: goalAreaFrontX,
          z: 0,
          lengthX: LINE_WIDTH,
          lengthZ: GOAL_AREA_HALF_WIDTH * 2 + LINE_WIDTH,
        },
        {
          x: goalAreaMidX,
          z: -GOAL_AREA_HALF_WIDTH,
          lengthX: GOAL_AREA_DEPTH,
          lengthZ: LINE_WIDTH,
        },
        {
          x: goalAreaMidX,
          z: GOAL_AREA_HALF_WIDTH,
          lengthX: GOAL_AREA_DEPTH,
          lengthZ: LINE_WIDTH,
        }
      );
    }

    return segments;
  }, []);

  const goalCylinders = useMemo<CylinderSpec[]>(() => {
    const items: CylinderSpec[] = [];
    const postZ = GOAL_HALF_WIDTH + POST_RADIUS;
    const crossbarY = GOAL_HEIGHT + POST_RADIUS;
    const postHeight = crossbarY;
    const crossbarSpan = GOAL_WIDTH + POST_RADIUS * 4;
    const stanchionRadius = 0.032;

    for (const side of [-1, 1] as const) {
      const lineX = side * HALF_LENGTH;
      const backX = side * (HALF_LENGTH + GOAL_DEPTH);
      const midX = (lineX + backX) / 2;

      items.push(
        // Front goalposts & crossbar (7.32m x 2.44m inner clearance)
        {
          position: [lineX, postHeight / 2, -postZ],
          rotation: [0, 0, 0],
          radius: POST_RADIUS,
          length: postHeight,
          color: "#f8fafc",
        },
        {
          position: [lineX, postHeight / 2, postZ],
          rotation: [0, 0, 0],
          radius: POST_RADIUS,
          length: postHeight,
          color: "#f8fafc",
        },
        {
          position: [lineX, crossbarY, 0],
          rotation: [Math.PI / 2, 0, 0],
          radius: POST_RADIUS,
          length: crossbarSpan,
          color: "#f8fafc",
        },
        // Rear stanchion back cross-ties
        {
          position: [backX, crossbarY, 0],
          rotation: [Math.PI / 2, 0, 0],
          radius: stanchionRadius,
          length: crossbarSpan,
          color: "#cbd5e1",
        },
        {
          position: [backX, stanchionRadius, 0],
          rotation: [Math.PI / 2, 0, 0],
          radius: stanchionRadius,
          length: crossbarSpan,
          color: "#94a3b8",
        }
      );

      for (const zPos of [-postZ, postZ] as const) {
        items.push(
          {
            position: [midX, crossbarY, zPos],
            rotation: [0, 0, Math.PI / 2],
            radius: stanchionRadius,
            length: GOAL_DEPTH,
            color: "#cbd5e1",
          },
          {
            position: [backX, postHeight / 2, zPos],
            rotation: [0, 0, 0],
            radius: stanchionRadius,
            length: postHeight,
            color: "#cbd5e1",
          },
          {
            position: [midX, stanchionRadius, zPos],
            rotation: [0, 0, Math.PI / 2],
            radius: stanchionRadius,
            length: GOAL_DEPTH,
            color: "#94a3b8",
          }
        );
      }
    }
    return items;
  }, []);

  useEffect(() => {
    const dummy = new THREE.Object3D();

    if (lineSegmentsRef.current) {
      lineSegments.forEach((seg, i) => {
        dummy.position.set(seg.x, LINE_Y, seg.z);
        dummy.rotation.set(-Math.PI / 2, 0, 0);
        dummy.scale.set(seg.lengthX, seg.lengthZ, 1);
        dummy.updateMatrix();
        lineSegmentsRef.current!.setMatrixAt(i, dummy.matrix);
      });
      lineSegmentsRef.current.instanceMatrix.needsUpdate = true;
    }

    if (spotsRef.current) {
      [-PENALTY_SPOT_X, 0, PENALTY_SPOT_X].forEach((x, i) => {
        dummy.position.set(x, LINE_Y, 0);
        dummy.rotation.set(-Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        spotsRef.current!.setMatrixAt(i, dummy.matrix);
      });
      spotsRef.current.instanceMatrix.needsUpdate = true;
    }

    if (goalCylindersRef.current) {
      const color = new THREE.Color();
      goalCylinders.forEach((cyl, i) => {
        dummy.position.set(cyl.position[0], cyl.position[1], cyl.position[2]);
        dummy.rotation.set(cyl.rotation[0], cyl.rotation[1], cyl.rotation[2]);
        dummy.scale.set(cyl.radius, cyl.length, cyl.radius);
        dummy.updateMatrix();
        goalCylindersRef.current!.setMatrixAt(i, dummy.matrix);
        color.set(cyl.color);
        goalCylindersRef.current!.setColorAt(i, color);
      });
      goalCylindersRef.current.instanceMatrix.needsUpdate = true;
      if (goalCylindersRef.current.instanceColor) {
        goalCylindersRef.current.instanceColor.needsUpdate = true;
      }
    }
  }, [lineSegments, goalCylinders]);

  useEffect(() => {
    return () => {
      turfTexture.dispose();
      backNetTex.dispose();
      topNetTex.dispose();
      sideNetTex.dispose();
      linePlaneGeo.dispose();
      spotCircleGeo.dispose();
      unitCylinderGeo.dispose();
    };
  }, [
    turfTexture,
    backNetTex,
    topNetTex,
    sideNetTex,
    linePlaneGeo,
    spotCircleGeo,
    unitCylinderGeo,
  ]);

  return (
    <group name="fifa-regulation-pitch">
      {/* Outer dark stadium apron */}
      <mesh position={[0, -0.04, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[165, 125]} />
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

      {/* Instanced regulation straight white markings (17 segments -> 1 draw call) */}
      <instancedMesh
        ref={lineSegmentsRef}
        args={[linePlaneGeo, undefined, lineSegments.length]}
        receiveShadow
      >
        <meshStandardMaterial
          color="#eef2f6"
          roughness={0.78}
          metalness={0.02}
          polygonOffset
          polygonOffsetFactor={-1}
        />
      </instancedMesh>

      {/* Instanced center spot & penalty spots (3 spots -> 1 draw call) */}
      <instancedMesh
        ref={spotsRef}
        args={[spotCircleGeo, undefined, 3]}
        receiveShadow
      >
        <meshStandardMaterial color="#eef2f6" roughness={0.75} />
      </instancedMesh>

      {/* 9.15m Center circle */}
      <ArcMarking
        x={0}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={0}
        thetaLength={Math.PI * 2}
        segments={96}
      />

      {/* Penalty arcs (D) outside 18-yard boxes */}
      <ArcMarking
        x={-PENALTY_SPOT_X}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={-PENALTY_ARC_HALF_ANGLE}
        thetaLength={PENALTY_ARC_HALF_ANGLE * 2}
        segments={40}
      />
      <ArcMarking
        x={PENALTY_SPOT_X}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={Math.PI - PENALTY_ARC_HALF_ANGLE}
        thetaLength={PENALTY_ARC_HALF_ANGLE * 2}
        segments={40}
      />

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

      {/* Instanced 3D regulation goalposts, crossbars, and rear stanchions (1 draw call) */}
      <instancedMesh
        ref={goalCylindersRef}
        args={[unitCylinderGeo, undefined, goalCylinders.length]}
        castShadow
        receiveShadow
      >
        <meshStandardMaterial roughness={0.32} metalness={0.4} />
      </instancedMesh>

      {/* Semi-transparent net mesh panels for both 7.32m x 2.44m goals */}
      <GoalNets
        side={-1}
        backNetTex={backNetTex}
        topNetTex={topNetTex}
        sideNetTex={sideNetTex}
      />
      <GoalNets
        side={1}
        backNetTex={backNetTex}
        topNetTex={topNetTex}
        sideNetTex={sideNetTex}
      />
    </group>
  );
}
