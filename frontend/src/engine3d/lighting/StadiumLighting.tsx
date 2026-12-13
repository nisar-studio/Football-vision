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
  float facing = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
  float edgeFade = pow(facing, 1.55);
  float verticalFade = smoothstep(0.05, 0.84, vUv.y) * (1.0 - smoothstep(0.95, 1.0, vUv.y));

  float alpha = uOpacity * edgeFade * verticalFade;
  if (alpha <= 0.002) {
    discard;
  }

  gl_FragColor = vec4(uColor, alpha);
}
`;

interface TowerHeadAnchor {
  key: string;
  haloPosition: [number, number, number];
  beamPosition: [number, number, number];
  beamQuaternion: [number, number, number, number];
}

function buildTowerHeadAnchors(): TowerHeadAnchor[] {
  const up = new THREE.Vector3(0, 1, 0);
  const head = new THREE.Vector3();
  const haloPos = new THREE.Vector3();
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

    haloPos.copy(head).addScaledVector(dir, 0.7);
    head.addScaledVector(dir, 0.55);
    mid.copy(head).addScaledVector(dir, BEAM_LENGTH * 0.5);
    quat.setFromUnitVectors(up, negDir);

    return {
      key: `flood-head-${idx}`,
      haloPosition: [haloPos.x, haloPos.y, haloPos.z],
      beamPosition: [mid.x, mid.y, mid.z],
      beamQuaternion: [quat.x, quat.y, quat.z, quat.w],
    };
  });
}

function createFloodlightMatrixTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const w = canvas.width;
    const h = canvas.height;

    // Dark anodized housing backing + metallic outer bezel
    ctx.fillStyle = "#080b10";
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // 8 columns x 4 rows = 32 individual architectural stadium LED lenses
    const cols = 8;
    const rows = 4;
    const padX = 18;
    const padY = 16;
    const cellW = (w - padX * 2) / cols;
    const cellH = (h - padY * 2) / rows;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const cx = padX + (c + 0.5) * cellW;
        const cy = padY + (r + 0.5) * cellH;
        const rx = cellW * 0.42;
        const ry = cellH * 0.42;

        // Recessed reflector cell housing
        ctx.fillStyle = "#0d131d";
        ctx.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
        ctx.strokeStyle = "#243247";
        ctx.lineWidth = 2;
        ctx.strokeRect(cx - rx, cy - ry, rx * 2, ry * 2);

        // Cool-white parabolic lens glow
        const radius = Math.min(rx, ry) * 0.86;
        const grad = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius);
        grad.addColorStop(0.0, "#ffffff");
        grad.addColorStop(0.45, "#f0f9ff");
        grad.addColorStop(0.78, "rgba(125, 211, 252, 0.55)");
        grad.addColorStop(1.0, "rgba(15, 23, 42, 0.0)");

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Sharp LED emitter diode core
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Horizontal steel visor louver lines between rows
    ctx.fillStyle = "rgba(7, 10, 16, 0.85)";
    for (let r = 1; r < rows; r += 1) {
      const ly = padY + r * cellH - 2;
      ctx.fillRect(padX, ly, w - padX * 2, 4);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createFloodlightHaloTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, "rgba(255, 255, 255, 0.92)");
    grad.addColorStop(0.14, "rgba(224, 242, 254, 0.62)");
    grad.addColorStop(0.36, "rgba(147, 210, 255, 0.22)");
    grad.addColorStop(0.65, "rgba(96, 178, 255, 0.05)");
    grad.addColorStop(0.92, "rgba(56, 189, 248, 0.0)");
    grad.addColorStop(1.0, "rgba(56, 189, 248, 0.0)");

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface TowerStaticAssets {
  mastGeo: THREE.CylinderGeometry;
  bankGeo: THREE.BoxGeometry;
  matrixGeo: THREE.PlaneGeometry;
  matrixTex: THREE.CanvasTexture;
}

interface VolumetricBeamAssets {
  geometry: THREE.CylinderGeometry;
  material: THREE.ShaderMaterial;
}

interface HaloAssets {
  texture: THREE.CanvasTexture;
  material: THREE.SpriteMaterial;
  scale: [number, number, number];
}

export interface StadiumLightingProps {
  graphicsQuality?: GraphicsQuality;
}

export function StadiumLighting({
  graphicsQuality = GraphicsQuality.HIGH,
}: StadiumLightingProps) {
  const shadowsEnabled = graphicsQuality !== GraphicsQuality.LOW;
  const beamsEnabled = graphicsQuality === GraphicsQuality.HIGH;
  const halosEnabled = graphicsQuality !== GraphicsQuality.LOW;

  const shadowMapResolution: [number, number] =
    graphicsQuality === GraphicsQuality.HIGH ? [2048, 2048] : [1024, 1024];

  const mastsRef = useRef<THREE.InstancedMesh | null>(null);
  const banksRef = useRef<THREE.InstancedMesh | null>(null);
  const matrixRef = useRef<THREE.InstancedMesh | null>(null);

  const headAnchors = useMemo(() => buildTowerHeadAnchors(), []);
  const [towerAssets, setTowerAssets] = useState<TowerStaticAssets | null>(null);
  const [beamAssets, setBeamAssets] = useState<VolumetricBeamAssets | null>(
    null
  );
  const [haloAssets, setHaloAssets] = useState<HaloAssets | null>(null);

  // StrictMode-safe creation & disposal of tower geometries and LED matrix CanvasTexture
  useEffect(() => {
    const assets: TowerStaticAssets = {
      mastGeo: new THREE.CylinderGeometry(0.42, 0.8, 30, 10),
      bankGeo: new THREE.BoxGeometry(6.8, 3.6, 0.45),
      matrixGeo: new THREE.PlaneGeometry(6.35, 3.2),
      matrixTex: createFloodlightMatrixTexture(),
    };
    setTowerAssets(assets);

    return () => {
      assets.mastGeo.dispose();
      assets.bankGeo.dispose();
      assets.matrixGeo.dispose();
      assets.matrixTex.dispose();
      setTowerAssets(null);
    };
  }, []);

  // Populate corner mast, tilted housing, and multi-lamp LED matrix transforms
  useEffect(() => {
    if (
      !towerAssets ||
      !mastsRef.current ||
      !banksRef.current ||
      !matrixRef.current
    ) {
      return;
    }

    const dummy = new THREE.Object3D();
    const frontOffset = new THREE.Vector3();

    TOWER_CORNERS.forEach((tower, idx) => {
      // Vertical floodlight pylon mast
      dummy.position.set(tower.position[0], 15, tower.position[2]);
      dummy.rotation.set(0, tower.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mastsRef.current!.setMatrixAt(idx, dummy.matrix);

      // Tilted dark steel housing aimed toward pitch
      dummy.position.set(tower.position[0], 30.2, tower.position[2]);
      dummy.rotation.set(0, tower.yaw, 0);
      dummy.rotateX(0.42);
      dummy.updateMatrix();
      banksRef.current!.setMatrixAt(idx, dummy.matrix);

      // Flush front LED bulb matrix plate
      frontOffset.set(0, 0, 0.24).applyQuaternion(dummy.quaternion);
      dummy.position.add(frontOffset);
      dummy.updateMatrix();
      matrixRef.current!.setMatrixAt(idx, dummy.matrix);
    });

    mastsRef.current.instanceMatrix.needsUpdate = true;
    banksRef.current.instanceMatrix.needsUpdate = true;
    matrixRef.current.instanceMatrix.needsUpdate = true;
    mastsRef.current.computeBoundingBox();
    mastsRef.current.computeBoundingSphere();
    banksRef.current.computeBoundingBox();
    banksRef.current.computeBoundingSphere();
    matrixRef.current.computeBoundingBox();
    matrixRef.current.computeBoundingSphere();
  }, [towerAssets]);

  // Volumetric light cones active on HIGH quality only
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
        uOpacity: { value: 0.118 },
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
  }, [beamsEnabled]);

  // Atmospheric radial glow sprites anchored to floodlight heads (HIGH & MEDIUM only)
  useEffect(() => {
    if (!halosEnabled) {
      setHaloAssets(null);
      return;
    }

    const isHigh = graphicsQuality === GraphicsQuality.HIGH;
    const texture = createFloodlightHaloTexture();
    const material = new THREE.SpriteMaterial({
      map: texture,
      color: "#dff2ff",
      transparent: true,
      opacity: isHigh ? 0.56 : 0.38,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const scale: [number, number, number] = isHigh ? [19, 19, 1] : [14.5, 14.5, 1];

    setHaloAssets({ texture, material, scale });

    return () => {
      material.dispose();
      texture.dispose();
      setHaloAssets(null);
    };
  }, [halosEnabled, graphicsQuality]);

  const matrixEmissiveIntensity =
    graphicsQuality === GraphicsQuality.LOW ? 1.25 : 1.7;

  return (
    <group name="stadium-lighting-rig">
      {/* Night sky backdrop and subtle exponential night fog */}
      <color attach="background" args={["#050505"]} />
      <fogExp2 attach="fog" args={["#050505", 0.0042]} />

      {/* Tuned pitch-first light balance: turf & players pop cleanly vs dark crowd bowls */}
      <ambientLight intensity={0.3} color="#94a3b8" />
      <hemisphereLight args={["#bae6fd", "#060e0a", 0.34]} />

      <directionalLight
        key={graphicsQuality}
        position={[42, 56, 38]}
        intensity={2.05}
        color="#ffffff"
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
        intensity={0.78}
        color="#dbeafe"
      />

      {/* 4 corner floodlight towers + multi-lamp LED matrix panels */}
      {towerAssets ? (
        <>
          <instancedMesh
            ref={mastsRef}
            args={[towerAssets.mastGeo, undefined, TOWER_CORNERS.length]}
          >
            <meshStandardMaterial
              color="#1e242d"
              roughness={0.55}
              metalness={0.65}
            />
          </instancedMesh>

          <instancedMesh
            ref={banksRef}
            args={[towerAssets.bankGeo, undefined, TOWER_CORNERS.length]}
          >
            <meshStandardMaterial
              color="#0d1117"
              roughness={0.48}
              metalness={0.65}
            />
          </instancedMesh>

          <instancedMesh
            ref={matrixRef}
            args={[towerAssets.matrixGeo, undefined, TOWER_CORNERS.length]}
          >
            <meshStandardMaterial
              map={towerAssets.matrixTex}
              emissiveMap={towerAssets.matrixTex}
              emissive="#f0f9ff"
              emissiveIntensity={matrixEmissiveIntensity}
              roughness={0.22}
              metalness={0.18}
            />
          </instancedMesh>
        </>
      ) : null}

      {/* Restrained atmospheric radial glow halos on floodlight heads */}
      {haloAssets
        ? headAnchors.map((anchor) => (
            <sprite
              key={`halo-${anchor.key}`}
              name={`flood-halo-${anchor.key}`}
              position={anchor.haloPosition}
              scale={haloAssets.scale}
              material={haloAssets.material}
              renderOrder={7}
            />
          ))
        : null}

      {/* Soft-edged volumetric floodlight cones (HIGH quality only) */}
      {beamAssets
        ? headAnchors.map((anchor) => (
            <mesh
              key={`beam-${anchor.key}`}
              name={`flood-beam-${anchor.key}`}
              position={anchor.beamPosition}
              quaternion={anchor.beamQuaternion}
              geometry={beamAssets.geometry}
              material={beamAssets.material}
              renderOrder={8}
            />
          ))
        : null}
    </group>
  );
}
