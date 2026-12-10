import { create } from "zustand";

export const CameraPreset = {
  INTRO: "INTRO",
  BROADCAST: "BROADCAST",
  TACTICAL_TOP: "TACTICAL_TOP",
  TOUCHLINE_VAR: "TOUCHLINE_VAR",
  GOAL_END: "GOAL_END",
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
  setCameraPreset: (preset: CameraPreset) => void;
  setActivePresetLabel: (preset: CameraPreset) => void;
  setGraphicsQuality: (quality: GraphicsQuality) => void;
  toggleJerseyBadges: () => void;
}

export const usePlaybackStore = create<PlaybackState>((set) => ({
  cameraPreset: CameraPreset.INTRO,
  presetTrigger: 0,
  graphicsQuality: GraphicsQuality.HIGH,
  showJerseyBadges: true,

  setCameraPreset: (cameraPreset) =>
    set((state) => ({
      cameraPreset,
      presetTrigger: state.presetTrigger + 1,
    })),

  setActivePresetLabel: (cameraPreset) => set({ cameraPreset }),

  setGraphicsQuality: (graphicsQuality) => set({ graphicsQuality }),

  toggleJerseyBadges: () =>
    set((state) => ({ showJerseyBadges: !state.showJerseyBadges })),
}));
