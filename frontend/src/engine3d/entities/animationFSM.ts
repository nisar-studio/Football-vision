import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { AnimationState } from "../../types/matchContract";
import {
  attachHumanFootballerToMixamoClone,
  captureMixamoBindSpec,
  createMixamoHumanKitAssets,
  type MixamoBindSpec,
  type MixamoHumanKitAssets,
} from "./mixamoHumanKit";

export const FSMAnimationState = {
  ...AnimationState,
  STUMBLE: "STUMBLE",
  GK_READY: "GK_READY",
  GK_DIVE_LEFT: "GK_DIVE_LEFT",
  GK_DIVE_RIGHT: "GK_DIVE_RIGHT",
} as const;

export type FSMAnimationState =
  (typeof FSMAnimationState)[keyof typeof FSMAnimationState];

export type TransientActionKind =
  | "NONE"
  | "PASS"
  | "SHOT"
  | "TACKLE"
  | "GK_REACT";

export type MixamoClipName = "Idle" | "Jog" | "Sprint" | "Kick" | "Tackle";
export type MixamoRoleKit =
  | "homeOutfield"
  | "awayOutfield"
  | "homeGk"
  | "awayGk";

export interface PlayerJointRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  leftShoulder: THREE.Group;
  rightShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightElbow: THREE.Group;
  leftHip: THREE.Group;
  rightHip: THREE.Group;
  leftKnee: THREE.Group;
  rightKnee: THREE.Group;
}

export interface PlayerAnimCommand {
  state: FSMAnimationState;
  speed: number;
}

export interface GlbRigTemplate {
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

export interface MixamoKitMaterials {
  surfaceMat: THREE.MeshStandardMaterial;
  jointsMat: THREE.MeshStandardMaterial;
}

export interface MixamoFbxTemplate {
  rigKind: "caseA" | "caseB";
  baseScene: THREE.Group;
  clips: Partial<Record<MixamoClipName, THREE.AnimationClip>>;
  normalizedScale: number;
  groundOffsetY: number;
  bindSpec: MixamoBindSpec | null;
  humanKitAssets: MixamoHumanKitAssets | null;
  kitMaterials: Record<MixamoRoleKit, MixamoKitMaterials>;
  dispose: () => void;
}

interface TargetPose {
  bodyY: number;
  bodyRotX: number;
  bodyRotZ: number;
  torsoRotX: number;
  torsoRotY: number;
  torsoRotZ: number;
  headRotX: number;
  headRotY: number;
  lShoulderX: number;
  lShoulderZ: number;
  rShoulderX: number;
  rShoulderZ: number;
  lElbowX: number;
  rElbowX: number;
  lHipX: number;
  lHipZ: number;
  rHipX: number;
  rHipZ: number;
  lKneeX: number;
  rKneeX: number;
}

const TAU = Math.PI * 2;
const TARGET_ATHLETE_HEIGHT_M = 1.8;
const MAX_FORWARD_LEAN_RAD = THREE.MathUtils.degToRad(16);
const MAX_TURN_BANK_RAD = THREE.MathUtils.degToRad(10);
const MAX_HEAD_BALL_YAW_RAD = THREE.MathUtils.degToRad(35);

// Exact on-disk filenames under frontend/public/models/ (case-sensitive for Linux/Vercel deploys)
const MIXAMO_MODEL_URLS: Readonly<Record<MixamoClipName, string>> = {
  Idle: "/models/Idle.fbx",
  Jog: "/models/Jog.fbx",
  Sprint: "/models/sprint.fbx",
  Kick: "/models/kick.fbx",
  Tackle: "/models/Tackle.fbx",
};

function createEmptyPose(): TargetPose {
  return {
    bodyY: 0,
    bodyRotX: 0,
    bodyRotZ: 0,
    torsoRotX: 0,
    torsoRotY: 0,
    torsoRotZ: 0,
    headRotX: 0,
    headRotY: 0,
    lShoulderX: 0,
    lShoulderZ: -0.08,
    rShoulderX: 0,
    rShoulderZ: 0.08,
    lElbowX: -0.18,
    rElbowX: -0.18,
    lHipX: 0,
    lHipZ: 0,
    rHipX: 0,
    rHipZ: 0,
    lKneeX: 0,
    rKneeX: 0,
  };
}

// Pre-allocated scratch poses reused across all 22 players inside useFrame (zero GC)
const SCRATCH_POSE: TargetPose = createEmptyPose();
const ACTION_POSE: TargetPose = createEmptyPose();

function resetPose(p: TargetPose): void {
  p.bodyY = 0;
  p.bodyRotX = 0;
  p.bodyRotZ = 0;
  p.torsoRotX = 0;
  p.torsoRotY = 0;
  p.torsoRotZ = 0;
  p.headRotX = 0;
  p.headRotY = 0;
  p.lShoulderX = 0;
  p.lShoulderZ = -0.08;
  p.rShoulderX = 0;
  p.rShoulderZ = 0.08;
  p.lElbowX = -0.18;
  p.rElbowX = -0.18;
  p.lHipX = 0;
  p.lHipZ = 0;
  p.rHipX = 0;
  p.rHipZ = 0;
  p.lKneeX = 0;
  p.rKneeX = 0;
}

function blendPoseInPlace(
  base: TargetPose,
  overlay: TargetPose,
  alpha: number
): void {
  if (alpha <= 0.001) return;
  const t = Math.min(1, Math.max(0, alpha));
  base.bodyY += (overlay.bodyY - base.bodyY) * t;
  base.bodyRotX += (overlay.bodyRotX - base.bodyRotX) * t;
  base.bodyRotZ += (overlay.bodyRotZ - base.bodyRotZ) * t;
  base.torsoRotX += (overlay.torsoRotX - base.torsoRotX) * t;
  base.torsoRotY += (overlay.torsoRotY - base.torsoRotY) * t;
  base.torsoRotZ += (overlay.torsoRotZ - base.torsoRotZ) * t;
  base.headRotX += (overlay.headRotX - base.headRotX) * t;
  base.headRotY += (overlay.headRotY - base.headRotY) * t;
  base.lShoulderX += (overlay.lShoulderX - base.lShoulderX) * t;
  base.lShoulderZ += (overlay.lShoulderZ - base.lShoulderZ) * t;
  base.rShoulderX += (overlay.rShoulderX - base.rShoulderX) * t;
  base.rShoulderZ += (overlay.rShoulderZ - base.rShoulderZ) * t;
  base.lElbowX += (overlay.lElbowX - base.lElbowX) * t;
  base.rElbowX += (overlay.rElbowX - base.rElbowX) * t;
  base.lHipX += (overlay.lHipX - base.lHipX) * t;
  base.lHipZ += (overlay.lHipZ - base.lHipZ) * t;
  base.rHipX += (overlay.rHipX - base.rHipX) * t;
  base.rHipZ += (overlay.rHipZ - base.rHipZ) * t;
  base.lKneeX += (overlay.lKneeX - base.lKneeX) * t;
  base.rKneeX += (overlay.rKneeX - base.rKneeX) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp(
    (x - edge0) / Math.max(edge1 - edge0, 1e-5),
    0,
    1
  );
  return t * t * (3 - 2 * t);
}

export function wrapAngleRad(angle: number): number {
  let a = angle % TAU;
  if (a > Math.PI) a -= TAU;
  if (a < -Math.PI) a += TAU;
  return a;
}

function dampValue(
  current: number,
  target: number,
  lambda: number,
  dt: number
): number {
  if (dt <= 0) return current;
  return THREE.MathUtils.damp(current, target, lambda, dt);
}

function resolveEffectiveSpeed(state: FSMAnimationState, speed: number): number {
  if (speed > 0.05) return speed;
  if (state === FSMAnimationState.SPRINT) return 7.6;
  if (state === FSMAnimationState.JOG || state === FSMAnimationState.DRIBBLE) {
    return 4.2;
  }
  if (state === FSMAnimationState.WALK) return 1.8;
  return 0;
}

function computeStrideKneeFlex(
  sinLeg: number,
  cosLeg: number,
  jogR: number,
  sprintR: number
): number {
  const recoveryTuck =
    Math.max(0, -cosLeg) *
    (THREE.MathUtils.lerp(0.46, 0.86, jogR) + sprintR * 0.42);
  const driveSoft = Math.max(0, -sinLeg) * (0.14 + sprintR * 0.14);
  const stanceAbsorb = Math.max(0, cosLeg) * 0.16;
  const trailExtend = Math.max(0, sinLeg) * 0.1;
  return Math.max(
    0.06,
    0.14 - trailExtend + recoveryTuck + driveSoft + stanceAbsorb
  );
}

function computeSpeedLocomotionPose(
  state: FSMAnimationState,
  effSpeed: number,
  stridePhase: number,
  locoIntensity: number,
  idleTime: number,
  phaseOffset: number,
  forwardLean: number,
  bankRoll: number,
  ballHeadYaw: number
): void {
  const t = idleTime + phaseOffset;

  const breath = Math.sin(t * 2.1);
  const shift = Math.sin(t * 0.9);
  const idleBodyY = breath * 0.007;
  const idleTorsoX = 0.045 + breath * 0.02;
  const idleTorsoZ = shift * 0.022;
  const idleLHipX = -0.05 + shift * 0.02;
  const idleRHipX = -0.05 - shift * 0.02;
  const idleLKneeX = 0.1 - shift * 0.02;
  const idleRKneeX = 0.1 + shift * 0.02;
  const idleShoulderX = -0.06;
  const idleElbowX = -0.26;

  const jogR = smoothstep(0.4, 4.5, effSpeed);
  const sprintR = Math.max(
    state === FSMAnimationState.SPRINT && effSpeed > 0.4 ? 0.72 : 0,
    smoothstep(4.5, 7.6, effSpeed)
  );

  const sinP = Math.sin(stridePhase);
  const cosP = Math.cos(stridePhase);

  const legAmp = THREE.MathUtils.lerp(0.28, 0.62, jogR) + sprintR * 0.34;
  const armAmp = THREE.MathUtils.lerp(0.24, 0.58, jogR) + sprintR * 0.38;
  const bobAmp = THREE.MathUtils.lerp(0.014, 0.052, jogR) + sprintR * 0.036;
  const twistAmp = THREE.MathUtils.lerp(0.03, 0.09, jogR) + sprintR * 0.1;

  const strideBodyY = Math.abs(sinP) * bobAmp - sprintR * 0.022;
  const strideLHipX = sinP * legAmp;
  const strideRHipX = -sinP * legAmp;
  const strideLKneeX = computeStrideKneeFlex(sinP, cosP, jogR, sprintR);
  const strideRKneeX = computeStrideKneeFlex(-sinP, -cosP, jogR, sprintR);

  const baseElbow = THREE.MathUtils.lerp(0.38, 0.78, jogR) + sprintR * 0.72;
  const lArmForwardPump = Math.max(0, sinP) * (0.08 + sprintR * 0.14);
  const rArmForwardPump = Math.max(0, -sinP) * (0.08 + sprintR * 0.14);

  const g = locoIntensity;
  SCRATCH_POSE.bodyY = THREE.MathUtils.lerp(idleBodyY, strideBodyY, g);
  SCRATCH_POSE.bodyRotZ = bankRoll;

  SCRATCH_POSE.torsoRotX = THREE.MathUtils.lerp(
    idleTorsoX,
    forwardLean,
    Math.max(g, smoothstep(0.4, 2.0, effSpeed))
  );
  SCRATCH_POSE.torsoRotY = -sinP * twistAmp * g;
  SCRATCH_POSE.torsoRotZ = idleTorsoZ * (1 - g);

  SCRATCH_POSE.headRotX = -SCRATCH_POSE.torsoRotX * 0.45;
  SCRATCH_POSE.headRotY = ballHeadYaw - SCRATCH_POSE.torsoRotY * 0.45;

  SCRATCH_POSE.lHipX = THREE.MathUtils.lerp(idleLHipX, strideLHipX, g);
  SCRATCH_POSE.rHipX = THREE.MathUtils.lerp(idleRHipX, strideRHipX, g);
  SCRATCH_POSE.lKneeX = THREE.MathUtils.lerp(idleLKneeX, strideLKneeX, g);
  SCRATCH_POSE.rKneeX = THREE.MathUtils.lerp(idleRKneeX, strideRKneeX, g);

  SCRATCH_POSE.lShoulderX = THREE.MathUtils.lerp(
    idleShoulderX,
    -sinP * armAmp,
    g
  );
  SCRATCH_POSE.rShoulderX = THREE.MathUtils.lerp(
    idleShoulderX,
    sinP * armAmp,
    g
  );
  SCRATCH_POSE.lShoulderZ = -THREE.MathUtils.lerp(
    0.11,
    0.15 + sprintR * 0.04,
    g
  );
  SCRATCH_POSE.rShoulderZ = THREE.MathUtils.lerp(
    0.11,
    0.15 + sprintR * 0.04,
    g
  );
  SCRATCH_POSE.lElbowX = -THREE.MathUtils.lerp(
    -idleElbowX,
    baseElbow + lArmForwardPump,
    g
  );
  SCRATCH_POSE.rElbowX = -THREE.MathUtils.lerp(
    -idleElbowX,
    baseElbow + rArmForwardPump,
    g
  );
}

function computeKickOverlayPose(
  out: TargetPose,
  isShot: boolean,
  p: number,
  ballHeadYaw: number
): void {
  resetPose(out);
  const clampedP = THREE.MathUtils.clamp(p, 0, 1);
  const backHip = isShot ? 0.88 : 0.56;
  const followHip = isShot ? -1.14 : -0.74;

  let hipSwing = 0;
  let kneeSnap = 0.16;
  if (clampedP < 0.34) {
    const k = Math.sin((clampedP / 0.34) * (Math.PI / 2));
    hipSwing = backHip * k;
    kneeSnap = 0.25 + k * (isShot ? 0.92 : 0.62);
  } else if (clampedP < 0.68) {
    const k = smoothstep(0.34, 0.68, clampedP);
    hipSwing = backHip + (followHip - backHip) * k;
    kneeSnap = THREE.MathUtils.lerp(
      isShot ? 1.17 : 0.87,
      0.1,
      smoothstep(0.36, 0.58, clampedP)
    );
  } else {
    const k = smoothstep(0.68, 1.0, clampedP);
    hipSwing = followHip * (1 - k);
    kneeSnap = THREE.MathUtils.lerp(0.1, 0.24, k);
  }

  out.bodyY = Math.sin(clampedP * Math.PI) * 0.035;
  out.torsoRotX = isShot ? 0.18 - hipSwing * 0.14 : 0.13 - hipSwing * 0.08;
  out.torsoRotY = -hipSwing * (isShot ? 0.34 : 0.22);
  out.torsoRotZ = isShot ? 0.15 : 0.08;
  out.headRotX = -out.torsoRotX * 0.45;
  out.headRotY = ballHeadYaw * 0.65 - out.torsoRotY * 0.35;

  out.lHipX = -0.16;
  out.lHipZ = 0.1;
  out.lKneeX = 0.26;

  out.rHipX = hipSwing;
  out.rHipZ = -0.05;
  out.rKneeX = kneeSnap;

  out.lShoulderX = -0.4 + hipSwing * 0.38;
  out.lShoulderZ = -(isShot ? 0.68 : 0.48);
  out.rShoulderX = 0.24 - hipSwing * 0.32;
  out.rShoulderZ = 0.28;
  out.lElbowX = -0.38;
  out.rElbowX = -0.56;
}

function computeTackleOverlayPose(
  out: TargetPose,
  elapsed: number,
  ballHeadYaw: number
): void {
  resetPose(out);
  const pulse = Math.sin(elapsed * 4.0) * 0.025;
  out.bodyY = -0.32 + pulse;
  out.bodyRotX = 0.14;
  out.bodyRotZ = -0.06;
  out.torsoRotX = 0.24;
  out.torsoRotY = -0.28;
  out.headRotX = -0.18;
  out.headRotY = ballHeadYaw * 0.5;
  out.rHipX = -1.04;
  out.rKneeX = 0.1;
  out.lHipX = 0.52;
  out.lKneeX = 1.32;
  out.lShoulderZ = -0.74;
  out.rShoulderZ = 0.72;
  out.lShoulderX = -0.25;
  out.rShoulderX = 0.32;
  out.lElbowX = -0.35;
  out.rElbowX = -0.42;
}

function computeGkReactOverlayPose(
  out: TargetPose,
  sideSign: number,
  progress: number,
  ballHeadYaw: number
): void {
  resetPose(out);
  const peak = Math.sin(Math.min(1, progress) * Math.PI);
  const isWideDive = Math.abs(sideSign) > 0.45;

  if (isWideDive) {
    const leanZ = -Math.sign(sideSign) * (0.48 + 0.38 * peak);
    out.bodyY = -0.14 + peak * 0.2;
    out.bodyRotZ = leanZ;
    out.torsoRotX = 0.18;
    out.headRotY = ballHeadYaw * 0.5;
    out.lShoulderX = sideSign > 0 ? -2.35 : -1.35;
    out.rShoulderX = sideSign > 0 ? -1.35 : -2.35;
    out.lShoulderZ = -0.36;
    out.rShoulderZ = 0.36;
    out.lElbowX = -0.22;
    out.rElbowX = -0.22;
    out.lHipX = -0.24;
    out.rHipX = -0.18;
    out.lKneeX = 0.42;
    out.rKneeX = 0.34;
  } else {
    out.bodyY = -0.14;
    out.torsoRotX = 0.3;
    out.headRotY = ballHeadYaw * 0.6;
    out.lShoulderX = -0.92;
    out.rShoulderX = -0.92;
    out.lShoulderZ = -0.72;
    out.rShoulderZ = 0.72;
    out.lElbowX = -0.58;
    out.rElbowX = -0.58;
    out.lHipX = -0.44;
    out.rHipX = -0.44;
    out.lHipZ = 0.18;
    out.rHipZ = -0.18;
    out.lKneeX = 0.84;
    out.rKneeX = 0.84;
  }
}

function computeLocomotionBasePose(
  state: FSMAnimationState,
  effSpeed: number,
  stridePhase: number,
  locoIntensity: number,
  idleTime: number,
  stateElapsed: number,
  phaseOffset: number,
  forwardLean: number,
  bankRoll: number,
  ballHeadYaw: number,
  hasActiveActionOverlay: boolean
): void {
  resetPose(SCRATCH_POSE);
  const t = idleTime + phaseOffset;

  const effectiveState =
    hasActiveActionOverlay &&
    (state === FSMAnimationState.PASS ||
      state === FSMAnimationState.SHOOT ||
      state === FSMAnimationState.TACKLE ||
      state === FSMAnimationState.SAVE)
      ? FSMAnimationState.JOG
      : state;

  switch (effectiveState) {
    case FSMAnimationState.GK_READY: {
      if (effSpeed > 0.65) {
        computeSpeedLocomotionPose(
          FSMAnimationState.JOG,
          effSpeed,
          stridePhase,
          locoIntensity,
          idleTime,
          phaseOffset,
          forwardLean,
          bankRoll,
          ballHeadYaw
        );
      } else {
        const bounce = Math.abs(Math.sin(t * 3.8));
        SCRATCH_POSE.bodyY = -0.05 + bounce * 0.022;
        SCRATCH_POSE.bodyRotZ = bankRoll * 0.7;
        SCRATCH_POSE.torsoRotX = 0.24 + forwardLean * 0.35;
        SCRATCH_POSE.headRotX = -0.14;
        SCRATCH_POSE.headRotY = ballHeadYaw;
        SCRATCH_POSE.lShoulderX = -0.58;
        SCRATCH_POSE.rShoulderX = -0.58;
        SCRATCH_POSE.lShoulderZ = -0.34;
        SCRATCH_POSE.rShoulderZ = 0.34;
        SCRATCH_POSE.lElbowX = -0.92;
        SCRATCH_POSE.rElbowX = -0.92;
        SCRATCH_POSE.lHipX = -0.32;
        SCRATCH_POSE.rHipX = -0.32;
        SCRATCH_POSE.lHipZ = 0.12;
        SCRATCH_POSE.rHipZ = -0.12;
        SCRATCH_POSE.lKneeX = 0.58;
        SCRATCH_POSE.rKneeX = 0.58;
      }
      break;
    }

    case FSMAnimationState.IDLE:
    case FSMAnimationState.WALK:
    case FSMAnimationState.JOG:
    case FSMAnimationState.DRIBBLE:
    case FSMAnimationState.SPRINT: {
      computeSpeedLocomotionPose(
        effectiveState,
        effSpeed,
        stridePhase,
        locoIntensity,
        idleTime,
        phaseOffset,
        forwardLean,
        bankRoll,
        ballHeadYaw
      );
      break;
    }

    case FSMAnimationState.PASS:
    case FSMAnimationState.SHOOT: {
      computeKickOverlayPose(
        ACTION_POSE,
        effectiveState === FSMAnimationState.SHOOT,
        (stateElapsed % 0.45) / 0.45,
        ballHeadYaw
      );
      blendPoseInPlace(SCRATCH_POSE, ACTION_POSE, 1);
      SCRATCH_POSE.bodyRotZ += bankRoll * 0.5;
      break;
    }

    case FSMAnimationState.TACKLE: {
      computeTackleOverlayPose(ACTION_POSE, stateElapsed, ballHeadYaw);
      blendPoseInPlace(SCRATCH_POSE, ACTION_POSE, 1);
      break;
    }

    case FSMAnimationState.STUMBLE: {
      const wobble = Math.sin(t * 7.5);
      SCRATCH_POSE.bodyY = 0.015;
      SCRATCH_POSE.bodyRotX = 0.16 + Math.abs(wobble) * 0.1;
      SCRATCH_POSE.torsoRotX = 0.24;
      SCRATCH_POSE.torsoRotZ = wobble * 0.22;
      SCRATCH_POSE.headRotY = ballHeadYaw * 0.5;
      SCRATCH_POSE.lShoulderZ = -0.68 - wobble * 0.25;
      SCRATCH_POSE.rShoulderZ = 0.68 - wobble * 0.25;
      SCRATCH_POSE.lShoulderX = -0.45 + wobble * 0.35;
      SCRATCH_POSE.rShoulderX = -0.45 - wobble * 0.35;
      SCRATCH_POSE.lHipX = wobble * 0.35 - 0.15;
      SCRATCH_POSE.rHipX = -wobble * 0.35 - 0.15;
      SCRATCH_POSE.lKneeX = 0.45;
      SCRATCH_POSE.rKneeX = 0.45;
      break;
    }

    case FSMAnimationState.GK_DIVE_LEFT:
    case FSMAnimationState.GK_DIVE_RIGHT:
    case FSMAnimationState.SAVE: {
      const dir = effectiveState === FSMAnimationState.GK_DIVE_RIGHT ? 1 : -1;
      const cycle = (stateElapsed % 1.4) / 1.4;
      const arc = Math.sin(Math.min(1, cycle * 1.4) * Math.PI);
      SCRATCH_POSE.bodyY = 0.24 + arc * 0.38;
      SCRATCH_POSE.bodyRotZ = dir * (1.12 + arc * 0.2);
      SCRATCH_POSE.torsoRotX = 0.08;
      SCRATCH_POSE.lShoulderX = -2.65;
      SCRATCH_POSE.rShoulderX = -2.55;
      SCRATCH_POSE.lShoulderZ = -0.18;
      SCRATCH_POSE.rShoulderZ = 0.18;
      SCRATCH_POSE.lElbowX = -0.12;
      SCRATCH_POSE.rElbowX = -0.12;
      SCRATCH_POSE.lHipX = 0.12;
      SCRATCH_POSE.rHipX = -0.18;
      SCRATCH_POSE.lKneeX = 0.22;
      SCRATCH_POSE.rKneeX = 0.36;
      break;
    }

    case FSMAnimationState.HEADER: {
      const leap = Math.abs(Math.sin(stateElapsed * 4.0));
      SCRATCH_POSE.bodyY = leap * 0.55;
      SCRATCH_POSE.torsoRotX = Math.cos(stateElapsed * 4.0) * 0.32;
      SCRATCH_POSE.headRotX = SCRATCH_POSE.torsoRotX * 0.6;
      SCRATCH_POSE.headRotY = ballHeadYaw * 0.5;
      SCRATCH_POSE.lShoulderZ = -0.48;
      SCRATCH_POSE.rShoulderZ = 0.48;
      SCRATCH_POSE.lElbowX = -0.65;
      SCRATCH_POSE.rElbowX = -0.65;
      SCRATCH_POSE.lKneeX = leap * 0.5;
      SCRATCH_POSE.rKneeX = leap * 0.5;
      break;
    }

    case FSMAnimationState.CELEBRATE: {
      const hop = Math.abs(Math.sin(t * 5.2));
      SCRATCH_POSE.bodyY = hop * 0.18;
      SCRATCH_POSE.torsoRotX = -0.08;
      SCRATCH_POSE.lShoulderZ = -2.35;
      SCRATCH_POSE.rShoulderZ = 2.35;
      SCRATCH_POSE.lElbowX = -0.25;
      SCRATCH_POSE.rElbowX = -0.25;
      SCRATCH_POSE.lKneeX = hop * 0.35;
      SCRATCH_POSE.rKneeX = hop * 0.35;
      break;
    }
  }
}

function canonicalBoneKey(rawName: string): string {
  const leaf = rawName.includes("/")
    ? rawName.slice(rawName.lastIndexOf("/") + 1)
    : rawName;
  return leaf
    .replace(/^mixamorig\d*:?/i, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function disposeObjectTreeResources(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && mesh.geometry instanceof THREE.BufferGeometry) {
      geometries.add(mesh.geometry);
    }
    const matOrArr = mesh.material;
    const matList = Array.isArray(matOrArr)
      ? matOrArr
      : matOrArr
        ? [matOrArr]
        : [];
    for (const mat of matList) {
      materials.add(mat);
      const std = mat as THREE.MeshStandardMaterial;
      if (std.map) textures.add(std.map);
      if (std.normalMap) textures.add(std.normalMap);
      if (std.roughnessMap) textures.add(std.roughnessMap);
      if (std.metalnessMap) textures.add(std.metalnessMap);
      if (std.emissiveMap) textures.add(std.emissiveMap);
    }
  });

  textures.forEach((t) => t.dispose());
  materials.forEach((m) => m.dispose());
  geometries.forEach((g) => g.dispose());
}

function disposeObjectMaterialsOnly(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    const matOrArr = mesh.material;
    const matList = Array.isArray(matOrArr)
      ? matOrArr
      : matOrArr
        ? [matOrArr]
        : [];
    for (const mat of matList) {
      materials.add(mat);
      const std = mat as THREE.MeshStandardMaterial;
      if (std.map) textures.add(std.map);
      if (std.normalMap) textures.add(std.normalMap);
      if (std.roughnessMap) textures.add(std.roughnessMap);
      if (std.metalnessMap) textures.add(std.metalnessMap);
      if (std.emissiveMap) textures.add(std.emissiveMap);
    }
  });

  textures.forEach((t) => t.dispose());
  materials.forEach((m) => m.dispose());
}

function createMixamoKitMaterials(): Record<MixamoRoleKit, MixamoKitMaterials> {
  // Matte broadcast athletic PBR materials reacting smoothly to v2.0 HDR scene.environment
  return {
    homeOutfield: {
      surfaceMat: new THREE.MeshStandardMaterial({
        color: "#0E3B75",
        roughness: 0.68,
        metalness: 0.08,
        envMapIntensity: 0.85,
      }),
      jointsMat: new THREE.MeshStandardMaterial({
        color: "#00A3FF",
        roughness: 0.56,
        metalness: 0.14,
        envMapIntensity: 0.9,
      }),
    },
    awayOutfield: {
      surfaceMat: new THREE.MeshStandardMaterial({
        color: "#F4F4F5",
        roughness: 0.68,
        metalness: 0.05,
        envMapIntensity: 0.82,
      }),
      jointsMat: new THREE.MeshStandardMaterial({
        color: "#27272A",
        roughness: 0.66,
        metalness: 0.1,
        envMapIntensity: 0.85,
      }),
    },
    homeGk: {
      surfaceMat: new THREE.MeshStandardMaterial({
        color: "#10B981",
        roughness: 0.68,
        metalness: 0.08,
        envMapIntensity: 0.85,
      }),
      jointsMat: new THREE.MeshStandardMaterial({
        color: "#064E3B",
        roughness: 0.66,
        metalness: 0.1,
        envMapIntensity: 0.8,
      }),
    },
    awayGk: {
      surfaceMat: new THREE.MeshStandardMaterial({
        color: "#A3E635",
        roughness: 0.68,
        metalness: 0.08,
        envMapIntensity: 0.85,
      }),
      jointsMat: new THREE.MeshStandardMaterial({
        color: "#1F2937",
        roughness: 0.66,
        metalness: 0.1,
        envMapIntensity: 0.8,
      }),
    },
  };
}

function normalizeMixamoClip(
  clipName: MixamoClipName,
  sourceClip: THREE.AnimationClip,
  targetBoneMap: Map<string, string>,
  hipsBone: THREE.Object3D | null
): THREE.AnimationClip {
  const normalizedTracks: THREE.KeyframeTrack[] = [];
  const hipsRestX = hipsBone?.position.x ?? 0;
  const hipsRestY = hipsBone?.position.y ?? 0;
  const hipsRestZ = hipsBone?.position.z ?? 0;

  for (let i = 0; i < sourceClip.tracks.length; i += 1) {
    const srcTrack = sourceClip.tracks[i];
    const dotIdx = srcTrack.name.lastIndexOf(".");
    if (dotIdx <= 0) continue;

    const rawNode = srcTrack.name.slice(0, dotIdx);
    const prop = srcTrack.name.slice(dotIdx + 1);

    // Strip scale tracks cleanly; retain quaternions on all bones + Hips position only
    if (prop === "scale") continue;

    const key = canonicalBoneKey(rawNode);
    const targetNode = targetBoneMap.get(key);
    if (!targetNode) continue;

    const isHips = key === "hips";
    if (prop === "position" && !isHips) {
      continue;
    }

    const cloned = srcTrack.clone();
    cloned.name = `${targetNode}.${prop}`;

    if (prop === "position" && isHips) {
      const vals = cloned.values as Float32Array;
      const refY = vals.length >= 2 ? vals[1] : hipsRestY;
      let yScale = 1.0;
      if (Math.abs(refY) > 1e-4 && Math.abs(hipsRestY) > 1e-4) {
        const ratio = Math.abs(refY) / Math.abs(hipsRestY);
        if (ratio > 8 || ratio < 0.125) {
          yScale = hipsRestY / refY;
        }
      }
      // Lock horizontal X/Z root motion cleanly so character stays anchored on UMDC coordinates
      for (let k = 0; k < vals.length; k += 3) {
        vals[k] = hipsRestX;
        vals[k + 1] = vals[k + 1] * yScale;
        vals[k + 2] = hipsRestZ;
      }
    }

    normalizedTracks.push(cloned);
  }

  return new THREE.AnimationClip(
    clipName,
    sourceClip.duration,
    normalizedTracks
  );
}

async function fetchAndParseFbx(
  loader: FBXLoader,
  url: string
): Promise<THREE.Group | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("text/html")) return null;
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength < 64) return null;
    return loader.parse(buffer, "");
  } catch {
    return null;
  }
}

const MIXAMO_CLIP_ORDER: readonly MixamoClipName[] = [
  "Idle",
  "Jog",
  "Sprint",
  "Kick",
  "Tackle",
];

// Module-level singleton cache so React <StrictMode> double-mounts and route switches
// never re-parse FBX files or dispose shared geometries/clips while players bind.
let cachedMixamoBundlePromise: Promise<MixamoFbxTemplate | null> | null = null;
let cachedMixamoBundle: MixamoFbxTemplate | null = null;

function applyMaxAnisoToBundle(template: MixamoFbxTemplate, maxAniso: number): void {
  if (template.rigKind === "caseB") {
    template.baseScene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh || !m.material) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map && std.map.anisotropy < maxAniso) {
          std.map.anisotropy = maxAniso;
          std.map.needsUpdate = true;
        }
      }
    });
  }
}

export function disposeCachedMixamoFbxBundle(): void {
  if (cachedMixamoBundle) {
    cachedMixamoBundle.dispose();
    cachedMixamoBundle = null;
  }
  cachedMixamoBundlePromise = null;
}

export async function tryLoadMixamoFbxBundle(
  maxAniso = 8
): Promise<MixamoFbxTemplate | null> {
  if (typeof window === "undefined") {
    return null;
  }
  if (cachedMixamoBundle) {
    applyMaxAnisoToBundle(cachedMixamoBundle, maxAniso);
    return cachedMixamoBundle;
  }
  if (cachedMixamoBundlePromise) {
    return cachedMixamoBundlePromise;
  }

  cachedMixamoBundlePromise = loadMixamoFbxBundleUncached(maxAniso).then(
    (bundle) => {
      if (bundle) {
        cachedMixamoBundle = bundle;
      } else {
        cachedMixamoBundlePromise = null;
      }
      return bundle;
    },
    () => {
      cachedMixamoBundlePromise = null;
      return null;
    }
  );
  return cachedMixamoBundlePromise;
}

async function loadMixamoFbxBundleUncached(
  maxAniso = 8
): Promise<MixamoFbxTemplate | null> {

  const loader = new FBXLoader();
  const [idleFbx, jogFbx, sprintFbx, kickFbx, tackleFbx] = await Promise.all([
    fetchAndParseFbx(loader, MIXAMO_MODEL_URLS.Idle),
    fetchAndParseFbx(loader, MIXAMO_MODEL_URLS.Jog),
    fetchAndParseFbx(loader, MIXAMO_MODEL_URLS.Sprint),
    fetchAndParseFbx(loader, MIXAMO_MODEL_URLS.Kick),
    fetchAndParseFbx(loader, MIXAMO_MODEL_URLS.Tackle),
  ]);

  const secondaryGroups: Array<THREE.Group | null> = [
    jogFbx,
    sprintFbx,
    kickFbx,
    tackleFbx,
  ];

  if (!idleFbx) {
    secondaryGroups.forEach((g) => {
      if (g) disposeObjectTreeResources(g);
    });
    return null;
  }

  let hasSkinnedMesh = false;
  let isRobotRig = false;
  const targetBoneMap = new Map<string, string>();
  let hipsBone: THREE.Object3D | null = null;

  idleFbx.traverse((obj) => {
    const skinned = obj as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh) {
      hasSkinnedMesh = true;
      if (/(beta|alpha)_(surface|joints)/i.test(skinned.name)) {
        isRobotRig = true;
      }
    }
    if (obj.name) {
      const key = canonicalBoneKey(obj.name);
      if (key && !targetBoneMap.has(key)) {
        targetBoneMap.set(key, obj.name);
      }
      if (key === "hips" && !hipsBone) {
        hipsBone = obj;
      }
    }
  });

  if (!hasSkinnedMesh) {
    disposeObjectTreeResources(idleFbx);
    secondaryGroups.forEach((g) => {
      if (g) disposeObjectTreeResources(g);
    });
    return null;
  }

  const clips: Partial<Record<MixamoClipName, THREE.AnimationClip>> = {};
  const sources: ReadonlyArray<[MixamoClipName, THREE.Group | null]> = [
    ["Idle", idleFbx],
    ["Jog", jogFbx],
    ["Sprint", sprintFbx],
    ["Kick", kickFbx],
    ["Tackle", tackleFbx],
  ];

  for (const [clipName, srcGroup] of sources) {
    if (!srcGroup || !srcGroup.animations || srcGroup.animations.length === 0) {
      continue;
    }
    clips[clipName] = normalizeMixamoClip(
      clipName,
      srcGroup.animations[0],
      targetBoneMap,
      hipsBone
    );
  }

  // Secondary animation-only FBX trees are immediately disposed once clips are extracted
  secondaryGroups.forEach((g) => {
    if (g) disposeObjectTreeResources(g);
  });

  // Case A (Y-Bot / X-Bot robot): strip original materials & build bone-mounted human footballer kit
  // Case B (human FBX): keep skin/face/hair/boot textures intact (correct SRGBColorSpace)
  const rigKind: "caseA" | "caseB" = isRobotRig ? "caseA" : "caseB";
  if (rigKind === "caseA") {
    disposeObjectMaterialsOnly(idleFbx);
  } else {
    idleFbx.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh || !m.material) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map) {
          std.map.colorSpace = THREE.SRGBColorSpace;
          std.map.anisotropy = maxAniso;
          std.map.needsUpdate = true;
        }
        if ("roughness" in std && typeof std.roughness === "number") {
          std.roughness = Math.max(0.62, std.roughness);
        }
      }
    });
  }

  // Capture exact Mixamo bone local bases & segment lengths BEFORE any clip plays
  const bindSpec = rigKind === "caseA" ? captureMixamoBindSpec(idleFbx) : null;
  const humanKitAssets =
    rigKind === "caseA" ? createMixamoHumanKitAssets(maxAniso) : null;

  // Measure bind-pose height once to scale every player to exactly 1.80m grounded at y = 0.0
  idleFbx.position.set(0, 0, 0);
  idleFbx.rotation.set(0, 0, 0);
  idleFbx.scale.set(1, 1, 1);
  idleFbx.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(idleFbx);
  const sizeY = box.max.y - box.min.y;
  let normalizedScale = 0.01;
  let groundOffsetY = 0;

  if (Number.isFinite(sizeY) && sizeY > 0.05) {
    normalizedScale = TARGET_ATHLETE_HEIGHT_M / sizeY;
    groundOffsetY = -box.min.y * normalizedScale;
  } else {
    const geomBox = new THREE.Box3();
    idleFbx.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) {
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        if (m.geometry.boundingBox) geomBox.union(m.geometry.boundingBox);
      }
    });
    const fallbackH = geomBox.max.y - geomBox.min.y;
    if (Number.isFinite(fallbackH) && fallbackH > 0.05) {
      normalizedScale = TARGET_ATHLETE_HEIGHT_M / fallbackH;
      groundOffsetY = -geomBox.min.y * normalizedScale;
    }
  }

  const kitMaterials = createMixamoKitMaterials();

  const dispose = () => {
    const kits: MixamoRoleKit[] = [
      "homeOutfield",
      "awayOutfield",
      "homeGk",
      "awayGk",
    ];
    for (const k of kits) {
      kitMaterials[k].surfaceMat.dispose();
      kitMaterials[k].jointsMat.dispose();
    }
    humanKitAssets?.dispose();
    disposeObjectTreeResources(idleFbx);
  };

  return {
    rigKind,
    baseScene: idleFbx,
    clips,
    normalizedScale,
    groundOffsetY,
    bindSpec,
    humanKitAssets,
    kitMaterials,
    dispose,
  };
}

export async function tryLoadGlbRig(
  url = "/models/player_rig.glb"
): Promise<GlbRigTemplate | null> {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("text/html")) {
      return null;
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength < 12) {
      return null;
    }
    const magic = new DataView(buffer).getUint32(0, true);
    if (magic !== 0x46546c67) {
      return null;
    }

    const loader = new GLTFLoader();
    return await new Promise<GlbRigTemplate | null>((resolve) => {
      loader.parse(
        buffer,
        "",
        (gltf) => {
          resolve({ scene: gltf.scene, clips: gltf.animations ?? [] });
        },
        () => resolve(null)
      );
    });
  } catch {
    return null;
  }
}

interface PlayerAnimRuntime {
  id: string;
  isGk: boolean;
  jerseyNumber: number;
  kit: MixamoRoleKit;
  phaseOffset: number;
  state: FSMAnimationState;
  stateElapsed: number;
  speed: number;
  smoothedSpeed: number;
  locoClip: "Idle" | "Jog" | "Sprint";
  stridePhase: number;
  locoIntensity: number;
  idleTime: number;
  forwardLean: number;
  bankRoll: number;
  headYaw: number;
  targetYaw: number;
  smoothedYaw: number;
  hasYawInitialized: boolean;
  yawRate: number;
  ballOffsetX: number;
  ballOffsetZ: number;
  hasBallTarget: boolean;
  actionKind: TransientActionKind;
  actionElapsed: number;
  actionDuration: number;
  actionSideSign: number;
  kickCooldown: number;
  rig?: PlayerJointRig;
  fbxMount?: THREE.Group;
  modelClone?: THREE.Object3D;
  skinnedMeshes?: THREE.SkinnedMesh[];
  mountedMeshes?: THREE.Mesh[];
  mixer?: THREE.AnimationMixer;
  actions?: Map<string, THREE.AnimationAction>;
  mixamoActions?: Partial<Record<MixamoClipName, THREE.AnimationAction>>;
  clipWeights: Record<MixamoClipName, number>;
  activeAction?: THREE.AnimationAction;
  activeMixamoClip?: MixamoClipName;
  activeOneShot: "Kick" | "Tackle" | null;
  oneShotRemaining: number;
  oneShotDuration: number;
  sampleBone?: THREE.Object3D | null;
}

const SCRATCH_BONE_WORLD = new THREE.Vector3();

export interface PlayerAnimDebugEntry {
  id: string;
  clip: string;
  locoClip: string;
  activeOneShot: string | null;
  oneShotRemaining: number;
  smoothedSpeed: number;
  rawSpeed: number;
  actionTime: number;
  weightSum: number;
  weights: Record<MixamoClipName, number>;
  rootX: number;
  rootZ: number;
  rootYaw: number;
  boneWorldX: number;
  boneWorldY: number;
  boneWorldZ: number;
  hasMixer: boolean;
}

export class PlayerAnimationController {
  private readonly runtimes = new Map<string, PlayerAnimRuntime>();
  private glbTemplate: GlbRigTemplate | null = null;
  private fbxTemplate: MixamoFbxTemplate | null = null;
  private fbxAttachCallback:
    | ((playerId: string, clonedScene: THREE.Object3D) => void)
    | null = null;
  private fbxCastShadow = true;

  registerProceduralPlayer(
    id: string,
    isGk: boolean,
    kit: MixamoRoleKit,
    jerseyNumber: number,
    phaseOffset: number,
    rig: PlayerJointRig,
    fbxMount?: THREE.Group
  ): void {
    const initialState = isGk
      ? FSMAnimationState.GK_READY
      : FSMAnimationState.IDLE;
    const initialYaw = rig.root.rotation.y;
    const existing = this.runtimes.get(id);
    if (existing) {
      existing.rig = rig;
      existing.fbxMount = fbxMount;
      existing.isGk = isGk;
      existing.kit = kit;
      existing.jerseyNumber = jerseyNumber;
      existing.targetYaw = initialYaw;
      existing.smoothedYaw = initialYaw;
      existing.hasYawInitialized = true;
      if (this.fbxTemplate && !existing.mixer && this.fbxAttachCallback) {
        this.bindFbxToRuntime(existing, this.fbxTemplate, this.fbxAttachCallback);
      }
      return;
    }

    const rt: PlayerAnimRuntime = {
      id,
      isGk,
      jerseyNumber,
      kit,
      phaseOffset,
      state: initialState,
      stateElapsed: 0,
      speed: 0,
      smoothedSpeed: 0,
      locoClip: "Idle",
      stridePhase: phaseOffset,
      locoIntensity: 0,
      idleTime: 0,
      forwardLean: 0.045,
      bankRoll: 0,
      headYaw: 0,
      targetYaw: initialYaw,
      smoothedYaw: initialYaw,
      hasYawInitialized: true,
      yawRate: 0,
      ballOffsetX: 0,
      ballOffsetZ: 1,
      hasBallTarget: false,
      actionKind: "NONE",
      actionElapsed: 0,
      actionDuration: 0.45,
      actionSideSign: 0,
      kickCooldown: 0,
      clipWeights: { Idle: 1, Jog: 0, Sprint: 0, Kick: 0, Tackle: 0 },
      activeOneShot: null,
      oneShotRemaining: 0,
      oneShotDuration: 0,
      sampleBone: null,
      rig,
      fbxMount,
    };
    this.runtimes.set(id, rt);

    if (this.fbxTemplate && this.fbxAttachCallback) {
      this.bindFbxToRuntime(rt, this.fbxTemplate, this.fbxAttachCallback);
    }
  }

  unregisterPlayer(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    if (rt.mixer) {
      rt.mixer.stopAllAction();
      if (rt.modelClone) {
        rt.mixer.uncacheRoot(rt.modelClone);
      }
    }
    this.runtimes.delete(id);
  }

  private bindFbxToRuntime(
    rt: PlayerAnimRuntime,
    template: MixamoFbxTemplate,
    attachTarget: (playerId: string, clonedScene: THREE.Object3D) => void
  ): void {
    if (rt.mixer) {
      rt.mixer.stopAllAction();
      if (rt.modelClone) {
        rt.mixer.uncacheRoot(rt.modelClone);
      }
    }

    const cloned = SkeletonUtils.clone(template.baseScene);
    cloned.scale.setScalar(template.normalizedScale);
    cloned.position.set(0, template.groundOffsetY, 0);
    cloned.rotation.set(0, 0, 0);

    const kitMats = template.kitMaterials[rt.kit];
    const skinnedMeshes: THREE.SkinnedMesh[] = [];
    let mountedMeshes: THREE.Mesh[] = [];

    if (
      template.rigKind === "caseA" &&
      template.bindSpec &&
      template.humanKitAssets
    ) {
      // Case A (Y-Bot / X-Bot robot): hide robotic SkinnedMeshes completely & drive human meshes on Mixamo bones
      cloned.traverse((obj) => {
        const skinned = obj as THREE.SkinnedMesh;
        if (skinned.isSkinnedMesh) {
          skinned.visible = false;
          skinned.castShadow = false;
          skinned.receiveShadow = false;
          skinned.frustumCulled = false;
        }
      });
      mountedMeshes = attachHumanFootballerToMixamoClone(
        cloned,
        template.bindSpec,
        template.humanKitAssets,
        rt.id,
        rt.jerseyNumber,
        rt.kit,
        rt.isGk,
        this.fbxCastShadow
      );
    } else {
      // Case B (human FBX): keep skin/face/hair/boot textures intact; tint only jersey/shorts materials
      cloned.traverse((obj) => {
        const skinned = obj as THREE.SkinnedMesh;
        if (!skinned.isSkinnedMesh) return;
        const lowerName = skinned.name.toLowerCase();
        if (/(shirt|jersey|torso|top|kit)/i.test(lowerName)) {
          skinned.material = kitMats.surfaceMat;
        } else if (/(short|pant)/i.test(lowerName)) {
          skinned.material = kitMats.jointsMat;
        }
        skinned.frustumCulled = false;
        skinned.castShadow = this.fbxCastShadow;
        skinned.receiveShadow = false;
        skinnedMeshes.push(skinned);
      });
    }

    const mixer = new THREE.AnimationMixer(cloned);
    const mixamoActions: Partial<Record<MixamoClipName, THREE.AnimationAction>> =
      {};
    for (let i = 0; i < MIXAMO_CLIP_ORDER.length; i += 1) {
      const name = MIXAMO_CLIP_ORDER[i];
      const clip = template.clips[name];
      if (!clip) continue;
      const action = mixer.clipAction(clip);
      if (name === "Kick" || name === "Tackle") {
        action.setLoop(THREE.LoopOnce, 1);
      } else {
        action.setLoop(THREE.LoopRepeat, Infinity);
      }
      action.clampWhenFinished = false;
      action.enabled = true;
      action.paused = false;
      mixamoActions[name] = action;
    }

    // Grab a moving extremity bone (right foot / hand / hips) for zero-alloc animation telemetry
    let sampleBone: THREE.Object3D | null = null;
    cloned.traverse((obj) => {
      if (!sampleBone && canonicalBoneKey(obj.name) === "rightfoot") {
        sampleBone = obj;
      }
    });

    rt.modelClone = cloned;
    rt.skinnedMeshes = skinnedMeshes;
    rt.mountedMeshes = mountedMeshes;
    rt.mixer = mixer;
    rt.mixamoActions = mixamoActions;
    rt.activeAction = undefined;
    rt.activeMixamoClip = undefined;
    rt.activeOneShot = null;
    rt.oneShotRemaining = 0;
    rt.oneShotDuration = 0;
    rt.sampleBone = sampleBone;

    attachTarget(rt.id, cloned);

    rt.smoothedSpeed = Math.max(0, rt.speed);
    const startClip = this.resolveInitialLocoClip(rt.state, rt.smoothedSpeed);
    rt.locoClip = startClip;
    this.snapMixamoWeights(rt, startClip, true);
    mixer.update(0);
  }

  attachMixamoFbxTemplate(
    template: MixamoFbxTemplate,
    castShadow: boolean,
    attachTarget: (playerId: string, clonedScene: THREE.Object3D) => void
  ): void {
    this.fbxTemplate = template;
    this.fbxCastShadow = castShadow;
    this.fbxAttachCallback = attachTarget;
    this.runtimes.forEach((rt) => {
      if (!rt.mixer) {
        this.bindFbxToRuntime(rt, template, attachTarget);
      }
    });
  }

  setFbxCastShadow(castShadow: boolean): void {
    this.fbxCastShadow = castShadow;
    this.runtimes.forEach((rt) => {
      if (rt.skinnedMeshes) {
        for (let i = 0; i < rt.skinnedMeshes.length; i += 1) {
          rt.skinnedMeshes[i].castShadow = castShadow;
        }
      }
      if (rt.mountedMeshes) {
        for (let i = 0; i < rt.mountedMeshes.length; i += 1) {
          rt.mountedMeshes[i].castShadow = castShadow;
        }
      }
    });
  }

  attachGlbTemplate(
    template: GlbRigTemplate,
    attachTarget: (playerId: string, clonedScene: THREE.Object3D) => void
  ): void {
    if (this.fbxTemplate) return;
    this.glbTemplate = template;
    this.runtimes.forEach((rt) => {
      if (rt.mixer) return;
      const cloned = SkeletonUtils.clone(template.scene);
      const mixer = new THREE.AnimationMixer(cloned);
      const actions = new Map<string, THREE.AnimationAction>();
      template.clips.forEach((clip) => {
        actions.set(clip.name.toUpperCase(), mixer.clipAction(clip));
      });
      rt.modelClone = cloned;
      rt.mixer = mixer;
      rt.actions = actions;
      attachTarget(rt.id, cloned);
      this.triggerGlbClip(rt, rt.state);
    });
  }

  setPlayerState(
    playerId: string,
    nextState: FSMAnimationState,
    speed = 0
  ): void {
    const rt = this.runtimes.get(playerId);
    if (!rt) return;
    rt.speed = speed;
    rt.smoothedSpeed = speed;
    if (rt.rig) {
      rt.targetYaw = rt.rig.root.rotation.y;
      rt.smoothedYaw = rt.targetYaw;
      rt.hasYawInitialized = true;
    }
    rt.hasBallTarget = false;
    rt.actionKind = "NONE";
    if (rt.state === nextState) return;
    rt.state = nextState;
    rt.stateElapsed = 0;
    if (rt.mixer && rt.mixamoActions) {
      if (
        nextState === FSMAnimationState.PASS ||
        nextState === FSMAnimationState.SHOOT
      ) {
        this.startMixamoOneShot(rt, "Kick", 0);
      } else if (nextState === FSMAnimationState.TACKLE) {
        this.startMixamoOneShot(rt, "Tackle", 0);
      } else {
        rt.activeOneShot = null;
        rt.oneShotRemaining = 0;
        const loco = this.resolveInitialLocoClip(
          nextState,
          resolveEffectiveSpeed(nextState, speed)
        );
        rt.locoClip = loco;
        this.snapMixamoWeights(rt, loco, false);
        rt.mixer.update(0);
      }
    } else if (rt.mixer && rt.actions) {
      this.triggerGlbClip(rt, nextState);
    }
  }

  setPlayerMotion(
    playerId: string,
    nextState: FSMAnimationState,
    speed: number,
    targetYaw: number,
    ballDx: number,
    ballDz: number,
    hasBallTarget: boolean,
    snapOrientation = false
  ): void {
    const rt = this.runtimes.get(playerId);
    if (!rt) return;

    rt.speed = speed;
    rt.targetYaw = targetYaw;
    rt.ballOffsetX = ballDx;
    rt.ballOffsetZ = ballDz;
    rt.hasBallTarget = hasBallTarget;

    if (snapOrientation || !rt.hasYawInitialized) {
      rt.smoothedYaw = targetYaw;
      rt.yawRate = 0;
      rt.bankRoll = 0;
      rt.hasYawInitialized = true;
      if (rt.rig) {
        rt.rig.root.rotation.y = targetYaw;
      }
    }

    if (rt.state !== nextState) {
      if (
        (nextState === FSMAnimationState.PASS ||
          nextState === FSMAnimationState.SHOOT) &&
        rt.kickCooldown <= 0
      ) {
        this.triggerAction(
          playerId,
          nextState === FSMAnimationState.SHOOT ? "SHOT" : "PASS",
          0.45,
          1
        );
      } else if (nextState === FSMAnimationState.TACKLE) {
        this.triggerAction(playerId, "TACKLE", 0.52, 1);
      } else if (nextState === FSMAnimationState.SAVE && rt.isGk) {
        const localLeft =
          ballDx * Math.cos(rt.smoothedYaw) - ballDz * Math.sin(rt.smoothedYaw);
        this.triggerAction(playerId, "GK_REACT", 0.65, localLeft);
      }

      rt.state = nextState;
      rt.stateElapsed = 0;
      if (rt.mixer && rt.actions && !rt.mixamoActions) {
        this.triggerGlbClip(rt, nextState);
      }
    }
  }

  triggerAction(
    playerId: string,
    kind: Exclude<TransientActionKind, "NONE">,
    duration = 0.45,
    sideSign = 0,
    initialElapsed = 0
  ): void {
    const rt = this.runtimes.get(playerId);
    if (!rt) return;

    if (kind === "PASS" || kind === "SHOT") {
      if (rt.kickCooldown > 0 && initialElapsed <= 0) {
        return;
      }
      rt.kickCooldown = 0.42;
    } else if (kind === "GK_REACT") {
      if (rt.actionKind === "GK_REACT" && initialElapsed <= 0) {
        rt.actionSideSign = sideSign;
        return;
      }
      if (rt.kickCooldown > 0 && initialElapsed <= 0) {
        return;
      }
      rt.kickCooldown = 0.55;
    }

    rt.actionKind = kind;
    rt.actionElapsed = Math.max(0, Math.min(duration, initialElapsed));
    rt.actionDuration = Math.max(0.1, duration);
    rt.actionSideSign = sideSign;

    if (rt.mixer && rt.mixamoActions) {
      if (kind === "PASS" || kind === "SHOT") {
        this.startMixamoOneShot(rt, "Kick", initialElapsed);
      } else if (kind === "TACKLE") {
        this.startMixamoOneShot(rt, "Tackle", initialElapsed);
      }
    }
  }

  resetTransientActions(): void {
    this.runtimes.forEach((rt) => {
      rt.actionKind = "NONE";
      rt.actionElapsed = 0;
      rt.kickCooldown = 0;
      rt.yawRate = 0;
      rt.bankRoll = 0;
      rt.headYaw = 0;
      rt.locoIntensity = 0;
      rt.forwardLean = 0.045;
      rt.hasYawInitialized = false;
      rt.activeOneShot = null;
      rt.oneShotRemaining = 0;
      rt.oneShotDuration = 0;

      if (rt.mixer && rt.mixamoActions) {
        rt.smoothedSpeed = Math.max(0, rt.speed);
        const loco = this.resolveInitialLocoClip(
          rt.state,
          rt.smoothedSpeed
        );
        rt.locoClip = loco;
        this.snapMixamoWeights(rt, loco, false);
        rt.mixer.update(0);
        if (rt.fbxMount) {
          rt.fbxMount.rotation.set(0, 0, 0);
        }
      }
    });
  }

  private resolveInitialLocoClip(
    state: FSMAnimationState,
    effSpeed: number
  ): "Idle" | "Jog" | "Sprint" {
    if (effSpeed > 4.6 || (state === FSMAnimationState.SPRINT && effSpeed > 0.55)) {
      return "Sprint";
    }
    if (effSpeed > 0.55) {
      return "Jog";
    }
    return "Idle";
  }

  private resolveMixamoLocomotionWithHysteresis(
    rt: PlayerAnimRuntime,
    smoothedSpeed: number
  ): "Idle" | "Jog" | "Sprint" {
    let next = rt.locoClip;
    if (next === "Idle") {
      if (smoothedSpeed > 4.6) next = "Sprint";
      else if (smoothedSpeed > 0.55) next = "Jog";
    } else if (next === "Jog") {
      if (smoothedSpeed > 4.6) next = "Sprint";
      else if (smoothedSpeed < 0.3) next = "Idle";
    } else {
      if (smoothedSpeed < 0.3) next = "Idle";
      else if (smoothedSpeed < 3.8) next = "Jog";
    }
    rt.locoClip = next;
    return next;
  }

  private snapMixamoWeights(
    rt: PlayerAnimRuntime,
    targetClip: MixamoClipName,
    staggerPhase: boolean
  ): void {
    const actions = rt.mixamoActions;
    if (!actions) return;

    const resolvedTarget: MixamoClipName = actions[targetClip]
      ? targetClip
      : actions.Idle
        ? "Idle"
        : targetClip;

    let activeSum = 0;
    for (let i = 0; i < MIXAMO_CLIP_ORDER.length; i += 1) {
      const name = MIXAMO_CLIP_ORDER[i];
      const action = actions[name];
      if (!action) {
        rt.clipWeights[name] = 0;
        continue;
      }
      const isLoop = name === "Idle" || name === "Jog" || name === "Sprint";
      const w = name === resolvedTarget ? 1 : 0;
      rt.clipWeights[name] = w;
      action.enabled = true;
      action.paused = false;
      action.setEffectiveWeight(w);
      if (isLoop) {
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.clampWhenFinished = false;
        if (!action.isRunning()) {
          action.reset();
          if (staggerPhase) {
            const dur = action.getClip().duration;
            if (dur > 0.1) {
              action.time = (rt.phaseOffset / TAU) * dur;
            }
          }
          action.play();
        }
      } else if (w === 0) {
        action.setEffectiveWeight(0);
      }
      activeSum += w;
    }

    if (activeSum < 1e-4 && actions.Idle) {
      rt.clipWeights.Idle = 1;
      actions.Idle.enabled = true;
      actions.Idle.paused = false;
      actions.Idle.setEffectiveWeight(1);
      if (!actions.Idle.isRunning()) actions.Idle.play();
      rt.activeAction = actions.Idle;
      rt.activeMixamoClip = "Idle";
      return;
    }

    rt.activeAction = actions[resolvedTarget] ?? actions.Idle;
    rt.activeMixamoClip = resolvedTarget;
  }

  private startMixamoOneShot(
    rt: PlayerAnimRuntime,
    clipName: "Kick" | "Tackle",
    initialElapsed = 0
  ): void {
    const actions = rt.mixamoActions;
    if (!actions) return;
    const nextAction = actions[clipName];
    if (!nextAction) return;

    const rawDur = nextAction.getClip().duration || 0.65;
    // Hard-cap one-shot duration at min(clip.duration, 0.85s) so locomotion can never lock
    const playDur = Math.max(0.2, Math.min(rawDur, 0.85));
    const clampedInit = Math.max(0, Math.min(playDur, initialElapsed));

    nextAction.enabled = true;
    nextAction.paused = false;
    nextAction.setLoop(THREE.LoopOnce, 1);
    nextAction.clampWhenFinished = false;
    nextAction.reset();
    nextAction.setEffectiveTimeScale(1.0);
    if (clampedInit > 0) {
      nextAction.time = Math.min(rawDur, clampedInit);
    }
    nextAction.play();

    rt.activeOneShot = clipName;
    rt.oneShotDuration = playDur;
    rt.oneShotRemaining = Math.max(0, playDur - clampedInit);
    rt.activeAction = nextAction;
    rt.activeMixamoClip = clipName;
  }

  private triggerGlbClip(
    rt: PlayerAnimRuntime,
    nextState: FSMAnimationState
  ): void {
    if (!rt.actions) return;
    const nextAction =
      rt.actions.get(nextState) ?? rt.actions.get(FSMAnimationState.IDLE);
    if (!nextAction || nextAction === rt.activeAction) return;

    nextAction.reset();
    nextAction.play();
    if (rt.activeAction) {
      rt.activeAction.crossFadeTo(nextAction, 0.18, true);
    }
    rt.activeAction = nextAction;
  }

  update(dt: number, elapsed: number): void {
    this.updatePlayback(dt, dt, elapsed, false);
  }

  updatePlayback(
    matchDt: number,
    idleDt: number,
    matchClock: number,
    snapPose: boolean
  ): void {
    // PlayersLayer passes min(rawDelta, 0.05) * playbackSpeed when playing, 0 when paused
    const mDt = Math.min(Math.max(matchDt, 0), 0.12);
    const iDt = Math.min(Math.max(idleDt, 0), 0.05);
    const blendLambda = 18;

    this.runtimes.forEach((rt) => {
      const effSpeed = resolveEffectiveSpeed(rt.state, rt.speed);

      if (mDt > 0) {
        rt.stateElapsed += mDt;
        if (rt.kickCooldown > 0) {
          rt.kickCooldown = Math.max(0, rt.kickCooldown - mDt);
        }
        if (rt.actionKind !== "NONE") {
          rt.actionElapsed += mDt;
          if (rt.actionElapsed >= rt.actionDuration) {
            rt.actionKind = "NONE";
            rt.actionElapsed = 0;
          }
        }
      }

      // Path A: Deterministic weight-damped Mixamo FBX AnimationMixer (zero allocs, no crossFadeTo deadlocks)
      if (rt.mixer && rt.mixamoActions) {
        const actions = rt.mixamoActions;
        const rawSpeed = Math.max(0, rt.speed);

        if (snapPose) {
          rt.smoothedSpeed = rawSpeed;
          rt.smoothedYaw = rt.targetYaw;
          rt.hasYawInitialized = true;
          rt.yawRate = 0;
          rt.bankRoll = 0;
          rt.forwardLean = 0;
          if (rt.rig) {
            rt.rig.root.rotation.y = rt.smoothedYaw;
          }
        } else if (mDt > 0) {
          rt.smoothedSpeed = THREE.MathUtils.damp(
            rt.smoothedSpeed,
            rawSpeed,
            10,
            mDt
          );
          if (rt.rig) {
            const prevYaw = rt.smoothedYaw;
            const yawDiff = wrapAngleRad(rt.targetYaw - prevYaw);
            rt.smoothedYaw = wrapAngleRad(
              prevYaw + yawDiff * (1 - Math.exp(-14 * mDt))
            );
            rt.rig.root.rotation.y = rt.smoothedYaw;

            const instYawRate = THREE.MathUtils.clamp(
              wrapAngleRad(rt.smoothedYaw - prevYaw) / Math.max(mDt, 1e-4),
              -5.0,
              5.0
            );
            rt.yawRate = dampValue(rt.yawRate, instYawRate, 10, mDt);
            const bankScale = smoothstep(0.6, 4.5, rt.smoothedSpeed);
            const targetBank = THREE.MathUtils.clamp(
              -rt.yawRate * 0.08 * bankScale,
              -0.14,
              0.14
            );
            rt.bankRoll = dampValue(rt.bankRoll, targetBank, 11, mDt);

            const targetExtraLean =
              rt.smoothedSpeed > 4.4
                ? smoothstep(4.4, 7.6, rt.smoothedSpeed) * 0.1
                : 0;
            rt.forwardLean = dampValue(rt.forwardLean, targetExtraLean, 9.5, mDt);
          }
        } else if (rt.rig) {
          rt.rig.root.rotation.y = rt.smoothedYaw;
        }

        if (rt.fbxMount) {
          rt.fbxMount.rotation.x = rt.forwardLean;
          rt.fbxMount.rotation.z = rt.bankRoll;
        }

        // Explicit countdown guarantees Kick / Tackle one-shots can never lock locomotion
        if (rt.activeOneShot) {
          if (mDt > 0) {
            rt.oneShotRemaining -= mDt;
          }
          if (rt.oneShotRemaining <= 0) {
            rt.oneShotRemaining = 0;
            rt.activeOneShot = null;
          }
        }

        const locoTarget = snapPose
          ? this.resolveInitialLocoClip(rt.state, rt.smoothedSpeed)
          : this.resolveMixamoLocomotionWithHysteresis(rt, rt.smoothedSpeed);
        if (snapPose) {
          rt.locoClip = locoTarget;
        }

        const desiredClip: MixamoClipName = rt.activeOneShot ?? locoTarget;
        const targetClip: MixamoClipName = actions[desiredClip]
          ? desiredClip
          : "Idle";

        if (snapPose) {
          this.snapMixamoWeights(rt, targetClip, false);
        } else {
          // Damp every clip weight deterministically and normalize active weights to sum to 1.0
          let weightSum = 0;
          for (let i = 0; i < MIXAMO_CLIP_ORDER.length; i += 1) {
            const name = MIXAMO_CLIP_ORDER[i];
            const action = actions[name];
            if (!action) {
              rt.clipWeights[name] = 0;
              continue;
            }
            const nextW =
              mDt > 0
                ? THREE.MathUtils.damp(
                    rt.clipWeights[name],
                    name === targetClip ? 1 : 0,
                    11,
                    mDt
                  )
                : rt.clipWeights[name];
            rt.clipWeights[name] = nextW < 1e-4 ? 0 : nextW;
            weightSum += rt.clipWeights[name];
          }

          if (weightSum < 1e-4) {
            rt.clipWeights[actions[targetClip] ? targetClip : "Idle"] = 1;
            weightSum = 1;
          }

          const invSum = 1 / weightSum;
          for (let i = 0; i < MIXAMO_CLIP_ORDER.length; i += 1) {
            const name = MIXAMO_CLIP_ORDER[i];
            const action = actions[name];
            if (!action) continue;

            const normW = rt.clipWeights[name] * invSum;
            rt.clipWeights[name] = normW;
            action.enabled = true;
            action.setEffectiveWeight(normW);
            if (normW > 0.001) {
              action.paused = false;
              const isLoop =
                name === "Idle" || name === "Jog" || name === "Sprint";
              if (isLoop && !action.isRunning()) {
                action.play();
              }
            }

            // Velocity-matched timeScale on locomotion clips so boots never skate across the turf
            if (name === "Jog") {
              const spd = rt.smoothedSpeed > 0.1 ? rt.smoothedSpeed : 3.2;
              action.setEffectiveTimeScale(
                THREE.MathUtils.clamp(spd / 3.2, 0.55, 1.85)
              );
            } else if (name === "Sprint") {
              const spd = rt.smoothedSpeed > 0.1 ? rt.smoothedSpeed : 6.5;
              action.setEffectiveTimeScale(
                THREE.MathUtils.clamp(spd / 6.5, 0.65, 1.75)
              );
            } else {
              action.setEffectiveTimeScale(1.0);
            }
          }

          rt.activeMixamoClip = targetClip;
          rt.activeAction = actions[targetClip] ?? actions.Idle;
        }

        // Unconditional mixer update every frame (0 when paused)
        rt.mixer.update(mDt);
        return;
      }

      // Path B: Optional GLB mixer
      if (rt.mixer) {
        if (
          rt.activeAction &&
          (rt.state === FSMAnimationState.JOG ||
            rt.state === FSMAnimationState.SPRINT ||
            rt.state === FSMAnimationState.DRIBBLE)
        ) {
          const refSpeed = rt.state === FSMAnimationState.SPRINT ? 7.5 : 4.2;
          const activeSpeed = rt.speed > 0.1 ? rt.speed : refSpeed;
          rt.activeAction.setEffectiveTimeScale(
            Math.max(0.5, Math.min(2.0, activeSpeed / refSpeed))
          );
        } else if (rt.activeAction) {
          rt.activeAction.setEffectiveTimeScale(1.0);
        }
        if (mDt > 0) {
          rt.mixer.update(mDt);
        }
        return;
      }

      // Path C: Procedural fallback athlete kinematics
      const rig = rt.rig;
      if (!rig) return;

      const jogR = smoothstep(0.4, 4.5, effSpeed);
      const sprintR = Math.max(
        rt.state === FSMAnimationState.SPRINT && effSpeed > 0.4 ? 0.72 : 0,
        smoothstep(4.5, 7.6, effSpeed)
      );

      const isNonGaitState =
        (rt.state === FSMAnimationState.GK_READY ||
          rt.state === FSMAnimationState.GK_DIVE_LEFT ||
          rt.state === FSMAnimationState.GK_DIVE_RIGHT ||
          rt.state === FSMAnimationState.SAVE ||
          rt.state === FSMAnimationState.CELEBRATE ||
          rt.state === FSMAnimationState.STUMBLE ||
          rt.state === FSMAnimationState.HEADER ||
          rt.state === FSMAnimationState.TACKLE) &&
        effSpeed < 0.65;

      const targetLoco = isNonGaitState ? 0 : smoothstep(0.22, 0.75, effSpeed);
      const targetLean =
        effSpeed < 0.4
          ? 0.045
          : THREE.MathUtils.lerp(0.055, 0.145, jogR) +
            sprintR * (MAX_FORWARD_LEAN_RAD - 0.145);

      if (snapPose) {
        rt.smoothedYaw = rt.targetYaw;
        rt.hasYawInitialized = true;
        rig.root.rotation.y = rt.smoothedYaw;
        rt.yawRate = 0;
        rt.bankRoll = 0;
        rt.forwardLean = targetLean;
        rt.locoIntensity = targetLoco;
        rt.stridePhase =
          (rt.phaseOffset + matchClock * Math.max(effSpeed, 0.6) * 2.35) % TAU;
      } else if (mDt > 0) {
        const prevYaw = rt.smoothedYaw;
        const yawDiff = wrapAngleRad(rt.targetYaw - prevYaw);
        rt.smoothedYaw = wrapAngleRad(
          prevYaw + yawDiff * (1 - Math.exp(-14 * mDt))
        );
        rig.root.rotation.y = rt.smoothedYaw;

        const instYawRate = THREE.MathUtils.clamp(
          wrapAngleRad(rt.smoothedYaw - prevYaw) / Math.max(mDt, 1e-4),
          -5.0,
          5.0
        );
        rt.yawRate = dampValue(rt.yawRate, instYawRate, 10, mDt);

        const speedBankScale = smoothstep(0.6, 4.5, effSpeed);
        const targetBank = THREE.MathUtils.clamp(
          -rt.yawRate * 0.09 * speedBankScale,
          -MAX_TURN_BANK_RAD,
          MAX_TURN_BANK_RAD
        );
        rt.bankRoll = dampValue(rt.bankRoll, targetBank, 11, mDt);
        rt.forwardLean = dampValue(rt.forwardLean, targetLean, 9.5, mDt);
        rt.locoIntensity = dampValue(rt.locoIntensity, targetLoco, 12, mDt);

        if (effSpeed >= 0.35 && !isNonGaitState) {
          const strideRadPerMeter = 2.65 - 0.08 * Math.min(effSpeed, 8.5);
          rt.stridePhase =
            (rt.stridePhase + effSpeed * strideRadPerMeter * mDt) % TAU;
        }
      }

      const isStationaryIdle =
        effSpeed < 0.4 &&
        rt.actionKind === "NONE" &&
        (rt.state === FSMAnimationState.IDLE ||
          rt.state === FSMAnimationState.GK_READY);
      if (mDt > 0 || isStationaryIdle) {
        rt.idleTime += mDt > 0 ? mDt : iDt;
      }

      if (snapPose || mDt > 0) {
        const headDt = snapPose ? 1.0 : mDt;
        if (rt.hasBallTarget) {
          const worldBallYaw = Math.atan2(rt.ballOffsetX, rt.ballOffsetZ);
          const relYaw = wrapAngleRad(worldBallYaw - rt.smoothedYaw);
          const sprintWeight = 1 - smoothstep(4.8, 7.6, effSpeed) * 0.55;
          const clampedTarget =
            THREE.MathUtils.clamp(
              relYaw,
              -MAX_HEAD_BALL_YAW_RAD,
              MAX_HEAD_BALL_YAW_RAD
            ) * sprintWeight;
          rt.headYaw = dampValue(rt.headYaw, clampedTarget, 8.5, headDt);
        } else {
          rt.headYaw = dampValue(rt.headYaw, 0, 8.5, headDt);
        }
      }

      const hasActionOverlay = rt.actionKind !== "NONE";
      computeLocomotionBasePose(
        rt.state,
        effSpeed,
        rt.stridePhase,
        rt.locoIntensity,
        rt.idleTime,
        rt.stateElapsed,
        rt.phaseOffset,
        rt.forwardLean,
        rt.bankRoll,
        rt.headYaw,
        hasActionOverlay
      );

      if (hasActionOverlay) {
        const p = THREE.MathUtils.clamp(
          rt.actionElapsed / Math.max(rt.actionDuration, 1e-4),
          0,
          1
        );
        const env = smoothstep(0, 0.08, p) * (1 - smoothstep(0.76, 1.0, p));

        if (rt.actionKind === "PASS" || rt.actionKind === "SHOT") {
          computeKickOverlayPose(
            ACTION_POSE,
            rt.actionKind === "SHOT",
            p,
            rt.headYaw
          );
          blendPoseInPlace(SCRATCH_POSE, ACTION_POSE, env);
        } else if (rt.actionKind === "TACKLE") {
          computeTackleOverlayPose(ACTION_POSE, rt.actionElapsed, rt.headYaw);
          blendPoseInPlace(SCRATCH_POSE, ACTION_POSE, env);
        } else if (rt.actionKind === "GK_REACT") {
          computeGkReactOverlayPose(
            ACTION_POSE,
            rt.actionSideSign,
            p,
            rt.headYaw
          );
          blendPoseInPlace(SCRATCH_POSE, ACTION_POSE, env);
        }
      }

      const jointDt = snapPose
        ? 1.0
        : mDt > 0
          ? Math.max(mDt, iDt * 0.35)
          : isStationaryIdle
            ? iDt
            : 0;
      if (jointDt <= 0) return;

      rig.bodyPivot.position.y = dampValue(
        rig.bodyPivot.position.y,
        SCRATCH_POSE.bodyY,
        blendLambda,
        jointDt
      );
      rig.bodyPivot.rotation.x = dampValue(
        rig.bodyPivot.rotation.x,
        SCRATCH_POSE.bodyRotX,
        blendLambda,
        jointDt
      );
      rig.bodyPivot.rotation.z = dampValue(
        rig.bodyPivot.rotation.z,
        SCRATCH_POSE.bodyRotZ,
        blendLambda,
        jointDt
      );

      rig.torso.rotation.x = dampValue(
        rig.torso.rotation.x,
        SCRATCH_POSE.torsoRotX,
        blendLambda,
        jointDt
      );
      rig.torso.rotation.y = dampValue(
        rig.torso.rotation.y,
        SCRATCH_POSE.torsoRotY,
        blendLambda,
        jointDt
      );
      rig.torso.rotation.z = dampValue(
        rig.torso.rotation.z,
        SCRATCH_POSE.torsoRotZ,
        blendLambda,
        jointDt
      );

      rig.head.rotation.x = dampValue(
        rig.head.rotation.x,
        SCRATCH_POSE.headRotX,
        blendLambda,
        jointDt
      );
      rig.head.rotation.y = dampValue(
        rig.head.rotation.y,
        SCRATCH_POSE.headRotY,
        blendLambda,
        jointDt
      );

      rig.leftShoulder.rotation.x = dampValue(
        rig.leftShoulder.rotation.x,
        SCRATCH_POSE.lShoulderX,
        blendLambda,
        jointDt
      );
      rig.leftShoulder.rotation.z = dampValue(
        rig.leftShoulder.rotation.z,
        SCRATCH_POSE.lShoulderZ,
        blendLambda,
        jointDt
      );
      rig.rightShoulder.rotation.x = dampValue(
        rig.rightShoulder.rotation.x,
        SCRATCH_POSE.rShoulderX,
        blendLambda,
        jointDt
      );
      rig.rightShoulder.rotation.z = dampValue(
        rig.rightShoulder.rotation.z,
        SCRATCH_POSE.rShoulderZ,
        blendLambda,
        jointDt
      );

      rig.leftElbow.rotation.x = dampValue(
        rig.leftElbow.rotation.x,
        SCRATCH_POSE.lElbowX,
        blendLambda,
        jointDt
      );
      rig.rightElbow.rotation.x = dampValue(
        rig.rightElbow.rotation.x,
        SCRATCH_POSE.rElbowX,
        blendLambda,
        jointDt
      );

      rig.leftHip.rotation.x = dampValue(
        rig.leftHip.rotation.x,
        SCRATCH_POSE.lHipX,
        blendLambda,
        jointDt
      );
      rig.leftHip.rotation.z = dampValue(
        rig.leftHip.rotation.z,
        SCRATCH_POSE.lHipZ,
        blendLambda,
        jointDt
      );
      rig.rightHip.rotation.x = dampValue(
        rig.rightHip.rotation.x,
        SCRATCH_POSE.rHipX,
        blendLambda,
        jointDt
      );
      rig.rightHip.rotation.z = dampValue(
        rig.rightHip.rotation.z,
        SCRATCH_POSE.rHipZ,
        blendLambda,
        jointDt
      );

      rig.leftKnee.rotation.x = dampValue(
        rig.leftKnee.rotation.x,
        SCRATCH_POSE.lKneeX,
        blendLambda,
        jointDt
      );
      rig.rightKnee.rotation.x = dampValue(
        rig.rightKnee.rotation.x,
        SCRATCH_POSE.rKneeX,
        blendLambda,
        jointDt
      );
    });
  }

  hasMixamoFbxRig(): boolean {
    return this.fbxTemplate !== null;
  }

  hasGlbRig(): boolean {
    return this.glbTemplate !== null;
  }

  getPlayerState(playerId: string): FSMAnimationState | undefined {
    return this.runtimes.get(playerId)?.state;
  }

  getDebugMotionSnapshot(): PlayerAnimDebugEntry[] {
    const out: PlayerAnimDebugEntry[] = [];
    this.runtimes.forEach((rt) => {
      const weights: Record<MixamoClipName, number> = {
        Idle: rt.clipWeights.Idle,
        Jog: rt.clipWeights.Jog,
        Sprint: rt.clipWeights.Sprint,
        Kick: rt.clipWeights.Kick,
        Tackle: rt.clipWeights.Tackle,
      };
      const weightSum =
        weights.Idle +
        weights.Jog +
        weights.Sprint +
        weights.Kick +
        weights.Tackle;
      let bx = 0;
      let by = 0;
      let bz = 0;
      if (rt.sampleBone) {
        rt.sampleBone.getWorldPosition(SCRATCH_BONE_WORLD);
        bx = SCRATCH_BONE_WORLD.x;
        by = SCRATCH_BONE_WORLD.y;
        bz = SCRATCH_BONE_WORLD.z;
      }
      out.push({
        id: rt.id,
        clip: rt.activeMixamoClip ?? rt.state,
        locoClip: rt.locoClip,
        activeOneShot: rt.activeOneShot,
        oneShotRemaining: rt.oneShotRemaining,
        smoothedSpeed: rt.smoothedSpeed,
        rawSpeed: rt.speed,
        actionTime: rt.activeAction?.time ?? 0,
        weightSum,
        weights,
        rootX: rt.rig?.root.position.x ?? 0,
        rootZ: rt.rig?.root.position.z ?? 0,
        rootYaw: rt.rig?.root.rotation.y ?? 0,
        boneWorldX: bx,
        boneWorldY: by,
        boneWorldZ: bz,
        hasMixer: Boolean(rt.mixer),
      });
    });
    return out;
  }

  dispose(): void {
    this.runtimes.forEach((rt) => {
      if (rt.mixer) {
        rt.mixer.stopAllAction();
        if (rt.modelClone) {
          rt.mixer.uncacheRoot(rt.modelClone);
        }
      }
      if (rt.fbxMount) {
        rt.fbxMount.clear();
        rt.fbxMount.visible = false;
      }
      if (rt.rig) {
        rt.rig.bodyPivot.visible = true;
      }
    });
    this.runtimes.clear();
    // Never dispose cachedMixamoBundle here so React <StrictMode> double-mounts
    // and route switches reuse the parsed FBX template without GPU races.
    this.fbxTemplate = null;
    this.fbxAttachCallback = null;
    this.glbTemplate = null;
  }
}
