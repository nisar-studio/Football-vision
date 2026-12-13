import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { frameBuffer, SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import { playbackClockRef, usePlaybackStore } from "../../store/usePlaybackStore";
import { MatchEventType, TeamSide } from "../../types/matchContract";

const GOAL_LINE_X = 52.5;
const GOAL_HALF_WIDTH = 3.66;
const GOAL_HEIGHT = 2.44;
const GOAL_DEPTH = 2.0;
const POST_RADIUS = 0.06;

const NET_RIPPLE_DURATION_S = 1.85;

const GOAL_NET_VERTEX = /* glsl */ `
uniform float uTime;
uniform vec3 uImpactPos;
uniform float uImpactTime;
uniform float uImpactStrength;
uniform vec2 uNetDims;

varying vec2 vUv;
varying float vImpactHighlight;

void main() {
  vUv = uv;
  vec3 transformed = position;

  // Strictly 0.0 along all 4 boundaries so the net stays locked to posts, crossbar & ground bars
  float edgePin = sin(3.14159265 * uv.x) * sin(3.14159265 * uv.y);
  float pinMask = pow(clamp(edgePin, 0.0, 1.0), 0.58);

  vec4 worldPos = modelMatrix * vec4(transformed, 1.0);

  // Subtle continuous stadium night breeze (~0.018-0.024m)
  float breeze =
    (sin(uTime * 1.85 + worldPos.x * 1.25 + worldPos.z * 0.9) * 0.6 +
     sin(uTime * 2.55 + worldPos.y * 2.15) * 0.4) * 0.022;

  float billow = 0.0;
  float glow = 0.0;
  if (uImpactStrength > 0.001 && uImpactTime >= 0.0) {
    float age = max(0.0, uTime - uImpactTime);
    if (age <= 1.9) {
      float decay = exp(-age * 2.15) * (1.0 - smoothstep(1.32, 1.85, age));
      float dist = length(worldPos.xyz - uImpactPos);
      float pocket = exp(-dist * dist * 0.55);
      float ringWave = sin(dist * 4.8 - age * 14.0) * exp(-dist * 0.45);
      float primaryDeflect = (0.64 + 0.36 * cos(age * 10.5 - dist * 2.6)) * pocket;

      billow = (primaryDeflect * 0.35 + ringWave * 0.11) * uImpactStrength * decay;
      glow = clamp(abs(billow) * 2.4, 0.0, 1.0);
    }
  }

  vImpactHighlight = glow;
  transformed += normal * ((breeze + billow) * pinMask);

  gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
}
`;

const GOAL_NET_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec2 uNetDims;

varying vec2 vUv;
varying float vImpactHighlight;

void main() {
  // ~17cm diamond cord spacing scaled proportionally across Back, Top & Side panels
  vec2 scaled = vUv * uNetDims * 4.2;
  vec2 diag = vec2(scaled.x + scaled.y, scaled.x - scaled.y);
  vec2 cell = abs(fract(diag) - 0.5);
  float distToCord = min(cell.x, cell.y);

  float aa = max(0.014, length(fwidth(diag)) * 0.68);
  float cord = 1.0 - smoothstep(0.072 - aa, 0.072 + aa, distToCord);
  if (cord < 0.05) {
    discard;
  }

  vec3 baseNet = vec3(0.86, 0.9, 0.95);
  vec3 stretchedNet = vec3(0.98, 0.99, 1.0);
  vec3 col = mix(baseNet, stretchedNet, vImpactHighlight);
  float alpha = cord * mix(0.68, 0.88, vImpactHighlight);

  gl_FragColor = vec4(col, alpha);
}
`;

interface SharedImpactUniforms {
  uTime: { value: number };
  uImpactPos: { value: THREE.Vector3 };
  uImpactTime: { value: number };
  uImpactStrength: { value: number };
}

interface GoalNetBundle {
  backGeo: THREE.PlaneGeometry;
  topGeo: THREE.PlaneGeometry;
  sideGeo: THREE.PlaneGeometry;
  backMat: THREE.ShaderMaterial;
  topMat: THREE.ShaderMaterial;
  sideMat: THREE.ShaderMaterial;
}

function createNetPanelMaterial(
  shared: SharedImpactUniforms,
  dimsX: number,
  dimsY: number
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uImpactPos: shared.uImpactPos,
      uImpactTime: shared.uImpactTime,
      uImpactStrength: shared.uImpactStrength,
      uNetDims: { value: new THREE.Vector2(dimsX, dimsY) },
    },
    vertexShader: GOAL_NET_VERTEX,
    fragmentShader: GOAL_NET_FRAGMENT,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
}

interface GoalEventTrigger {
  time: number;
  tick: number;
  side: -1 | 1;
  x: number;
  y: number;
  z: number;
}

export interface GoalNetProps {
  side: -1 | 1;
}

export function GoalNet({ side }: GoalNetProps) {
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);

  const postZ = GOAL_HALF_WIDTH + POST_RADIUS; // 3.72m
  const crossbarY = GOAL_HEIGHT + POST_RADIUS; // 2.50m
  const lineX = side * GOAL_LINE_X;
  const backX = side * (GOAL_LINE_X + GOAL_DEPTH);
  const midX = (lineX + backX) / 2;

  const [bundle, setBundle] = useState<GoalNetBundle | null>(null);

  const uniformsRef = useRef<SharedImpactUniforms>({
    uTime: { value: 0 },
    uImpactPos: { value: new THREE.Vector3(backX, 1.15, 0) },
    uImpactTime: { value: -10 },
    uImpactStrength: { value: 0 },
  });

  const prevClockRef = useRef(0);
  const lastSeekVersionRef = useRef(playbackClockRef.seekVersion);
  const wasInGoalBoxRef = useRef(false);
  const lastImpactElapsedRef = useRef(-10);

  // Extract GOAL events targeting THIS goal mouth
  const goalTriggers = useMemo<GoalEventTrigger[]>(() => {
    const out: GoalEventTrigger[] = [];
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (ev.event_type !== MatchEventType.GOAL) continue;

      const evPos = ev.position ?? frameBuffer.getFrameAtTick(ev.tick)?.ball.position;

      // Determine goal side from position x when present, else scoring team's attacking end
      let targetSide: -1 | 1;
      if (evPos && Math.abs(evPos.x) > 10) {
        targetSide = evPos.x >= 0 ? 1 : -1;
      } else {
        targetSide = ev.team === TeamSide.AWAY ? -1 : 1;
      }

      if (targetSide !== side) continue;

      const rawZ = evPos?.z ?? 0;
      const rawY = evPos?.y ?? 1.12;
      const clampedZ = Math.max(-GOAL_HALF_WIDTH + 0.2, Math.min(GOAL_HALF_WIDTH - 0.2, rawZ));
      const clampedY = Math.max(0.28, Math.min(GOAL_HEIGHT - 0.2, rawY));
      out.push({
        time: ev.match_clock_seconds,
        tick: ev.tick,
        side: targetSide,
        x: targetSide * (GOAL_LINE_X + GOAL_DEPTH * 0.92),
        y: clampedY,
        z: clampedZ,
      });
    }
    return out;
  }, [matchEvents, side]);

  // StrictMode-safe creation & disposal of subdivided net geometries & materials
  useEffect(() => {
    const u = uniformsRef.current;
    u.uImpactPos.value.set(backX, 1.15, 0);
    u.uImpactTime.value = -10;
    u.uImpactStrength.value = 0;

    const netWidth = postZ * 2;
    const created: GoalNetBundle = {
      backGeo: new THREE.PlaneGeometry(netWidth, crossbarY, 24, 10),
      topGeo: new THREE.PlaneGeometry(GOAL_DEPTH, netWidth, 10, 24),
      sideGeo: new THREE.PlaneGeometry(GOAL_DEPTH, crossbarY, 16, 10),
      backMat: createNetPanelMaterial(u, netWidth, crossbarY),
      topMat: createNetPanelMaterial(u, GOAL_DEPTH, netWidth),
      sideMat: createNetPanelMaterial(u, GOAL_DEPTH, crossbarY),
    };

    setBundle(created);

    return () => {
      created.backGeo.dispose();
      created.topGeo.dispose();
      created.sideGeo.dispose();
      created.backMat.dispose();
      created.topMat.dispose();
      created.sideMat.dispose();
      setBundle(null);
    };
  }, [backX, crossbarY, postZ]);

  // Reset ripples cleanly whenever match changes
  useEffect(() => {
    const u = uniformsRef.current;
    u.uImpactTime.value = -10;
    u.uImpactStrength.value = 0;
    wasInGoalBoxRef.current = false;
    prevClockRef.current = playbackClockRef.current;
  }, [activeMatchId]);

  useFrame((state) => {
    const elapsed = state.clock.elapsedTime;
    const u = uniformsRef.current;
    u.uTime.value = elapsed;

    // Clear ripple cleanly once ~1.85s decay finishes
    if (u.uImpactStrength.value > 0 && elapsed - u.uImpactTime.value > NET_RIPPLE_DURATION_S) {
      u.uImpactStrength.value = 0;
    }

    const clockSec = playbackClockRef.current;
    const seekChanged = lastSeekVersionRef.current !== playbackClockRef.seekVersion;
    lastSeekVersionRef.current = playbackClockRef.seekVersion;
    const scrubbedBackward = clockSec < prevClockRef.current - 0.05;

    if (scrubbedBackward) {
      u.uImpactStrength.value = 0;
      u.uImpactTime.value = -10;
      wasInGoalBoxRef.current = false;
      prevClockRef.current = clockSec;
      return;
    }

    const prevClock = prevClockRef.current;
    prevClockRef.current = clockSec;

    const triggerImpact = (ix: number, iy: number, iz: number, strength: number) => {
      if (elapsed - lastImpactElapsedRef.current < 0.25) return;
      lastImpactElapsedRef.current = elapsed;
      u.uImpactPos.value.set(
        ix,
        Math.max(0.18, Math.min(GOAL_HEIGHT - 0.15, iy)),
        Math.max(-GOAL_HALF_WIDTH + 0.15, Math.min(GOAL_HALF_WIDTH - 0.15, iz))
      );
      u.uImpactTime.value = elapsed;
      u.uImpactStrength.value = strength;
    };

    // 1. Live ball entry inside this goal box (|x| > 52.5 within goal mouth)
    const frame = SHARED_INTERPOLATED_FRAME;
    if (frame.valid) {
      const ball = frame.ball;
      const insideGoalX = side === 1 ? ball.x > GOAL_LINE_X : ball.x < -GOAL_LINE_X;
      const insideGoalBox =
        insideGoalX &&
        Math.abs(ball.x) <= GOAL_LINE_X + GOAL_DEPTH + 0.35 &&
        Math.abs(ball.z) <= GOAL_HALF_WIDTH &&
        ball.y <= GOAL_HEIGHT + 0.15;

      if (insideGoalBox && !wasInGoalBoxRef.current) {
        const clampedX =
          side === 1
            ? Math.min(GOAL_LINE_X + GOAL_DEPTH, Math.max(GOAL_LINE_X + 0.2, ball.x))
            : Math.max(-GOAL_LINE_X - GOAL_DEPTH, Math.min(-GOAL_LINE_X - 0.2, ball.x));
        const speed = Math.hypot(ball.vx, ball.vy, ball.vz);
        const strength = Math.max(0.75, Math.min(1.15, 0.72 + speed / 26.0));
        triggerImpact(clampedX, ball.y, ball.z, strength);
      }
      wasInGoalBoxRef.current = insideGoalBox;
    } else {
      wasInGoalBoxRef.current = false;
    }

    // 2. Verified GOAL event crossing or forward timeline seek onto a goal marker
    for (let i = 0; i < goalTriggers.length; i += 1) {
      const g = goalTriggers[i];
      const crossedDuringPlay = prevClock < g.time && clockSec >= g.time;
      const forwardJumpOntoGoal =
        seekChanged && clockSec >= g.time - 0.05 && clockSec <= g.time + 0.65;

      if (forwardJumpOntoGoal || (crossedDuringPlay && elapsed - lastImpactElapsedRef.current >= 0.9)) {
        let impactX = g.x;
        let impactY = g.y;
        let impactZ = g.z;
        if (frame.valid && (side === 1 ? frame.ball.x > GOAL_LINE_X - 2 : frame.ball.x < -GOAL_LINE_X + 2)) {
          impactX = side * (GOAL_LINE_X + GOAL_DEPTH * 0.92);
          impactY = Math.max(0.3, Math.min(2.15, frame.ball.y));
          impactZ = Math.max(-GOAL_HALF_WIDTH + 0.2, Math.min(GOAL_HALF_WIDTH - 0.2, frame.ball.z));
        }
        triggerImpact(impactX, impactY, impactZ, 1.0);
      }
    }
  });

  if (!bundle) {
    return null;
  }

  return (
    <group name={side === -1 ? "goal-nets-home" : "goal-nets-away"}>
      {/* Back net (+normal oriented outward away from pitch) */}
      <mesh
        position={[backX, crossbarY / 2, 0]}
        rotation={[0, side === -1 ? -Math.PI / 2 : Math.PI / 2, 0]}
        geometry={bundle.backGeo}
        material={bundle.backMat}
        renderOrder={3}
      />

      {/* Top net (+normal oriented upward away from goal box) */}
      <mesh
        position={[midX, crossbarY, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={bundle.topGeo}
        material={bundle.topMat}
        renderOrder={3}
      />

      {/* South side net (+normal oriented +Z outward) */}
      <mesh
        position={[midX, crossbarY / 2, postZ]}
        rotation={[0, 0, 0]}
        geometry={bundle.sideGeo}
        material={bundle.sideMat}
        renderOrder={3}
      />

      {/* North side net (+normal oriented -Z outward) */}
      <mesh
        position={[midX, crossbarY / 2, -postZ]}
        rotation={[0, Math.PI, 0]}
        geometry={bundle.sideGeo}
        material={bundle.sideMat}
        renderOrder={3}
      />
    </group>
  );
}
