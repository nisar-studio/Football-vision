import { useEffect, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import { useUIStore } from "../../store/useUIStore";
import { TeamSide } from "../../types/matchContract";
import { STARTING_TWENTY_TWO } from "../entities/formationPresets";

const PITCH_LENGTH = 105.0;
const PITCH_WIDTH = 68.0;
const PITCH_CONTROL_Y = 0.021;
const PITCH_CONTROL_OPACITY = 0.34;
const MAX_TEAM_PLAYERS = 11;

const PITCH_CONTROL_VERTEX_SHADER = /* glsl */ `
varying vec2 vWorldXZ;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldXZ = worldPosition.xz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const PITCH_CONTROL_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec2 uHomePositions[11];
uniform vec2 uAwayPositions[11];
uniform int uHomeCount;
uniform int uAwayCount;
uniform float uOpacity;

varying vec2 vWorldXZ;

const float INFLUENCE_SCALE = 3.2;

void main() {
  if (uHomeCount <= 0 && uAwayCount <= 0) {
    discard;
  }

  float minDist = 1e6;

  for (int i = 0; i < 11; i++) {
    if (i >= uHomeCount) break;
    float d = distance(vWorldXZ, uHomePositions[i]);
    minDist = min(minDist, d);
  }
  for (int i = 0; i < 11; i++) {
    if (i >= uAwayCount) break;
    float d = distance(vWorldXZ, uAwayPositions[i]);
    minDist = min(minDist, d);
  }

  float homeInfluence = 0.0;
  float awayInfluence = 0.0;

  for (int i = 0; i < 11; i++) {
    if (i >= uHomeCount) break;
    float d = distance(vWorldXZ, uHomePositions[i]);
    homeInfluence += exp(-(d - minDist) / INFLUENCE_SCALE);
  }
  for (int i = 0; i < 11; i++) {
    if (i >= uAwayCount) break;
    float d = distance(vWorldXZ, uAwayPositions[i]);
    awayInfluence += exp(-(d - minDist) / INFLUENCE_SCALE);
  }

  float totalInfluence = max(1e-5, homeInfluence + awayInfluence);
  float control = clamp(homeInfluence / totalInfluence, 0.0, 1.0);

  vec3 awayColor = vec3(0.894, 0.894, 0.906); // #E4E4E7 studio silver
  vec3 homeColor = vec3(0.0, 0.639, 1.0);     // #00A3FF electric blue
  vec3 seamColor = vec3(0.88, 0.96, 1.0);     // subtle Voronoi boundary hairline

  float zoneMix = smoothstep(0.36, 0.64, control);
  vec3 baseColor = mix(awayColor, homeColor, zoneMix);

  float distFromMid = abs(control - 0.5);
  float seamLine = 1.0 - smoothstep(0.008, 0.036, distFromMid);
  float dominance = smoothstep(0.02, 0.24, distFromMid);

  vec3 finalColor = mix(baseColor, seamColor, seamLine * 0.72);
  float fillAlpha = uOpacity * mix(0.26, 1.0, dominance);
  float awayWeight = mix(0.86, 1.0, zoneMix);
  float finalAlpha = max(fillAlpha * awayWeight, seamLine * (uOpacity * 1.15));

  gl_FragColor = vec4(finalColor, clamp(finalAlpha, 0.0, 0.62));
}
`;

interface PitchControlSceneData {
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  uniforms: {
    uHomePositions: { value: THREE.Vector2[] };
    uAwayPositions: { value: THREE.Vector2[] };
    uHomeCount: { value: number };
    uAwayCount: { value: number };
    uOpacity: { value: number };
  };
  homePositions: THREE.Vector2[];
  awayPositions: THREE.Vector2[];
}

export function PitchControlOverlay() {
  const enabled = useUIStore((state) => state.tacticalOverlays.pitchControl);
  const [sceneData, setSceneData] = useState<PitchControlSceneData | null>(
    null
  );

  useEffect(() => {
    if (!enabled) {
      setSceneData(null);
      return;
    }

    const homePositions = Array.from(
      { length: MAX_TEAM_PLAYERS },
      () => new THREE.Vector2()
    );
    const awayPositions = Array.from(
      { length: MAX_TEAM_PLAYERS },
      () => new THREE.Vector2()
    );

    // Seed with starting formation positions for standby preview before match playback
    let initHome = 0;
    let initAway = 0;
    for (let i = 0; i < STARTING_TWENTY_TWO.length; i += 1) {
      const p = STARTING_TWENTY_TWO[i];
      if (p.team === TeamSide.HOME && initHome < MAX_TEAM_PLAYERS) {
        homePositions[initHome].set(p.x, p.z);
        initHome += 1;
      } else if (p.team === TeamSide.AWAY && initAway < MAX_TEAM_PLAYERS) {
        awayPositions[initAway].set(p.x, p.z);
        initAway += 1;
      }
    }

    const uniforms = {
      uHomePositions: { value: homePositions },
      uAwayPositions: { value: awayPositions },
      uHomeCount: { value: initHome },
      uAwayCount: { value: initAway },
      uOpacity: { value: PITCH_CONTROL_OPACITY },
    };

    const geometry = new THREE.PlaneGeometry(PITCH_LENGTH, PITCH_WIDTH);
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PITCH_CONTROL_VERTEX_SHADER,
      fragmentShader: PITCH_CONTROL_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    setSceneData({
      geometry,
      material,
      uniforms,
      homePositions,
      awayPositions,
    });

    return () => {
      geometry.dispose();
      material.dispose();
      setSceneData(null);
    };
  }, [enabled]);

  useFrame(() => {
    if (!enabled || !sceneData) return;

    const { uniforms, homePositions, awayPositions } = sceneData;
    let homeCount = 0;
    let awayCount = 0;

    if (SHARED_INTERPOLATED_FRAME.valid) {
      for (const p of SHARED_INTERPOLATED_FRAME.players.values()) {
        if (p.team === TeamSide.HOME && homeCount < MAX_TEAM_PLAYERS) {
          homePositions[homeCount].set(p.x, p.z);
          homeCount += 1;
        } else if (p.team === TeamSide.AWAY && awayCount < MAX_TEAM_PLAYERS) {
          awayPositions[awayCount].set(p.x, p.z);
          awayCount += 1;
        }
      }
    } else {
      for (let i = 0; i < STARTING_TWENTY_TWO.length; i += 1) {
        const p = STARTING_TWENTY_TWO[i];
        if (p.team === TeamSide.HOME && homeCount < MAX_TEAM_PLAYERS) {
          homePositions[homeCount].set(p.x, p.z);
          homeCount += 1;
        } else if (p.team === TeamSide.AWAY && awayCount < MAX_TEAM_PLAYERS) {
          awayPositions[awayCount].set(p.x, p.z);
          awayCount += 1;
        }
      }
    }

    uniforms.uHomeCount.value = homeCount;
    uniforms.uAwayCount.value = awayCount;
  });

  if (!enabled || !sceneData) {
    return null;
  }

  return (
    <mesh
      name="tactical-pitch-control-overlay"
      position={[0, PITCH_CONTROL_Y, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      geometry={sceneData.geometry}
      material={sceneData.material}
      renderOrder={1}
    />
  );
}
