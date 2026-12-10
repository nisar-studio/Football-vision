import { useEffect, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import gsap from "gsap";
import {
  CameraPreset,
  usePlaybackStore,
} from "../../store/usePlaybackStore";

interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
}

export const CAMERA_POSES: Record<CameraPreset, CameraPose> = {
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

export function CameraDirector() {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const posTweenRef = useRef<gsap.core.Tween | null>(null);
  const targetTweenRef = useRef<gsap.core.Tween | null>(null);
  const hasPlayedIntroRef = useRef(false);

  const { camera } = useThree();
  const cameraPreset = usePlaybackStore((state) => state.cameraPreset);
  const presetTrigger = usePlaybackStore((state) => state.presetTrigger);
  const setActivePresetLabel = usePlaybackStore(
    (state) => state.setActivePresetLabel
  );
  const lastHandledTriggerRef = useRef(presetTrigger);

  const killActiveTweens = () => {
    posTweenRef.current?.kill();
    targetTweenRef.current?.kill();
    posTweenRef.current = null;
    targetTweenRef.current = null;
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
    // Disable damping during tweening so OrbitControls.update() does not inject residual inertia
    controls.enableDamping = false;

    posTweenRef.current = gsap.to(camera.position, {
      x: pose.position[0],
      y: pose.position[1],
      z: pose.position[2],
      duration,
      ease,
      onUpdate: () => controls.update(),
      onComplete: () => {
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera]);

  // Smooth transition whenever the user explicitly selects a camera preset
  useEffect(() => {
    if (
      !hasPlayedIntroRef.current ||
      presetTrigger === lastHandledTriggerRef.current
    ) {
      return;
    }
    lastHandledTriggerRef.current = presetTrigger;
    const targetPose = CAMERA_POSES[cameraPreset];
    animateToPose(targetPose, 1.05, "power3.out");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetTrigger]);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.07}
      minDistance={12}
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
