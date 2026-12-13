import { useEffect, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { GraphicsQuality } from "../../store/usePlaybackStore";

const MAX_DUST_MOTES = 220;
const MEDIUM_DUST_MOTES = 100;

const DUST_COUNT_BY_QUALITY: Record<GraphicsQuality, number> = {
  [GraphicsQuality.HIGH]: MAX_DUST_MOTES,
  [GraphicsQuality.MEDIUM]: MEDIUM_DUST_MOTES,
  [GraphicsQuality.LOW]: 0,
};

const FLOODLIGHT_CENTERS: ReadonlyArray<[number, number]> = [
  [-68, -49],
  [68, -49],
  [-68, 49],
  [68, 49],
];

const DUST_VERTEX_SHADER = /* glsl */ `
attribute vec3 aDriftFreq;
attribute vec3 aDriftPhase;
attribute float aSeed;
attribute float aSize;

uniform float uTime;
uniform float uPixelRatio;

varying float vAlpha;

void main() {
  float t = uTime * 0.24;
  vec3 drift = vec3(
    sin(t * aDriftFreq.x + aDriftPhase.x) * 2.5 + cos(t * 0.55 * aDriftFreq.z + aSeed * 9.0) * 1.1,
    sin(t * aDriftFreq.y + aDriftPhase.y) * 1.2,
    cos(t * aDriftFreq.z + aDriftPhase.z) * 2.3
  );

  vec3 pos = position + drift;
  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  float shimmer = 0.65 + 0.35 * sin(uTime * (0.42 + aSeed * 0.38) + aSeed * 6.2831853);
  vAlpha = mix(0.14, 0.24, aSeed) * shimmer;

  float depthScale = clamp(210.0 / max(14.0, -mvPosition.z), 0.65, 1.85);
  gl_PointSize = clamp(aSize * depthScale * uPixelRatio, 1.5, 4.6);
}
`;

const DUST_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying float vAlpha;

void main() {
  vec2 centered = (gl_PointCoord - vec2(0.5)) * 2.0;
  float r2 = dot(centered, centered);
  if (r2 > 1.0) {
    discard;
  }

  float radial = exp(-r2 * 5.2) * (1.0 - smoothstep(0.5, 1.0, sqrt(r2)));
  float alpha = vAlpha * radial;
  if (alpha <= 0.004) {
    discard;
  }

  vec3 col = vec3(0.84, 0.93, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

function hash01(i: number, salt: number): number {
  const x = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

interface DustAssets {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
}

export interface StadiumAtmosphereParticlesProps {
  graphicsQuality?: GraphicsQuality;
}

export function StadiumAtmosphereParticles({
  graphicsQuality = GraphicsQuality.HIGH,
}: StadiumAtmosphereParticlesProps) {
  const { gl } = useThree();
  const [assets, setAssets] = useState<DustAssets | null>(null);

  const targetCount = DUST_COUNT_BY_QUALITY[graphicsQuality];
  const enabled = targetCount > 0;

  // Allocate static GPU particle buffers ONCE on HIGH/MEDIUM; skip cleanly on LOW
  useEffect(() => {
    if (!enabled) {
      setAssets(null);
      return;
    }

    const positions = new Float32Array(MAX_DUST_MOTES * 3);
    const driftFreq = new Float32Array(MAX_DUST_MOTES * 3);
    const driftPhase = new Float32Array(MAX_DUST_MOTES * 3);
    const seeds = new Float32Array(MAX_DUST_MOTES);
    const sizes = new Float32Array(MAX_DUST_MOTES);

    for (let i = 0; i < MAX_DUST_MOTES; i += 1) {
      const u1 = hash01(i, 1);
      const u2 = hash01(i, 2);
      const u3 = hash01(i, 3);
      const u4 = hash01(i, 4);
      const u5 = hash01(i, 5);
      const u6 = hash01(i, 6);

      // Weight ~45% of particles slightly along the 4 corner floodlight shafts, rest across open bowl air
      let px: number;
      let py: number;
      let pz: number;
      if (i % 9 < 4) {
        const tower = FLOODLIGHT_CENTERS[i % 4];
        const beamFrac = 0.15 + u1 * 0.72;
        const aimX = tower[0] * 0.2;
        const aimZ = tower[1] * 0.18;
        px = THREE.MathUtils.lerp(tower[0], aimX, beamFrac) + (u2 - 0.5) * 18.0;
        py = THREE.MathUtils.lerp(26.0, 6.5, beamFrac) + (u3 - 0.5) * 4.5;
        pz = THREE.MathUtils.lerp(tower[1], aimZ, beamFrac) + (u4 - 0.5) * 15.0;
      } else {
        px = (u1 - 0.5) * 118.0;
        py = 5.5 + u2 * 19.5;
        pz = (u3 - 0.5) * 82.0;
      }

      positions[i * 3] = px;
      positions[i * 3 + 1] = THREE.MathUtils.clamp(py, 3.0, 26.0);
      positions[i * 3 + 2] = pz;

      driftFreq[i * 3] = 0.7 + u4 * 0.7;
      driftFreq[i * 3 + 1] = 0.5 + u5 * 0.6;
      driftFreq[i * 3 + 2] = 0.65 + u6 * 0.7;

      driftPhase[i * 3] = u1 * Math.PI * 2;
      driftPhase[i * 3 + 1] = u2 * Math.PI * 2;
      driftPhase[i * 3 + 2] = u3 * Math.PI * 2;

      seeds[i] = u5;
      sizes[i] = 1.3 + u6 * 1.1;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aDriftFreq", new THREE.BufferAttribute(driftFreq, 3));
    geometry.setAttribute("aDriftPhase", new THREE.BufferAttribute(driftPhase, 3));
    geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.min(gl.getPixelRatio(), 2) },
      },
      vertexShader: DUST_VERTEX_SHADER,
      fragmentShader: DUST_FRAGMENT_SHADER,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    setAssets({ geometry, material });

    return () => {
      geometry.dispose();
      material.dispose();
      setAssets(null);
    };
  }, [enabled, gl]);

  // Adjust draw count seamlessly between HIGH (220) and MEDIUM (100) without rebuilding buffers
  useEffect(() => {
    if (!assets) return;
    assets.geometry.setDrawRange(0, targetCount);
    assets.material.uniforms.uPixelRatio.value = Math.min(gl.getPixelRatio(), 2);
  }, [assets, targetCount, gl]);

  // Pure scalar uTime update per frame
  useFrame((state) => {
    if (!assets) return;
    assets.material.uniforms.uTime.value = state.clock.elapsedTime;
  });

  if (!assets) {
    return null;
  }

  return (
    <points
      name="stadium-atmosphere-dust-motes"
      geometry={assets.geometry}
      material={assets.material}
      frustumCulled={false}
      renderOrder={6}
    />
  );
}
