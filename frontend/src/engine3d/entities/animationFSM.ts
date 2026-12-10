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

// Pre-allocated scratch pose reused across all 22 players inside useFrame (zero GC)
const SCRATCH_POSE: TargetPose = {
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

function resetScratchPose(): void {
  SCRATCH_POSE.bodyY = 0;
  SCRATCH_POSE.bodyRotX = 0;
  SCRATCH_POSE.bodyRotZ = 0;
  SCRATCH_POSE.torsoRotX = 0;
  SCRATCH_POSE.torsoRotY = 0;
  SCRATCH_POSE.torsoRotZ = 0;
  SCRATCH_POSE.headRotX = 0;
  SCRATCH_POSE.headRotY = 0;
  SCRATCH_POSE.lShoulderX = 0;
  SCRATCH_POSE.lShoulderZ = -0.08;
  SCRATCH_POSE.rShoulderX = 0;
  SCRATCH_POSE.rShoulderZ = 0.08;
  SCRATCH_POSE.lElbowX = -0.18;
  SCRATCH_POSE.rElbowX = -0.18;
  SCRATCH_POSE.lHipX = 0;
  SCRATCH_POSE.lHipZ = 0;
  SCRATCH_POSE.rHipX = 0;
  SCRATCH_POSE.rHipZ = 0;
  SCRATCH_POSE.lKneeX = 0;
  SCRATCH_POSE.rKneeX = 0;
}

function dampValue(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function computeProceduralPose(
  state: FSMAnimationState,
  speed: number,
  elapsed: number,
  stateElapsed: number,
  phaseOffset: number
): void {
  resetScratchPose();
  const t = elapsed + phaseOffset;

  switch (state) {
    case FSMAnimationState.IDLE: {
      const breath = Math.sin(t * 2.1);
      const sway = Math.sin(t * 0.95);
      SCRATCH_POSE.bodyY = breath * 0.008 + 0.004;
      SCRATCH_POSE.torsoRotX = 0.04 + breath * 0.025;
      SCRATCH_POSE.torsoRotZ = sway * 0.02;
      SCRATCH_POSE.headRotY = Math.sin(t * 0.7) * 0.07;
      SCRATCH_POSE.lShoulderZ = -0.1 - breath * 0.015;
      SCRATCH_POSE.rShoulderZ = 0.1 + breath * 0.015;
      SCRATCH_POSE.lShoulderX = -0.05;
      SCRATCH_POSE.rShoulderX = -0.05;
      SCRATCH_POSE.lElbowX = -0.22;
      SCRATCH_POSE.rElbowX = -0.22;
      SCRATCH_POSE.lHipX = -0.03;
      SCRATCH_POSE.rHipX = -0.03;
      SCRATCH_POSE.lKneeX = 0.06;
      SCRATCH_POSE.rKneeX = 0.06;
      break;
    }

    case FSMAnimationState.GK_READY: {
      const bounce = Math.abs(Math.sin(t * 4.2));
      SCRATCH_POSE.bodyY = -0.05 + bounce * 0.025;
      SCRATCH_POSE.torsoRotX = 0.24;
      SCRATCH_POSE.headRotX = -0.14;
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
      break;
    }

    case FSMAnimationState.WALK:
    case FSMAnimationState.JOG:
    case FSMAnimationState.DRIBBLE:
    case FSMAnimationState.SPRINT: {
      const isSprint = state === FSMAnimationState.SPRINT;
      const isWalk = state === FSMAnimationState.WALK;
      const effSpeed =
        speed > 0.1 ? speed : isSprint ? 7.6 : isWalk ? 1.8 : 4.2;
      const strideFreq = Math.min(13.5, Math.max(4.0, effSpeed * 1.55));
      const phase = t * strideFreq;
      const sinP = Math.sin(phase);
      const cosP = Math.cos(phase);

      const legAmp = isSprint ? 0.88 : isWalk ? 0.36 : 0.58;
      const armAmp = isSprint ? 0.95 : isWalk ? 0.28 : 0.56;
      const kneeAmp = isSprint ? 1.15 : isWalk ? 0.45 : 0.82;
      const bobAmp = isSprint ? 0.095 : isWalk ? 0.025 : 0.06;

      SCRATCH_POSE.bodyY = Math.abs(sinP) * bobAmp;
      SCRATCH_POSE.torsoRotX = isSprint ? 0.3 : isWalk ? 0.06 : 0.16;
      SCRATCH_POSE.torsoRotY = -sinP * (isSprint ? 0.16 : 0.08);
      SCRATCH_POSE.headRotX = -SCRATCH_POSE.torsoRotX * 0.55;

      SCRATCH_POSE.lHipX = sinP * legAmp;
      SCRATCH_POSE.rHipX = -sinP * legAmp;
      SCRATCH_POSE.lKneeX = Math.max(0.08, -cosP * kneeAmp + 0.22);
      SCRATCH_POSE.rKneeX = Math.max(0.08, cosP * kneeAmp + 0.22);

      SCRATCH_POSE.lShoulderX = -sinP * armAmp;
      SCRATCH_POSE.rShoulderX = sinP * armAmp;
      SCRATCH_POSE.lShoulderZ = -0.14;
      SCRATCH_POSE.rShoulderZ = 0.14;
      SCRATCH_POSE.lElbowX = isSprint ? -1.35 : -0.75;
      SCRATCH_POSE.rElbowX = isSprint ? -1.35 : -0.75;
      break;
    }

    case FSMAnimationState.PASS:
    case FSMAnimationState.SHOOT: {
      const isShoot = state === FSMAnimationState.SHOOT;
      const cycleDur = isShoot ? 0.85 : 0.65;
      const p = (stateElapsed % cycleDur) / cycleDur;
      // 0..0.38 windup backswing, 0.38..0.68 explosive kick forward, 0.68..1.0 follow-through recover
      let swing = 0;
      if (p < 0.38) {
        swing = Math.sin((p / 0.38) * (Math.PI / 2)) * (isShoot ? 0.95 : 0.58);
      } else if (p < 0.68) {
        const k = (p - 0.38) / 0.3;
        swing =
          (isShoot ? 0.95 : 0.58) * (1 - k) +
          (isShoot ? -1.2 : -0.78) * k;
      } else {
        const k = (p - 0.68) / 0.32;
        swing = (isShoot ? -1.2 : -0.78) * (1 - k);
      }

      SCRATCH_POSE.bodyY = Math.max(0, Math.sin(p * Math.PI) * 0.05);
      SCRATCH_POSE.torsoRotX = isShoot ? 0.18 - swing * 0.16 : 0.12;
      SCRATCH_POSE.torsoRotY = swing * (isShoot ? 0.38 : 0.22);
      SCRATCH_POSE.torsoRotZ = isShoot ? 0.16 : 0.08;
      SCRATCH_POSE.lHipX = -0.14;
      SCRATCH_POSE.lKneeX = 0.28;
      SCRATCH_POSE.rHipX = swing;
      SCRATCH_POSE.rKneeX = swing > 0 ? 0.95 * swing : 0.15;
      SCRATCH_POSE.lShoulderX = -0.35 + swing * 0.45;
      SCRATCH_POSE.lShoulderZ = -0.45;
      SCRATCH_POSE.rShoulderX = 0.2 - swing * 0.35;
      SCRATCH_POSE.rShoulderZ = 0.26;
      SCRATCH_POSE.lElbowX = -0.45;
      SCRATCH_POSE.rElbowX = -0.55;
      break;
    }

    case FSMAnimationState.TACKLE: {
      const slidePulse = Math.sin(stateElapsed * 3.0) * 0.04;
      SCRATCH_POSE.bodyY = 0.26;
      SCRATCH_POSE.bodyRotX = -0.96 + slidePulse;
      SCRATCH_POSE.torsoRotX = 0.18;
      SCRATCH_POSE.headRotX = 0.45;
      SCRATCH_POSE.rHipX = -0.52;
      SCRATCH_POSE.rKneeX = 0.08;
      SCRATCH_POSE.lHipX = -0.12;
      SCRATCH_POSE.lKneeX = 1.25;
      SCRATCH_POSE.lShoulderZ = -0.65;
      SCRATCH_POSE.rShoulderZ = 0.55;
      SCRATCH_POSE.lShoulderX = 0.25;
      SCRATCH_POSE.rShoulderX = -0.35;
      SCRATCH_POSE.lElbowX = -0.35;
      SCRATCH_POSE.rElbowX = -0.5;
      break;
    }

    case FSMAnimationState.STUMBLE: {
      const wobble = Math.sin(t * 7.5);
      SCRATCH_POSE.bodyY = 0.02;
      SCRATCH_POSE.bodyRotX = 0.18 + Math.abs(wobble) * 0.12;
      SCRATCH_POSE.torsoRotX = 0.26;
      SCRATCH_POSE.torsoRotZ = wobble * 0.24;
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
      const dir = state === FSMAnimationState.GK_DIVE_RIGHT ? 1 : -1;
      const cycle = (stateElapsed % 1.4) / 1.4;
      const arc = Math.sin(Math.min(1, cycle * 1.4) * Math.PI);
      SCRATCH_POSE.bodyY = 0.38 + arc * 0.48;
      SCRATCH_POSE.bodyRotZ = dir * (1.28 + arc * 0.16);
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
    const existing = this.runtimes.get(id);
    if (existing) {
      existing.rig = rig;
      existing.isGk = isGk;
      return;
    }
    this.runtimes.set(id, {
      id,
      isGk,
      phaseOffset,
      state: initialState,
      stateElapsed: 0,
      speed: 0,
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
    if (rt.state === nextState) return;
    rt.state = nextState;
    rt.stateElapsed = 0;
    if (rt.mixer && rt.actions) {
      this.triggerGlbClip(rt, nextState);
    }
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
    const clampedDt = Math.min(dt, 0.05);
    const blendLambda = 16;

    this.runtimes.forEach((rt) => {
      rt.stateElapsed += clampedDt;

      if (rt.mixer) {
        if (
          rt.activeAction &&
          (rt.state === FSMAnimationState.JOG ||
            rt.state === FSMAnimationState.SPRINT)
        ) {
          const refSpeed = rt.state === FSMAnimationState.SPRINT ? 7.5 : 4.2;
          const activeSpeed = rt.speed > 0.1 ? rt.speed : refSpeed;
          rt.activeAction.setEffectiveTimeScale(
            Math.max(0.5, Math.min(2.0, activeSpeed / refSpeed))
          );
        } else if (rt.activeAction) {
          rt.activeAction.setEffectiveTimeScale(1.0);
        }
        rt.mixer.update(clampedDt);
        return;
      }

      const rig = rt.rig;
      if (!rig) return;

      computeProceduralPose(
        rt.state,
        rt.speed,
        elapsed,
        rt.stateElapsed,
        rt.phaseOffset
      );

      rig.bodyPivot.position.y = dampValue(
        rig.bodyPivot.position.y,
        SCRATCH_POSE.bodyY,
        blendLambda,
        clampedDt
      );
      rig.bodyPivot.rotation.x = dampValue(
        rig.bodyPivot.rotation.x,
        SCRATCH_POSE.bodyRotX,
        blendLambda,
        clampedDt
      );
      rig.bodyPivot.rotation.z = dampValue(
        rig.bodyPivot.rotation.z,
        SCRATCH_POSE.bodyRotZ,
        blendLambda,
        clampedDt
      );

      rig.torso.rotation.x = dampValue(
        rig.torso.rotation.x,
        SCRATCH_POSE.torsoRotX,
        blendLambda,
        clampedDt
      );
      rig.torso.rotation.y = dampValue(
        rig.torso.rotation.y,
        SCRATCH_POSE.torsoRotY,
        blendLambda,
        clampedDt
      );
      rig.torso.rotation.z = dampValue(
        rig.torso.rotation.z,
        SCRATCH_POSE.torsoRotZ,
        blendLambda,
        clampedDt
      );

      rig.head.rotation.x = dampValue(
        rig.head.rotation.x,
        SCRATCH_POSE.headRotX,
        blendLambda,
        clampedDt
      );
      rig.head.rotation.y = dampValue(
        rig.head.rotation.y,
        SCRATCH_POSE.headRotY,
        blendLambda,
        clampedDt
      );

      rig.leftShoulder.rotation.x = dampValue(
        rig.leftShoulder.rotation.x,
        SCRATCH_POSE.lShoulderX,
        blendLambda,
        clampedDt
      );
      rig.leftShoulder.rotation.z = dampValue(
        rig.leftShoulder.rotation.z,
        SCRATCH_POSE.lShoulderZ,
        blendLambda,
        clampedDt
      );
      rig.rightShoulder.rotation.x = dampValue(
        rig.rightShoulder.rotation.x,
        SCRATCH_POSE.rShoulderX,
        blendLambda,
        clampedDt
      );
      rig.rightShoulder.rotation.z = dampValue(
        rig.rightShoulder.rotation.z,
        SCRATCH_POSE.rShoulderZ,
        blendLambda,
        clampedDt
      );

      rig.leftElbow.rotation.x = dampValue(
        rig.leftElbow.rotation.x,
        SCRATCH_POSE.lElbowX,
        blendLambda,
        clampedDt
      );
      rig.rightElbow.rotation.x = dampValue(
        rig.rightElbow.rotation.x,
        SCRATCH_POSE.rElbowX,
        blendLambda,
        clampedDt
      );

      rig.leftHip.rotation.x = dampValue(
        rig.leftHip.rotation.x,
        SCRATCH_POSE.lHipX,
        blendLambda,
        clampedDt
      );
      rig.leftHip.rotation.z = dampValue(
        rig.leftHip.rotation.z,
        SCRATCH_POSE.lHipZ,
        blendLambda,
        clampedDt
      );
      rig.rightHip.rotation.x = dampValue(
        rig.rightHip.rotation.x,
        SCRATCH_POSE.rHipX,
        blendLambda,
        clampedDt
      );
      rig.rightHip.rotation.z = dampValue(
        rig.rightHip.rotation.z,
        SCRATCH_POSE.rHipZ,
        blendLambda,
        clampedDt
      );

      rig.leftKnee.rotation.x = dampValue(
        rig.leftKnee.rotation.x,
        SCRATCH_POSE.lKneeX,
        blendLambda,
        clampedDt
      );
      rig.rightKnee.rotation.x = dampValue(
        rig.rightKnee.rotation.x,
        SCRATCH_POSE.rKneeX,
        blendLambda,
        clampedDt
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
