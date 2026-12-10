import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { TeamSide } from "../../types/matchContract";
import type { PlayerJointRig } from "./animationFSM";
import type { FormationPlayerSpec } from "./formationPresets";

export type KitType = "homeOutfield" | "awayOutfield" | "homeGk" | "awayGk";

interface KitPalette {
  jersey: string;
  trim: string;
  ring: string;
  badgeText: string;
}

const KIT_PALETTES: Record<KitType, KitPalette> = {
  homeOutfield: {
    jersey: "#00A3FF",
    trim: "#0B1D36",
    ring: "#00A3FF",
    badgeText: "#FFFFFF",
  },
  awayOutfield: {
    jersey: "#F4F4F5",
    trim: "#18181B",
    ring: "#F4F4F5",
    badgeText: "#FFFFFF",
  },
  homeGk: {
    jersey: "#F59E0B",
    trim: "#1C1917",
    ring: "#F59E0B",
    badgeText: "#FFFFFF",
  },
  awayGk: {
    jersey: "#22C55E",
    trim: "#052E16",
    ring: "#22C55E",
    badgeText: "#FFFFFF",
  },
};

export function resolveKitType(player: FormationPlayerSpec): KitType {
  const isGk = player.positionCode === "GK";
  if (player.team === TeamSide.HOME) {
    return isGk ? "homeGk" : "homeOutfield";
  }
  return isGk ? "awayGk" : "awayOutfield";
}

function remapUVQuadrant(
  geometry: THREE.BufferGeometry,
  uMin: number,
  vMin: number,
  uMax: number,
  vMax: number
): THREE.BufferGeometry {
  const uv = geometry.getAttribute("uv");
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(
        i,
        uMin + uv.getX(i) * (uMax - uMin),
        vMin + uv.getY(i) * (vMax - vMin)
      );
    }
    uv.needsUpdate = true;
  }
  return geometry;
}

function createKitAtlasTexture(palette: KitPalette): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Top-left quadrant (UV u: 0..0.5, v: 0.5..1.0): Primary jersey + collar trim
    ctx.fillStyle = palette.jersey;
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = palette.trim;
    ctx.fillRect(0, 0, 128, 18);

    // Top-right quadrant (UV u: 0.5..1.0, v: 0.5..1.0): Shorts & socks trim
    ctx.fillStyle = palette.trim;
    ctx.fillRect(128, 0, 128, 128);
    ctx.fillStyle = palette.jersey;
    ctx.fillRect(128, 114, 128, 8);

    // Bottom-left quadrant (UV u: 0..0.5, v: 0..0.5): Head hair crown + skin
    ctx.fillStyle = "#18181B";
    ctx.fillRect(0, 128, 128, 52);
    ctx.fillStyle = "#D4A37E";
    ctx.fillRect(0, 180, 128, 76);

    // Bottom-right quadrant (UV u: 0.5..1.0, v: 0..0.5): Athletic boots
    ctx.fillStyle = "#09090B";
    ctx.fillRect(128, 128, 128, 112);
    ctx.fillStyle = palette.jersey;
    ctx.fillRect(128, 240, 128, 16);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createJerseyBadgeTexture(
  jerseyNumber: number,
  ringColor: string
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    ctx.beginPath();
    ctx.arc(64, 64, 48, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(8, 10, 14, 0.88)";
    ctx.fill();

    ctx.lineWidth = 6;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 50px Inter, system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(jerseyNumber), 64, 66);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

export interface SharedPlayerAssets {
  materials: Record<KitType, THREE.MeshStandardMaterial>;
  ringMaterials: Record<KitType, THREE.MeshBasicMaterial>;
  geometries: {
    head: THREE.BufferGeometry;
    torso: THREE.BufferGeometry;
    hips: THREE.BufferGeometry;
    upperArm: THREE.BufferGeometry;
    lowerArm: THREE.BufferGeometry;
    thigh: THREE.BufferGeometry;
    shin: THREE.BufferGeometry;
    boot: THREE.BufferGeometry;
    ring: THREE.BufferGeometry;
  };
  dispose: () => void;
}

export function createSharedPlayerAssets(): SharedPlayerAssets {
  // ONLY 4 shared Three.js materials across all 22 players
  const textures: THREE.CanvasTexture[] = [];
  const makeKitMaterial = (kit: KitType): THREE.MeshStandardMaterial => {
    const tex = createKitAtlasTexture(KIT_PALETTES[kit]);
    textures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.62,
      metalness: 0.06,
    });
  };

  const materials: Record<KitType, THREE.MeshStandardMaterial> = {
    homeOutfield: makeKitMaterial("homeOutfield"),
    awayOutfield: makeKitMaterial("awayOutfield"),
    homeGk: makeKitMaterial("homeGk"),
    awayGk: makeKitMaterial("awayGk"),
  };

  const ringMaterials: Record<KitType, THREE.MeshBasicMaterial> = {
    homeOutfield: new THREE.MeshBasicMaterial({
      color: KIT_PALETTES.homeOutfield.ring,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    }),
    awayOutfield: new THREE.MeshBasicMaterial({
      color: KIT_PALETTES.awayOutfield.ring,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    }),
    homeGk: new THREE.MeshBasicMaterial({
      color: KIT_PALETTES.homeGk.ring,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    }),
    awayGk: new THREE.MeshBasicMaterial({
      color: KIT_PALETTES.awayGk.ring,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    }),
  };

  const head = remapUVQuadrant(
    new THREE.SphereGeometry(0.135, 16, 14),
    0.04,
    0.04,
    0.46,
    0.46
  );
  head.scale(0.95, 1.08, 1.0);

  const torso = remapUVQuadrant(
    new THREE.CylinderGeometry(0.205, 0.165, 0.46, 14),
    0.04,
    0.54,
    0.46,
    0.96
  );
  torso.scale(1.05, 1.0, 0.62);

  const hips = remapUVQuadrant(
    new THREE.CylinderGeometry(0.17, 0.175, 0.16, 14),
    0.54,
    0.54,
    0.96,
    0.96
  );
  hips.scale(1.04, 1.0, 0.68);

  const upperArm = remapUVQuadrant(
    new THREE.CylinderGeometry(0.058, 0.048, 0.27, 10),
    0.04,
    0.54,
    0.46,
    0.96
  );

  const lowerArm = remapUVQuadrant(
    new THREE.CylinderGeometry(0.045, 0.036, 0.25, 10),
    0.04,
    0.04,
    0.46,
    0.26
  );

  const thigh = remapUVQuadrant(
    new THREE.CylinderGeometry(0.088, 0.068, 0.38, 12),
    0.54,
    0.54,
    0.96,
    0.96
  );

  const shin = remapUVQuadrant(
    new THREE.CylinderGeometry(0.064, 0.048, 0.38, 12),
    0.54,
    0.54,
    0.96,
    0.96
  );

  const boot = remapUVQuadrant(
    new THREE.BoxGeometry(0.105, 0.1, 0.25),
    0.54,
    0.04,
    0.96,
    0.46
  );

  const ring = new THREE.RingGeometry(0.42, 0.52, 28);

  const geometries = {
    head,
    torso,
    hips,
    upperArm,
    lowerArm,
    thigh,
    shin,
    boot,
    ring,
  };

  return {
    materials,
    ringMaterials,
    geometries,
    dispose: () => {
      textures.forEach((t) => t.dispose());
      Object.values(materials).forEach((m) => m.dispose());
      Object.values(ringMaterials).forEach((m) => m.dispose());
      Object.values(geometries).forEach((g) => g.dispose());
    },
  };
}

export interface PlayerModelProps {
  player: FormationPlayerSpec;
  assets: SharedPlayerAssets;
  showBadge: boolean;
  onMountRig?: (
    player: FormationPlayerSpec,
    rig: PlayerJointRig,
    glbMount: THREE.Group
  ) => void;
  onUnmountRig?: (playerId: string) => void;
}

export function PlayerModel({
  player,
  assets,
  showBadge,
  onMountRig,
  onUnmountRig,
}: PlayerModelProps) {
  const rootRef = useRef<THREE.Group | null>(null);
  const bodyPivotRef = useRef<THREE.Group | null>(null);
  const torsoRef = useRef<THREE.Group | null>(null);
  const headRef = useRef<THREE.Group | null>(null);
  const leftShoulderRef = useRef<THREE.Group | null>(null);
  const rightShoulderRef = useRef<THREE.Group | null>(null);
  const leftElbowRef = useRef<THREE.Group | null>(null);
  const rightElbowRef = useRef<THREE.Group | null>(null);
  const leftHipRef = useRef<THREE.Group | null>(null);
  const rightHipRef = useRef<THREE.Group | null>(null);
  const leftKneeRef = useRef<THREE.Group | null>(null);
  const rightKneeRef = useRef<THREE.Group | null>(null);
  const glbMountRef = useRef<THREE.Group | null>(null);

  const kit = resolveKitType(player);
  const kitMaterial = assets.materials[kit];
  const ringMaterial = assets.ringMaterials[kit];
  const { geometries } = assets;

  const badgeTexture = useMemo(
    () => createJerseyBadgeTexture(player.jerseyNumber, KIT_PALETTES[kit].ring),
    [player.jerseyNumber, kit]
  );

  useEffect(() => {
    return () => {
      badgeTexture.dispose();
    };
  }, [badgeTexture]);

  useEffect(() => {
    if (
      !rootRef.current ||
      !bodyPivotRef.current ||
      !torsoRef.current ||
      !headRef.current ||
      !leftShoulderRef.current ||
      !rightShoulderRef.current ||
      !leftElbowRef.current ||
      !rightElbowRef.current ||
      !leftHipRef.current ||
      !rightHipRef.current ||
      !leftKneeRef.current ||
      !rightKneeRef.current ||
      !glbMountRef.current
    ) {
      return;
    }

    onMountRig?.(
      player,
      {
        root: rootRef.current,
        bodyPivot: bodyPivotRef.current,
        torso: torsoRef.current,
        head: headRef.current,
        leftShoulder: leftShoulderRef.current,
        rightShoulder: rightShoulderRef.current,
        leftElbow: leftElbowRef.current,
        rightElbow: rightElbowRef.current,
        leftHip: leftHipRef.current,
        rightHip: rightHipRef.current,
        leftKnee: leftKneeRef.current,
        rightKnee: rightKneeRef.current,
      },
      glbMountRef.current
    );

    return () => {
      onUnmountRig?.(player.id);
    };
  }, [player, onMountRig, onUnmountRig]);

  return (
    <group
      ref={rootRef}
      name={player.id}
      position={[player.x, 0, player.z]}
      rotation={[0, player.yaw, 0]}
    >
      {/* Subtle ground ring on y = 0.022 */}
      <mesh
        position={[0, 0.022, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={geometries.ring}
        material={ringMaterial}
      />

      {/* Optional GLB Skeletal rig slot (populated automatically if player_rig.glb exists) */}
      <group ref={glbMountRef} visible={false} />

      {/* Procedural articulated body hierarchy */}
      <group ref={bodyPivotRef}>
        {/* Pelvis / Hips */}
        <mesh
          position={[0, 0.91, 0]}
          geometry={geometries.hips}
          material={kitMaterial}
          castShadow
          receiveShadow
        />

        {/* Torso pivot at waist (y = 0.96) */}
        <group ref={torsoRef} position={[0, 0.96, 0]}>
          <mesh
            position={[0, 0.24, 0]}
            geometry={geometries.torso}
            material={kitMaterial}
            castShadow
            receiveShadow
          />

          {/* Head pivot at neck (y = 1.44) */}
          <group ref={headRef} position={[0, 0.48, 0]}>
            <mesh
              position={[0, 0.18, 0]}
              geometry={geometries.head}
              material={kitMaterial}
              castShadow
              receiveShadow
            />
          </group>

          {/* Left Arm (shoulder y = 1.38 -> elbow) */}
          <group
            ref={leftShoulderRef}
            position={[0.25, 0.42, 0]}
            rotation={[0, 0, -0.08]}
          >
            <mesh
              position={[0, -0.135, 0]}
              geometry={geometries.upperArm}
              material={kitMaterial}
              castShadow
            />
            <group
              ref={leftElbowRef}
              position={[0, -0.27, 0]}
              rotation={[-0.18, 0, 0.04]}
            >
              <mesh
                position={[0, -0.125, 0]}
                geometry={geometries.lowerArm}
                material={kitMaterial}
                castShadow
              />
            </group>
          </group>

          {/* Right Arm (shoulder y = 1.38 -> elbow) */}
          <group
            ref={rightShoulderRef}
            position={[-0.25, 0.42, 0]}
            rotation={[0, 0, 0.08]}
          >
            <mesh
              position={[0, -0.135, 0]}
              geometry={geometries.upperArm}
              material={kitMaterial}
              castShadow
            />
            <group
              ref={rightElbowRef}
              position={[0, -0.27, 0]}
              rotation={[-0.18, 0, -0.04]}
            >
              <mesh
                position={[0, -0.125, 0]}
                geometry={geometries.lowerArm}
                material={kitMaterial}
                castShadow
              />
            </group>
          </group>
        </group>

        {/* Left Leg (hip y=0.86 -> knee y=0.48 -> ankle y=0.10 -> boot y=[0.00, 0.10]) */}
        <group ref={leftHipRef} position={[0.105, 0.86, 0]}>
          <mesh
            position={[0, -0.19, 0]}
            geometry={geometries.thigh}
            material={kitMaterial}
            castShadow
            receiveShadow
          />
          <group ref={leftKneeRef} position={[0, -0.38, 0]}>
            <mesh
              position={[0, -0.19, 0]}
              geometry={geometries.shin}
              material={kitMaterial}
              castShadow
              receiveShadow
            />
            <mesh
              position={[0, -0.43, 0.045]}
              geometry={geometries.boot}
              material={kitMaterial}
              castShadow
              receiveShadow
            />
          </group>
        </group>

        {/* Right Leg (hip y=0.86 -> knee y=0.48 -> ankle y=0.10 -> boot y=[0.00, 0.10]) */}
        <group ref={rightHipRef} position={[-0.105, 0.86, 0]}>
          <mesh
            position={[0, -0.19, 0]}
            geometry={geometries.thigh}
            material={kitMaterial}
            castShadow
            receiveShadow
          />
          <group ref={rightKneeRef} position={[0, -0.38, 0]}>
            <mesh
              position={[0, -0.19, 0]}
              geometry={geometries.shin}
              material={kitMaterial}
              castShadow
              receiveShadow
            />
            <mesh
              position={[0, -0.43, 0.045]}
              geometry={geometries.boot}
              material={kitMaterial}
              castShadow
              receiveShadow
            />
          </group>
        </group>
      </group>

      {/* Lightweight CanvasTexture Sprite jersey badge */}
      {showBadge ? (
        <sprite position={[0, 2.26, 0]} scale={[0.92, 0.92, 1]}>
          <spriteMaterial
            map={badgeTexture}
            transparent
            depthWrite={false}
          />
        </sprite>
      ) : null}
    </group>
  );
}
