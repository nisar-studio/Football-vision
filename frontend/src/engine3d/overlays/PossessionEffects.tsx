import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { frameBuffer, SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import { playbackClockRef, usePlaybackStore } from "../../store/usePlaybackStore";
import { MatchEventType, TeamSide } from "../../types/matchContract";

const POSSESSION_MAX_DIST_M = 2.2;
const POSSESSION_MAX_BALL_HEIGHT_M = 1.25;
const POSSESSION_Y = 0.044;

const SHOCKWAVE_POOL_SIZE = 3;
const SHOCKWAVE_Y = 0.035;
const SHOCKWAVE_DURATION_S = 0.55;
const SHOCKWAVE_MIN_RADIUS_M = 0.4;
const SHOCKWAVE_MAX_RADIUS_M = 3.2;
const SHOCKWAVE_MIN_COOLDOWN_S = 0.22;

const HOME_TINT = new THREE.Color("#00A3FF");
const AWAY_TINT = new THREE.Color("#E4E4E7");
const GOAL_TINT = new THREE.Color("#22C55E");

const POSSESSION_HALO_VERTEX = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const POSSESSION_HALO_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec3 uColor;
uniform float uOpacity;
uniform float uTime;

varying vec2 vUv;

void main() {
  if (uOpacity <= 0.005) {
    discard;
  }

  vec2 p = (vUv - 0.5) * 2.0; // radius 1.0 == 1.25m
  float r = length(p);
  if (r > 1.0) {
    discard;
  }

  float angle = atan(p.y, p.x);

  // Inner thin tracking hairline at ~0.79m (r = 0.63)
  float innerDist = abs(r - 0.63);
  float innerRing = 1.0 - smoothstep(0.015, 0.036, innerDist);

  // Outer 4-segment broadcast bracket arcs around 0.96m-1.08m (r = 0.77-0.86)
  float outerDist = abs(r - 0.815);
  float outerBand = 1.0 - smoothstep(0.03, 0.06, outerDist);
  float arcSector = smoothstep(-0.18, 0.28, sin(angle * 4.0));
  float outerSegs = outerBand * arcSector;

  // Subtle floor radial tint inside player perimeter
  float softFill = (1.0 - smoothstep(0.42, 0.82, r)) * 0.14;
  float breath = 0.9 + 0.1 * sin(uTime * 4.2);

  float alpha = clamp((innerRing * 0.68 + outerSegs * 0.92 + softFill) * uOpacity * breath, 0.0, 1.0);
  if (alpha <= 0.004) {
    discard;
  }

  vec3 col = mix(uColor, vec3(1.0), outerSegs * 0.22);
  gl_FragColor = vec4(col, alpha);
}
`;

const SHOCKWAVE_VERTEX = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SHOCKWAVE_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec3 uColor;
uniform float uProgress;

varying vec2 vUv;

void main() {
  float r = length(vUv - 0.5) * 2.0;
  if (r > 1.0) {
    discard;
  }

  // Crisp expanding shockwave rim + soft trailing radial wash
  float rim = exp(-pow((r - 0.89) / 0.07, 2.0));
  float innerWake = step(r, 0.9) * exp(-(0.9 - r) * 7.5) * 0.34;
  float envelope = (1.0 - uProgress) * (1.0 - uProgress) * smoothstep(0.0, 0.08, uProgress);

  float alpha = clamp((rim * 0.85 + innerWake) * envelope, 0.0, 1.0);
  if (alpha <= 0.004) {
    discard;
  }

  vec3 col = mix(uColor, vec3(1.0), rim * 0.28);
  gl_FragColor = vec4(col, alpha);
}
`;

interface ShockwaveSlot {
  active: boolean;
  spawnElapsed: number;
  x: number;
  z: number;
}

interface KickEventTrigger {
  time: number;
  tick: number;
  x: number | null;
  z: number | null;
  eventType: MatchEventType;
  team: TeamSide | null;
}

interface PossessionBundle {
  haloGeo: THREE.PlaneGeometry;
  haloMat: THREE.ShaderMaterial;
  shockwaveGeo: THREE.PlaneGeometry;
  shockwaveMats: THREE.ShaderMaterial[];
}

export function PossessionEffects() {
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);

  const haloMeshRef = useRef<THREE.Mesh | null>(null);
  const shockwaveMeshRefs = useRef<Array<THREE.Mesh | null>>([null, null, null]);

  const [bundle, setBundle] = useState<PossessionBundle | null>(null);

  const kickEvents = useMemo<KickEventTrigger[]>(() => {
    const out: KickEventTrigger[] = [];
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (
        ev.event_type === MatchEventType.PASS ||
        ev.event_type === MatchEventType.SHOT ||
        ev.event_type === MatchEventType.GOAL
      ) {
        out.push({
          time: ev.match_clock_seconds,
          tick: ev.tick,
          x: ev.position?.x ?? null,
          z: ev.position?.z ?? null,
          eventType: ev.event_type,
          team: ev.team ?? null,
        });
      }
    }
    return out;
  }, [matchEvents]);

  // Pre-allocated mutable state refs (zero allocations inside useFrame)
  const haloStateRef = useRef({
    x: 0,
    z: 0,
    yaw: 0,
    opacity: 0,
    team: TeamSide.HOME as TeamSide,
  });

  const shockwaveSlotsRef = useRef<ShockwaveSlot[]>([
    { active: false, spawnElapsed: 0, x: 0, z: 0 },
    { active: false, spawnElapsed: 0, x: 0, z: 0 },
    { active: false, spawnElapsed: 0, x: 0, z: 0 },
  ]);
  const poolCursorRef = useRef(0);
  const lastSpawnElapsedRef = useRef(-10);

  const prevBallStateRef = useRef({
    valid: false,
    x: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
  });
  const prevClockRef = useRef(0);
  const lastSeekVersionRef = useRef(playbackClockRef.seekVersion);

  // StrictMode-safe geometry & shader creation and clean GPU disposal
  useEffect(() => {
    const haloGeo = new THREE.PlaneGeometry(2.5, 2.5);
    const haloMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: HOME_TINT.clone() },
        uOpacity: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: POSSESSION_HALO_VERTEX,
      fragmentShader: POSSESSION_HALO_FRAGMENT,
      transparent: true,
      depthWrite: false,
    });

    const shockwaveGeo = new THREE.PlaneGeometry(1, 1);
    const shockwaveMats: THREE.ShaderMaterial[] = [];
    for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i += 1) {
      shockwaveMats.push(
        new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: HOME_TINT.clone() },
            uProgress: { value: 0 },
          },
          vertexShader: SHOCKWAVE_VERTEX,
          fragmentShader: SHOCKWAVE_FRAGMENT,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
    }

    setBundle({ haloGeo, haloMat, shockwaveGeo, shockwaveMats });

    return () => {
      haloGeo.dispose();
      haloMat.dispose();
      shockwaveGeo.dispose();
      for (let i = 0; i < shockwaveMats.length; i += 1) {
        shockwaveMats[i].dispose();
      }
      setBundle(null);
    };
  }, []);

  // Cleanly reset halos & shockwaves on match switch
  useEffect(() => {
    haloStateRef.current.opacity = 0;
    if (haloMeshRef.current) {
      haloMeshRef.current.visible = false;
    }
    for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i += 1) {
      shockwaveSlotsRef.current[i].active = false;
      const m = shockwaveMeshRefs.current[i];
      if (m) m.visible = false;
    }
    prevBallStateRef.current.valid = false;
    prevClockRef.current = playbackClockRef.current;
  }, [activeMatchId]);

  useFrame((state, rawDelta) => {
    if (!bundle) return;

    const dt = Math.min(rawDelta, 0.1);
    const elapsed = state.clock.elapsedTime;
    const clockSec = playbackClockRef.current;
    const seekChanged = lastSeekVersionRef.current !== playbackClockRef.seekVersion;
    lastSeekVersionRef.current = playbackClockRef.seekVersion;
    const scrubbedBackward = clockSec < prevClockRef.current - 0.05;
    const prevClock = prevClockRef.current;
    prevClockRef.current = clockSec;

    const haloMesh = haloMeshRef.current;
    const halo = haloStateRef.current;
    const frame = SHARED_INTERPOLATED_FRAME;

    // Reset all active shockwaves & velocity history cleanly when scrubbing backward
    if (scrubbedBackward) {
      for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i += 1) {
        shockwaveSlotsRef.current[i].active = false;
        const m = shockwaveMeshRefs.current[i];
        if (m) m.visible = false;
      }
      prevBallStateRef.current.valid = false;
      halo.opacity = 0;
      if (haloMesh) haloMesh.visible = false;
      return;
    }

    // --- 1. Broadcast Possession Halo ---
    let nearestX = 0;
    let nearestZ = 0;
    let nearestTeam = halo.team;
    let nearestDistSq = POSSESSION_MAX_DIST_M * POSSESSION_MAX_DIST_M;
    let hasCarrier = false;

    if (
      frame.valid &&
      frame.ball.inPlay &&
      frame.ball.y <= POSSESSION_MAX_BALL_HEIGHT_M
    ) {
      const bx = frame.ball.x;
      const bz = frame.ball.z;

      frame.players.forEach((pf) => {
        const dx = pf.x - bx;
        const dz = pf.z - bz;
        const dSq = dx * dx + dz * dz;
        if (dSq <= nearestDistSq) {
          nearestDistSq = dSq;
          nearestX = pf.x;
          nearestZ = pf.z;
          nearestTeam = pf.team;
          hasCarrier = true;
        }
      });
    }

    let targetOpacity = 0;
    if (hasCarrier) {
      const dist = Math.sqrt(nearestDistSq);
      const distFade =
        dist <= 1.65 ? 1.0 : Math.max(0, 1 - (dist - 1.65) / (POSSESSION_MAX_DIST_M - 1.65));
      const heightFade =
        frame.ball.y <= 0.72
          ? 1.0
          : Math.max(0, 1 - (frame.ball.y - 0.72) / (POSSESSION_MAX_BALL_HEIGHT_M - 0.72));
      targetOpacity = 0.88 * distFade * heightFade;
    }

    const alphaFade = 1 - Math.exp(-12.0 * dt);
    halo.opacity += (targetOpacity - halo.opacity) * alphaFade;
    if (halo.opacity < 0.008 && targetOpacity === 0) {
      halo.opacity = 0;
    }

    if (hasCarrier) {
      if (halo.opacity < 0.08 || seekChanged) {
        halo.x = nearestX;
        halo.z = nearestZ;
      } else {
        const glide = 1 - Math.exp(-18.0 * dt);
        halo.x += (nearestX - halo.x) * glide;
        halo.z += (nearestZ - halo.z) * glide;
      }
      halo.team = nearestTeam;
    }

    halo.yaw = (halo.yaw + dt * 0.9) % (Math.PI * 2);

    const targetColor = halo.team === TeamSide.HOME ? HOME_TINT : AWAY_TINT;
    (bundle.haloMat.uniforms.uColor.value as THREE.Color).lerp(
      targetColor,
      seekChanged ? 1.0 : 1 - Math.exp(-14.0 * dt)
    );
    bundle.haloMat.uniforms.uOpacity.value = halo.opacity;
    bundle.haloMat.uniforms.uTime.value = elapsed;

    if (haloMesh) {
      if (halo.opacity > 0.008) {
        haloMesh.visible = true;
        haloMesh.position.set(halo.x, POSSESSION_Y, halo.z);
        haloMesh.rotation.set(-Math.PI / 2, 0, halo.yaw);
      } else {
        haloMesh.visible = false;
      }
    }

    // --- 2. Kick Impact Shockwaves (3-slot pre-allocated pool) ---
    const spawnShockwave = (sx: number, sz: number, tint: THREE.Color) => {
      if (elapsed - lastSpawnElapsedRef.current < SHOCKWAVE_MIN_COOLDOWN_S) {
        return;
      }
      lastSpawnElapsedRef.current = elapsed;

      const slots = shockwaveSlotsRef.current;
      let chosenIdx = -1;
      for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i += 1) {
        if (!slots[i].active) {
          chosenIdx = i;
          break;
        }
      }
      if (chosenIdx < 0) {
        chosenIdx = poolCursorRef.current;
        poolCursorRef.current = (poolCursorRef.current + 1) % SHOCKWAVE_POOL_SIZE;
      }

      const slot = slots[chosenIdx];
      slot.active = true;
      slot.spawnElapsed = elapsed;
      slot.x = sx;
      slot.z = sz;

      (bundle.shockwaveMats[chosenIdx].uniforms.uColor.value as THREE.Color).copy(
        tint
      );
      bundle.shockwaveMats[chosenIdx].uniforms.uProgress.value = 0;
    };

    // Event-based PASS / SHOT / GOAL triggers
    for (let i = 0; i < kickEvents.length; i += 1) {
      const ev = kickEvents[i];
      const crossedDuringPlay = prevClock < ev.time && clockSec >= ev.time;
      const forwardJumpOntoKick =
        seekChanged && clockSec >= ev.time - 0.02 && clockSec <= ev.time + 0.14;

      if (crossedDuringPlay || forwardJumpOntoKick) {
        const tint =
          ev.eventType === MatchEventType.GOAL
            ? GOAL_TINT
            : ev.team === TeamSide.AWAY
              ? AWAY_TINT
              : HOME_TINT;
        const tickBall = frameBuffer.getFrameAtTick(ev.tick)?.ball.position;
        const evX = ev.x ?? tickBall?.x ?? (frame.valid ? frame.ball.x : 0);
        const evZ = ev.z ?? tickBall?.z ?? (frame.valid ? frame.ball.z : 0);
        const sx =
          frame.valid && Math.hypot(frame.ball.x - evX, frame.ball.z - evZ) < 4.0
            ? frame.ball.x
            : evX;
        const sz =
          frame.valid && Math.hypot(frame.ball.x - evX, frame.ball.z - evZ) < 4.0
            ? frame.ball.z
            : evZ;
        spawnShockwave(sx, sz, tint);
      }
    }

    // Physics velocity-impulse trigger on interpolated ball trajectory
    const prevBall = prevBallStateRef.current;
    const isPlaying = usePlaybackStore.getState().isPlaying;
    if (frame.valid) {
      const b = frame.ball;
      if (prevBall.valid && isPlaying && !seekChanged) {
        const posJump = Math.hypot(b.x - prevBall.x, b.z - prevBall.z);
        if (posJump < 6.0) {
          const dvx = b.vx - prevBall.vx;
          const dvy = b.vy - prevBall.vy;
          const dvz = b.vz - prevBall.vz;
          const impulse = Math.hypot(dvx, dvy, dvz);
          const currSpeed = Math.hypot(b.vx, b.vy, b.vz);
          if (impulse > 7.2 && currSpeed >= 5.5 && b.y <= 1.6) {
            spawnShockwave(
              b.x,
              b.z,
              hasCarrier && nearestTeam === TeamSide.AWAY ? AWAY_TINT : HOME_TINT
            );
          }
        }
      }
      prevBall.valid = true;
      prevBall.x = b.x;
      prevBall.z = b.z;
      prevBall.vx = b.vx;
      prevBall.vy = b.vy;
      prevBall.vz = b.vz;
    } else {
      prevBall.valid = false;
    }

    // Advance & render active shockwave pool slots
    for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i += 1) {
      const slot = shockwaveSlotsRef.current[i];
      const mesh = shockwaveMeshRefs.current[i];
      if (!mesh) continue;

      if (!slot.active) {
        mesh.visible = false;
        continue;
      }

      const age = elapsed - slot.spawnElapsed;
      if (age >= SHOCKWAVE_DURATION_S) {
        slot.active = false;
        mesh.visible = false;
        continue;
      }

      const progress = Math.max(0, Math.min(1, age / SHOCKWAVE_DURATION_S));
      const eased = 1 - (1 - progress) * (1 - progress);
      const radius =
        SHOCKWAVE_MIN_RADIUS_M +
        (SHOCKWAVE_MAX_RADIUS_M - SHOCKWAVE_MIN_RADIUS_M) * eased;
      const diameter = radius * 2.0;

      mesh.visible = true;
      mesh.position.set(slot.x, SHOCKWAVE_Y, slot.z);
      mesh.scale.set(diameter, diameter, 1);
      bundle.shockwaveMats[i].uniforms.uProgress.value = progress;
    }
  });

  if (!bundle) {
    return null;
  }

  return (
    <group name="broadcast-possession-effects">
      <mesh
        ref={haloMeshRef}
        name="possession-broadcast-halo"
        visible={false}
        position={[0, POSSESSION_Y, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={bundle.haloGeo}
        material={bundle.haloMat}
        renderOrder={4}
      />

      {[0, 1, 2].map((slotIdx) => (
        <mesh
          key={`kick-shockwave-${slotIdx}`}
          ref={(el) => {
            shockwaveMeshRefs.current[slotIdx] = el;
          }}
          name={`kick-shockwave-${slotIdx}`}
          visible={false}
          position={[0, SHOCKWAVE_Y, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          geometry={bundle.shockwaveGeo}
          material={bundle.shockwaveMats[slotIdx]}
          renderOrder={3}
        />
      ))}
    </group>
  );
}
