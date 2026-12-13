import { memo, useEffect, useMemo, useRef } from "react";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { TeamSide } from "../../types/matchContract";
import type { PlayerJointRig } from "./animationFSM";
import type { FormationPlayerSpec } from "./formationPresets";

export type KitType = "homeOutfield" | "awayOutfield" | "homeGk" | "awayGk";

interface KitPalette {
  jerseyTop: string;
  jerseyBottom: string;
  trim: string;
  trimSecondary: string;
  numberColor: string;
  numberStroke: string;
  shorts: string;
  shortsStripe: string;
  socks: string;
  socksStripe: string;
  bootHeel: string;
  gloveCuff: string;
  ring: string;
}

const KIT_PALETTES: Record<KitType, KitPalette> = {
  homeOutfield: {
    jerseyTop: "#0e2240",
    jerseyBottom: "#09162b",
    trim: "#00A3FF",
    trimSecondary: "#38BDF8",
    numberColor: "#FFFFFF",
    numberStroke: "#061020",
    shorts: "#0b111d",
    shortsStripe: "#00A3FF",
    socks: "#0e203b",
    socksStripe: "#00A3FF",
    bootHeel: "#00A3FF",
    gloveCuff: "#00A3FF",
    ring: "#00A3FF",
  },
  awayOutfield: {
    jerseyTop: "#F4F4F5",
    jerseyBottom: "#E4E4E7",
    trim: "#18181B",
    trimSecondary: "#00A3FF",
    numberColor: "#18181B",
    numberStroke: "#F4F4F5",
    shorts: "#18181B",
    shortsStripe: "#E4E4E7",
    socks: "#E4E4E7",
    socksStripe: "#18181B",
    bootHeel: "#E4E4E7",
    gloveCuff: "#18181B",
    ring: "#E4E4E7",
  },
  homeGk: {
    jerseyTop: "#065F46",
    jerseyBottom: "#044634",
    trim: "#22C55E",
    trimSecondary: "#A7F3D0",
    numberColor: "#F8FAFC",
    numberStroke: "#022C22",
    shorts: "#052E22",
    shortsStripe: "#22C55E",
    socks: "#064E3B",
    socksStripe: "#22C55E",
    bootHeel: "#22C55E",
    gloveCuff: "#22C55E",
    ring: "#22C55E",
  },
  awayGk: {
    jerseyTop: "#92400E",
    jerseyBottom: "#78350F",
    trim: "#F59E0B",
    trimSecondary: "#FDE68A",
    numberColor: "#FFFBEB",
    numberStroke: "#451A03",
    shorts: "#1C1917",
    shortsStripe: "#F59E0B",
    socks: "#292524",
    socksStripe: "#F59E0B",
    bootHeel: "#F59E0B",
    gloveCuff: "#F59E0B",
    ring: "#F59E0B",
  },
};

const SKIN_TONES = ["#E8B692", "#D0956B", "#A66A43", "#6D412A"] as const;
const HAIR_TONES = ["#161519", "#2D211A", "#503728", "#7A6044"] as const;

export function resolveKitType(player: FormationPlayerSpec): KitType {
  const isGk = player.positionCode === "GK";
  if (player.team === TeamSide.HOME) {
    return isGk ? "homeGk" : "homeOutfield";
  }
  return isGk ? "awayGk" : "awayOutfield";
}

function hashPlayerSeed(playerId: string, jerseyNumber: number): number {
  let h = jerseyNumber * 2654435761;
  for (let i = 0; i < playerId.length; i += 1) {
    h = Math.imul(h ^ playerId.charCodeAt(i), 1597334677);
  }
  return h >>> 0;
}

/**
 * Generates a 256x256 matte jersey CanvasTexture aligned with CylinderGeometry(thetaStart = PI/2):
 * u=0.25 (canvas x=64) = Back center | u=0.75 (canvas x=192) = Front chest | u=0/0.5 = underarm seams
 */
function createNumberedJerseyTexture(
  palette: KitPalette,
  jerseyNumber: number
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Matte gradient base
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, palette.jerseyTop);
    grad.addColorStop(1, palette.jerseyBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle breathable vertical knit rib weave
    ctx.fillStyle = "rgba(0, 0, 0, 0.04)";
    for (let x = 0; x < size; x += 8) {
      ctx.fillRect(x, 0, 3, size);
    }

    // Diagonal broadcast torso panel accent (subtle tonal sash)
    ctx.fillStyle = "rgba(255, 255, 255, 0.035)";
    ctx.beginPath();
    ctx.moveTo(140, 26);
    ctx.lineTo(242, 130);
    ctx.lineTo(242, 220);
    ctx.lineTo(140, 116);
    ctx.closePath();
    ctx.fill();

    // Underarm side rib panels (seams sit at x = 0, 128, 256)
    ctx.fillStyle = palette.trim;
    ctx.fillRect(0, 24, 9, size - 32);
    ctx.fillRect(119, 24, 18, size - 32);
    ctx.fillRect(size - 9, 24, 9, size - 32);

    // Thin secondary piping along front/back shoulders & top yoke
    ctx.fillStyle = palette.trim;
    ctx.fillRect(0, 0, size, 15);
    ctx.fillStyle = palette.trimSecondary;
    ctx.fillRect(0, 15, size, 3);

    // V-neck collar detail on chest center (x = 192)
    ctx.fillStyle = palette.trim;
    ctx.beginPath();
    ctx.moveTo(174, 14);
    ctx.lineTo(192, 42);
    ctx.lineTo(210, 14);
    ctx.closePath();
    ctx.fill();

    // Subtle geometric club crest bar on left chest (viewer right at x=212)
    ctx.fillStyle = palette.trim;
    ctx.fillRect(208, 60, 16, 20);
    ctx.fillStyle = palette.numberColor;
    ctx.fillRect(212, 65, 8, 3);

    const numText = String(jerseyNumber);
    const isTwoDigits = numText.length >= 2;

    // Large crisp BACK squad number centered at x = 64 (u = 0.25)
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 ${isTwoDigits ? 82 : 92}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.lineJoin = "round";
    ctx.lineWidth = 6;
    ctx.strokeStyle = palette.numberStroke;
    ctx.strokeText(numText, 64, 122);
    ctx.fillStyle = palette.numberColor;
    ctx.fillText(numText, 64, 122);

    // Smaller broadcast CHEST number at x = 192 (u = 0.75)
    ctx.font = `800 ${isTwoDigits ? 32 : 36}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = palette.numberStroke;
    ctx.strokeText(numText, 192, 108);
    ctx.fillStyle = palette.numberColor;
    ctx.fillText(numText, 192, 108);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createShortsTexture(palette: KitPalette): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = palette.shorts;
    ctx.fillRect(0, 0, size, size);

    // Waistband top rim & side broadcast trim stripe
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.fillRect(0, 0, size, 8);
    ctx.fillStyle = palette.shortsStripe;
    ctx.fillRect(0, 8, 5, size - 10);
    ctx.fillRect(29, 8, 6, size - 10);
    ctx.fillRect(size - 5, 8, 5, size - 10);
    ctx.fillRect(0, size - 4, size, 4);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createSocksTexture(palette: KitPalette): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = palette.socks;
    ctx.fillRect(0, 0, size, size);

    // Crisp athletic fold-over cuff stripes near top of knee sock
    ctx.fillStyle = palette.socksStripe;
    ctx.fillRect(0, 5, size, 7);
    ctx.fillRect(0, 15, size, 3);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createBootTexture(palette: KitPalette): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Matte carbon cleat body + accent heel counter + soleplate trim
    ctx.fillStyle = "#0b0c10";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = palette.bootHeel;
    ctx.fillRect(0, 0, size, 16);
    ctx.fillRect(0, size - 8, size, 8);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
    grad.addColorStop(0.0, "rgba(0, 0, 0, 0.72)");
    grad.addColorStop(0.42, "rgba(0, 0, 0, 0.42)");
    grad.addColorStop(0.75, "rgba(0, 0, 0, 0.12)");
    grad.addColorStop(1.0, "rgba(0, 0, 0, 0.0)");

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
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

// Sculpted athletic V-taper torso aligned to CylinderGeometry(thetaStart = PI/2)
function createSculptedTorsoGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(1, 1, 0.48, 18, 5, false, Math.PI * 0.5);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    const t = Math.min(1, Math.max(0, (vy + 0.24) / 0.48));
    let rx: number;
    let rz: number;
    let zShift = 0;

    if (t < 0.35) {
      const k = t / 0.35;
      rx = 0.14 + 0.024 * k;
      rz = 0.098 + 0.014 * k;
    } else if (t < 0.72) {
      const k = (t - 0.35) / 0.37;
      rx = 0.164 + 0.054 * k;
      rz = 0.112 + 0.018 * k;
      zShift = 0.012 * k;
    } else if (t < 0.92) {
      const k = (t - 0.72) / 0.2;
      rx = 0.218 - 0.028 * k;
      rz = 0.13 - 0.028 * k;
      zShift = 0.012 * (1 - k * 0.6);
    } else {
      const k = (t - 0.92) / 0.08;
      rx = 0.19 - 0.112 * k;
      rz = 0.102 - 0.026 * k;
    }

    pos.setXYZ(i, vx * rx, vy, vz * rz + zShift);
  }

  geo.computeVertexNormals();
  return geo;
}

function createSculptedCalfSockGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(1, 1, 0.375, 14, 4);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    // t=0 ankle bottom (-0.1875), t=1 knee top (+0.1875)
    const t = Math.min(1, Math.max(0, (vy + 0.1875) / 0.375));
    const calfMuscle = Math.exp(-Math.pow((t - 0.66) / 0.24, 2)) * 0.018;
    const radius = 0.04 + t * 0.015 + calfMuscle;
    const zBackOffset = -calfMuscle * 0.35;

    pos.setXYZ(i, vx * radius, vy, vz * radius + zBackOffset);
  }

  geo.computeVertexNormals();
  return geo;
}

function createSculptedBootGeometry(): THREE.BufferGeometry {
  // Height 0.096 (sole rests cleanly at -0.048 relative to pivot)
  const geo = new THREE.BoxGeometry(0.098, 0.096, 0.255, 2, 2, 5);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i += 1) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    const vz = pos.getZ(i);

    // Normalize z: -1 heel (-0.1275), +1 toe tip (+0.1275)
    const tz = Math.min(1, Math.max(-1, vz / 0.1275));

    // Taper toe width and arch waist cleanly while keeping bottom studs flat on turf
    const widthScale = tz > 0.2 ? 1.0 - (tz - 0.2) * 0.34 : 0.94 + Math.abs(tz) * 0.06;
    vx *= widthScale;

    if (vy > -0.015) {
      // Slope lace vamp and toe box down smoothly toward cleat tip
      const toeDrop = tz > -0.1 ? ((tz + 0.1) / 1.1) * 0.045 : 0;
      vy -= toeDrop;
    }

    pos.setXYZ(i, vx, vy, vz);
  }

  geo.computeVertexNormals();
  return geo;
}

function createSculptedHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.114, 16, 14);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i += 1) {
    let vx = pos.getX(i);
    const vy = pos.getY(i) * 1.13;
    let vz = pos.getZ(i) * 1.01;

    // Gentle anatomical jaw taper below cheekbones
    if (vy < -0.02) {
      const k = Math.min(1, (-vy - 0.02) / 0.11);
      vx *= 1.0 - k * 0.16;
      if (vz > 0) {
        vz *= 1.0 - k * 0.08;
      }
    }
    vx *= 0.91;

    pos.setXYZ(i, vx, vy, vz);
  }

  geo.computeVertexNormals();
  return geo;
}

function mergeStaticParts(
  parts: THREE.BufferGeometry[]
): THREE.BufferGeometry {
  const nonIndexed = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  let totalVerts = 0;
  for (let i = 0; i < nonIndexed.length; i += 1) {
    totalVerts += nonIndexed[i].getAttribute("position").count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i += 1) {
    const g = nonIndexed[i];
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const norm = g.getAttribute("normal") as THREE.BufferAttribute;
    const uv = g.getAttribute("uv") as THREE.BufferAttribute | undefined;

    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    if (uv) {
      uvs.set(uv.array as Float32Array, offset * 2);
    }
    offset += pos.count;
    if (g !== parts[i]) {
      g.dispose();
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function createHairStyleGeometries(): THREE.BufferGeometry[] {
  // Style 0: Tight athletic taper crop
  const crop = new THREE.SphereGeometry(0.119, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.54);
  crop.scale(0.91, 1.12, 1.01);
  crop.rotateX(-0.22);

  // Style 1: Close buzz silhouette
  const buzz = new THREE.SphereGeometry(0.116, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
  buzz.scale(0.91, 1.12, 1.01);
  buzz.rotateX(-0.18);

  // Style 2: Forward swept short fringe crop
  const fringe = new THREE.SphereGeometry(0.121, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58);
  fringe.scale(0.92, 1.15, 1.04);
  fringe.rotateX(-0.12);
  const fPos = fringe.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < fPos.count; i += 1) {
    const z = fPos.getZ(i);
    const y = fPos.getY(i);
    if (z > 0.04 && y > 0.03) {
      fPos.setY(i, y + 0.012);
    }
  }
  fringe.computeVertexNormals();

  // Style 3: Slightly fuller textured athletic crown
  const fuller = new THREE.SphereGeometry(0.124, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58);
  fuller.scale(0.94, 1.18, 1.04);
  fuller.rotateX(-0.24);

  return [crop, buzz, fringe, fuller];
}

export interface SharedPlayerAssets {
  sleeveMaterials: Record<KitType, THREE.MeshStandardMaterial>;
  collarMaterials: Record<KitType, THREE.MeshStandardMaterial>;
  shortsMaterials: Record<KitType, THREE.MeshStandardMaterial>;
  socksMaterials: Record<KitType, THREE.MeshStandardMaterial>;
  bootMaterials: Record<KitType, THREE.MeshStandardMaterial>;
  gloveMaterials: Record<KitType, THREE.MeshStandardMaterial>;
  skinMaterials: THREE.MeshStandardMaterial[];
  hairMaterials: THREE.MeshStandardMaterial[];
  ringMaterials: Record<KitType, THREE.MeshBasicMaterial>;
  selectedRingMaterial: THREE.MeshBasicMaterial;
  hoveredRingMaterial: THREE.MeshBasicMaterial;
  hitProxyMaterial: THREE.MeshBasicMaterial;
  contactShadowMaterial: THREE.MeshBasicMaterial;
  getNumberedJerseyMaterial: (
    kit: KitType,
    jerseyNumber: number
  ) => THREE.MeshStandardMaterial;
  geometries: {
    pelvisShorts: THREE.BufferGeometry;
    torso: THREE.BufferGeometry;
    collarRing: THREE.BufferGeometry;
    headAndNeck: THREE.BufferGeometry;
    hairStyles: THREE.BufferGeometry[];
    shortSleeveFull: THREE.BufferGeometry;
    longSleeveUpperFull: THREE.BufferGeometry;
    upperArmSkin: THREE.BufferGeometry;
    forearmFull: THREE.BufferGeometry;
    longSleeveForearmFull: THREE.BufferGeometry;
    gkGloveCuff: THREE.BufferGeometry;
    gkGlovePalm: THREE.BufferGeometry;
    shortsLeg: THREE.BufferGeometry;
    thighSkin: THREE.BufferGeometry;
    kneeCap: THREE.BufferGeometry;
    calfSock: THREE.BufferGeometry;
    boot: THREE.BufferGeometry;
    contactShadow: THREE.BufferGeometry;
    ring: THREE.BufferGeometry;
    selectionHalo: THREE.BufferGeometry;
    hitProxy: THREE.BufferGeometry;
  };
  dispose: () => void;
}

export function createSharedPlayerAssets(): SharedPlayerAssets {
  const disposableTextures: THREE.Texture[] = [];
  const jerseyCache = new Map<
    string,
    { texture: THREE.CanvasTexture; material: THREE.MeshStandardMaterial }
  >();

  const kitTypes: readonly KitType[] = [
    "homeOutfield",
    "awayOutfield",
    "homeGk",
    "awayGk",
  ];

  const makePerKitRecord = <T,>(builder: (kit: KitType) => T): Record<KitType, T> => {
    return {
      homeOutfield: builder("homeOutfield"),
      awayOutfield: builder("awayOutfield"),
      homeGk: builder("homeGk"),
      awayGk: builder("awayGk"),
    };
  };

  // Matte/athletic polyester fabrics (roughness 0.72-0.78, low metalness)
  const sleeveMaterials = makePerKitRecord(
    (kit) =>
      new THREE.MeshStandardMaterial({
        color: KIT_PALETTES[kit].jerseyTop,
        roughness: 0.76,
        metalness: 0.03,
      })
  );

  const collarMaterials = makePerKitRecord(
    (kit) =>
      new THREE.MeshStandardMaterial({
        color: KIT_PALETTES[kit].trim,
        roughness: 0.72,
        metalness: 0.04,
      })
  );

  const shortsMaterials = makePerKitRecord((kit) => {
    const tex = createShortsTexture(KIT_PALETTES[kit]);
    disposableTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.76,
      metalness: 0.03,
    });
  });

  const socksMaterials = makePerKitRecord((kit) => {
    const tex = createSocksTexture(KIT_PALETTES[kit]);
    disposableTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.78,
      metalness: 0.02,
    });
  });

  const bootMaterials = makePerKitRecord((kit) => {
    const tex = createBootTexture(KIT_PALETTES[kit]);
    disposableTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.56,
      metalness: 0.14,
    });
  });

  const gloveMaterials = makePerKitRecord(
    () =>
      new THREE.MeshStandardMaterial({
        color: "#F1F5F9",
        roughness: 0.74,
        metalness: 0.04,
      })
  );

  const skinMaterials = SKIN_TONES.map(
    (hex) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.74,
        metalness: 0.02,
      })
  );

  const hairMaterials = HAIR_TONES.map(
    (hex) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.86,
        metalness: 0.01,
      })
  );

  const ringMaterials = makePerKitRecord(
    (kit) =>
      new THREE.MeshBasicMaterial({
        color: KIT_PALETTES[kit].ring,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      })
  );

  const selectedRingMaterial = new THREE.MeshBasicMaterial({
    color: "#00A3FF",
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });

  const hoveredRingMaterial = new THREE.MeshBasicMaterial({
    color: "#00A3FF",
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  });

  const hitProxyMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    colorWrite: false,
  });

  const contactShadowTex = createContactShadowTexture();
  disposableTextures.push(contactShadowTex);
  const contactShadowMaterial = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    opacity: 0.74,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const getNumberedJerseyMaterial = (
    kit: KitType,
    jerseyNumber: number
  ): THREE.MeshStandardMaterial => {
    const key = `${kit}:${jerseyNumber}`;
    const existing = jerseyCache.get(key);
    if (existing) {
      return existing.material;
    }

    const texture = createNumberedJerseyTexture(KIT_PALETTES[kit], jerseyNumber);
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.76,
      metalness: 0.03,
    });
    jerseyCache.set(key, { texture, material });
    return material;
  };

  // Sculpted shared BufferGeometries created ONCE across all 22 players
  const pelvisShorts = new THREE.CylinderGeometry(
    0.146,
    0.172,
    0.185,
    16,
    2,
    false,
    Math.PI * 0.5
  );
  pelvisShorts.scale(1.06, 1.0, 0.75);

  const torso = createSculptedTorsoGeometry();
  const collarRing = new THREE.TorusGeometry(0.082, 0.015, 8, 18);

  const neckPart = new THREE.CylinderGeometry(0.048, 0.058, 0.1, 12);
  neckPart.translate(0, 0.045, 0.002);
  const headPart = createSculptedHeadGeometry();
  headPart.translate(0, 0.185, 0.008);
  const headAndNeck = mergeStaticParts([neckPart, headPart]);
  neckPart.dispose();
  headPart.dispose();

  const hairStyles = createHairStyleGeometries();

  // Streamlined shoulder caps merged cleanly with short/long sleeves to eliminate bulky seams
  const capOutfield = new THREE.SphereGeometry(0.056, 10, 8);
  const sleeveOutfield = new THREE.CylinderGeometry(0.056, 0.063, 0.15, 12);
  sleeveOutfield.translate(0, -0.075, 0);
  const shortSleeveFull = mergeStaticParts([capOutfield, sleeveOutfield]);
  capOutfield.dispose();
  sleeveOutfield.dispose();

  const capGk = new THREE.SphereGeometry(0.056, 10, 8);
  const sleeveGk = new THREE.CylinderGeometry(0.056, 0.046, 0.27, 12);
  sleeveGk.translate(0, -0.135, 0);
  const longSleeveUpperFull = mergeStaticParts([capGk, sleeveGk]);
  capGk.dispose();
  sleeveGk.dispose();

  const upperArmSkin = new THREE.CylinderGeometry(0.049, 0.043, 0.135, 10);

  const elbowOut = new THREE.SphereGeometry(0.042, 8, 8);
  const forearmOut = new THREE.CylinderGeometry(0.042, 0.032, 0.21, 10);
  forearmOut.translate(0, -0.105, 0);
  const handPart = new THREE.SphereGeometry(0.035, 8, 8);
  handPart.scale(0.75, 1.25, 0.95);
  handPart.translate(0, -0.228, 0.008);
  const forearmFull = mergeStaticParts([elbowOut, forearmOut, handPart]);
  elbowOut.dispose();
  forearmOut.dispose();
  handPart.dispose();

  const elbowGk = new THREE.SphereGeometry(0.044, 8, 8);
  const forearmGk = new THREE.CylinderGeometry(0.046, 0.036, 0.205, 10);
  forearmGk.translate(0, -0.102, 0);
  const longSleeveForearmFull = mergeStaticParts([elbowGk, forearmGk]);
  elbowGk.dispose();
  forearmGk.dispose();

  const gkGloveCuff = new THREE.CylinderGeometry(0.042, 0.044, 0.046, 10);
  const gkGlovePalm = new THREE.BoxGeometry(0.056, 0.11, 0.088);

  const shortsLeg = new THREE.CylinderGeometry(
    0.088,
    0.079,
    0.215,
    14,
    1,
    false,
    Math.PI * 0.5
  );
  const thighSkin = new THREE.CylinderGeometry(0.07, 0.056, 0.185, 12);
  const kneeCap = new THREE.SphereGeometry(0.054, 10, 8);
  const calfSock = createSculptedCalfSockGeometry();
  const boot = createSculptedBootGeometry();

  const contactShadow = new THREE.PlaneGeometry(1.16, 1.16);
  const ring = new THREE.RingGeometry(0.42, 0.52, 28);
  const selectionHalo = new THREE.RingGeometry(0.58, 0.72, 32);
  const hitProxy = new THREE.CylinderGeometry(0.52, 0.52, 1.95, 8);

  const geometries = {
    pelvisShorts,
    torso,
    collarRing,
    headAndNeck,
    hairStyles,
    shortSleeveFull,
    longSleeveUpperFull,
    upperArmSkin,
    forearmFull,
    longSleeveForearmFull,
    gkGloveCuff,
    gkGlovePalm,
    shortsLeg,
    thighSkin,
    kneeCap,
    calfSock,
    boot,
    contactShadow,
    ring,
    selectionHalo,
    hitProxy,
  };

  return {
    sleeveMaterials,
    collarMaterials,
    shortsMaterials,
    socksMaterials,
    bootMaterials,
    gloveMaterials,
    skinMaterials,
    hairMaterials,
    ringMaterials,
    selectedRingMaterial,
    hoveredRingMaterial,
    hitProxyMaterial,
    contactShadowMaterial,
    getNumberedJerseyMaterial,
    geometries,
    dispose: () => {
      disposableTextures.forEach((t) => t.dispose());
      jerseyCache.forEach(({ texture, material }) => {
        texture.dispose();
        material.dispose();
      });
      jerseyCache.clear();

      for (const k of kitTypes) {
        sleeveMaterials[k].dispose();
        collarMaterials[k].dispose();
        shortsMaterials[k].dispose();
        socksMaterials[k].dispose();
        bootMaterials[k].dispose();
        gloveMaterials[k].dispose();
        ringMaterials[k].dispose();
      }
      skinMaterials.forEach((m) => m.dispose());
      hairMaterials.forEach((m) => m.dispose());
      selectedRingMaterial.dispose();
      hoveredRingMaterial.dispose();
      hitProxyMaterial.dispose();
      contactShadowMaterial.dispose();

      pelvisShorts.dispose();
      torso.dispose();
      collarRing.dispose();
      headAndNeck.dispose();
      hairStyles.forEach((g) => g.dispose());
      shortSleeveFull.dispose();
      longSleeveUpperFull.dispose();
      upperArmSkin.dispose();
      forearmFull.dispose();
      longSleeveForearmFull.dispose();
      gkGloveCuff.dispose();
      gkGlovePalm.dispose();
      shortsLeg.dispose();
      thighSkin.dispose();
      kneeCap.dispose();
      calfSock.dispose();
      boot.dispose();
      contactShadow.dispose();
      ring.dispose();
      selectionHalo.dispose();
      hitProxy.dispose();
    },
  };
}

export interface PlayerModelProps {
  player: FormationPlayerSpec;
  assets: SharedPlayerAssets;
  showBadge: boolean;
  isSelected: boolean;
  isHovered: boolean;
  onSelect: (playerId: string) => void;
  onHoverChange: (playerId: string, hovered: boolean) => void;
  onMountRig?: (
    player: FormationPlayerSpec,
    rig: PlayerJointRig,
    glbMount: THREE.Group,
    haloMesh: THREE.Mesh
  ) => void;
  onUnmountRig?: (playerId: string) => void;
}

export const PlayerModel = memo(function PlayerModel({
  player,
  assets,
  showBadge,
  isSelected,
  isHovered,
  onSelect,
  onHoverChange,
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
  const haloMeshRef = useRef<THREE.Mesh | null>(null);

  const kit = resolveKitType(player);
  const isGk = player.positionCode === "GK";

  const jerseyMaterial = useMemo(
    () => assets.getNumberedJerseyMaterial(kit, player.jerseyNumber),
    [assets, kit, player.jerseyNumber]
  );

  const sleeveMaterial = assets.sleeveMaterials[kit];
  const collarMaterial = assets.collarMaterials[kit];
  const shortsMaterial = assets.shortsMaterials[kit];
  const socksMaterial = assets.socksMaterials[kit];
  const bootMaterial = assets.bootMaterials[kit];
  const gloveMaterial = assets.gloveMaterials[kit];

  // Deterministic individual player variety (skin tone, hair color & athletic haircut)
  const playerVariety = useMemo(() => {
    const h = hashPlayerSeed(player.id, player.jerseyNumber);
    const skinIdx = h % SKIN_TONES.length;
    const hairColorIdx = (h >>> 4) % HAIR_TONES.length;
    const hairStyleIdx = (h >>> 8) % assets.geometries.hairStyles.length;
    return {
      skinMaterial: assets.skinMaterials[skinIdx],
      hairMaterial: assets.hairMaterials[hairColorIdx],
      hairGeometry: assets.geometries.hairStyles[hairStyleIdx],
    };
  }, [player.id, player.jerseyNumber, assets]);

  const baseRingMaterial = isSelected
    ? assets.selectedRingMaterial
    : isHovered
      ? assets.hoveredRingMaterial
      : assets.ringMaterials[kit];
  const { geometries } = assets;

  const badgeTexture = useMemo(
    () =>
      createJerseyBadgeTexture(
        player.jerseyNumber,
        isSelected ? "#00A3FF" : KIT_PALETTES[kit].ring
      ),
    [player.jerseyNumber, kit, isSelected]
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
      !glbMountRef.current ||
      !haloMeshRef.current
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
      glbMountRef.current,
      haloMeshRef.current
    );

    return () => {
      onUnmountRig?.(player.id);
    };
  }, [player, onMountRig, onUnmountRig]);

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 5) return;
    e.stopPropagation();
    onSelect(player.id);
  };

  const handlePointerOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    onHoverChange(player.id, true);
  };

  const handlePointerOut = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    onHoverChange(player.id, false);
  };

  const renderArm = (isLeft: boolean) => {
    const sideSign = isLeft ? 1 : -1;
    const shoulderRef = isLeft ? leftShoulderRef : rightShoulderRef;
    const elbowRef = isLeft ? leftElbowRef : rightElbowRef;

    return (
      <group
        ref={shoulderRef}
        position={[sideSign * 0.214, 0.422, 0]}
        rotation={[0, 0, -sideSign * 0.09]}
      >
        {isGk ? (
          <mesh
            geometry={geometries.longSleeveUpperFull}
            material={sleeveMaterial}
            castShadow
          />
        ) : (
          <>
            <mesh
              geometry={geometries.shortSleeveFull}
              material={sleeveMaterial}
              castShadow
            />
            <mesh
              position={[0, -0.205, 0]}
              geometry={geometries.upperArmSkin}
              material={playerVariety.skinMaterial}
              castShadow
            />
          </>
        )}

        <group
          ref={elbowRef}
          position={[0, -0.27, 0]}
          rotation={[-0.18, 0, sideSign * 0.04]}
        >
          {isGk ? (
            <>
              <mesh
                geometry={geometries.longSleeveForearmFull}
                material={sleeveMaterial}
                castShadow
              />
              <mesh
                position={[0, -0.205, 0]}
                geometry={geometries.gkGloveCuff}
                material={collarMaterial}
              />
              <mesh
                position={[0, -0.25, 0.012]}
                geometry={geometries.gkGlovePalm}
                material={gloveMaterial}
                castShadow
              />
            </>
          ) : (
            <mesh
              geometry={geometries.forearmFull}
              material={playerVariety.skinMaterial}
              castShadow
            />
          )}
        </group>
      </group>
    );
  };

  const renderLeg = (isLeft: boolean) => {
    const sideSign = isLeft ? 1 : -1;
    const hipRef = isLeft ? leftHipRef : rightHipRef;
    const kneeRef = isLeft ? leftKneeRef : rightKneeRef;

    return (
      <group ref={hipRef} position={[sideSign * 0.102, 0.86, 0]}>
        <mesh
          position={[0, -0.105, 0]}
          geometry={geometries.shortsLeg}
          material={shortsMaterial}
          castShadow
          receiveShadow
        />
        <mesh
          position={[0, -0.288, 0]}
          geometry={geometries.thighSkin}
          material={playerVariety.skinMaterial}
          castShadow
          receiveShadow
        />

        <group ref={kneeRef} position={[0, -0.38, 0]}>
          <mesh
            geometry={geometries.kneeCap}
            material={playerVariety.skinMaterial}
          />
          <mesh
            position={[0, -0.192, 0]}
            geometry={geometries.calfSock}
            material={socksMaterial}
            castShadow
            receiveShadow
          />
          <mesh
            position={[0, -0.432, 0.042]}
            geometry={geometries.boot}
            material={bootMaterial}
            castShadow
            receiveShadow
          />
        </group>
      </group>
    );
  };

  return (
    <group
      ref={rootRef}
      name={player.id}
      position={[player.x, 0, player.z]}
      rotation={[0, player.yaw, 0]}
    >
      {/* Grounded radial contact shadow disc locking boots visually onto turf across all quality tiers */}
      <mesh
        position={[0, 0.018, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={geometries.contactShadow}
        material={assets.contactShadowMaterial}
        renderOrder={1}
      />

      {/* Subtle ground ring on y = 0.022 */}
      <mesh
        position={[0, 0.022, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={geometries.ring}
        material={baseRingMaterial}
      />

      {/* Electric blue outer pulse halo when selected */}
      <mesh
        ref={haloMeshRef}
        visible={isSelected}
        position={[0, 0.027, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={geometries.selectionHalo}
        material={assets.selectedRingMaterial}
        renderOrder={2}
      />

      <group
        onClick={handleClick}
        onPointerOver={handlePointerOver}
        onPointerOut={handlePointerOut}
      >
        {/* Lightweight raycast hit proxy for effortless selection from elevated angles */}
        <mesh
          position={[0, 0.98, 0]}
          geometry={geometries.hitProxy}
          material={assets.hitProxyMaterial}
        />

        {/* Optional GLB Skeletal rig slot */}
        <group ref={glbMountRef} visible={false} />

        {/* Procedural articulated athlete hierarchy (~1.80m total height, boots on y=0) */}
        <group ref={bodyPivotRef}>
          {/* Tailored pelvis & shorts */}
          <mesh
            position={[0, 0.9, 0]}
            geometry={geometries.pelvisShorts}
            material={shortsMaterial}
            castShadow
            receiveShadow
          />

          {/* Torso pivot at waist (y = 0.96) */}
          <group ref={torsoRef} position={[0, 0.96, 0]}>
            <mesh
              position={[0, 0.24, 0]}
              geometry={geometries.torso}
              material={jerseyMaterial}
              castShadow
              receiveShadow
            />
            <mesh
              position={[0, 0.478, 0.004]}
              rotation={[-Math.PI / 2, 0, 0]}
              geometry={geometries.collarRing}
              material={collarMaterial}
            />

            {/* Head & neck pivot (y = 1.44) */}
            <group ref={headRef} position={[0, 0.48, 0]}>
              <mesh
                geometry={geometries.headAndNeck}
                material={playerVariety.skinMaterial}
                castShadow
                receiveShadow
              />
              <mesh
                position={[0, 0.19, 0.004]}
                geometry={playerVariety.hairGeometry}
                material={playerVariety.hairMaterial}
              />
            </group>

            {renderArm(true)}
            {renderArm(false)}
          </group>

          {renderLeg(true)}
          {renderLeg(false)}
        </group>

        {/* Lightweight CanvasTexture Sprite jersey badge */}
        {showBadge ? (
          <sprite position={[0, 2.28, 0]} scale={[0.92, 0.92, 1]}>
            <spriteMaterial
              map={badgeTexture}
              transparent
              depthWrite={false}
            />
          </sprite>
        ) : null}
      </group>
    </group>
  );
});
