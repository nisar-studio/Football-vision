import { useEffect, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { frameBuffer, SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import { playbackClockRef, usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import { TeamSide } from "../../types/matchContract";

const MAX_TRAILS = 5;
const TRAIL_TICKS = 50; // 5.0 seconds at 10Hz backend cadence
const MAX_SPINE_POINTS = TRAIL_TICKS + 1;
const VERTICES_PER_SLOT = MAX_SPINE_POINTS * 2;
const INDICES_PER_SLOT = (MAX_SPINE_POINTS - 1) * 6;
const TRAIL_Y = 0.06;
const TELEPORT_BREAK_DIST_SQ = 64.0; // Break ribbon on kickoff/restart teleport

interface RibbonSlot {
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  colors: Float32Array;
  posAttr: THREE.BufferAttribute;
  colAttr: THREE.BufferAttribute;
  spineX: Float32Array;
  spineZ: Float32Array;
}

interface RibbonResources {
  slots: RibbonSlot[];
  material: THREE.MeshBasicMaterial;
}

// Pre-allocated scratch buffers so useFrame runs with zero per-frame allocations.
const SCRATCH_TARGET_IDS: string[] = ["", "", "", "", ""];
const SCRATCH_BEST_DIST_SQ = new Float32Array(MAX_TRAILS);
const SCRATCH_HEAD_RGB = new Float32Array(3);

function createRibbonSlot(): RibbonSlot {
  const positions = new Float32Array(VERTICES_PER_SLOT * 3);
  const colors = new Float32Array(VERTICES_PER_SLOT * 3);
  const indices = new Uint16Array(INDICES_PER_SLOT);

  for (let i = 0; i < MAX_SPINE_POINTS - 1; i += 1) {
    const baseV = i * 2;
    const baseIdx = i * 6;
    indices[baseIdx] = baseV;
    indices[baseIdx + 1] = baseV + 1;
    indices[baseIdx + 2] = baseV + 2;
    indices[baseIdx + 3] = baseV + 1;
    indices[baseIdx + 4] = baseV + 3;
    indices[baseIdx + 5] = baseV + 2;
  }

  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);

  const colAttr = new THREE.BufferAttribute(colors, 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("color", colAttr);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setDrawRange(0, 0);

  return {
    geometry,
    positions,
    colors,
    posAttr,
    colAttr,
    spineX: new Float32Array(MAX_SPINE_POINTS),
    spineZ: new Float32Array(MAX_SPINE_POINTS),
  };
}

function writeRibbonFromSpine(
  slot: RibbonSlot,
  pointCount: number,
  headR: number,
  headG: number,
  headB: number
): void {
  if (pointCount < 2) {
    slot.geometry.setDrawRange(0, 0);
    return;
  }

  const { positions, colors, spineX, spineZ } = slot;
  const denom = pointCount - 1;
  let lastTx = 1;
  let lastTz = 0;

  for (let i = 0; i < pointCount; i += 1) {
    const u = i / denom; // 0 = oldest tail, 1 = current player position
    const prevIdx = i > 0 ? i - 1 : i;
    const nextIdx = i < denom ? i + 1 : i;

    let tx = spineX[nextIdx] - spineX[prevIdx];
    let tz = spineZ[nextIdx] - spineZ[prevIdx];
    let len = Math.hypot(tx, tz);
    if (len <= 1e-4 && i === denom && denom >= 2) {
      tx = spineX[denom] - spineX[denom - 2];
      tz = spineZ[denom] - spineZ[denom - 2];
      len = Math.hypot(tx, tz);
    }
    if (len > 1e-4) {
      tx /= len;
      tz /= len;
      lastTx = tx;
      lastTz = tz;
    } else {
      tx = lastTx;
      tz = lastTz;
    }

    // Perpendicular lateral vector in XZ plane
    const nx = -tz;
    const nz = tx;
    const halfWidth = 0.03 + u * 0.19;

    const px = spineX[i];
    const pz = spineZ[i];

    const vLeftOffset = i * 6;
    const vRightOffset = vLeftOffset + 3;

    positions[vLeftOffset] = px + nx * halfWidth;
    positions[vLeftOffset + 1] = TRAIL_Y;
    positions[vLeftOffset + 2] = pz + nz * halfWidth;

    positions[vRightOffset] = px - nx * halfWidth;
    positions[vRightOffset + 1] = TRAIL_Y;
    positions[vRightOffset + 2] = pz - nz * halfWidth;

    // Fade intensity smoothly toward 0 at tail for AdditiveBlending dissolve
    const fade = u * u;
    const r = headR * fade;
    const g = headG * fade;
    const b = headB * fade;

    colors[vLeftOffset] = r;
    colors[vLeftOffset + 1] = g;
    colors[vLeftOffset + 2] = b;

    colors[vRightOffset] = r;
    colors[vRightOffset + 1] = g;
    colors[vRightOffset + 2] = b;
  }

  slot.posAttr.needsUpdate = true;
  slot.colAttr.needsUpdate = true;
  slot.geometry.setDrawRange(0, (pointCount - 1) * 6);
}

export function MovementTrails() {
  const enabled = useUIStore((state) => state.tacticalOverlays.movementTrails);
  const [ribbonResources, setRibbonResources] =
    useState<RibbonResources | null>(null);

  useEffect(() => {
    if (!enabled) {
      setRibbonResources(null);
      return;
    }

    const slots: RibbonSlot[] = [];
    for (let i = 0; i < MAX_TRAILS; i += 1) {
      slots.push(createRibbonSlot());
    }
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    setRibbonResources({ slots, material });

    return () => {
      for (let i = 0; i < slots.length; i += 1) {
        slots[i].geometry.dispose();
      }
      material.dispose();
      setRibbonResources(null);
    };
  }, [enabled]);

  useFrame(() => {
    if (!enabled || !ribbonResources) return;

    const slots = ribbonResources.slots;
    const playback = usePlaybackStore.getState();
    const ui = useUIStore.getState();

    if (
      !playback.activeMatchId ||
      frameBuffer.getMatchId() !== playback.activeMatchId ||
      frameBuffer.getLoadedFrameCount() === 0
    ) {
      for (let s = 0; s < MAX_TRAILS; s += 1) {
        slots[s].geometry.setDrawRange(0, 0);
      }
      return;
    }

    const hz = frameBuffer.getFrameRateHz();
    const maxTick = frameBuffer.getMaxLoadedTick();
    const exactTick = Math.max(0, playbackClockRef.current * hz);
    const headTick = Math.min(maxTick, Math.floor(exactTick));
    const headFrame = frameBuffer.getFrameAtTick(headTick);

    if (!headFrame) {
      for (let s = 0; s < MAX_TRAILS; s += 1) {
        slots[s].geometry.setDrawRange(0, 0);
      }
      return;
    }

    let targetCount = 0;
    const scope = ui.tacticalScope;

    if (scope === "SELECTED_PLAYER") {
      if (ui.selectedPlayerId) {
        SCRATCH_TARGET_IDS[0] = ui.selectedPlayerId;
        targetCount = 1;
      }
    } else {
      const targetTeam = scope === "AWAY" ? TeamSide.AWAY : TeamSide.HOME;
      const bx = SHARED_INTERPOLATED_FRAME.valid
        ? SHARED_INTERPOLATED_FRAME.ball.x
        : headFrame.ball.position.x;
      const bz = SHARED_INTERPOLATED_FRAME.valid
        ? SHARED_INTERPOLATED_FRAME.ball.z
        : headFrame.ball.position.z;

      for (let i = 0; i < MAX_TRAILS; i += 1) {
        SCRATCH_BEST_DIST_SQ[i] = Infinity;
      }

      const players = headFrame.players;
      for (let i = 0; i < players.length; i += 1) {
        const pf = players[i];
        if (pf.team !== targetTeam) continue;

        const dx = pf.position.x - bx;
        const dz = pf.position.z - bz;
        const dSq = dx * dx + dz * dz;

        if (
          targetCount < MAX_TRAILS ||
          dSq < SCRATCH_BEST_DIST_SQ[MAX_TRAILS - 1]
        ) {
          let insertAt = targetCount < MAX_TRAILS ? targetCount : MAX_TRAILS - 1;
          while (insertAt > 0 && dSq < SCRATCH_BEST_DIST_SQ[insertAt - 1]) {
            if (insertAt < MAX_TRAILS) {
              SCRATCH_BEST_DIST_SQ[insertAt] = SCRATCH_BEST_DIST_SQ[insertAt - 1];
              SCRATCH_TARGET_IDS[insertAt] = SCRATCH_TARGET_IDS[insertAt - 1];
            }
            insertAt -= 1;
          }
          SCRATCH_BEST_DIST_SQ[insertAt] = dSq;
          SCRATCH_TARGET_IDS[insertAt] = pf.player_id;
          if (targetCount < MAX_TRAILS) {
            targetCount += 1;
          }
        }
      }
    }

    const startTick = Math.max(0, headTick - (TRAIL_TICKS - 1));

    for (let s = 0; s < MAX_TRAILS; s += 1) {
      const slot = slots[s];
      if (s >= targetCount) {
        slot.geometry.setDrawRange(0, 0);
        continue;
      }

      const pid = SCRATCH_TARGET_IDS[s];
      const interpSlot = SHARED_INTERPOLATED_FRAME.valid
        ? SHARED_INTERPOLATED_FRAME.players.get(pid)
        : undefined;

      // Determine team RGB for additive glow
      const refTeam =
        interpSlot?.team ??
        (pid.startsWith("away-") ? TeamSide.AWAY : TeamSide.HOME);
      if (scope === "SELECTED_PLAYER") {
        SCRATCH_HEAD_RGB[0] = 0.98;
        SCRATCH_HEAD_RGB[1] = 0.75;
        SCRATCH_HEAD_RGB[2] = 0.14;
      } else if (refTeam === TeamSide.HOME) {
        SCRATCH_HEAD_RGB[0] = 0.0;
        SCRATCH_HEAD_RGB[1] = 0.68;
        SCRATCH_HEAD_RGB[2] = 1.0;
      } else {
        SCRATCH_HEAD_RGB[0] = 0.88;
        SCRATCH_HEAD_RGB[1] = 0.91;
        SCRATCH_HEAD_RGB[2] = 0.96;
      }

      // Collect points from head backwards down to startTick, breaking cleanly on teleports
      let collected = 0;
      let prevX = 0;
      let prevZ = 0;
      let hasPrev = false;

      // Optional live 60Hz interpolated head tip for fluid frame motion
      if (interpSlot) {
        slot.spineX[MAX_SPINE_POINTS - 1] = interpSlot.x;
        slot.spineZ[MAX_SPINE_POINTS - 1] = interpSlot.z;
        prevX = interpSlot.x;
        prevZ = interpSlot.z;
        hasPrev = true;
        collected = 1;
      }

      for (
        let tick = headTick;
        tick >= startTick && collected < MAX_SPINE_POINTS;
        tick -= 1
      ) {
        const frame = frameBuffer.getFrameAtTick(tick);
        if (!frame) break;

        let px = 0;
        let pz = 0;
        let found = false;
        const players = frame.players;
        for (let p = 0; p < players.length; p += 1) {
          if (players[p].player_id === pid) {
            px = players[p].position.x;
            pz = players[p].position.z;
            found = true;
            break;
          }
        }
        if (!found) break;

        if (hasPrev) {
          const dx = px - prevX;
          const dz = pz - prevZ;
          if (dx * dx + dz * dz > TELEPORT_BREAK_DIST_SQ) {
            break;
          }
        }

        const writeIdx = MAX_SPINE_POINTS - 1 - collected;
        slot.spineX[writeIdx] = px;
        slot.spineZ[writeIdx] = pz;
        prevX = px;
        prevZ = pz;
        hasPrev = true;
        collected += 1;
      }

      if (collected < 2) {
        slot.geometry.setDrawRange(0, 0);
        continue;
      }

      // Compact collected tail-to-head slice to [0 .. collected - 1]
      const srcOffset = MAX_SPINE_POINTS - collected;
      if (srcOffset > 0) {
        slot.spineX.copyWithin(0, srcOffset, MAX_SPINE_POINTS);
        slot.spineZ.copyWithin(0, srcOffset, MAX_SPINE_POINTS);
      }

      writeRibbonFromSpine(
        slot,
        collected,
        SCRATCH_HEAD_RGB[0],
        SCRATCH_HEAD_RGB[1],
        SCRATCH_HEAD_RGB[2]
      );
    }
  });

  if (!enabled || !ribbonResources) {
    return null;
  }

  return (
    <group name="tactical-movement-trails-overlay">
      {ribbonResources.slots.map((slot, idx) => (
        <mesh
          key={idx}
          frustumCulled={false}
          geometry={slot.geometry}
          material={ribbonResources.material}
          renderOrder={5}
        />
      ))}
    </group>
  );
}
