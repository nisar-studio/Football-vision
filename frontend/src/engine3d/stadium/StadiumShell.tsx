import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

interface InstanceSpec {
  position: [number, number, number];
  scale: [number, number, number];
  rotationY?: number;
  color?: string;
}

function applyInstances(
  mesh: THREE.InstancedMesh | null,
  specs: InstanceSpec[]
): void {
  if (!mesh) return;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    dummy.position.set(s.position[0], s.position[1], s.position[2]);
    dummy.rotation.set(0, s.rotationY ?? 0, 0);
    dummy.scale.set(s.scale[0], s.scale[1], s.scale[2]);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (s.color) {
      color.set(s.color);
      mesh.setColorAt(i, color);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
}

function createLedBoardTexture(repeatX: number): THREE.CanvasTexture {
  const width = 512;
  const height = 64;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "#070b12";
    ctx.fillRect(0, 0, width, height);

    // Subtle dark-blue architectural LED borders and pulse blocks
    ctx.fillStyle = "#0a1c33";
    ctx.fillRect(0, 4, width, height - 8);

    ctx.fillStyle = "#00A3FF";
    ctx.fillRect(0, 4, width, 3);
    ctx.fillRect(0, height - 7, width, 3);

    // Subtle divider chevrons
    ctx.fillStyle = "rgba(0, 163, 255, 0.25)";
    for (let x = 20; x < width; x += 128) {
      ctx.fillRect(x, 14, 3, height - 28);
    }

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 20px Inter, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("FOOTBALL VISION", width * 0.25, height / 2 + 1);

    ctx.fillStyle = "#38bdf8";
    ctx.font = "600 16px monospace";
    ctx.fillText("UMDC · 105M × 68M", width * 0.75, height / 2 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, 1);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function StadiumShell() {
  const risersRef = useRef<THREE.InstancedMesh | null>(null);
  const seatsRef = useRef<THREE.InstancedMesh | null>(null);
  const columnsRef = useRef<THREE.InstancedMesh | null>(null);
  const trussesRef = useRef<THREE.InstancedMesh | null>(null);
  const roofPanelsRef = useRef<THREE.InstancedMesh | null>(null);
  const fasciaRef = useRef<THREE.InstancedMesh | null>(null);
  const ledFrameRef = useRef<THREE.InstancedMesh | null>(null);
  const dugoutFrameRef = useRef<THREE.InstancedMesh | null>(null);
  const dugoutSeatsRef = useRef<THREE.InstancedMesh | null>(null);

  // Shared unit geometries disposed cleanly on unmount
  const boxGeo = useMemo(() => new THREE.BoxGeometry(1, 1, 1), []);
  const seatGeo = useMemo(() => new THREE.BoxGeometry(0.46, 0.44, 0.48), []);
  const columnGeo = useMemo(() => new THREE.CylinderGeometry(0.45, 0.55, 1, 10), []);

  const sideLedTex = useMemo(() => createLedBoardTexture(6), []);
  const endLedTex = useMemo(() => createLedBoardTexture(4), []);

  const layout = useMemo(() => {
    const risers: InstanceSpec[] = [];
    const seats: InstanceSpec[] = [];
    const columns: InstanceSpec[] = [];
    const trusses: InstanceSpec[] = [];
    const roofPanels: InstanceSpec[] = [];
    const fascia: InstanceSpec[] = [];

    const seatPalette = ["#161b24", "#1b222e", "#121720", "#1e2736"];
    const accentRowColor = "#0b3a5c";

    const innerHalfX = 60.8;
    const innerHalfZ = 41.8;

    // Helper to build a straight stand along X or Z
    const buildStand = (
      axis: "x" | "z",
      sign: -1 | 1,
      spanLength: number
    ) => {
      const baseDist = axis === "z" ? innerHalfZ : innerHalfX;

      // Retaining wall
      const wallPos: [number, number, number] =
        axis === "z"
          ? [0, 0.7, sign * baseDist]
          : [sign * baseDist, 0.7, 0];
      const wallScale: [number, number, number] =
        axis === "z" ? [spanLength, 1.4, 0.8] : [0.8, 1.4, spanLength];
      risers.push({ position: wallPos, scale: wallScale });

      // Lower tier: 7 rows
      const lowerRows = 7;
      const stepOut = 1.35;
      const lowerStepUp = 0.62;
      for (let r = 0; r < lowerRows; r++) {
        const dist = baseDist + 0.8 + r * stepOut;
        const y = 1.4 + r * lowerStepUp + lowerStepUp / 2;
        const pos: [number, number, number] =
          axis === "z" ? [0, y, sign * dist] : [sign * dist, y, 0];
        const scale: [number, number, number] =
          axis === "z"
            ? [spanLength, lowerStepUp, stepOut + 0.08]
            : [stepOut + 0.08, lowerStepUp, spanLength];
        risers.push({ position: pos, scale });

        // Individual seats on this row
        const seatStep = 1.75;
        const count = Math.floor((spanLength - 3.0) / seatStep);
        const startOffset = -((count - 1) * seatStep) / 2;
        for (let s = 0; s < count; s++) {
          const along = startOffset + s * seatStep;
          const seatPos: [number, number, number] =
            axis === "z"
              ? [along, y + lowerStepUp / 2 + 0.22, sign * (dist - 0.15)]
              : [sign * (dist - 0.15), y + lowerStepUp / 2 + 0.22, along];
          const rotY =
            axis === "z"
              ? sign === -1
                ? 0
                : Math.PI
              : sign === -1
                ? Math.PI / 2
                : -Math.PI / 2;
          const color =
            r === 3
              ? accentRowColor
              : seatPalette[(r * 7 + s) % seatPalette.length];
          seats.push({ position: seatPos, scale: [1, 1, 1], rotationY: rotY, color });
        }
      }

      // Mezzanine fascia band with subtle dark-blue architectural light strip
      const midDist = baseDist + 10.1;
      const midPos: [number, number, number] =
        axis === "z" ? [0, 6.55, sign * midDist] : [sign * midDist, 6.55, 0];
      const midScale: [number, number, number] =
        axis === "z" ? [spanLength, 0.55, 0.45] : [0.45, 0.55, spanLength];
      fascia.push({ position: midPos, scale: midScale });

      // Upper tier: 7 rows
      const upperRows = 7;
      const upperStepUp = 0.78;
      const upperStartDist = baseDist + 10.6;
      for (let r = 0; r < upperRows; r++) {
        const dist = upperStartDist + r * stepOut;
        const y = 7.3 + r * upperStepUp + upperStepUp / 2;
        const pos: [number, number, number] =
          axis === "z" ? [0, y, sign * dist] : [sign * dist, y, 0];
        const scale: [number, number, number] =
          axis === "z"
            ? [spanLength, upperStepUp, stepOut + 0.08]
            : [stepOut + 0.08, upperStepUp, spanLength];
        risers.push({ position: pos, scale });

        const seatStep = 1.85;
        const count = Math.floor((spanLength - 3.0) / seatStep);
        const startOffset = -((count - 1) * seatStep) / 2;
        for (let s = 0; s < count; s++) {
          const along = startOffset + s * seatStep;
          const seatPos: [number, number, number] =
            axis === "z"
              ? [along, y + upperStepUp / 2 + 0.22, sign * (dist - 0.15)]
              : [sign * (dist - 0.15), y + upperStepUp / 2 + 0.22, along];
          const rotY =
            axis === "z"
              ? sign === -1
                ? 0
                : Math.PI
              : sign === -1
                ? Math.PI / 2
                : -Math.PI / 2;
          const color =
            r === 2
              ? accentRowColor
              : seatPalette[(r * 5 + s) % seatPalette.length];
          seats.push({ position: seatPos, scale: [1, 1, 1], rotationY: rotY, color });
        }
      }

      // Outer structural columns + cantilevered roof trusses + canopy deck
      const outerDist = baseDist + 20.4;
      const roofInnerDist = baseDist + 9.8;
      const roofMidDist = (outerDist + roofInnerDist) / 2;
      const roofSpanDepth = outerDist - roofInnerDist + 1.2;
      const roofY = 18.2;

      const colCount = axis === "z" ? 9 : 6;
      const colSpan = spanLength - 6.0;
      for (let c = 0; c < colCount; c++) {
        const along = -colSpan / 2 + (c * colSpan) / Math.max(1, colCount - 1);
        const colPos: [number, number, number] =
          axis === "z"
            ? [along, roofY / 2, sign * outerDist]
            : [sign * outerDist, roofY / 2, along];
        columns.push({ position: colPos, scale: [1, roofY, 1] });

        const trussPos: [number, number, number] =
          axis === "z"
            ? [along, roofY - 0.35, sign * roofMidDist]
            : [sign * roofMidDist, roofY - 0.35, along];
        const trussScale: [number, number, number] =
          axis === "z"
            ? [0.42, 0.55, roofSpanDepth]
            : [roofSpanDepth, 0.55, 0.42];
        trusses.push({ position: trussPos, scale: trussScale });
      }

      const roofPos: [number, number, number] =
        axis === "z"
          ? [0, roofY + 0.08, sign * roofMidDist]
          : [sign * roofMidDist, roofY + 0.08, 0];
      const roofScale: [number, number, number] =
        axis === "z"
          ? [spanLength + 4, 0.28, roofSpanDepth]
          : [roofSpanDepth, 0.28, spanLength + 4];
      roofPanels.push({ position: roofPos, scale: roofScale });
    };

    buildStand("z", -1, 114);
    buildStand("z", 1, 114);
    buildStand("x", -1, 76);
    buildStand("x", 1, 76);

    // 4 architectural corner piers linking the stands smoothly without overlapping roofs
    const cornerSigns: Array<[-1 | 1, -1 | 1]> = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    for (const [sx, sz] of cornerSigns) {
      const cx = sx * (innerHalfX + 9.5);
      const cz = sz * (innerHalfZ + 9.5);
      columns.push({ position: [cx, 9.1, cz], scale: [2.4, 18.2, 2.4] });
      risers.push({
        position: [sx * (innerHalfX + 5.2), 3.6, sz * (innerHalfZ + 5.2)],
        scale: [9.5, 7.2, 9.5],
      });
    }

    // Perimeter LED board housings
    const ledFrames: InstanceSpec[] = [
      // North side split around dugout bay (x in [-21, 21])
      { position: [-38.5, 0.49, -37.6], scale: [33.0, 0.94, 0.26] },
      { position: [38.5, 0.49, -37.6], scale: [33.0, 0.94, 0.26] },
      // South side continuous
      { position: [0, 0.49, 37.6], scale: [110.0, 0.94, 0.26] },
      // West and East goal-end boards
      { position: [-56.8, 0.49, 0], scale: [0.26, 0.94, 71.0] },
      { position: [56.8, 0.49, 0], scale: [0.26, 0.94, 71.0] },
    ];

    // Two technical area dugouts on North sideline (z = -39.2m)
    const dugoutFrames: InstanceSpec[] = [];
    const dugoutSeats: InstanceSpec[] = [];
    for (const dx of [-11.5, 11.5]) {
      // Back wall, canopy roof, two side posts
      dugoutFrames.push(
        { position: [dx, 1.05, -40.1], scale: [9.2, 2.1, 0.14] },
        { position: [dx, 2.12, -39.1], scale: [9.2, 0.1, 2.1] },
        { position: [dx - 4.55, 1.05, -39.1], scale: [0.12, 2.1, 2.0] },
        { position: [dx + 4.55, 1.05, -39.1], scale: [0.12, 2.1, 2.0] }
      );
      for (let s = 0; s < 8; s++) {
        const sx = dx - 3.5 + s * 1.0;
        dugoutSeats.push({
          position: [sx, 0.48, -39.4],
          scale: [1.0, 1.0, 1.0],
          rotationY: 0,
          color: dx < 0 ? "#0069a8" : "#27272a",
        });
      }
    }

    return {
      risers,
      seats,
      columns,
      trusses,
      roofPanels,
      fascia,
      ledFrames,
      dugoutFrames,
      dugoutSeats,
    };
  }, []);

  useEffect(() => {
    applyInstances(risersRef.current, layout.risers);
    applyInstances(seatsRef.current, layout.seats);
    applyInstances(columnsRef.current, layout.columns);
    applyInstances(trussesRef.current, layout.trusses);
    applyInstances(roofPanelsRef.current, layout.roofPanels);
    applyInstances(fasciaRef.current, layout.fascia);
    applyInstances(ledFrameRef.current, layout.ledFrames);
    applyInstances(dugoutFrameRef.current, layout.dugoutFrames);
    applyInstances(dugoutSeatsRef.current, layout.dugoutSeats);
  }, [layout]);

  useEffect(() => {
    return () => {
      boxGeo.dispose();
      seatGeo.dispose();
      columnGeo.dispose();
      sideLedTex.dispose();
      endLedTex.dispose();
    };
  }, [boxGeo, seatGeo, columnGeo, sideLedTex, endLedTex]);

  return (
    <group name="stadium-architectural-shell">
      {/* Concrete bowl risers and retaining walls */}
      <instancedMesh
        ref={risersRef}
        args={[boxGeo, undefined, layout.risers.length]}
        receiveShadow
      >
        <meshStandardMaterial color="#101318" roughness={0.9} metalness={0.08} />
      </instancedMesh>

      {/* Instanced seats across lower and upper tiers */}
      <instancedMesh
        ref={seatsRef}
        args={[seatGeo, undefined, layout.seats.length]}
        receiveShadow
      >
        <meshStandardMaterial roughness={0.62} metalness={0.14} />
      </instancedMesh>

      {/* Mid-tier architectural dark-blue fascia band */}
      <instancedMesh
        ref={fasciaRef}
        args={[boxGeo, undefined, layout.fascia.length]}
      >
        <meshStandardMaterial
          color="#0a2038"
          emissive="#00A3FF"
          emissiveIntensity={0.22}
          roughness={0.4}
          metalness={0.5}
        />
      </instancedMesh>

      {/* Outer perimeter structural columns */}
      <instancedMesh
        ref={columnsRef}
        args={[columnGeo, undefined, layout.columns.length]}
      >
        <meshStandardMaterial color="#181c24" roughness={0.65} metalness={0.45} />
      </instancedMesh>

      {/* Cantilevered roof canopy trusses */}
      <instancedMesh
        ref={trussesRef}
        args={[boxGeo, undefined, layout.trusses.length]}
      >
        <meshStandardMaterial color="#1f2530" roughness={0.5} metalness={0.6} />
      </instancedMesh>

      {/* Roof canopy deck */}
      <instancedMesh
        ref={roofPanelsRef}
        args={[boxGeo, undefined, layout.roofPanels.length]}
      >
        <meshStandardMaterial color="#0b0d12" roughness={0.85} metalness={0.25} />
      </instancedMesh>

      {/* Perimeter LED board housings */}
      <instancedMesh
        ref={ledFrameRef}
        args={[boxGeo, undefined, layout.ledFrames.length]}
      >
        <meshStandardMaterial color="#090b10" roughness={0.7} metalness={0.35} />
      </instancedMesh>

      {/* Perimeter LED display faces (dark-blue Football Vision branding) */}
      <mesh position={[-38.5, 0.49, -37.45]}>
        <planeGeometry args={[32.6, 0.82]} />
        <meshStandardMaterial
          map={sideLedTex}
          emissiveMap={sideLedTex}
          emissive="#00A3FF"
          emissiveIntensity={0.42}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[38.5, 0.49, -37.45]}>
        <planeGeometry args={[32.6, 0.82]} />
        <meshStandardMaterial
          map={sideLedTex}
          emissiveMap={sideLedTex}
          emissive="#00A3FF"
          emissiveIntensity={0.42}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[0, 0.49, 37.45]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[109.4, 0.82]} />
        <meshStandardMaterial
          map={sideLedTex}
          emissiveMap={sideLedTex}
          emissive="#00A3FF"
          emissiveIntensity={0.42}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[-56.65, 0.49, 0]} rotation={[0, Math.PI / 2, 0]}>
        <planeGeometry args={[70.4, 0.82]} />
        <meshStandardMaterial
          map={endLedTex}
          emissiveMap={endLedTex}
          emissive="#00A3FF"
          emissiveIntensity={0.42}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[56.65, 0.49, 0]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[70.4, 0.82]} />
        <meshStandardMaterial
          map={endLedTex}
          emissiveMap={endLedTex}
          emissive="#00A3FF"
          emissiveIntensity={0.42}
          roughness={0.35}
        />
      </mesh>

      {/* Technical area dugouts */}
      <instancedMesh
        ref={dugoutFrameRef}
        args={[boxGeo, undefined, layout.dugoutFrames.length]}
        castShadow
      >
        <meshStandardMaterial color="#181c23" roughness={0.4} metalness={0.55} />
      </instancedMesh>
      <instancedMesh
        ref={dugoutSeatsRef}
        args={[seatGeo, undefined, layout.dugoutSeats.length]}
      >
        <meshStandardMaterial roughness={0.55} metalness={0.18} />
      </instancedMesh>
    </group>
  );
}
