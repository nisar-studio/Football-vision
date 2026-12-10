import { type RefObject, useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import gsap from "gsap";
import * as THREE from "three";
import {
  CameraPreset,
  usePlaybackStore,
} from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import type { PlayersLayerHandle } from "../entities/PlayersLayer";

interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
}

export const CAMERA_POSES: Record<
  Exclude<CameraPreset, "PLAYER_FOLLOW">,
  CameraPose
> = {
  [CameraPreset.INTRO]: {
    position: [-42, 62, 70],
    target: [-6, 0, 0],
  },
  [CameraPreset.BROADCAST]: {
    position: [0, 56, 66],
    target: [0, 0, 0],
  },
  [CameraPreset.TACTICAL_TOP]: {
    position: [0, 96, 5.2],
    target: [0, 0, 0],
  },
  [CameraPreset.TOUCHLINE_VAR]: {
    position: [24, 9.5, 40.5],
    target: [36, 1.2, 0],
  },
  [CameraPreset.GOAL_END]: {
    position: [-59.2, 13.5, 0],
    target: [0, 1.0, 0],
  },
};

function computeFollowPose(playerPos: THREE.Vector3): CameraPose {
  const dx = playerPos.x < 0 ? 7.5 : -7.5;
  const dy = 5.4;
  const dz = playerPos.z > 20 ? -11.5 : 11.5;
  return {
    position: [playerPos.x + dx, dy, playerPos.z + dz],
    target: [playerPos.x, 1.15, playerPos.z],
  };
}

// Pre-allocated scratch vectors for zero-GC PLAYER_FOLLOW delta tracking
const SCRATCH_PLAYER_POS = new THREE.Vector3();
const SCRATCH_FOLLOW_DELTA = new THREE.Vector3();

export interface CameraDirectorProps {
  playersLayerRef?: RefObject<PlayersLayerHandle | null>;
}

export function CameraDirector({ playersLayerRef }: CameraDirectorProps) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const posTweenRef = useRef<gsap.core.Tween | null>(null);
  const targetTweenRef = useRef<gsap.core.Tween | null>(null);
  const hasPlayedIntroRef = useRef(false);
  const isTweeningRef = useRef(false);
  const lastTrackedPosRef = useRef(new THREE.Vector3());
  const hasTrackedPosRef = useRef(false);

  const { camera } = useThree();
  const cameraPreset = usePlaybackStore((state) => state.cameraPreset);
  const presetTrigger = usePlaybackStore((state) => state.presetTrigger);
  const setActivePresetLabel = usePlaybackStore(
    (state) => state.setActivePresetLabel
  );
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const lastHandledTriggerRef = useRef(presetTrigger);

  const killActiveTweens = () => {
    posTweenRef.current?.kill();
    targetTweenRef.current?.kill();
    posTweenRef.current = null;
    targetTweenRef.current = null;
    isTweeningRef.current = false;
    if (controlsRef.current) {
      controlsRef.current.enableDamping = true;
    }
  };

  const animateToPose = (
    pose: CameraPose,
    duration: number,
    ease: string,
    onComplete?: () => void
  ) => {
    const controls = controlsRef.current;
    if (!controls) return;

    killActiveTweens();
    isTweeningRef.current = true;
    controls.enableDamping = false;

    posTweenRef.current = gsap.to(camera.position, {
      x: pose.position[0],
      y: pose.position[1],
      z: pose.position[2],
      duration,
      ease,
      onUpdate: () => controls.update(),
      onComplete: () => {
        isTweeningRef.current = false;
        controls.enableDamping = true;
        controls.update();
        onComplete?.();
      },
    });

    targetTweenRef.current = gsap.to(controls.target, {
      x: pose.target[0],
      y: pose.target[1],
      z: pose.target[2],
      duration,
      ease,
      onUpdate: () => controls.update(),
    });
  };

  // Cinematic 2.5s INTRO -> BROADCAST sweep on /arena mount
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;

    const introPose = CAMERA_POSES[CameraPreset.INTRO];
    camera.position.set(
      introPose.position[0],
      introPose.position[1],
      introPose.position[2]
    );
    controls.target.set(
      introPose.target[0],
      introPose.target[1],
      introPose.target[2]
    );
    controls.update();

    hasPlayedIntroRef.current = true;
    setActivePresetLabel(CameraPreset.BROADCAST);
    animateToPose(
      CAMERA_POSES[CameraPreset.BROADCAST],
      2.5,
      "power2.inOut"
    );

    return () => {
      hasPlayedIntroRef.current = false;
      posTweenRef.current?.kill();
      targetTweenRef.current?.kill();
      posTweenRef.current = null;
      targetTweenRef.current = null;
      isTweeningRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera]);

  // Smooth transition whenever the user selects a camera preset or toggles PLAYER_FOLLOW
  useEffect(() => {
    if (
      !hasPlayedIntroRef.current ||
      presetTrigger === lastHandledTriggerRef.current
    ) {
      return;
    }
    lastHandledTriggerRef.current = presetTrigger;

    if (cameraPreset === CameraPreset.PLAYER_FOLLOW) {
      if (!selectedPlayerId) {
        setActivePresetLabel(CameraPreset.BROADCAST);
        return;
      }
      const group = playersLayerRef?.current?.getPlayerGroup(selectedPlayerId);
      if (group) {
        lastTrackedPosRef.current.copy(group.position);
        hasTrackedPosRef.current = true;
        animateToPose(computeFollowPose(group.position), 0.85, "power3.out");
      }
      return;
    }

    hasTrackedPosRef.current = false;
    const targetPose = CAMERA_POSES[cameraPreset];
    animateToPose(targetPose, 1.05, "power3.out");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetTrigger]);

  // Follow newly selected player if already locked in PLAYER_FOLLOW, or unlock if deselected
  useEffect(() => {
    if (cameraPreset !== CameraPreset.PLAYER_FOLLOW) {
      hasTrackedPosRef.current = false;
      return;
    }
    if (!selectedPlayerId) {
      hasTrackedPosRef.current = false;
      setActivePresetLabel(CameraPreset.BROADCAST);
      return;
    }
    const group = playersLayerRef?.current?.getPlayerGroup(selectedPlayerId);
    if (group) {
      lastTrackedPosRef.current.copy(group.position);
      hasTrackedPosRef.current = true;
      animateToPose(computeFollowPose(group.position), 0.85, "power3.out");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPlayerId]);

  // Follow player's world delta while preserving user's manual OrbitControls angle & zoom
  useFrame(() => {
    if (
      cameraPreset !== CameraPreset.PLAYER_FOLLOW ||
      !selectedPlayerId ||
      isTweeningRef.current
    ) {
      return;
    }
    const controls = controlsRef.current;
    const group = playersLayerRef?.current?.getPlayerGroup(selectedPlayerId);
    if (!controls || !group) return;

    SCRATCH_PLAYER_POS.copy(group.position);
    if (!hasTrackedPosRef.current) {
      lastTrackedPosRef.current.copy(SCRATCH_PLAYER_POS);
      hasTrackedPosRef.current = true;
      return;
    }

    SCRATCH_FOLLOW_DELTA.subVectors(
      SCRATCH_PLAYER_POS,
      lastTrackedPosRef.current
    );
    if (SCRATCH_FOLLOW_DELTA.lengthSq() > 1e-8) {
      camera.position.add(SCRATCH_FOLLOW_DELTA);
      controls.target.add(SCRATCH_FOLLOW_DELTA);
      lastTrackedPosRef.current.copy(SCRATCH_PLAYER_POS);
      controls.update();
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.07}
      minDistance={6}
      maxDistance={150}
      minPolarAngle={0.04}
      maxPolarAngle={Math.PI / 2 - 0.04}
      onStart={killActiveTweens}
      onChange={() => {
        const controls = controlsRef.current;
        if (!controls) return;
        if (controls.target.y < 0) {
          controls.target.y = 0;
        }
        if (camera.position.y < 0.8) {
          camera.position.y = 0.8;
        }
      }}
    />
  );
}
