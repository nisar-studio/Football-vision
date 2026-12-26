import { create } from "zustand";
import { FSMAnimationState } from "../engine3d/entities/animationFSM";
import {
  ApiError,
  explainMatchWithAI,
  getIncidentDetail,
  getMatchAnalytics,
  getMatchDetail,
  getMatchEvents,
  getMatchFrames,
  getRulesCatalog,
  isAbortError,
  listMatches,
  runScenario,
  simulateMatch,
} from "../services/apiClient";
import type { AIExplainAPIResponse } from "../types/ai";
import type {
  IncidentDetail,
  MatchDetailResponse,
  MatchEvent,
  MatchSummary,
  RulesCatalogResponse,
  SimulateMatchRequest,
} from "../types/matchContract";
import { frameBuffer, sampleInterpolatedFrame } from "./frameBuffer";
import { useUIStore } from "./useUIStore";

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
let activeLoadSeq = 0;
let activeAiAbortController: AbortController | null = null;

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

  // Rule Vision catalog & scenario launcher state
  rulesCatalog: RulesCatalogResponse | null;
  isLoadingRules: boolean;
  activeScenarioLoadingId: string | null;
  rulesError: string | null;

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
  loadMatch: (
    matchId: string,
    options?: { autoPlay?: boolean; preserveIncident?: boolean }
  ) => Promise<void>;
  runNewSimulation: (
    params?: SimulateMatchRequest
  ) => Promise<MatchSummary | null>;
  fetchRulesCatalog: () => Promise<RulesCatalogResponse | null>;
  inspectIncident: (
    matchId: string,
    eventId: string,
    options?: { freezeAtKeyFrame?: boolean }
  ) => Promise<IncidentDetail | null>;
  launchRuleScenario: (scenarioId: string) => Promise<MatchSummary | null>;
  explainWithAI: (
    question: string,
    options?: { eventId?: string | null; tick?: number | null }
  ) => Promise<AIExplainAPIResponse | null>;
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

  rulesCatalog: null,
  isLoadingRules: false,
  activeScenarioLoadingId: null,
  rulesError: null,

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

    if (
      !isPlaying &&
      durationSeconds > 0 &&
      playbackClockRef.current >= durationSeconds - 0.05
    ) {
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

  loadMatch: async (matchId, options = {}) => {
    const { autoPlay = true, preserveIncident = false } = options;
    activeLoadSeq += 1;
    const loadSeq = activeLoadSeq;
    activeLoadAbortController?.abort(
      new DOMException("Superseded by newer match load", "AbortError")
    );
    activeAiAbortController?.abort(
      new DOMException("Superseded by match switch", "AbortError")
    );
    const controller = new AbortController();
    activeLoadAbortController = controller;
    const isStale = () =>
      controller.signal.aborted || loadSeq !== activeLoadSeq;

    const uiStore = useUIStore.getState();
    if (!preserveIncident) {
      uiStore.setActiveIncident(null);
    }
    uiStore.setMatchAnalytics(null);
    uiStore.setAnalyticsLoading(true);
    uiStore.clearAiHistory();
    uiStore.setAiLoading(false);

    set({
      isLoadingMatch: true,
      playbackError: null,
      isPlaying: false,
      animTestMode: false,
    });

    // Load deterministic tactical analytics concurrently in background without blocking playback start
    void getMatchAnalytics(matchId, controller.signal)
      .then((analytics) => {
        if (!isStale()) {
          useUIStore.getState().setMatchAnalytics(analytics);
        }
      })
      .catch(() => {
        if (!isStale()) {
          useUIStore.getState().setAnalyticsLoading(false);
        }
      });

    try {
      const [detail, eventsRes] = await Promise.all([
        getMatchDetail(matchId, controller.signal),
        getMatchEvents(matchId, controller.signal),
      ]);
      if (isStale()) return;

      const initialBatchEnd = Math.min(Math.max(0, detail.total_chunks - 1), 3);
      const firstFrames =
        detail.total_chunks > 0
          ? await getMatchFrames(
              matchId,
              0,
              initialBatchEnd,
              controller.signal
            )
          : null;
      if (isStale()) return;

      // Only reset frameBuffer once the replacement payload has arrived cleanly
      frameBuffer.reset(
        detail.match.match_id,
        detail.match.frame_rate_hz,
        detail.match.duration_seconds
      );
      frameBuffer.setMatchContext(detail, eventsRes.events);
      if (firstFrames) {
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
        isPlaying: autoPlay && detail.total_chunks > 0,
        playbackError: null,
      });

      // Progressively stream any remaining 10s chunks in background batches of 4
      const batchSize = 4;
      for (
        let nextChunk = initialBatchEnd + 1;
        nextChunk < detail.total_chunks;
        nextChunk += batchSize
      ) {
        if (isStale()) return;
        const endChunk = Math.min(detail.total_chunks - 1, nextChunk + batchSize - 1);
        const batch = await getMatchFrames(
          matchId,
          nextChunk,
          endChunk,
          controller.signal
        );
        if (isStale()) return;
        if (frameBuffer.getMatchId() === matchId) {
          frameBuffer.ingestChunks(batch.chunks);
          set({ loadedChunksCount: frameBuffer.getLoadedChunkCount() });
        }
      }
    } catch (error) {
      if (isStale() || isAbortError(error)) return;
      useUIStore.getState().setAnalyticsLoading(false);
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
      const seed =
        params?.seed ?? (existingCount === 0 ? 42 : 42 + existingCount * 17);
      const summary = await simulateMatch({
        seed,
        duration_seconds: params?.duration_seconds ?? 120,
        home_formation: params?.home_formation ?? "4-3-3",
        away_formation: params?.away_formation ?? "4-2-3-1",
        title: params?.title,
      });

      set((state) => ({
        isSimulating: false,
        playbackSpeed: 1,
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

  fetchRulesCatalog: async () => {
    const existing = get().rulesCatalog;
    if (existing) return existing;

    set({ isLoadingRules: true, rulesError: null });
    try {
      const catalog = await getRulesCatalog();
      set({ rulesCatalog: catalog, isLoadingRules: false, rulesError: null });
      return catalog;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to load IFAB Rules catalog.";
      set({ isLoadingRules: false, rulesError: message });
      return null;
    }
  },

  inspectIncident: async (matchId, eventId, options = {}) => {
    const { freezeAtKeyFrame = true } = options;
    try {
      const incident = await getIncidentDetail(matchId, eventId);
      const hz = Math.max(
        1,
        get().activeMatchDetail?.match.frame_rate_hz ?? frameBuffer.getFrameRateHz()
      );
      const freezeTick =
        incident.rule_verdict?.freeze_tick ??
        incident.replay_window.freeze_tick ??
        incident.event.tick;

      const uiStore = useUIStore.getState();
      uiStore.setShowRuleOverlays(true);
      uiStore.setActiveIncident(incident);

      if (freezeAtKeyFrame) {
        set({ isPlaying: false });
        get().seekTo(freezeTick / hz);
      }

      return incident;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to inspect incident details.";
      set({ playbackError: message });
      return null;
    }
  },

  launchRuleScenario: async (scenarioId) => {
    set({
      activeScenarioLoadingId: scenarioId,
      rulesError: null,
      playbackError: null,
    });

    try {
      const summary = await runScenario(scenarioId);
      set((state) => ({
        matchList: [
          summary,
          ...state.matchList.filter((m) => m.match_id !== summary.match_id),
        ],
      }));

      await get().loadMatch(summary.match_id, {
        autoPlay: false,
        preserveIncident: false,
      });

      const events = get().matchEvents;
      const keyEvent =
        events.find((ev) => ev.is_key_incident) ??
        events.find((ev) => ev.verdict != null);

      if (keyEvent) {
        const incident = await getIncidentDetail(
          summary.match_id,
          keyEvent.event_id
        );
        const hz = Math.max(1, summary.frame_rate_hz || 10);
        const startSec = incident.replay_window.start_tick / hz;

        const uiStore = useUIStore.getState();
        uiStore.setShowRuleOverlays(true);
        uiStore.setActiveIncident(incident);

        set({ playbackSpeed: 1 });
        get().seekTo(startSec);
        set({ isPlaying: true });
      } else {
        set({ isPlaying: true });
      }

      set({ activeScenarioLoadingId: null });
      return summary;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to launch Rule Vision scenario.";
      set({
        activeScenarioLoadingId: null,
        rulesError: message,
        playbackError: message,
      });
      return null;
    }
  },

  explainWithAI: async (question, options = {}) => {
    const trimmed = question.trim();
    if (trimmed.length < 3) return null;

    const uiStore = useUIStore.getState();
    const activeMatchId = get().activeMatchId;
    uiStore.setAiDrawerOpen(true);

    if (!activeMatchId) {
      uiStore.setAiError({
        message: "Load or simulate a match first before asking the AI Analyst.",
      });
      return null;
    }

    if (!get().rulesCatalog) {
      void get().fetchRulesCatalog();
    }

    activeAiAbortController?.abort(
      new DOMException("Superseded by newer AI question", "AbortError")
    );
    const controller = new AbortController();
    activeAiAbortController = controller;

    const hz = Math.max(
      1,
      get().activeMatchDetail?.match.frame_rate_hz ?? frameBuffer.getFrameRateHz()
    );
    const eventId =
      options.eventId !== undefined
        ? options.eventId
        : uiStore.activeIncident?.event.event_id ?? null;
    const tick =
      options.tick !== undefined
        ? options.tick
        : Math.max(0, Math.round(playbackClockRef.current * hz));

    uiStore.setAiError(null);
    uiStore.setAiLoading(true);

    try {
      const response = await explainMatchWithAI(
        {
          match_id: activeMatchId,
          event_id: eventId,
          tick,
          question: trimmed,
        },
        controller.signal
      );

      if (controller.signal.aborted || get().activeMatchId !== activeMatchId) {
        return null;
      }

      useUIStore.getState().appendAiExchange({
        id: `${activeMatchId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        matchId: activeMatchId,
        eventId,
        question: trimmed,
        response,
      });
      useUIStore.getState().setAiLoading(false);
      return response;
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return null;
      const status = error instanceof ApiError ? error.status : undefined;
      const message =
        error instanceof Error
          ? error.message
          : "AI analyst request failed unexpectedly.";
      useUIStore.getState().setAiError({ status, message });
      useUIStore.getState().setAiLoading(false);
      return null;
    }
  },
}));
