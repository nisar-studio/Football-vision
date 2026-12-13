import { useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";

const POLE_HEIGHT = 1.52;
const POLE_RADIUS_TOP = 0.02;
const POLE_RADIUS_BOTTOM = 0.025;
const FLAG_WIDTH = 0.56;
const FLAG_HEIGHT = 0.36;

interface CornerFlagSpec {
  x: number;
  z: number;
  windYaw: number;
  phase: number;
  teamTone: number; // 0 = Home (-X) blue pennant, 1 = Away (+X) silver-amber pennant
}

const CORNER_SPECS: readonly CornerFlagSpec[] = [
  { x: -52.5, z: -34.0, windYaw: 0.34, phase: 0.0, teamTone: 0.0 },
  { x: -52.5, z: 34.0, windYaw: 0.24, phase: 1.75, teamTone: 0.0 },
  { x: 52.5, z: -34.0, windYaw: 0.42, phase: 3.1, teamTone: 1.0 },
  { x: 52.5, z: 34.0, windYaw: 0.18, phase: 4.65, teamTone: 1.0 },
];

const CORNER_FLAG_VERTEX = /* glsl */ `
attribute float aPhase;
attribute float aTeamTone;

uniform float uTime;

varying vec2 vUv;
varying float vWave;
varying float vTeamTone;

void main() {
  vUv = uv;
  vTeamTone = aTeamTone;

  vec3 transformed = position;

  // Rigid pin at pole seam (uv.x == 0) using safe polynomial easing (no pow(0, ...))
  float u = clamp(uv.x, 0.0, 1.0);
  float pin = u * (0.62 + 0.38 * u);

  float phase = uTime * 4.6 + aPhase;
  float wavePrimary = sin(phase - u * 5.4) * 0.088;
  float waveSecondary = sin(phase * 1.85 - u * 8.2 + uv.y * 2.4) * 0.03;
  float droop = sin(phase * 0.9 - u * 3.0) * 0.022 - u * 0.042;

  transformed.z += (wavePrimary + waveSecondary) * pin;
  transformed.y += droop * pin;

  vWave = (wavePrimary + waveSecondary) * 8.0;

  vec4 mvPos = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    mvPos = instanceMatrix * mvPos;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPos;
}
`;

const CORNER_FLAG_FRAGMENT = /* glsl */ `
precision highp float;

varying vec2 vUv;
varying float vWave;
varying float vTeamTone;

void main() {
  // Subtle two-tone broadcast diagonal corner flag pattern
  float split = step(0.48, vUv.y + (vUv.x - 0.5) * 0.22);

  vec3 homePrimary = vec3(0.0, 0.639, 1.0);   // #00A3FF electric blue
  vec3 homeTrim = vec3(0.06, 0.12, 0.2);      // deep navy slate
  vec3 awayPrimary = vec3(0.88, 0.91, 0.95);  // crisp stadium silver
  vec3 awayTrim = vec3(0.95, 0.62, 0.12);     // subtle referee amber accent

  vec3 baseCol = mix(
    mix(homeTrim, homePrimary, split),
    mix(awayTrim, awayPrimary, split),
    vTeamTone
  );

  // Subtle top/bottom sewn border reinforcement
  float border = smoothstep(0.06, 0.0, vUv.y) + smoothstep(0.94, 1.0, vUv.y);
  baseCol = mix(baseCol, vec3(0.92, 0.95, 0.98), clamp(border, 0.0, 1.0) * 0.22);

  // Cloth fold shading driven by flutter wave normal deflection
  float shade = clamp(0.88 + vWave * 0.22, 0.65, 1.18);
  gl_FragColor = vec4(baseCol * shade, 0.96);
}
`;

interface CornerFlagsAssets {
  poleGeo: THREE.CylinderGeometry;
  poleMat: THREE.MeshStandardMaterial;
  flagGeo: THREE.PlaneGeometry;
  flagMat: THREE.ShaderMaterial;
}

export function CornerFlags() {
  const polesRef = useRef<THREE.InstancedMesh | null>(null);
  const flagsRef = useRef<THREE.InstancedMesh | null>(null);
  const [assets, setAssets] = useState<CornerFlagsAssets | null>(null);

  // StrictMode-safe creation and full disposal of geometries & shaders
  useEffect(() => {
    const poleGeo = new THREE.CylinderGeometry(
      POLE_RADIUS_TOP,
      POLE_RADIUS_BOTTOM,
      POLE_HEIGHT,
      8
    );
    const poleMat = new THREE.MeshStandardMaterial({
      color: "#e4e4e7",
      roughness: 0.4,
      metalness: 0.25,
    });

    // Subdivided 10x6 flag geometry shifted so uv.x == 0 sits directly along pole axis (x = 0)
    const flagGeo = new THREE.PlaneGeometry(FLAG_WIDTH, FLAG_HEIGHT, 10, 6);
    flagGeo.translate(FLAG_WIDTH * 0.5, 0, 0);

    const phases = new Float32Array(CORNER_SPECS.length);
    const tones = new Float32Array(CORNER_SPECS.length);
    for (let i = 0; i < CORNER_SPECS.length; i += 1) {
      phases[i] = CORNER_SPECS[i].phase;
      tones[i] = CORNER_SPECS[i].teamTone;
    }
    flagGeo.setAttribute(
      "aPhase",
      new THREE.InstancedBufferAttribute(phases, 1)
    );
    flagGeo.setAttribute(
      "aTeamTone",
      new THREE.InstancedBufferAttribute(tones, 1)
    );

    const flagMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: CORNER_FLAG_VERTEX,
      fragmentShader: CORNER_FLAG_FRAGMENT,
      transparent: true,
      side: THREE.DoubleSide,
    });

    setAssets({ poleGeo, poleMat, flagGeo, flagMat });

    return () => {
      poleGeo.dispose();
      poleMat.dispose();
      flagGeo.dispose();
      flagMat.dispose();
      setAssets(null);
    };
  }, []);

  // Populate 4 pole and 4 flag matrices ONCE on mount
  useEffect(() => {
    if (!assets || !polesRef.current || !flagsRef.current) return;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < CORNER_SPECS.length; i += 1) {
      const spec = CORNER_SPECS[i];

      dummy.position.set(spec.x, POLE_HEIGHT * 0.5, spec.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      polesRef.current.setMatrixAt(i, dummy.matrix);

      dummy.position.set(spec.x, POLE_HEIGHT - FLAG_HEIGHT * 0.5 - 0.03, spec.z);
      dummy.rotation.set(0, spec.windYaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      flagsRef.current.setMatrixAt(i, dummy.matrix);
    }

    polesRef.current.instanceMatrix.needsUpdate = true;
    polesRef.current.computeBoundingBox();
    polesRef.current.computeBoundingSphere();

    flagsRef.current.instanceMatrix.needsUpdate = true;
    flagsRef.current.computeBoundingBox();
    flagsRef.current.computeBoundingSphere();
  }, [assets]);

  // Continuous night breeze flutter even while playback is paused
  useFrame((state) => {
    if (!assets) return;
    assets.flagMat.uniforms.uTime.value = state.clock.elapsedTime;
  });

  if (!assets) {
    return null;
  }

  return (
    <group name="pitch-corner-flags">
      <instancedMesh
        ref={polesRef}
        name="corner-flag-poles"
        args={[assets.poleGeo, assets.poleMat, CORNER_SPECS.length]}
        castShadow
        frustumCulled={false}
      />
      <instancedMesh
        ref={flagsRef}
        name="corner-flag-cloths"
        args={[assets.flagGeo, assets.flagMat, CORNER_SPECS.length]}
        frustumCulled={false}
        renderOrder={4}
      />
    </group>
  );
}
