import { create } from "zustand";
import { FSMAnimationState } from "../engine3d/entities/animationFSM";
import {
  getMatchDetail,
  getMatchEvents,
  getMatchFrames,
  listMatches,
  simulateMatch,
} from "../services/apiClient";
import type {
  MatchDetailResponse,
  MatchEvent,
  MatchSummary,
  SimulateMatchRequest,
} from "../types/matchContract";
import { frameBuffer, sampleInterpolatedFrame } from "./frameBuffer";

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

export type PlaybackSpeed = 0.25 | 0.5 | 1 | 2;

export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [0.25, 0.5, 1, 2];

/**
 * Mutable 60Hz animation clock updated inside R3F useFrame without triggering
 * 60Hz React re-renders. UI state (`currentTime`) syncs at ~10Hz or on seek.
 */
export const playbackClockRef = {
  current: 0,
  lastUiSyncWallMs: 0,
  seekVersion: 0,
};

let activeLoadAbortController: AbortController | null = null;

interface PlaybackState {
  // Camera & visualization controls
  cameraPreset: CameraPreset;
  presetTrigger: number;
  graphicsQuality: GraphicsQuality;
  showJerseyBadges: boolean;
  animTestMode: boolean;
  testPlayerId: string;
  testAnimState: FSMAnimationState;

  // Match simulation & chunked playback controls
  activeMatchId: string | null;
  matchList: MatchSummary[];
  activeMatchDetail: MatchDetailResponse | null;
  matchEvents: MatchEvent[];
  isPlaying: boolean;
  playbackSpeed: PlaybackSpeed;
  currentTime: number;
  durationSeconds: number;
  loadedChunksCount: number;
  totalChunks: number;
  isLoadingMatch: boolean;
  isSimulating: boolean;
  playbackError: string | null;

  // Camera & test actions
  setCameraPreset: (preset: CameraPreset) => void;
  setActivePresetLabel: (preset: CameraPreset) => void;
  setGraphicsQuality: (quality: GraphicsQuality) => void;
  toggleJerseyBadges: () => void;
  toggleAnimTestMode: () => void;
  setTestPlayerId: (playerId: string) => void;
  setTestAnimState: (state: FSMAnimationState) => void;

  // Playback & simulation actions
  seekTo: (seconds: number) => void;
  togglePlay: () => void;
  setIsPlaying: (playing: boolean) => void;
  setPlaybackSpeed: (speed: PlaybackSpeed) => void;
  restartMatch: () => void;
  syncCurrentTimeFromClock: (seconds: number) => void;
  clearPlaybackError: () => void;
  fetchMatchesList: () => Promise<MatchSummary[]>;
  loadMatch: (matchId: string) => Promise<void>;
  runNewSimulation: (
    params?: SimulateMatchRequest
  ) => Promise<MatchSummary | null>;
}

export const usePlaybackStore = create<PlaybackState>((set, get) => ({
  cameraPreset: CameraPreset.INTRO,
  presetTrigger: 0,
  graphicsQuality: GraphicsQuality.HIGH,
  showJerseyBadges: true,
  animTestMode: false,
  testPlayerId: "away-9",
  testAnimState: FSMAnimationState.IDLE,

  activeMatchId: null,
  matchList: [],
  activeMatchDetail: null,
  matchEvents: [],
  isPlaying: false,
  playbackSpeed: 1,
  currentTime: 0,
  durationSeconds: 0,
  loadedChunksCount: 0,
  totalChunks: 0,
  isLoadingMatch: false,
  isSimulating: false,
  playbackError: null,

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

  seekTo: (seconds) => {
    const duration = get().durationSeconds;
    const clamped = Math.max(0, Math.min(duration > 0 ? duration : 0, seconds));
    playbackClockRef.current = clamped;
    playbackClockRef.seekVersion += 1;
    playbackClockRef.lastUiSyncWallMs = performance.now();
    sampleInterpolatedFrame(clamped);
    set({ currentTime: clamped });
  },

  togglePlay: () => {
    const { activeMatchId, isPlaying, durationSeconds } = get();
    if (!activeMatchId) return;

    if (!isPlaying && durationSeconds > 0 && playbackClockRef.current >= durationSeconds - 0.05) {
      playbackClockRef.current = 0;
      playbackClockRef.seekVersion += 1;
      sampleInterpolatedFrame(0);
      set({ isPlaying: true, currentTime: 0 });
      return;
    }

    set({ isPlaying: !isPlaying });
  },

  setIsPlaying: (isPlaying) => set({ isPlaying }),

  setPlaybackSpeed: (playbackSpeed) => set({ playbackSpeed }),

  restartMatch: () => {
    const { activeMatchId } = get();
    if (!activeMatchId) return;
    playbackClockRef.current = 0;
    playbackClockRef.seekVersion += 1;
    playbackClockRef.lastUiSyncWallMs = performance.now();
    sampleInterpolatedFrame(0);
    set({ currentTime: 0, isPlaying: true });
  },

  syncCurrentTimeFromClock: (seconds) => {
    set({ currentTime: seconds });
  },

  clearPlaybackError: () => set({ playbackError: null }),

  fetchMatchesList: async () => {
    try {
      const response = await listMatches();
      set({ matchList: response.matches });
      return response.matches;
    } catch {
      return get().matchList;
    }
  },

  loadMatch: async (matchId) => {
    activeLoadAbortController?.abort();
    const controller = new AbortController();
    activeLoadAbortController = controller;

    set({
      isLoadingMatch: true,
      playbackError: null,
      isPlaying: false,
      animTestMode: false,
    });

    try {
      const [detail, eventsRes] = await Promise.all([
        getMatchDetail(matchId, controller.signal),
        getMatchEvents(matchId, controller.signal),
      ]);
      if (controller.signal.aborted) return;

      frameBuffer.reset(
        detail.match.match_id,
        detail.match.frame_rate_hz,
        detail.match.duration_seconds
      );
      frameBuffer.setMatchContext(detail, eventsRes.events);

      const initialBatchEnd = Math.min(Math.max(0, detail.total_chunks - 1), 3);
      if (detail.total_chunks > 0) {
        const firstFrames = await getMatchFrames(
          matchId,
          0,
          initialBatchEnd,
          controller.signal
        );
        if (controller.signal.aborted) return;
        frameBuffer.ingestChunks(firstFrames.chunks);
      }

      playbackClockRef.current = 0;
      playbackClockRef.seekVersion += 1;
      playbackClockRef.lastUiSyncWallMs = performance.now();
      sampleInterpolatedFrame(0);

      set({
        activeMatchId: detail.match.match_id,
        activeMatchDetail: detail,
        matchEvents: eventsRes.events,
        durationSeconds: detail.match.duration_seconds,
        currentTime: 0,
        loadedChunksCount: frameBuffer.getLoadedChunkCount(),
        totalChunks: detail.total_chunks,
        isLoadingMatch: false,
        isPlaying: detail.total_chunks > 0,
        playbackError: null,
      });

      // Progressively stream any remaining 10s chunks in background batches of 4
      const batchSize = 4;
      for (
        let nextChunk = initialBatchEnd + 1;
        nextChunk < detail.total_chunks;
        nextChunk += batchSize
      ) {
        if (controller.signal.aborted) return;
        const endChunk = Math.min(detail.total_chunks - 1, nextChunk + batchSize - 1);
        const batch = await getMatchFrames(
          matchId,
          nextChunk,
          endChunk,
          controller.signal
        );
        if (controller.signal.aborted) return;
        if (frameBuffer.getMatchId() === matchId) {
          frameBuffer.ingestChunks(batch.chunks);
          set({ loadedChunksCount: frameBuffer.getLoadedChunkCount() });
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const message =
        error instanceof Error
          ? error.message
          : "Failed to load simulated match payload.";
      set({
        isLoadingMatch: false,
        isPlaying: false,
        playbackError: message,
      });
    }
  },

  runNewSimulation: async (params) => {
    set({
      isSimulating: true,
      playbackError: null,
    });

    try {
      const existingCount = get().matchList.length;
      const seed = params?.seed ?? (existingCount === 0 ? 42 : 42 + existingCount * 17);
      const summary = await simulateMatch({
        seed,
        duration_seconds: params?.duration_seconds ?? 120,
        home_formation: params?.home_formation ?? "4-3-3",
        away_formation: params?.away_formation ?? "4-2-3-1",
        title: params?.title,
      });

      set((state) => ({
        isSimulating: false,
        matchList: [
          summary,
          ...state.matchList.filter((m) => m.match_id !== summary.match_id),
        ],
      }));

      await get().loadMatch(summary.match_id);
      return summary;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to run backend match simulation.";
      set({
        isSimulating: false,
        playbackError: message,
      });
      return null;
    }
  },
}));
