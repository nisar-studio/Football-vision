import { useEffect, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import { usePlaybackStore } from "../../store/usePlaybackStore";

export const BALL_RADIUS = 0.11;
const BALL_SHADOW_Y = 0.017;

const SCRATCH_SPIN_AXIS = new THREE.Vector3();
const SCRATCH_DELTA_QUAT = new THREE.Quaternion();
const SCRATCH_NEG_VEL_DIR = new THREE.Vector3();
const SCRATCH_TRAIL_POS = new THREE.Vector3();
const UP_AXIS = new THREE.Vector3(0, 1, 0);

function createGeometricBallTexture(): THREE.CanvasTexture {
  const width = 512;
  const height = 256;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Crisp matte studio-white leather base
    ctx.fillStyle = "#F4F4F5";
    ctx.fillRect(0, 0, width, height);

    // Subtle hexagonal panel seam grid
    ctx.strokeStyle = "rgba(24, 24, 27, 0.32)";
    ctx.lineWidth = 2;
    const cols = 8;
    const rows = 4;
    const cellW = width / cols;
    const cellH = height / rows;

    for (let r = 0; r <= rows; r += 1) {
      const y = r * cellH;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    for (let c = 0; c <= cols; c += 1) {
      const x = c * cellW;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    // Alternating geometric pentagon/diamond panels + subtle #00A3FF seam accents
    const drawPentagon = (cx: number, cy: number, radius: number) => {
      ctx.beginPath();
      for (let i = 0; i < 5; i += 1) {
        const angle = (i * Math.PI * 2) / 5 - Math.PI / 2;
        const px = cx + Math.cos(angle) * radius;
        const py = cy + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = "#141418";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#00A3FF";
      ctx.stroke();
    };

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if ((r + c) % 2 === 0) {
          const cx = (c + 0.5) * cellW;
          const cy = (r + 0.5) * cellH;
          drawPentagon(cx, cy, 17);
        }
      }
    }

    // Polar caps darken cleanly so spherical spin reads from all cameras
    ctx.fillStyle = "#18181B";
    ctx.fillRect(0, 0, width, 16);
    ctx.fillRect(0, height - 16, width, 16);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

interface BallAssets {
  texture: THREE.CanvasTexture;
  sphereGeometry: THREE.SphereGeometry;
  ballMaterial: THREE.MeshStandardMaterial;
  shadowGeometry: THREE.CircleGeometry;
  shadowMaterial: THREE.MeshBasicMaterial;
  trailGeometry: THREE.ConeGeometry;
  trailMaterial: THREE.MeshBasicMaterial;
}

export function BallMesh() {
  const ballMeshRef = useRef<THREE.Mesh | null>(null);
  const shadowMeshRef = useRef<THREE.Mesh | null>(null);
  const trailMeshRef = useRef<THREE.Mesh | null>(null);
  const [assets, setAssets] = useState<BallAssets | null>(null);

  useEffect(() => {
    const texture = createGeometricBallTexture();

    const sphereGeometry = new THREE.SphereGeometry(BALL_RADIUS, 24, 18);
    const ballMaterial = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.44,
      metalness: 0.08,
    });

    const shadowGeometry = new THREE.CircleGeometry(BALL_RADIUS * 1.45, 20);
    const shadowMaterial = new THREE.MeshBasicMaterial({
      color: "#000000",
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });

    // Tapered aerodynamic streak cone along +Y (reoriented opposite velocity per frame)
    const trailGeometry = new THREE.ConeGeometry(
      BALL_RADIUS * 0.88,
      1.0,
      12,
      1,
      true
    );
    const trailMaterial = new THREE.MeshBasicMaterial({
      color: "#00A3FF",
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const created: BallAssets = {
      texture,
      sphereGeometry,
      ballMaterial,
      shadowGeometry,
      shadowMaterial,
      trailGeometry,
      trailMaterial,
    };
    setAssets(created);

    return () => {
      created.texture.dispose();
      created.sphereGeometry.dispose();
      created.ballMaterial.dispose();
      created.shadowGeometry.dispose();
      created.shadowMaterial.dispose();
      created.trailGeometry.dispose();
      created.trailMaterial.dispose();
      setAssets(null);
    };
  }, []);

  useFrame((_, delta) => {
    const ballMesh = ballMeshRef.current;
    const shadowMesh = shadowMeshRef.current;
    const trailMesh = trailMeshRef.current;
    if (!assets || !ballMesh || !shadowMesh || !trailMesh) return;

    const frame = SHARED_INTERPOLATED_FRAME;
    if (!frame.valid) {
      ballMesh.position.set(0, BALL_RADIUS, 0);
      shadowMesh.position.set(0, BALL_SHADOW_Y, 0);
      shadowMesh.scale.set(1, 1, 1);
      assets.shadowMaterial.opacity = 0.32;
      trailMesh.visible = false;
      return;
    }

    const ball = frame.ball;
    ballMesh.position.set(ball.x, ball.y, ball.z);

    // Height-aware turf contact shadow decal
    const heightAboveTurf = Math.max(0, ball.y - BALL_RADIUS);
    const shadowScale = Math.max(0.45, 1.0 - heightAboveTurf * 0.085);
    shadowMesh.position.set(ball.x, BALL_SHADOW_Y, ball.z);
    shadowMesh.scale.set(shadowScale, shadowScale, 1);
    assets.shadowMaterial.opacity = Math.max(
      0.08,
      0.34 - heightAboveTurf * 0.04
    );

    // Spin quaternion update driven by angular velocity (and rolling when on turf)
    const { isPlaying, playbackSpeed } = usePlaybackStore.getState();
    const spinDt = isPlaying ? Math.min(delta, 0.05) * playbackSpeed : 0;

    if (spinDt > 0) {
      let wx = ball.wx;
      const wy = ball.wy;
      let wz = ball.wz;
      const explicitSpinMag = Math.hypot(wx, wy, wz);

      if (heightAboveTurf <= 0.04 && explicitSpinMag < 1.5) {
        // Pure rolling condition on grass: omega = (vz / R, wy, -vx / R)
        wx += ball.vz / BALL_RADIUS;
        wz += -ball.vx / BALL_RADIUS;
      }

      const omegaMag = Math.hypot(wx, wy, wz);
      if (omegaMag > 0.05) {
        SCRATCH_SPIN_AXIS.set(wx / omegaMag, wy / omegaMag, wz / omegaMag);
        SCRATCH_DELTA_QUAT.setFromAxisAngle(
          SCRATCH_SPIN_AXIS,
          omegaMag * spinDt
        );
        ballMesh.quaternion.premultiply(SCRATCH_DELTA_QUAT);
        ballMesh.quaternion.normalize();
      }
    }

    // Restrained electric-blue aerodynamic trail on fast passes & shots
    const speed = Math.hypot(ball.vx, ball.vy, ball.vz);
    if (speed > 11.5) {
      const intensity = Math.min(1, (speed - 11.5) / 18.0);
      const trailLength = 0.6 + intensity * 2.1;

      SCRATCH_NEG_VEL_DIR.set(
        -ball.vx / speed,
        -ball.vy / speed,
        -ball.vz / speed
      );
      SCRATCH_TRAIL_POS.set(
        ball.x + SCRATCH_NEG_VEL_DIR.x * (trailLength * 0.5 + BALL_RADIUS * 0.4),
        Math.max(
          0.05,
          ball.y + SCRATCH_NEG_VEL_DIR.y * (trailLength * 0.5 + BALL_RADIUS * 0.4)
        ),
        ball.z + SCRATCH_NEG_VEL_DIR.z * (trailLength * 0.5 + BALL_RADIUS * 0.4)
      );

      trailMesh.visible = true;
      trailMesh.position.copy(SCRATCH_TRAIL_POS);
      trailMesh.quaternion.setFromUnitVectors(UP_AXIS, SCRATCH_NEG_VEL_DIR);
      trailMesh.scale.set(1, trailLength, 1);
      assets.trailMaterial.opacity = 0.1 + intensity * 0.24;
    } else {
      trailMesh.visible = false;
    }
  });

  if (!assets) {
    return null;
  }

  return (
    <group name="match-ball-group">
      <mesh
        ref={ballMeshRef}
        position={[0, BALL_RADIUS, 0]}
        geometry={assets.sphereGeometry}
        material={assets.ballMaterial}
        castShadow
        receiveShadow
      />
      <mesh
        ref={shadowMeshRef}
        position={[0, BALL_SHADOW_Y, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={assets.shadowGeometry}
        material={assets.shadowMaterial}
      />
      <mesh
        ref={trailMeshRef}
        visible={false}
        geometry={assets.trailGeometry}
        material={assets.trailMaterial}
      />
    </group>
  );
}
