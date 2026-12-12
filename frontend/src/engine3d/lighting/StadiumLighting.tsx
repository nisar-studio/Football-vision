import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GraphicsQuality } from "../../store/usePlaybackStore";

interface TowerPose {
  position: [number, number, number];
  yaw: number;
}

const TOWER_CORNERS: TowerPose[] = [
  { position: [-68, 0, -49], yaw: Math.atan2(68, 49) },
  { position: [68, 0, -49], yaw: Math.atan2(-68, 49) },
  { position: [-68, 0, 49], yaw: Math.atan2(68, -49) },
  { position: [68, 0, 49], yaw: Math.atan2(-68, -49) },
];

const BEAM_LENGTH = 58.0;
const BEAM_TOP_RADIUS = 3.5;
const BEAM_BOTTOM_RADIUS = 18.0;

const VOLUMETRIC_BEAM_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewDir;

void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vNormalView = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const VOLUMETRIC_BEAM_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec3 uColor;
uniform float uOpacity;

varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewDir;

void main() {
  // Soft silhouette falloff removes hard geometric cylinder edges
  float facing = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
  float edgeFade = pow(facing, 1.55);

  // Smooth fade from lamp face toward pitch air (vUv.y = 1 at tower, 0 toward turf)
  float verticalFade = smoothstep(0.05, 0.84, vUv.y) * (1.0 - smoothstep(0.95, 1.0, vUv.y));

  float alpha = uOpacity * edgeFade * verticalFade;
  if (alpha <= 0.002) {
    discard;
  }

  gl_FragColor = vec4(uColor, alpha);
}
`;

interface BeamTransform {
  key: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
}

function buildCornerBeamTransforms(): BeamTransform[] {
  const up = new THREE.Vector3(0, 1, 0);
  const head = new THREE.Vector3();
  const target = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const negDir = new THREE.Vector3();
  const mid = new THREE.Vector3();
  const quat = new THREE.Quaternion();

  return TOWER_CORNERS.map((tower, idx) => {
    const signX = tower.position[0] >= 0 ? 1 : -1;
    const signZ = tower.position[2] >= 0 ? 1 : -1;

    head.set(tower.position[0], 30.2, tower.position[2]);
    target.set(signX * 14.0, 0.0, signZ * 8.5);
    dir.copy(target).sub(head).normalize();
    negDir.copy(dir).negate();

    // Start beam right in front of the tilted lamp pod housing
    head.addScaledVector(dir, 0.55);
    mid.copy(head).addScaledVector(dir, BEAM_LENGTH * 0.5);
    quat.setFromUnitVectors(up, negDir);

    return {
      key: `flood-beam-${idx}`,
      position: [mid.x, mid.y, mid.z],
      quaternion: [quat.x, quat.y, quat.z, quat.w],
    };
  });
}

interface VolumetricBeamAssets {
  geometry: THREE.CylinderGeometry;
  material: THREE.ShaderMaterial;
}

export interface StadiumLightingProps {
  graphicsQuality?: GraphicsQuality;
}

export function StadiumLighting({
  graphicsQuality = GraphicsQuality.HIGH,
}: StadiumLightingProps) {
  const shadowsEnabled = graphicsQuality !== GraphicsQuality.LOW;
  const beamsEnabled = graphicsQuality !== GraphicsQuality.LOW;
  const shadowMapResolution: [number, number] =
    graphicsQuality === GraphicsQuality.HIGH ? [2048, 2048] : [1024, 1024];

  const mastsRef = useRef<THREE.InstancedMesh | null>(null);
  const banksRef = useRef<THREE.InstancedMesh | null>(null);
  const podsRef = useRef<THREE.InstancedMesh | null>(null);

  const mastGeo = useMemo(() => new THREE.CylinderGeometry(0.42, 0.8, 30, 10), []);
  const bankGeo = useMemo(() => new THREE.BoxGeometry(6.8, 3.6, 0.45), []);
  const podGeo = useMemo(() => new THREE.BoxGeometry(1.25, 0.72, 0.25), []);
  const beamTransforms = useMemo(() => buildCornerBeamTransforms(), []);

  const [beamAssets, setBeamAssets] = useState<VolumetricBeamAssets | null>(
    null
  );

  useEffect(() => {
    const dummy = new THREE.Object3D();

    if (mastsRef.current && banksRef.current && podsRef.current) {
      let podIndex = 0;
      const headOffset = new THREE.Vector3();

      TOWER_CORNERS.forEach((tower, idx) => {
        // Vertical floodlight pylon mast
        dummy.position.set(tower.position[0], 15, tower.position[2]);
        dummy.rotation.set(0, tower.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mastsRef.current!.setMatrixAt(idx, dummy.matrix);

        // Tilted floodlight bank housing aimed toward pitch center (0, 0, 0)
        dummy.position.set(tower.position[0], 30.2, tower.position[2]);
        dummy.rotation.set(0, tower.yaw, 0);
        dummy.rotateX(0.42);
        dummy.updateMatrix();
        banksRef.current!.setMatrixAt(idx, dummy.matrix);

        // 3 rows x 4 columns = 12 restrained emissive lamp pods per tower (48 total)
        const bankQuat = dummy.quaternion.clone();
        const bankPos = dummy.position.clone();
        for (let row = -1; row <= 1; row++) {
          for (let col = 0; col < 4; col++) {
            const lx = -2.25 + col * 1.5;
            const ly = row * 1.0;
            headOffset.set(lx, ly, 0.28).applyQuaternion(bankQuat);
            dummy.position.copy(bankPos).add(headOffset);
            dummy.quaternion.copy(bankQuat);
            dummy.updateMatrix();
            podsRef.current!.setMatrixAt(podIndex++, dummy.matrix);
          }
        }
      });

      mastsRef.current.instanceMatrix.needsUpdate = true;
      banksRef.current.instanceMatrix.needsUpdate = true;
      podsRef.current.instanceMatrix.needsUpdate = true;
    }
  }, []);

  useEffect(() => {
    return () => {
      mastGeo.dispose();
      bankGeo.dispose();
      podGeo.dispose();
    };
  }, [mastGeo, bankGeo, podGeo]);

  useEffect(() => {
    if (!beamsEnabled) {
      setBeamAssets(null);
      return;
    }

    const geometry = new THREE.CylinderGeometry(
      BEAM_TOP_RADIUS,
      BEAM_BOTTOM_RADIUS,
      BEAM_LENGTH,
      24,
      1,
      true
    );
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color("#cbe7ff") },
        uOpacity: {
          value: graphicsQuality === GraphicsQuality.HIGH ? 0.118 : 0.09,
        },
      },
      vertexShader: VOLUMETRIC_BEAM_VERTEX,
      fragmentShader: VOLUMETRIC_BEAM_FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.FrontSide,
    });

    setBeamAssets({ geometry, material });

    return () => {
      geometry.dispose();
      material.dispose();
      setBeamAssets(null);
    };
  }, [beamsEnabled, graphicsQuality]);

  return (
    <group name="stadium-lighting-rig">
      {/* Night sky backdrop and subtle exponential night fog */}
      <color attach="background" args={["#050505"]} />
      <fogExp2 attach="fog" args={["#050505", 0.0042]} />

      {/* Balanced hemisphere + primary shadow-casting floodlight + opposing fill */}
      <ambientLight intensity={0.34} color="#94a3b8" />
      <hemisphereLight args={["#bae6fd", "#09150e", 0.36]} />

      <directionalLight
        key={graphicsQuality}
        position={[42, 56, 38]}
        intensity={1.85}
        color="#f8fafc"
        castShadow={shadowsEnabled}
        shadow-mapSize={shadowMapResolution}
        shadow-bias={-0.0004}
        shadow-camera-near={15}
        shadow-camera-far={155}
        shadow-camera-left={-58}
        shadow-camera-right={58}
        shadow-camera-top={40}
        shadow-camera-bottom={-40}
      />

      <directionalLight
        position={[-44, 48, -38]}
        intensity={0.72}
        color="#dbeafe"
      />

      {/* 4 corner floodlight towers (3 instanced meshes total) */}
      <instancedMesh
        ref={mastsRef}
        args={[mastGeo, undefined, TOWER_CORNERS.length]}
      >
        <meshStandardMaterial color="#1e242d" roughness={0.55} metalness={0.65} />
      </instancedMesh>

      <instancedMesh
        ref={banksRef}
        args={[bankGeo, undefined, TOWER_CORNERS.length]}
      >
        <meshStandardMaterial color="#11151c" roughness={0.5} metalness={0.6} />
      </instancedMesh>

      <instancedMesh
        ref={podsRef}
        args={[podGeo, undefined, TOWER_CORNERS.length * 12]}
      >
        <meshStandardMaterial
          color="#f8fafc"
          emissive="#e0f2fe"
          emissiveIntensity={1.55}
          roughness={0.2}
        />
      </instancedMesh>

      {/* Soft-edged volumetric floodlight cones (skipped automatically in LOW quality) */}
      {beamAssets
        ? beamTransforms.map((beam) => (
            <mesh
              key={beam.key}
              name={beam.key}
              position={beam.position}
              quaternion={beam.quaternion}
              geometry={beamAssets.geometry}
              material={beamAssets.material}
              renderOrder={8}
            />
          ))
        : null}
    </group>
  );
}
