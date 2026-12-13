import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  GraphicsQuality,
  playbackClockRef,
  usePlaybackStore,
} from "../../store/usePlaybackStore";
import { MatchEventType } from "../../types/matchContract";

const MAX_CROWD_COUNT = 3200;
const FLASH_POINT_COUNT = 200;
const GOAL_WINDOW_SECONDS = 3.5;
const SHOT_WINDOW_SECONDS = 2.4;

const CROWD_COUNT_BY_QUALITY: Record<GraphicsQuality, number> = {
  [GraphicsQuality.HIGH]: 3200,
  [GraphicsQuality.MEDIUM]: 1600,
  [GraphicsQuality.LOW]: 600,
};

// Matches StadiumShell.tsx exact stand coordinates and step geometry
const INNER_HALF_X = 60.8;
const INNER_HALF_Z = 41.8;
const STAND_STEP_OUT = 1.35;
const LOWER_ROWS = 7;
const UPPER_ROWS = 7;
const LOWER_STEP_UP = 0.62;
const UPPER_STEP_UP = 0.78;
const SEAT_DEPTH_OFFSET = -0.14;
const SPECTATOR_STRIDE = 0.9;

type StandId = "north" | "south" | "west" | "east";

interface StandDefinition {
  id: StandId;
  axis: "x" | "z";
  sign: -1 | 1;
  spanLength: number;
  normalYaw: number;
}

const STAND_DEFINITIONS: StandDefinition[] = [
  { id: "north", axis: "z", sign: -1, spanLength: 114, normalYaw: 0 },
  { id: "south", axis: "z", sign: 1, spanLength: 114, normalYaw: Math.PI },
  { id: "west", axis: "x", sign: -1, spanLength: 76, normalYaw: Math.PI / 2 },
  { id: "east", axis: "x", sign: 1, spanLength: 76, normalYaw: -Math.PI / 2 },
];

interface SpectatorSlot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  colorHex: string;
  seed: number;
  priority: number;
  standId: StandId;
  tier: 0 | 1;
}

interface CrowdAssets {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshLambertMaterial;
  uniforms: {
    uTime: { value: number };
    uGoalIntensity: { value: number };
  };
  slots: SpectatorSlot[];
}

interface FlashAssets {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
}

const CHARCOAL_PALETTE = [
  "#171c24",
  "#1e2430",
  "#242b38",
  "#2a3140",
  "#131720",
] as const;

const HOME_BLUE_PALETTE = [
  "#0b355c",
  "#084f84",
  "#007ec9",
  "#00A3FF",
] as const;

const AWAY_SILVER_PALETTE = [
  "#94a3b8",
  "#cbd5e1",
  "#dde4ed",
] as const;

const NEUTRAL_STONE_PALETTE = ["#475569", "#5b6778"] as const;

const FLASH_VERTEX_SHADER = /* glsl */ `
attribute float aPhase;
attribute float aRate;
attribute float aScale;

uniform float uTime;
uniform float uGoalIntensity;
uniform float uShotIntensity;
uniform float uPixelRatio;

varying float vFlash;

void main() {
  float activity = clamp(uShotIntensity * 0.72 + uGoalIntensity * 1.15, 0.0, 1.2);
  float period = mix(3.4, 0.85, clamp(activity, 0.0, 1.0));
  float localT = (uTime * aRate) / period + aPhase * 37.0;
  float bucket = floor(localT);
  float frac = fract(localT);

  float h = fract(sin(bucket * 127.1 + aPhase * 311.7) * 43758.5453);
  float threshold = mix(0.88, 0.56, clamp(activity, 0.0, 1.0));
  float enabled = step(threshold, h);

  float fireOffset = fract(h * 19.3) * 0.75;
  float dt = frac - fireOffset;
  float windowDur = 0.058;
  float env = (dt >= 0.0 && dt < windowDur)
    ? pow(1.0 - dt / windowDur, 2.2) * smoothstep(0.0, 0.008, dt)
    : 0.0;

  vFlash = enabled * env * mix(0.75, 1.15, clamp(activity, 0.0, 1.0));

  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  if (vFlash <= 0.01) {
    gl_PointSize = 0.0;
  } else {
    float distScale = clamp(320.0 / max(12.0, -mvPosition.z), 0.7, 3.2);
    gl_PointSize = clamp(aScale * distScale * uPixelRatio * (0.65 + 0.55 * vFlash), 2.0, 18.0);
  }
}
`;

const FLASH_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying float vFlash;

void main() {
  if (vFlash <= 0.01) {
    discard;
  }

  vec2 uv = gl_PointCoord - vec2(0.5);
  float r = length(uv);
  if (r > 0.5) {
    discard;
  }

  float core = exp(-r * r * 32.0);
  float starCross =
    exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 6.0) * 0.45 +
    exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 6.0) * 0.45;
  float alpha = clamp((core + starCross) * vFlash * 0.9, 0.0, 1.0);

  vec3 flashColor = mix(vec3(0.75, 0.9, 1.0), vec3(1.0), core);
  gl_FragColor = vec4(flashColor, alpha);
}
`;

function hash01(a: number, b: number, c: number, d: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719 + d * 19.313) * 43758.5453;
  return x - Math.floor(x);
}

function mergeNonIndexedGeometries(
  geos: THREE.BufferGeometry[]
): THREE.BufferGeometry {
  let totalVertices = 0;
  for (let i = 0; i < geos.length; i += 1) {
    const pos = geos[i].getAttribute("position");
    totalVertices += pos.count;
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);

  let offset = 0;
  for (let i = 0; i < geos.length; i += 1) {
    const pos = geos[i].getAttribute("position") as THREE.BufferAttribute;
    const norm = geos[i].getAttribute("normal") as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    offset += pos.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function createSpectatorGeometry(): THREE.BufferGeometry {
  // Torso (12 tris): flat base at y=0 rests flush on concrete terrace step
  const torsoIndexed = new THREE.BoxGeometry(0.4, 0.76, 0.22);
  torsoIndexed.translate(0, 0.38, 0);
  const torsoPos = torsoIndexed.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < torsoPos.count; i += 1) {
    const y = torsoPos.getY(i);
    if (y < 0.25) {
      torsoPos.setX(i, torsoPos.getX(i) * 0.84);
      torsoPos.setZ(i, torsoPos.getZ(i) * 0.9);
    } else {
      torsoPos.setX(i, torsoPos.getX(i) * 1.1);
      torsoPos.setZ(i, torsoPos.getZ(i) * 1.05);
    }
  }
  const torso = torsoIndexed.toNonIndexed();
  torso.computeVertexNormals();
  torsoIndexed.dispose();

  // Head (8 tris): low-poly faceted octahedron seated directly above shoulders
  const headIndexed = new THREE.OctahedronGeometry(0.115, 0);
  headIndexed.scale(0.95, 1.15, 0.95);
  headIndexed.translate(0, 0.91, 0.015);
  const head = headIndexed.index ? headIndexed.toNonIndexed() : headIndexed.clone();
  head.computeVertexNormals();
  headIndexed.dispose();

  // Combined 20 triangles (60 vertices) per spectator
  const merged = mergeNonIndexedGeometries([torso, head]);
  torso.dispose();
  head.dispose();
  return merged;
}

function pickCrowdColor(
  standId: StandId,
  along: number,
  uColor: number,
  uVariant: number
): string {
  // Home Vocal End behind West goal (-X)
  if (standId === "west") {
    if (uColor < 0.42) {
      const idx = Math.floor(uVariant * HOME_BLUE_PALETTE.length);
      return HOME_BLUE_PALETTE[Math.min(idx, HOME_BLUE_PALETTE.length - 1)];
    }
    const idx = Math.floor(uVariant * CHARCOAL_PALETTE.length);
    return CHARCOAL_PALETTE[Math.min(idx, CHARCOAL_PALETTE.length - 1)];
  }

  // Dedicated Away silver/white allocation section on East goal end (+X)
  if (standId === "east" && along >= -14 && along <= 26) {
    if (uColor < 0.48) {
      const idx = Math.floor(uVariant * AWAY_SILVER_PALETTE.length);
      return AWAY_SILVER_PALETTE[Math.min(idx, AWAY_SILVER_PALETTE.length - 1)];
    }
    const idx = Math.floor(uVariant * CHARCOAL_PALETTE.length);
    return CHARCOAL_PALETTE[Math.min(idx, CHARCOAL_PALETTE.length - 1)];
  }

  // North touchline (-Z) Home supporter pockets biased toward Home dugout half
  if (standId === "north" && along < 14) {
    if (uColor < 0.27) {
      const idx = Math.floor(uVariant * (HOME_BLUE_PALETTE.length - 1));
      return HOME_BLUE_PALETTE[idx];
    }
    if (uColor < 0.34) {
      return NEUTRAL_STONE_PALETTE[uVariant < 0.5 ? 0 : 1];
    }
    const idx = Math.floor(uVariant * CHARCOAL_PALETTE.length);
    return CHARCOAL_PALETTE[Math.min(idx, CHARCOAL_PALETTE.length - 1)];
  }

  // South stand & remaining sections: restrained dark jackets with rare subtle highlights
  if (uColor < 0.1) {
    return NEUTRAL_STONE_PALETTE[uVariant < 0.5 ? 0 : 1];
  }
  if (uColor < 0.17) {
    return HOME_BLUE_PALETTE[uVariant < 0.7 ? 0 : 1];
  }
  const idx = Math.floor(uVariant * CHARCOAL_PALETTE.length);
  return CHARCOAL_PALETTE[Math.min(idx, CHARCOAL_PALETTE.length - 1)];
}

function generateStadiumCrowdSlots(): SpectatorSlot[] {
  const candidates: SpectatorSlot[] = [];

  for (let standIdx = 0; standIdx < STAND_DEFINITIONS.length; standIdx += 1) {
    const stand = STAND_DEFINITIONS[standIdx];
    const baseDist = stand.axis === "z" ? INNER_HALF_Z : INNER_HALF_X;
    const usableHalfSpan = stand.spanLength * 0.5 - 2.6;
    const cols = Math.floor((usableHalfSpan * 2) / SPECTATOR_STRIDE);

    const buildTier = (
      tier: 0 | 1,
      rowCount: number,
      startDistOffset: number,
      baseTopY: number,
      stepUp: number
    ) => {
      for (let r = 0; r < rowCount; r += 1) {
        const dist = baseDist + startDistOffset + r * STAND_STEP_OUT;
        const riserTopY = baseTopY + (r + 1) * stepUp;
        const perp = stand.sign * (dist + SEAT_DEPTH_OFFSET);

        for (let c = 0; c < cols; c += 1) {
          const baseAlong = -usableHalfSpan + (c + 0.5) * SPECTATOR_STRIDE;

          // Subtle narrow radial stair aisles every ~18m for realistic stadium blocks
          if (Math.abs(Math.abs(baseAlong) % 18.0) < 0.95) {
            continue;
          }

          const seed = hash01(standIdx + 1, tier + 1, r + 1, c + 1);
          const uJitterAlong = hash01(c + 3, r + 7, standIdx + 11, 2);
          const uScale = hash01(r + 5, c + 13, standIdx + 17, 4);
          const uColor = hash01(standIdx + 19, r + 23, c + 29, 6);
          const uVariant = hash01(c + 31, standIdx + 37, r + 41, 8);

          const along = baseAlong + (uJitterAlong - 0.5) * 0.16;
          const x = stand.axis === "z" ? along : perp;
          const z = stand.axis === "z" ? perp : along;

          // Subtle natural sightline lean toward pitch center blended with stand normal
          const centerYaw = Math.atan2(-x, -z);
          let deltaYaw = centerYaw - stand.normalYaw;
          while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
          while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
          const yaw =
            stand.normalYaw +
            deltaYaw * 0.2 +
            (uJitterAlong - 0.5) * 0.16;

          const scaleXZ = 0.92 + uScale * 0.16;
          const scaleY = 0.93 + seed * 0.17;

          const pocket =
            0.5 + 0.5 * Math.sin(along * 0.24 + r * 1.15 + standIdx * 2.3);
          const tierBias = tier === 0 ? 0.14 : 0.0;
          const priority = seed * 0.8 + pocket * 0.08 + tierBias;

          candidates.push({
            x,
            y: riserTopY,
            z,
            yaw,
            scaleX: scaleXZ,
            scaleY,
            scaleZ: scaleXZ,
            colorHex: pickCrowdColor(stand.id, along, uColor, uVariant),
            seed,
            priority,
            standId: stand.id,
            tier,
          });
        }
      }
    };

    buildTier(0, LOWER_ROWS, 0.8, 1.4, LOWER_STEP_UP);
    buildTier(1, UPPER_ROWS, 10.6, 7.3, UPPER_STEP_UP);
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates.slice(0, MAX_CROWD_COUNT);
}

function createCrowdAssets(): CrowdAssets {
  const slots = generateStadiumCrowdSlots();
  const geometry = createSpectatorGeometry();

  const seeds = new Float32Array(slots.length);
  for (let i = 0; i < slots.length; i += 1) {
    seeds[i] = slots[i].seed;
  }
  geometry.setAttribute(
    "aSeed",
    new THREE.InstancedBufferAttribute(seeds, 1)
  );

  const uniforms = {
    uTime: { value: 0 },
    uGoalIntensity: { value: 0 },
  };

  const material = new THREE.MeshLambertMaterial({
    color: "#ffffff",
  });
  material.customProgramCacheKey = () => "stadium-crowd-lambert-v1";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uGoalIntensity = uniforms.uGoalIntensity;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
#include <common>
attribute float aSeed;
uniform float uTime;
uniform float uGoalIntensity;
`
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
#include <begin_vertex>
float seedPhase = aSeed * 6.2831853;
float idleWeight = smoothstep(0.05, 0.72, position.y);
float idleRate = 1.15 + fract(aSeed * 7.13) * 0.65;
float idleBreath = (0.5 + 0.5 * sin(uTime * idleRate * 1.35 + seedPhase * 1.7)) * 0.042 * idleWeight;
float idleSway = sin(uTime * idleRate + seedPhase) * 0.028 * idleWeight;

float standWave = 0.0;
#ifdef USE_INSTANCING
  standWave = atan(instanceMatrix[3].z, instanceMatrix[3].x) * 2.2;
#endif
float jumpRate = 5.6 + fract(aSeed * 13.37) * 2.1;
float bounce = abs(sin(uTime * jumpRate + seedPhase + standWave));
float jumpLift = pow(bounce, 1.35) * (0.24 + fract(aSeed * 5.71) * 0.11);
float celebrateSway = sin(uTime * 6.8 + seedPhase * 2.0) * 0.045 * idleWeight;

transformed.y += mix(idleBreath, jumpLift + 0.02 * idleWeight, uGoalIntensity);
transformed.x += mix(idleSway, celebrateSway, uGoalIntensity);
`
      );
  };

  return { geometry, material, uniforms, slots };
}

function createFlashAssets(
  slots: readonly SpectatorSlot[],
  pixelRatio: number
): FlashAssets {
  // Sample mid & upper tier spectator positions so camera flashes originate in elevated seating
  const midUpper = slots.filter(
    (s) => s.tier === 1 || s.y >= 4.0
  );
  const pool = midUpper.length > 0 ? midUpper : slots;

  const positions = new Float32Array(FLASH_POINT_COUNT * 3);
  const phases = new Float32Array(FLASH_POINT_COUNT);
  const rates = new Float32Array(FLASH_POINT_COUNT);
  const scales = new Float32Array(FLASH_POINT_COUNT);

  for (let i = 0; i < FLASH_POINT_COUNT; i += 1) {
    const slotIdx = Math.min(
      pool.length - 1,
      Math.floor(((i + 0.37) / FLASH_POINT_COUNT) * pool.length)
    );
    const slot = pool[slotIdx];

    // Offset slightly toward pitch and chest/camera height (riserTopY + 0.85m)
    const inwardX = Math.sin(slot.yaw) * 0.25;
    const inwardZ = Math.cos(slot.yaw) * 0.25;

    positions[i * 3] = slot.x + inwardX;
    positions[i * 3 + 1] = slot.y + 0.82;
    positions[i * 3 + 2] = slot.z + inwardZ;

    phases[i] = hash01(i + 1, 7, 13, 29);
    rates[i] = 0.82 + hash01(i + 3, 19, 31, 43) * 0.72;
    scales[i] = 3.2 + hash01(i + 5, 23, 37, 53) * 1.9;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute("aRate", new THREE.BufferAttribute(rates, 1));
  geometry.setAttribute("aScale", new THREE.BufferAttribute(scales, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uGoalIntensity: { value: 0 },
      uShotIntensity: { value: 0 },
      uPixelRatio: { value: pixelRatio },
    },
    vertexShader: FLASH_VERTEX_SHADER,
    fragmentShader: FLASH_FRAGMENT_SHADER,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  return { geometry, material };
}

function evaluateWindowEnvelope(
  timestamps: readonly number[],
  clockSeconds: number,
  windowDurationSeconds: number,
  fadeOutSeconds: number
): number {
  let maxStrength = 0;
  for (let i = 0; i < timestamps.length; i += 1) {
    const dt = clockSeconds - timestamps[i];
    if (dt >= -0.001 && dt <= windowDurationSeconds) {
      let strength = 1.0;
      const fadeStart = windowDurationSeconds - fadeOutSeconds;
      if (dt > fadeStart) {
        const t = Math.min(1, Math.max(0, (dt - fadeStart) / fadeOutSeconds));
        strength = 1 - t * t * (3 - 2 * t);
      }
      if (strength > maxStrength) {
        maxStrength = strength;
      }
    }
  }
  return maxStrength;
}

export interface StadiumCrowdProps {
  graphicsQuality?: GraphicsQuality;
}

export function StadiumCrowd({
  graphicsQuality = GraphicsQuality.HIGH,
}: StadiumCrowdProps) {
  const { gl } = useThree();
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const crowdMeshRef = useRef<THREE.InstancedMesh | null>(null);

  const [crowdAssets, setCrowdAssets] = useState<CrowdAssets | null>(null);
  const [flashAssets, setFlashAssets] = useState<FlashAssets | null>(null);

  const goalIntensityRef = useRef(0);
  const shotIntensityRef = useRef(0);
  const lastSeekVersionRef = useRef(playbackClockRef.seekVersion);

  const { goalSeconds, shotSeconds } = useMemo(() => {
    const goals: number[] = [];
    const shots: number[] = [];
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (ev.event_type === MatchEventType.GOAL) {
        goals.push(ev.match_clock_seconds);
        shots.push(ev.match_clock_seconds);
      } else if (ev.event_type === MatchEventType.SHOT) {
        shots.push(ev.match_clock_seconds);
      }
    }
    return { goalSeconds: goals, shotSeconds: shots };
  }, [matchEvents]);

  const activeCrowdCount = CROWD_COUNT_BY_QUALITY[graphicsQuality];
  const flashesEnabled = graphicsQuality !== GraphicsQuality.LOW;

  // Create shared crowd geometry, custom shader material, and deterministic slots on mount
  useEffect(() => {
    const assets = createCrowdAssets();
    setCrowdAssets(assets);
    return () => {
      assets.geometry.dispose();
      assets.material.dispose();
      setCrowdAssets(null);
    };
  }, []);

  // Populate instance matrices & restrained broadcast team colors ONCE when mesh mounts
  useEffect(() => {
    const mesh = crowdMeshRef.current;
    if (!mesh || !crowdAssets) return;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < crowdAssets.slots.length; i += 1) {
      const slot = crowdAssets.slots[i];
      dummy.position.set(slot.x, slot.y, slot.z);
      dummy.rotation.set(0, slot.yaw, 0);
      dummy.scale.set(slot.scaleX, slot.scaleY, slot.scaleZ);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      color.set(slot.colorHex);
      mesh.setColorAt(i, color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    crowdAssets.material.needsUpdate = true;
  }, [crowdAssets]);

  // Scale active spectator count cleanly across quality tiers without recreating GPU buffers
  useEffect(() => {
    const mesh = crowdMeshRef.current;
    if (!mesh || !crowdAssets) return;
    mesh.count = Math.min(activeCrowdCount, crowdAssets.slots.length);
  }, [activeCrowdCount, crowdAssets]);

  // Manage optional camera-flash Points shader layer (disabled automatically on LOW)
  useEffect(() => {
    if (!flashesEnabled || !crowdAssets) {
      setFlashAssets(null);
      return;
    }

    const pixelRatio = Math.min(gl.getPixelRatio(), 2);
    const assets = createFlashAssets(crowdAssets.slots, pixelRatio);
    setFlashAssets(assets);

    return () => {
      assets.geometry.dispose();
      assets.material.dispose();
      setFlashAssets(null);
    };
  }, [flashesEnabled, crowdAssets, gl]);

  // Keep flash pixel ratio synced if adaptive DPR adjusts while mounted
  useEffect(() => {
    if (!flashAssets) return;
    flashAssets.material.uniforms.uPixelRatio.value = Math.min(
      gl.getPixelRatio(),
      2
    );
  }, [flashAssets, gl, graphicsQuality]);

  // Pure scalar uniform update per frame (zero CPU loops over spectators, zero GC allocations)
  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.1);
    const elapsed = state.clock.elapsedTime;
    const clockSec = playbackClockRef.current;

    const targetGoal = evaluateWindowEnvelope(
      goalSeconds,
      clockSec,
      GOAL_WINDOW_SECONDS,
      0.8
    );
    const targetShot = evaluateWindowEnvelope(
      shotSeconds,
      clockSec,
      SHOT_WINDOW_SECONDS,
      0.7
    );

    const seekChanged = lastSeekVersionRef.current !== playbackClockRef.seekVersion;
    lastSeekVersionRef.current = playbackClockRef.seekVersion;

    if (seekChanged && targetGoal === 0) {
      goalIntensityRef.current = 0;
    } else {
      const alpha = 1 - Math.exp(-8.0 * dt);
      goalIntensityRef.current +=
        (targetGoal - goalIntensityRef.current) * alpha;
      if (goalIntensityRef.current < 0.002 && targetGoal === 0) {
        goalIntensityRef.current = 0;
      }
    }

    if (seekChanged && targetShot === 0) {
      shotIntensityRef.current = 0;
    } else {
      const alphaShot = 1 - Math.exp(-8.5 * dt);
      shotIntensityRef.current +=
        (targetShot - shotIntensityRef.current) * alphaShot;
      if (shotIntensityRef.current < 0.002 && targetShot === 0) {
        shotIntensityRef.current = 0;
      }
    }

    if (crowdAssets) {
      crowdAssets.uniforms.uTime.value = elapsed;
      crowdAssets.uniforms.uGoalIntensity.value = goalIntensityRef.current;
    }

    if (flashAssets) {
      flashAssets.material.uniforms.uTime.value = elapsed;
      flashAssets.material.uniforms.uGoalIntensity.value =
        goalIntensityRef.current;
      flashAssets.material.uniforms.uShotIntensity.value =
        shotIntensityRef.current;
    }
  });

  if (!crowdAssets) {
    return null;
  }

  return (
    <group name="stadium-crowd-atmosphere">
      <instancedMesh
        ref={crowdMeshRef}
        name="stadium-crowd-instances"
        args={[
          crowdAssets.geometry,
          crowdAssets.material,
          crowdAssets.slots.length,
        ]}
        frustumCulled={false}
      />

      {flashAssets ? (
        <points
          name="stadium-camera-flashes"
          geometry={flashAssets.geometry}
          material={flashAssets.material}
          frustumCulled={false}
          renderOrder={9}
        />
      ) : null}
    </group>
  );
}
