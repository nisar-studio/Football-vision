import { useEffect, useMemo, useRef, useState } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { GraphicsQuality } from "../../store/usePlaybackStore";
import { GoalNet } from "../pitch/GoalNet";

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

interface PitchAssets {
  turfTexture: THREE.CanvasTexture;
  turfNormalMap: THREE.CanvasTexture;
  turfRoughnessMap: THREE.CanvasTexture;
  chalkTexture: THREE.CanvasTexture;
  turfHighMaterial: THREE.MeshPhysicalMaterial;
  turfMediumMaterial: THREE.MeshStandardMaterial;
  turfLowMaterial: THREE.MeshStandardMaterial;
  chalkMaterial: THREE.MeshStandardMaterial;
  linePlaneGeo: THREE.PlaneGeometry;
  spotCircleGeo: THREE.CircleGeometry;
  unitCylinderGeo: THREE.CylinderGeometry;
}

function attachPitchWearRoughness(
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial
): void {
  material.customProgramCacheKey = () => "fv-pitch-wear-v1";
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
      #ifdef USE_MAP
        vec2 gLD = (vMapUv - vec2(0.025, 0.5)) * vec2(26.0, 7.2);
        vec2 gRD = (vMapUv - vec2(0.975, 0.5)) * vec2(26.0, 7.2);
        vec2 pLD = (vMapUv - vec2(0.1048, 0.5)) * vec2(54.0, 35.0);
        vec2 pRD = (vMapUv - vec2(0.8952, 0.5)) * vec2(54.0, 35.0);
        vec2 cD  = (vMapUv - vec2(0.5, 0.5)) * vec2(44.0, 28.0);
        float wearMask = clamp(
          max(
            max(exp(-dot(gLD, gLD)), exp(-dot(gRD, gRD))),
            max(max(exp(-dot(pLD, pLD)), exp(-dot(pRD, pRD))), exp(-dot(cD, cD)))
          ) * 0.86,
          0.0,
          0.86
        );
        roughnessFactor = mix(roughnessFactor, 0.92, wearMask);
      #endif`
    );
  };
}

function drawWearPatch(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  peakAlpha: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  const grad = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
  grad.addColorStop(0.0, `rgba(68, 82, 42, ${peakAlpha})`);
  grad.addColorStop(0.55, `rgba(54, 74, 38, ${peakAlpha * 0.55})`);
  grad.addColorStop(1.0, "rgba(44, 68, 34, 0.0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function createPitchTurfTexture(maxAniso: number): THREE.CanvasTexture {
  const width = 2048;
  const height = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // 20 alternating deep broadcast emerald mowing bands across 105m (5.25m per stripe)
    const stripeCount = 20;
    const stripeWidth = width / stripeCount;

    for (let i = 0; i < stripeCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? "#154726" : "#1B572F";
      ctx.fillRect(i * stripeWidth, 0, Math.ceil(stripeWidth), height);
    }

    // Authentic subtle traffic wear in both 6-yard goalmouths, penalty spots, and kickoff spot
    drawWearPatch(ctx, width * 0.025, height * 0.5, 42, 74, 0.34);
    drawWearPatch(ctx, width * 0.975, height * 0.5, 42, 74, 0.34);
    drawWearPatch(ctx, width * 0.1048, height * 0.5, 22, 20, 0.28);
    drawWearPatch(ctx, width * 0.8952, height * 0.5, 22, 20, 0.28);
    drawWearPatch(ctx, width * 0.5, height * 0.5, 26, 24, 0.24);

    // Fine organic grass blade micro-grain so pitch turf looks dense rather than flat fill
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    let seed = 1337;
    for (let idx = 0; idx < data.length; idx += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const jitter = ((seed >>> 24) / 255 - 0.5) * 11;
      data[idx] = Math.max(0, Math.min(255, data[idx] + jitter * 0.65));
      data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + jitter));
      data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + jitter * 0.55));
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAniso;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function createPitchNormalMap(maxAniso: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const heights = new Float32Array(size * size);
    let seed = 918273;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed >>> 8) / 16777216;
    };

    // High-frequency seamless tiled grass blade heightfield
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const bladeWave =
          Math.sin((x * Math.PI * 2) / 5.0 + y * 0.14) * 0.25 +
          Math.cos((y * Math.PI * 2) / 9.0 + x * 0.08) * 0.18;
        heights[y * size + x] = rand() * 0.68 + bladeWave;
      }
    }

    const imageData = ctx.createImageData(size, size);
    const data = imageData.data;
    const strength = 2.4;

    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) & 511;
      const yp = (y + 1) & 511;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & 511;
        const xp = (x + 1) & 511;
        const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
        const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;

        const nx = -dx;
        const ny = -dy;
        const nz = 1.0;
        const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);

        const idx = (y * size + x) * 4;
        data[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        data[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        data[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(42, 28);
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function createPitchRoughnessMap(maxAniso: number): THREE.CanvasTexture {
  const size = 512;
  const half = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const imageData = ctx.createImageData(size, size);
    const data = imageData.data;
    let seed = 424242;

    // Tile contains one light/dark mowing pair: repeat(10, 10) maps exact 20 stripes across 105m
    // Dark mown band (~0.62 roughness) vs light mown band (~0.78 roughness)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const grain = ((seed >>> 24) / 255 - 0.5) * 0.11;
        const bladeStreak =
          Math.sin(x * 0.72 + (x < half ? y * 0.08 : -y * 0.08)) * 0.03;

        // Soft 2px transition across stripe borders (x = 0 and x = 256)
        const distMid = Math.abs(x - half);
        const distEdge = Math.min(x, size - 1 - x);
        let stripeMix = x < half ? 0.0 : 1.0;
        if (distMid < 2) {
          stripeMix = 0.5 + ((x - half) / 4.0);
        } else if (distEdge < 2) {
          stripeMix = 0.5;
        }

        const baseRough = 0.62 + stripeMix * (0.78 - 0.62);
        const rVal = Math.max(
          0,
          Math.min(255, Math.round((baseRough + grain + bladeStreak) * 255))
        );

        const idx = (y * size + x) * 4;
        data[idx] = rVal;
        data[idx + 1] = rVal;
        data[idx + 2] = rVal;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(10, 10);
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function createChalkTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const imageData = ctx.createImageData(size, size);
    const data = imageData.data;
    let seed = 771199;
    for (let i = 0; i < size * size; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const speck = (seed >>> 24) / 255;
      // Soft matte white chalk with tiny turf-tip micro speckles
      const isTurfHint = speck > 0.94;
      const base = isTurfHint ? 198 : 232 + Math.round(speck * 18);
      const idx = i * 4;
      data[idx] = isTurfHint ? base - 16 : base;
      data[idx + 1] = isTurfHint ? base : base + 2;
      data[idx + 2] = isTurfHint ? base - 14 : base + 4;
      data[idx + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 1);
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

interface ArcMarkingProps {
  x: number;
  z: number;
  radius: number;
  thetaStart: number;
  thetaLength: number;
  material: THREE.MeshStandardMaterial;
  segments?: number;
}

function ArcMarking({
  x,
  z,
  radius,
  thetaStart,
  thetaLength,
  material,
  segments = 48,
}: ArcMarkingProps) {
  const halfStroke = LINE_WIDTH / 2;
  return (
    <mesh
      position={[x, LINE_Y, z]}
      rotation={[-Math.PI / 2, 0, 0]}
      material={material}
      receiveShadow
    >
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
    </mesh>
  );
}

export interface PitchProps {
  graphicsQuality?: GraphicsQuality;
}

export function Pitch({ graphicsQuality = GraphicsQuality.HIGH }: PitchProps) {
  const { gl } = useThree();
  const maxAniso = Math.min(16, gl.capabilities.getMaxAnisotropy());

  const lineSegmentsRef = useRef<THREE.InstancedMesh | null>(null);
  const spotsRef = useRef<THREE.InstancedMesh | null>(null);
  const goalCylindersRef = useRef<THREE.InstancedMesh | null>(null);
  const [pitchAssets, setPitchAssets] = useState<PitchAssets | null>(null);

  useEffect(() => {
    const turfTexture = createPitchTurfTexture(maxAniso);
    const turfNormalMap = createPitchNormalMap(maxAniso);
    const turfRoughnessMap = createPitchRoughnessMap(maxAniso);
    const chalkTexture = createChalkTexture(maxAniso);

    const normalScale = new THREE.Vector2(0.55, 0.55);

    const turfHighMaterial = new THREE.MeshPhysicalMaterial({
      map: turfTexture,
      normalMap: turfNormalMap,
      normalScale,
      roughnessMap: turfRoughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      clearcoat: 0.08,
      clearcoatRoughness: 0.48,
      sheen: 0.22,
      sheenRoughness: 0.82,
      sheenColor: new THREE.Color("#2e7d47"),
      envMapIntensity: 0.68,
    });
    attachPitchWearRoughness(turfHighMaterial);

    const turfMediumMaterial = new THREE.MeshStandardMaterial({
      map: turfTexture,
      normalMap: turfNormalMap,
      normalScale,
      roughnessMap: turfRoughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.7,
    });
    attachPitchWearRoughness(turfMediumMaterial);

    const turfLowMaterial = new THREE.MeshStandardMaterial({
      map: turfTexture,
      roughness: 0.82,
      metalness: 0.0,
      envMapIntensity: 0.45,
    });

    const chalkMaterial = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      map: chalkTexture,
      roughness: 0.92,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    const assets: PitchAssets = {
      turfTexture,
      turfNormalMap,
      turfRoughnessMap,
      chalkTexture,
      turfHighMaterial,
      turfMediumMaterial,
      turfLowMaterial,
      chalkMaterial,
      linePlaneGeo: new THREE.PlaneGeometry(1, 1),
      spotCircleGeo: new THREE.CircleGeometry(0.2, 24),
      unitCylinderGeo: new THREE.CylinderGeometry(1, 1, 1, 16),
    };
    setPitchAssets(assets);

    return () => {
      assets.turfHighMaterial.dispose();
      assets.turfMediumMaterial.dispose();
      assets.turfLowMaterial.dispose();
      assets.chalkMaterial.dispose();
      assets.turfTexture.dispose();
      assets.turfNormalMap.dispose();
      assets.turfRoughnessMap.dispose();
      assets.chalkTexture.dispose();
      assets.linePlaneGeo.dispose();
      assets.spotCircleGeo.dispose();
      assets.unitCylinderGeo.dispose();
      setPitchAssets(null);
    };
  }, [maxAniso]);

  const lineSegments = useMemo<LineSegmentSpec[]>(() => {
    const segments: LineSegmentSpec[] = [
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
    if (!pitchAssets) return;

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
  }, [pitchAssets, lineSegments, goalCylinders]);

  if (!pitchAssets) {
    return null;
  }

  const activeTurfMaterial =
    graphicsQuality === GraphicsQuality.HIGH
      ? pitchAssets.turfHighMaterial
      : graphicsQuality === GraphicsQuality.MEDIUM
        ? pitchAssets.turfMediumMaterial
        : pitchAssets.turfLowMaterial;

  return (
    <group name="fifa-regulation-pitch">
      {/* Outer dark stadium apron */}
      <mesh position={[0, -0.04, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[165, 125]} />
        <meshStandardMaterial color="#090a0d" roughness={0.94} metalness={0.05} />
      </mesh>

      {/* Pitch perimeter grass run-off */}
      <mesh position={[0, -0.015, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[118, 80]} />
        <meshStandardMaterial color="#102918" roughness={0.9} metalness={0.02} />
      </mesh>

      {/* Exact 105m x 68m FIFA regulation PBR turf centered at (0,0,0) */}
      <mesh
        position={[0, 0, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={activeTurfMaterial}
        receiveShadow
      >
        <planeGeometry args={[PITCH_LENGTH, PITCH_WIDTH]} />
      </mesh>

      {/* Instanced regulation straight matte chalk markings (17 segments -> 1 draw call) */}
      <instancedMesh
        ref={lineSegmentsRef}
        args={[
          pitchAssets.linePlaneGeo,
          pitchAssets.chalkMaterial,
          lineSegments.length,
        ]}
        receiveShadow
      />

      {/* Instanced center spot & penalty spots (3 spots -> 1 draw call) */}
      <instancedMesh
        ref={spotsRef}
        args={[pitchAssets.spotCircleGeo, pitchAssets.chalkMaterial, 3]}
        receiveShadow
      />

      {/* 9.15m Center circle */}
      <ArcMarking
        x={0}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={0}
        thetaLength={Math.PI * 2}
        material={pitchAssets.chalkMaterial}
        segments={96}
      />

      {/* Penalty arcs (D) outside 18-yard boxes */}
      <ArcMarking
        x={-PENALTY_SPOT_X}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={-PENALTY_ARC_HALF_ANGLE}
        thetaLength={PENALTY_ARC_HALF_ANGLE * 2}
        material={pitchAssets.chalkMaterial}
        segments={40}
      />
      <ArcMarking
        x={PENALTY_SPOT_X}
        z={0}
        radius={CENTER_CIRCLE_RADIUS}
        thetaStart={Math.PI - PENALTY_ARC_HALF_ANGLE}
        thetaLength={PENALTY_ARC_HALF_ANGLE * 2}
        material={pitchAssets.chalkMaterial}
        segments={40}
      />

      {/* Four 1.0m Corner arcs */}
      <ArcMarking
        x={-HALF_LENGTH}
        z={HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={0}
        thetaLength={Math.PI / 2}
        material={pitchAssets.chalkMaterial}
        segments={20}
      />
      <ArcMarking
        x={HALF_LENGTH}
        z={HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={Math.PI / 2}
        thetaLength={Math.PI / 2}
        material={pitchAssets.chalkMaterial}
        segments={20}
      />
      <ArcMarking
        x={HALF_LENGTH}
        z={-HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={Math.PI}
        thetaLength={Math.PI / 2}
        material={pitchAssets.chalkMaterial}
        segments={20}
      />
      <ArcMarking
        x={-HALF_LENGTH}
        z={-HALF_WIDTH}
        radius={CORNER_ARC_RADIUS}
        thetaStart={(Math.PI * 3) / 2}
        thetaLength={Math.PI / 2}
        material={pitchAssets.chalkMaterial}
        segments={20}
      />

      {/* Instanced 3D regulation goalposts, crossbars, and rear stanchions (1 draw call) */}
      <instancedMesh
        ref={goalCylindersRef}
        args={[pitchAssets.unitCylinderGeo, undefined, goalCylinders.length]}
        castShadow
        receiveShadow
      >
        <meshStandardMaterial roughness={0.26} metalness={0.48} envMapIntensity={1.1} />
      </instancedMesh>

      {/* GPU-reactive diamond mesh goal nets for both 7.32m x 2.44m goals */}
      <GoalNet side={-1} />
      <GoalNet side={1} />
    </group>
  );
}
