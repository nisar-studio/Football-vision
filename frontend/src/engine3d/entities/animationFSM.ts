import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { AnimationState } from "../../types/matchContract";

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
const MAX_FORWARD_LEAN_RAD = THREE.MathUtils.degToRad(16);
const MAX_TURN_BANK_RAD = THREE.MathUtils.degToRad(10);
const MAX_HEAD_BALL_YAW_RAD = THREE.MathUtils.degToRad(35);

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

/**
 * 2-segment knee flexion across the running gait cycle:
 * - sinLeg > 0: trailing push-off (near straight extension ~0.06 rad)
 * - cosLeg < 0: recovery swing forward under hip (peak heel tuck up to ~1.4 rad)
 * - sinLeg < 0: forward stride reach (soft landing bend)
 * - cosLeg > 0: midstance ground support (weight-bearing cushion)
 */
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

  // Idle ready stance with subtle breathing & weight shift (never frozen T-pose)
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

  // Velocity-synced continuous stride biomechanics (Jog 0.4-4.5 m/s, Sprint > 4.5 m/s)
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

  // Elbows bend ~35-50 deg during jog (-0.61 to -0.87 rad) and ~80-95 deg during sprint (-1.40 to -1.66 rad)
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

/**
 * 0.45s procedural kick cycle:
 * - 0.00..0.34: Left plant leg bends & anchors; right kicking leg draws back + torso opens
 * - 0.34..0.68: Explosive swing through with knee snap & opposite arm balance reach
 * - 0.68..1.00: Smooth follow-through & recovery back into running stride
 */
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

  // Plant leg (left) stabilizes slightly outward & bent
  out.lHipX = -0.16;
  out.lHipZ = 0.1;
  out.lKneeX = 0.26;

  // Kicking leg (right) draws back then whips through with knee snap
  out.rHipX = hipSwing;
  out.rHipZ = -0.05;
  out.rKneeX = kneeSnap;

  // Opposite left arm extends wide for balance; right arm tucks dynamically
  out.lShoulderX = -0.4 + hipSwing * 0.38;
  out.lShoulderZ = -(isShot ? 0.68 : 0.48);
  out.rShoulderX = 0.24 - hipSwing * 0.32;
  out.rShoulderZ = 0.28;
  out.lElbowX = -0.38;
  out.rElbowX = -0.56;
}

/** Grounded low defensive lunge/tackle stance (cleats stay near turf y = 0). */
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

/** Reactive goalkeeper crouch/reach or dive lean toward the shot's Z coordinate. */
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
    // Positive sideSign => shot to GK's left (+X), requiring negative bodyRotZ tilt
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
    // Low central crouch & wide padded-glove reach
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

  // When a timed match kick/tackle/GK reaction overlay is active, base pose holds underlying locomotion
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
    // Check GLB binary magic header ('glTF' = 0x46546C67 little-endian)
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
  phaseOffset: number;
  state: FSMAnimationState;
  stateElapsed: number;
  speed: number;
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
  glbClone?: THREE.Object3D;
  mixer?: THREE.AnimationMixer;
  actions?: Map<string, THREE.AnimationAction>;
  activeAction?: THREE.AnimationAction;
}

export class PlayerAnimationController {
  private readonly runtimes = new Map<string, PlayerAnimRuntime>();
  private glbTemplate: GlbRigTemplate | null = null;

  registerProceduralPlayer(
    id: string,
    isGk: boolean,
    phaseOffset: number,
    rig: PlayerJointRig
  ): void {
    const initialState = isGk
      ? FSMAnimationState.GK_READY
      : FSMAnimationState.IDLE;
    const initialYaw = rig.root.rotation.y;
    const existing = this.runtimes.get(id);
    if (existing) {
      existing.rig = rig;
      existing.isGk = isGk;
      existing.targetYaw = initialYaw;
      existing.smoothedYaw = initialYaw;
      existing.hasYawInitialized = true;
      return;
    }
    this.runtimes.set(id, {
      id,
      isGk,
      phaseOffset,
      state: initialState,
      stateElapsed: 0,
      speed: 0,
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
      rig,
    });
  }

  unregisterPlayer(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    if (rt.mixer) {
      rt.mixer.stopAllAction();
      if (rt.glbClone) {
        rt.mixer.uncacheRoot(rt.glbClone);
      }
    }
    this.runtimes.delete(id);
  }

  attachGlbTemplate(
    template: GlbRigTemplate,
    attachTarget: (playerId: string, clonedScene: THREE.Object3D) => void
  ): void {
    this.glbTemplate = template;
    this.runtimes.forEach((rt) => {
      if (rt.mixer) return;
      const cloned = SkeletonUtils.clone(template.scene);
      const mixer = new THREE.AnimationMixer(cloned);
      const actions = new Map<string, THREE.AnimationAction>();
      template.clips.forEach((clip) => {
        actions.set(clip.name.toUpperCase(), mixer.clipAction(clip));
      });
      rt.glbClone = cloned;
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
    if (rt.mixer && rt.actions) {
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
      // Auto-trigger finite timed action overlay when simulation frame enters PASS/SHOOT/TACKLE/SAVE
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
      if (rt.mixer && rt.actions) {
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
      rt.kickCooldown = 0.35;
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
    });
  }

  private triggerGlbClip(
    rt: PlayerAnimRuntime,
    nextState: FSMAnimationState
  ): void {
    if (!rt.actions) return;
    const nextAction =
      rt.actions.get(nextState) ??
      rt.actions.get(FSMAnimationState.IDLE);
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
    const mDt = Math.min(Math.max(matchDt, 0), 0.05);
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
          (rt.phaseOffset +
            matchClock * Math.max(effSpeed, 0.6) * 2.35) %
          TAU;
      } else if (mDt > 0) {
        // Smoothed root yaw & turn banking inward (+yawRate turn left => -bodyRotZ lean left)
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

      // Gentle breathing clock continues smoothly when paused ONLY for stationary idle/GK players
      const isStationaryIdle =
        effSpeed < 0.4 &&
        rt.actionKind === "NONE" &&
        (rt.state === FSMAnimationState.IDLE ||
          rt.state === FSMAnimationState.GK_READY);
      if (mDt > 0 || isStationaryIdle) {
        rt.idleTime += mDt > 0 ? mDt : iDt;
      }

      // Ball-aware head tracking (clamped +-35 deg, weighted higher when jogging/standing)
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
        const env =
          smoothstep(0, 0.08, p) * (1 - smoothstep(0.76, 1.0, p));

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

      // Freeze runners/kickers cleanly on pause (jointDt = 0), while stationary idle breathes smoothly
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

  hasGlbRig(): boolean {
    return this.glbTemplate !== null;
  }

  getPlayerState(playerId: string): FSMAnimationState | undefined {
    return this.runtimes.get(playerId)?.state;
  }

  dispose(): void {
    this.runtimes.forEach((rt) => {
      if (rt.mixer) {
        rt.mixer.stopAllAction();
        if (rt.glbClone) {
          rt.mixer.uncacheRoot(rt.glbClone);
        }
      }
    });
    this.runtimes.clear();
    this.glbTemplate = null;
  }
}
