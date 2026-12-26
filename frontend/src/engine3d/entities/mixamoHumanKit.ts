import * as THREE from "three";
import type { MixamoRoleKit } from "./animationFSM";

export interface HumanKitPalette {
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
}

const HUMAN_KIT_PALETTES: Record<MixamoRoleKit, HumanKitPalette> = {
  homeOutfield: {
    jerseyTop: "#0E3B75",
    jerseyBottom: "#092852",
    trim: "#00A3FF",
    trimSecondary: "#38BDF8",
    numberColor: "#FFFFFF",
    numberStroke: "#061529",
    shorts: "#091322",
    shortsStripe: "#00A3FF",
    socks: "#0E3B75",
    socksStripe: "#00A3FF",
    bootHeel: "#00A3FF",
  },
  awayOutfield: {
    jerseyTop: "#F4F4F5",
    jerseyBottom: "#E4E4E7",
    trim: "#18181B",
    trimSecondary: "#00A3FF",
    numberColor: "#18181B",
    numberStroke: "#FFFFFF",
    shorts: "#18181B",
    shortsStripe: "#F4F4F5",
    socks: "#E4E4E7",
    socksStripe: "#18181B",
    bootHeel: "#E4E4E7",
  },
  homeGk: {
    jerseyTop: "#10B981",
    jerseyBottom: "#059669",
    trim: "#022C22",
    trimSecondary: "#A7F3D0",
    numberColor: "#FFFFFF",
    numberStroke: "#022C22",
    shorts: "#064E3B",
    shortsStripe: "#6EE7B7",
    socks: "#059669",
    socksStripe: "#A7F3D0",
    bootHeel: "#10B981",
  },
  awayGk: {
    jerseyTop: "#A3E635",
    jerseyBottom: "#84CC16",
    trim: "#1F2937",
    trimSecondary: "#ECFCCB",
    numberColor: "#18181B",
    numberStroke: "#ECFCCB",
    shorts: "#1F2937",
    shortsStripe: "#A3E635",
    socks: "#84CC16",
    socksStripe: "#1F2937",
    bootHeel: "#A3E635",
  },
};

const SKIN_TONES = ["#E8B692", "#D0956B", "#A66A43", "#6D412A"] as const;
const HAIR_TONES = ["#181619", "#2D211A", "#503728", "#7A6044"] as const;

const UP_Y = new THREE.Vector3(0, 1, 0);
const UNIT_RIGHT = new THREE.Vector3(1, 0, 0);
const UNIT_UP = new THREE.Vector3(0, 1, 0);
const UNIT_FWD = new THREE.Vector3(0, 0, 1);

function hashSeed(id: string, num: number): number {
  let h = num * 2654435761;
  for (let i = 0; i < id.length; i += 1) {
    h = Math.imul(h ^ id.charCodeAt(i), 1597334677);
  }
  return h >>> 0;
}

export function canonicalMixamoKey(rawName: string): string {
  const leaf = rawName.includes("/")
    ? rawName.slice(rawName.lastIndexOf("/") + 1)
    : rawName;
  return leaf
    .replace(/^mixamorig\d*:?/i, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

export interface MixamoSegmentTransform {
  length: number;
  quat: THREE.Quaternion;
}

export interface MixamoBindSpec {
  basisByKey: Record<string, THREE.Quaternion>;
  segmentsByKey: Record<string, MixamoSegmentTransform>;
}

const SEGMENT_PAIRS: ReadonlyArray<[string, string]> = [
  ["neck", "head"],
  ["leftshoulder", "leftarm"],
  ["rightshoulder", "rightarm"],
  ["leftarm", "leftforearm"],
  ["rightarm", "rightforearm"],
  ["leftforearm", "lefthand"],
  ["rightforearm", "righthand"],
  ["leftupleg", "leftleg"],
  ["rightupleg", "rightleg"],
  ["leftleg", "leftfoot"],
  ["rightleg", "rightfoot"],
];

const BASIS_KEYS: readonly string[] = [
  "hips",
  "spine",
  "spine1",
  "head",
  "leftfoot",
  "rightfoot",
  "lefthand",
  "righthand",
];

function computeBoneLocalBasis(bone: THREE.Object3D): THREE.Quaternion {
  const originW = new THREE.Vector3();
  bone.getWorldPosition(originW);

  const rx = originW.clone().add(UNIT_RIGHT);
  bone.worldToLocal(rx).normalize();

  const uy = originW.clone().add(UNIT_UP);
  bone.worldToLocal(uy).normalize();

  const fz = originW.clone().add(UNIT_FWD);
  bone.worldToLocal(fz).normalize();

  const mat = new THREE.Matrix4().makeBasis(rx, uy, fz);
  return new THREE.Quaternion().setFromRotationMatrix(mat);
}

/**
 * Measures exact local bind-pose segment directions, lengths, and character axes
 * in raw Mixamo bone space BEFORE any animation clip plays.
 */
export function captureMixamoBindSpec(baseScene: THREE.Object3D): MixamoBindSpec {
  baseScene.position.set(0, 0, 0);
  baseScene.rotation.set(0, 0, 0);
  baseScene.scale.set(1, 1, 1);
  baseScene.updateMatrixWorld(true);

  const boneMap = new Map<string, THREE.Object3D>();
  baseScene.traverse((obj) => {
    if (!obj.name) return;
    const key = canonicalMixamoKey(obj.name);
    if (key && !boneMap.has(key)) {
      boneMap.set(key, obj);
    }
  });

  const basisByKey: Record<string, THREE.Quaternion> = {};
  for (const key of BASIS_KEYS) {
    const bone = boneMap.get(key);
    if (bone) {
      basisByKey[key] = computeBoneLocalBasis(bone);
    }
  }

  const segmentsByKey: Record<string, MixamoSegmentTransform> = {};
  const childW = new THREE.Vector3();
  for (const [parentKey, childKey] of SEGMENT_PAIRS) {
    const parent = boneMap.get(parentKey);
    const child = boneMap.get(childKey);
    if (!parent || !child) continue;
    child.getWorldPosition(childW);
    const localEnd = childW.clone();
    parent.worldToLocal(localEnd);
    const len = localEnd.length();
    if (len > 1e-3 && Number.isFinite(len)) {
      const dir = localEnd.divideScalar(len);
      segmentsByKey[parentKey] = {
        length: len,
        quat: new THREE.Quaternion().setFromUnitVectors(UP_Y, dir),
      };
    }
  }

  return { basisByKey, segmentsByKey };
}

/**
 * 512x512 crisp matte jersey CanvasTexture aligned with CylinderGeometry(thetaStart = PI/2):
 * u=0.25 (x=128) = Back squad number | u=0.75 (x=384) = Front chest number
 */
function createJerseyTexture(
  palette: HumanKitPalette,
  jerseyNumber: number,
  maxAniso: number
): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, palette.jerseyTop);
    grad.addColorStop(1, palette.jerseyBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Fine breathable vertical knit texture
    ctx.fillStyle = "rgba(0, 0, 0, 0.045)";
    for (let x = 0; x < size; x += 12) {
      ctx.fillRect(x, 0, 4, size);
    }

    // Subtle tonal diagonal broadcast chest band
    ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
    ctx.beginPath();
    ctx.moveTo(270, 56);
    ctx.lineTo(488, 256);
    ctx.lineTo(488, 444);
    ctx.lineTo(270, 240);
    ctx.closePath();
    ctx.fill();

    // Side seam panels (at x = 0, 256, 512)
    ctx.fillStyle = palette.trim;
    ctx.fillRect(0, 48, 18, size - 68);
    ctx.fillRect(238, 48, 36, size - 68);
    ctx.fillRect(size - 18, 48, 18, size - 68);

    // Shoulder yoke trim & piping
    ctx.fillStyle = palette.trim;
    ctx.fillRect(0, 0, size, 32);
    ctx.fillStyle = palette.trimSecondary;
    ctx.fillRect(0, 32, size, 6);

    // V-neck collar notch centered on front chest (x = 384)
    ctx.fillStyle = palette.trim;
    ctx.beginPath();
    ctx.moveTo(348, 28);
    ctx.lineTo(384, 86);
    ctx.lineTo(420, 28);
    ctx.closePath();
    ctx.fill();

    // Minimalist crest badge on left chest (viewer right)
    ctx.fillStyle = palette.trim;
    ctx.fillRect(416, 124, 34, 42);
    ctx.fillStyle = palette.numberColor;
    ctx.fillRect(424, 136, 18, 6);

    const numText = String(jerseyNumber);
    const twoDigit = numText.length >= 2;

    // Large razor-sharp BACK squad number centered at x = 128 (u = 0.25 => -Z)
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 ${twoDigit ? 168 : 192}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.lineJoin = "round";
    ctx.lineWidth = 12;
    ctx.strokeStyle = palette.numberStroke;
    ctx.strokeText(numText, 128, 250);
    ctx.fillStyle = palette.numberColor;
    ctx.fillText(numText, 128, 250);

    // Smaller CHEST number centered at x = 384 (u = 0.75 => +Z)
    ctx.font = `800 ${twoDigit ? 64 : 74}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.lineWidth = 6;
    ctx.strokeStyle = palette.numberStroke;
    ctx.strokeText(numText, 384, 218);
    ctx.fillStyle = palette.numberColor;
    ctx.fillText(numText, 384, 218);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function createShortsTexture(
  palette: HumanKitPalette,
  maxAniso: number
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = palette.shorts;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(0, 0, size, 12);
    ctx.fillStyle = palette.shortsStripe;
    ctx.fillRect(0, 12, 9, size - 18);
    ctx.fillRect(59, 12, 10, size - 18);
    ctx.fillRect(size - 9, 12, 9, size - 18);
    ctx.fillRect(0, size - 6, size, 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function createSocksTexture(
  palette: HumanKitPalette,
  maxAniso: number
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = palette.socks;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = palette.socksStripe;
    ctx.fillRect(0, 10, size, 14);
    ctx.fillRect(0, 30, size, 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function createBootTexture(
  palette: HumanKitPalette,
  maxAniso: number
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "#0e1015";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = palette.bootHeel;
    ctx.fillRect(0, 0, size, 30);
    ctx.fillRect(0, size - 14, size, 14);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// Sculpted athletic V-taper torso in raw Mixamo cm (thetaStart=PI/2 -> back -Z, front +Z)
function createCmTorsoGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(1, 1, 42, 18, 5, false, Math.PI * 0.5);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const t = Math.min(1, Math.max(0, (vy + 21) / 42));
    let rx: number;
    let rz: number;
    let zShift = 0;
    if (t < 0.35) {
      const k = t / 0.35;
      rx = 14.5 + 2.5 * k;
      rz = 10.2 + 1.4 * k;
    } else if (t < 0.72) {
      const k = (t - 0.35) / 0.37;
      rx = 17.0 + 4.4 * k;
      rz = 11.6 + 1.6 * k;
      zShift = 1.0 * k;
    } else if (t < 0.92) {
      const k = (t - 0.72) / 0.2;
      rx = 21.4 - 3.0 * k;
      rz = 13.2 - 2.8 * k;
      zShift = 1.0 * (1 - k * 0.6);
    } else {
      const k = (t - 0.92) / 0.08;
      rx = 18.4 - 10.2 * k;
      rz = 10.4 - 2.4 * k;
    }
    pos.setXYZ(i, vx * rx, vy, vz * rz + zShift);
  }
  geo.computeVertexNormals();
  return geo;
}

function createCmHeadGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(10.0, 16, 14);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    let vx = pos.getX(i) * 0.88;
    const vy = pos.getY(i) * 1.15;
    let vz = pos.getZ(i) * 0.98;
    if (vy < -2.0) {
      const k = Math.min(1, (-vy - 2.0) / 10.0);
      vx *= 1.0 - k * 0.18;
      if (vz > 0) vz *= 1.0 - k * 0.08;
    }
    pos.setXYZ(i, vx, vy, vz);
  }
  geo.computeVertexNormals();
  return geo;
}

function createCmHairGeometries(): THREE.BufferGeometry[] {
  const crop = new THREE.SphereGeometry(10.5, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56);
  crop.scale(0.89, 1.15, 0.99);
  crop.rotateX(-0.24);

  const buzz = new THREE.SphereGeometry(10.25, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.52);
  buzz.scale(0.89, 1.14, 0.99);
  buzz.rotateX(-0.2);

  const fringe = new THREE.SphereGeometry(10.7, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.59);
  fringe.scale(0.9, 1.17, 1.02);
  fringe.rotateX(-0.14);

  const fuller = new THREE.SphereGeometry(11.0, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.6);
  fuller.scale(0.92, 1.2, 1.03);
  fuller.rotateX(-0.25);

  return [crop, buzz, fringe, fuller];
}

function createCmBootGeometry(): THREE.BufferGeometry {
  // Raw cm cleat: width 10.4, height 8.8 (flat bottom studs at -4.4), length 26.5 (+Z toe)
  const geo = new THREE.BoxGeometry(10.4, 8.8, 26.5, 2, 2, 5);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    const vz = pos.getZ(i);
    const tz = Math.min(1, Math.max(-1, vz / 13.25));
    const widthScale = tz > 0.2 ? 1.0 - (tz - 0.2) * 0.34 : 0.94 + Math.abs(tz) * 0.06;
    vx *= widthScale;
    if (vy > -1.4) {
      const toeDrop = tz > -0.1 ? ((tz + 0.1) / 1.1) * 4.2 : 0;
      vy -= toeDrop;
    }
    pos.setXYZ(i, vx, vy, vz);
  }
  geo.computeVertexNormals();
  return geo;
}

function createCmCalfSockGeometry(): THREE.BufferGeometry {
  // Unit-ish length 1 along +Y (0..1) scaled dynamically to shin length in attachHumanFootballerToMixamoClone
  const geo = new THREE.CylinderGeometry(1, 1, 1, 14, 5);
  geo.translate(0, 0.5, 0);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    // vy=0 ankle, vy=1 top just below knee
    const calfBulge = Math.exp(-Math.pow((vy - 0.65) / 0.25, 2)) * 1.9;
    const r = 4.2 + vy * 1.7 + calfBulge;
    pos.setXYZ(i, vx * r, vy, vz * r - calfBulge * 0.35);
  }
  geo.computeVertexNormals();
  return geo;
}

export interface MixamoHumanKitAssets {
  geometries: {
    pelvisShorts: THREE.BufferGeometry;
    jerseyHem: THREE.BufferGeometry;
    torso: THREE.BufferGeometry;
    collarRing: THREE.BufferGeometry;
    shoulderCap: THREE.BufferGeometry;
    unitCyl: THREE.BufferGeometry;
    unitSphere: THREE.BufferGeometry;
    shortsLeg: THREE.BufferGeometry;
    calfSock: THREE.BufferGeometry;
    hand: THREE.BufferGeometry;
    gkGlove: THREE.BufferGeometry;
    boot: THREE.BufferGeometry;
    head: THREE.BufferGeometry;
    hairStyles: THREE.BufferGeometry[];
  };
  sleeveMaterials: Record<MixamoRoleKit, THREE.MeshStandardMaterial>;
  collarMaterials: Record<MixamoRoleKit, THREE.MeshStandardMaterial>;
  shortsMaterials: Record<MixamoRoleKit, THREE.MeshStandardMaterial>;
  socksMaterials: Record<MixamoRoleKit, THREE.MeshStandardMaterial>;
  bootMaterials: Record<MixamoRoleKit, THREE.MeshStandardMaterial>;
  gloveMaterial: THREE.MeshStandardMaterial;
  skinMaterials: THREE.MeshStandardMaterial[];
  hairMaterials: THREE.MeshStandardMaterial[];
  getJerseyMaterial: (kit: MixamoRoleKit, jerseyNumber: number) => THREE.MeshStandardMaterial;
  dispose: () => void;
}

export function createMixamoHumanKitAssets(maxAniso: number): MixamoHumanKitAssets {
  const disposableTextures: THREE.Texture[] = [];
  const jerseyCache = new Map<
    string,
    { texture: THREE.CanvasTexture; material: THREE.MeshStandardMaterial }
  >();

  const kits: readonly MixamoRoleKit[] = [
    "homeOutfield",
    "awayOutfield",
    "homeGk",
    "awayGk",
  ];

  const makePerKit = <T,>(fn: (k: MixamoRoleKit) => T): Record<MixamoRoleKit, T> => ({
    homeOutfield: fn("homeOutfield"),
    awayOutfield: fn("awayOutfield"),
    homeGk: fn("homeGk"),
    awayGk: fn("awayGk"),
  });

  const sleeveMaterials = makePerKit(
    (k) =>
      new THREE.MeshStandardMaterial({
        color: HUMAN_KIT_PALETTES[k].jerseyTop,
        roughness: 0.72,
        metalness: 0.03,
        envMapIntensity: 0.72,
      })
  );

  const collarMaterials = makePerKit(
    (k) =>
      new THREE.MeshStandardMaterial({
        color: HUMAN_KIT_PALETTES[k].trim,
        roughness: 0.68,
        metalness: 0.05,
        envMapIntensity: 0.75,
      })
  );

  const shortsMaterials = makePerKit((k) => {
    const tex = createShortsTexture(HUMAN_KIT_PALETTES[k], maxAniso);
    disposableTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.74,
      metalness: 0.03,
      envMapIntensity: 0.68,
    });
  });

  const socksMaterials = makePerKit((k) => {
    const tex = createSocksTexture(HUMAN_KIT_PALETTES[k], maxAniso);
    disposableTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.76,
      metalness: 0.02,
      envMapIntensity: 0.62,
    });
  });

  const bootMaterials = makePerKit((k) => {
    const tex = createBootTexture(HUMAN_KIT_PALETTES[k], maxAniso);
    disposableTextures.push(tex);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.5,
      metalness: 0.16,
      envMapIntensity: 0.85,
    });
  });

  const gloveMaterial = new THREE.MeshStandardMaterial({
    color: "#F8FAFC",
    roughness: 0.7,
    metalness: 0.04,
    envMapIntensity: 0.75,
  });

  const skinMaterials = SKIN_TONES.map(
    (hex) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.72,
        metalness: 0.02,
        envMapIntensity: 0.62,
      })
  );

  const hairMaterials = HAIR_TONES.map(
    (hex) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.86,
        metalness: 0.01,
        envMapIntensity: 0.45,
      })
  );

  const getJerseyMaterial = (
    kit: MixamoRoleKit,
    jerseyNumber: number
  ): THREE.MeshStandardMaterial => {
    const key = `${kit}:${jerseyNumber}`;
    const cached = jerseyCache.get(key);
    if (cached) return cached.material;

    const texture = createJerseyTexture(
      HUMAN_KIT_PALETTES[kit],
      jerseyNumber,
      maxAniso
    );
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.72,
      metalness: 0.03,
      envMapIntensity: 0.72,
    });
    jerseyCache.set(key, { texture, material });
    return material;
  };

  const pelvisShorts = new THREE.CylinderGeometry(
    14.6,
    16.8,
    17.5,
    16,
    1,
    false,
    Math.PI * 0.5
  );
  pelvisShorts.scale(1.06, 1.0, 0.74);

  const jerseyHem = new THREE.CylinderGeometry(
    14.8,
    14.6,
    13.5,
    16,
    1,
    false,
    Math.PI * 0.5
  );
  jerseyHem.scale(1.03, 1.0, 0.74);

  const torso = createCmTorsoGeometry();
  const collarRing = new THREE.TorusGeometry(8.2, 1.45, 8, 18);
  const shoulderCap = new THREE.SphereGeometry(6.6, 10, 8);

  // Unit cylinder centered on [0..1] along +Y so segments align cleanly from joint origin to child joint
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 12);
  unitCyl.translate(0, 0.5, 0);
  const unitSphere = new THREE.SphereGeometry(1, 10, 8);

  const shortsLeg = new THREE.CylinderGeometry(
    9.4,
    8.3,
    1,
    14,
    1,
    false,
    Math.PI * 0.5
  );
  shortsLeg.translate(0, 0.5, 0);

  const calfSock = createCmCalfSockGeometry();
  const hand = new THREE.BoxGeometry(5.6, 9.6, 3.8);
  const gkGlove = new THREE.BoxGeometry(8.0, 12.8, 5.8);
  const boot = createCmBootGeometry();
  const head = createCmHeadGeometry();
  const hairStyles = createCmHairGeometries();

  const geometries = {
    pelvisShorts,
    jerseyHem,
    torso,
    collarRing,
    shoulderCap,
    unitCyl,
    unitSphere,
    shortsLeg,
    calfSock,
    hand,
    gkGlove,
    boot,
    head,
    hairStyles,
  };

  return {
    geometries,
    sleeveMaterials,
    collarMaterials,
    shortsMaterials,
    socksMaterials,
    bootMaterials,
    gloveMaterial,
    skinMaterials,
    hairMaterials,
    getJerseyMaterial,
    dispose: () => {
      disposableTextures.forEach((t) => t.dispose());
      jerseyCache.forEach(({ texture, material }) => {
        texture.dispose();
        material.dispose();
      });
      jerseyCache.clear();
      for (const k of kits) {
        sleeveMaterials[k].dispose();
        collarMaterials[k].dispose();
        shortsMaterials[k].dispose();
        socksMaterials[k].dispose();
        bootMaterials[k].dispose();
      }
      gloveMaterial.dispose();
      skinMaterials.forEach((m) => m.dispose());
      hairMaterials.forEach((m) => m.dispose());

      pelvisShorts.dispose();
      jerseyHem.dispose();
      torso.dispose();
      collarRing.dispose();
      shoulderCap.dispose();
      unitCyl.dispose();
      unitSphere.dispose();
      shortsLeg.dispose();
      calfSock.dispose();
      hand.dispose();
      gkGlove.dispose();
      boot.dispose();
      head.dispose();
      hairStyles.forEach((g) => g.dispose());
    },
  };
}

/**
 * Attaches shared sculpted human footballer meshes directly onto the cloned Mixamo bones.
 * Returns every mounted mesh so PlayersLayer can toggle `castShadow` live on quality switches.
 */
export function attachHumanFootballerToMixamoClone(
  cloned: THREE.Object3D,
  bindSpec: MixamoBindSpec,
  assets: MixamoHumanKitAssets,
  playerId: string,
  jerseyNumber: number,
  kit: MixamoRoleKit,
  isGk: boolean,
  castShadow: boolean
): THREE.Mesh[] {
  const mounted: THREE.Mesh[] = [];
  const boneMap = new Map<string, THREE.Object3D>();
  cloned.traverse((obj) => {
    if (!obj.name) return;
    const key = canonicalMixamoKey(obj.name);
    if (key && !boneMap.has(key)) {
      boneMap.set(key, obj);
    }
  });

  const h = hashSeed(playerId, jerseyNumber);
  const skinMat = assets.skinMaterials[h % SKIN_TONES.length];
  const hairMat = assets.hairMaterials[(h >>> 4) % HAIR_TONES.length];
  const hairGeo = assets.geometries.hairStyles[(h >>> 8) % assets.geometries.hairStyles.length];

  const jerseyMat = assets.getJerseyMaterial(kit, jerseyNumber);
  const sleeveMat = assets.sleeveMaterials[kit];
  const collarMat = assets.collarMaterials[kit];
  const shortsMat = assets.shortsMaterials[kit];
  const socksMat = assets.socksMaterials[kit];
  const bootMat = assets.bootMaterials[kit];
  const { geometries } = assets;

  const track = (mesh: THREE.Mesh, shadow = true): THREE.Mesh => {
    mesh.castShadow = shadow ? castShadow : false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    if (shadow) {
      mounted.push(mesh);
    }
    return mesh;
  };

  const makeBasisGroup = (key: string): THREE.Group | null => {
    const bone = boneMap.get(key);
    const basis = bindSpec.basisByKey[key];
    if (!bone || !basis) return null;
    const g = new THREE.Group();
    g.quaternion.copy(basis);
    bone.add(g);
    return g;
  };

  const makeSegGroup = (key: string): { group: THREE.Group; len: number } | null => {
    const bone = boneMap.get(key);
    const seg = bindSpec.segmentsByKey[key];
    if (!bone || !seg) return null;
    const g = new THREE.Group();
    g.quaternion.copy(seg.quat);
    bone.add(g);
    return { group: g, len: seg.length };
  };

  // Pelvis & tailored football shorts
  const hipsBasis = makeBasisGroup("hips");
  if (hipsBasis) {
    const pelvis = track(new THREE.Mesh(geometries.pelvisShorts, shortsMat));
    pelvis.position.set(0, -1.5, -0.5);
    hipsBasis.add(pelvis);
  }

  // Lower jersey hem overlap bridging Spine-Hips seam
  const spineBasis = makeBasisGroup("spine");
  if (spineBasis) {
    const hem = track(new THREE.Mesh(geometries.jerseyHem, sleeveMat), false);
    hem.position.set(0, -0.5, -0.5);
    spineBasis.add(hem);
  }

  // Main V-taper numbered football jersey torso mounted on Spine1
  const spine1Basis = makeBasisGroup("spine1");
  if (spine1Basis) {
    const jersey = track(new THREE.Mesh(geometries.torso, jerseyMat));
    jersey.position.set(0, 6.0, -1.2);
    spine1Basis.add(jersey);

    const collar = track(new THREE.Mesh(geometries.collarRing, collarMat), false);
    collar.position.set(0, 26.2, -1.8);
    collar.rotation.x = Math.PI * 0.5;
    spine1Basis.add(collar);
  }

  // Neck cylinder bridging collar into jaw
  const neckSeg = makeSegGroup("neck");
  if (neckSeg) {
    const neckMesh = track(new THREE.Mesh(geometries.unitCyl, skinMat), false);
    neckMesh.position.y = -2.0;
    neckMesh.scale.set(5.2, neckSeg.len + 5.0, 5.2);
    neckSeg.group.add(neckMesh);
  }

  // Sculpted head + matte athletic hair cap
  const headBasis = makeBasisGroup("head");
  if (headBasis) {
    const headMesh = track(new THREE.Mesh(geometries.head, skinMat));
    headMesh.position.set(0, 10.6, 2.0);
    headBasis.add(headMesh);

    const hairMesh = track(new THREE.Mesh(hairGeo, hairMat), false);
    hairMesh.position.set(0, 11.4, 1.5);
    headBasis.add(hairMesh);
  }

  // Shoulders, Upper Arms, Forearms & Hands / GK Gloves
  for (const side of ["left", "right"] as const) {
    const shoulderSeg = makeSegGroup(`${side}shoulder`);
    if (shoulderSeg) {
      const slope = track(new THREE.Mesh(geometries.unitCyl, sleeveMat), false);
      slope.position.y = -1.5;
      slope.scale.set(7.2, shoulderSeg.len + 2.5, 6.6);
      shoulderSeg.group.add(slope);
    }

    const armSeg = makeSegGroup(`${side}arm`);
    if (armSeg) {
      const cap = track(new THREE.Mesh(geometries.shoulderCap, sleeveMat), false);
      armSeg.group.add(cap);

      if (isGk) {
        const longUpper = track(new THREE.Mesh(geometries.unitCyl, sleeveMat));
        longUpper.scale.set(5.6, armSeg.len + 0.5, 5.6);
        armSeg.group.add(longUpper);
      } else {
        const shortSleeve = track(new THREE.Mesh(geometries.unitCyl, sleeveMat));
        shortSleeve.scale.set(6.2, armSeg.len * 0.54, 6.2);
        armSeg.group.add(shortSleeve);

        const bareUpper = track(new THREE.Mesh(geometries.unitCyl, skinMat));
        bareUpper.position.y = armSeg.len * 0.5;
        bareUpper.scale.set(4.8, armSeg.len * 0.52, 4.8);
        armSeg.group.add(bareUpper);
      }

      const elbowJoint = track(
        new THREE.Mesh(geometries.unitSphere, isGk ? sleeveMat : skinMat),
        false
      );
      elbowJoint.position.y = armSeg.len;
      elbowJoint.scale.setScalar(isGk ? 4.8 : 4.4);
      armSeg.group.add(elbowJoint);
    }

    const foreSeg = makeSegGroup(`${side}forearm`);
    if (foreSeg) {
      if (isGk) {
        const longFore = track(new THREE.Mesh(geometries.unitCyl, sleeveMat));
        longFore.scale.set(4.4, foreSeg.len * 0.88, 4.4);
        foreSeg.group.add(longFore);

        const cuff = track(new THREE.Mesh(geometries.unitCyl, collarMat), false);
        cuff.position.y = foreSeg.len * 0.84;
        cuff.scale.set(4.5, foreSeg.len * 0.19, 4.5);
        foreSeg.group.add(cuff);
      } else {
        const bareFore = track(new THREE.Mesh(geometries.unitCyl, skinMat));
        bareFore.scale.set(3.9, foreSeg.len, 3.9);
        foreSeg.group.add(bareFore);
      }
    }

    const handBasis = makeBasisGroup(`${side}hand`);
    if (handBasis) {
      const mesh = track(
        new THREE.Mesh(
          isGk ? geometries.gkGlove : geometries.hand,
          isGk ? assets.gloveMaterial : skinMat
        ),
        isGk
      );
      const xSign = side === "left" ? 1 : -1;
      mesh.position.set(xSign * (isGk ? 5.6 : 4.2), 0, 0);
      mesh.rotation.z = -xSign * (Math.PI * 0.5);
      handBasis.add(mesh);
    }

    // Thighs (shorts leg + exposed knee/lower thigh), High Striped Socks & Cleats
    const upLegSeg = makeSegGroup(`${side}upleg`);
    if (upLegSeg) {
      const shortsLeg = track(new THREE.Mesh(geometries.shortsLeg, shortsMat));
      shortsLeg.scale.set(1, upLegSeg.len * 0.52, 1);
      upLegSeg.group.add(shortsLeg);

      const thighSkin = track(new THREE.Mesh(geometries.unitCyl, skinMat));
      thighSkin.position.y = upLegSeg.len * 0.48;
      thighSkin.scale.set(6.7, upLegSeg.len * 0.54, 6.7);
      upLegSeg.group.add(thighSkin);

      const knee = track(new THREE.Mesh(geometries.unitSphere, skinMat), false);
      knee.position.y = upLegSeg.len;
      knee.scale.setScalar(5.6);
      upLegSeg.group.add(knee);
    }

    const legSeg = makeSegGroup(`${side}leg`);
    if (legSeg) {
      const upperKneeSkin = track(new THREE.Mesh(geometries.unitCyl, skinMat), false);
      upperKneeSkin.scale.set(5.4, legSeg.len * 0.14, 5.4);
      legSeg.group.add(upperKneeSkin);

      const sockMesh = track(new THREE.Mesh(geometries.calfSock, socksMat));
      sockMesh.position.y = legSeg.len * 0.1;
      sockMesh.scale.set(1, legSeg.len * 0.9, 1);
      legSeg.group.add(sockMesh);
    }

    const footBasis = makeBasisGroup(`${side}foot`);
    if (footBasis) {
      const bootMesh = track(new THREE.Mesh(geometries.boot, bootMat));
      // Ankle sits at y ~ +8.73 cm in raw Mixamo cm -> sole rests directly at y = 0.0
      bootMesh.position.set(0, -4.3, 8.2);
      footBasis.add(bootMesh);
    }
  }

  return mounted;
}
