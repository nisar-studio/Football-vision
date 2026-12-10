import { create } from "zustand";
import { FSMAnimationState } from "../engine3d/entities/animationFSM";

export const CameraPreset = {
  INTRO: "INTRO",
  BROADCAST: "BROADCAST",
  TACTICAL_TOP: "TACTICAL_TOP",
  TOUCHLINE_VAR: "TOUCHLINE_VAR",
  GOAL_END: "GOAL_END",
  PLAYER_FOLLOW: "PLAYER_FOLLOW",
} as const;

export type CameraPreset = (typeof CameraPreset)[keyof typeof CameraPreset];

export const GraphicsQuality = {
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
} as const;

export type GraphicsQuality =
  (typeof GraphicsQuality)[keyof typeof GraphicsQuality];

interface PlaybackState {
  cameraPreset: CameraPreset;
  presetTrigger: number;
  graphicsQuality: GraphicsQuality;
  showJerseyBadges: boolean;
  animTestMode: boolean;
  testPlayerId: string;
  testAnimState: FSMAnimationState;
  setCameraPreset: (preset: CameraPreset) => void;
  setActivePresetLabel: (preset: CameraPreset) => void;
  setGraphicsQuality: (quality: GraphicsQuality) => void;
  toggleJerseyBadges: () => void;
  toggleAnimTestMode: () => void;
  setTestPlayerId: (playerId: string) => void;
  setTestAnimState: (state: FSMAnimationState) => void;
}

export const usePlaybackStore = create<PlaybackState>((set) => ({
  cameraPreset: CameraPreset.INTRO,
  presetTrigger: 0,
  graphicsQuality: GraphicsQuality.HIGH,
  showJerseyBadges: true,
  animTestMode: false,
  testPlayerId: "away-9",
  testAnimState: FSMAnimationState.IDLE,

  setCameraPreset: (cameraPreset) =>
    set((state) => ({
      cameraPreset,
      presetTrigger: state.presetTrigger + 1,
    })),

  setActivePresetLabel: (cameraPreset) => set({ cameraPreset }),

  setGraphicsQuality: (graphicsQuality) => set({ graphicsQuality }),

  toggleJerseyBadges: () =>
    set((state) => ({ showJerseyBadges: !state.showJerseyBadges })),

  toggleAnimTestMode: () =>
    set((state) => ({ animTestMode: !state.animTestMode })),

  setTestPlayerId: (testPlayerId) => set({ testPlayerId }),

  setTestAnimState: (testAnimState) => set({ testAnimState }),
}));
