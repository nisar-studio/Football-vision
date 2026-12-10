import { useEffect, useMemo, useRef } from "react";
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

export interface StadiumLightingProps {
  graphicsQuality?: GraphicsQuality;
}

export function StadiumLighting({
  graphicsQuality = GraphicsQuality.HIGH,
}: StadiumLightingProps) {
  const shadowsEnabled = graphicsQuality !== GraphicsQuality.LOW;
  const shadowMapResolution: [number, number] =
    graphicsQuality === GraphicsQuality.HIGH ? [2048, 2048] : [1024, 1024];
  const mastsRef = useRef<THREE.InstancedMesh | null>(null);
  const banksRef = useRef<THREE.InstancedMesh | null>(null);
  const podsRef = useRef<THREE.InstancedMesh | null>(null);

  const mastGeo = useMemo(() => new THREE.CylinderGeometry(0.42, 0.8, 30, 10), []);
  const bankGeo = useMemo(() => new THREE.BoxGeometry(6.8, 3.6, 0.45), []);
  const podGeo = useMemo(() => new THREE.BoxGeometry(1.25, 0.72, 0.25), []);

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
    </group>
  );
}
