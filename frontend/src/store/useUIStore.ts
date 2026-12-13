import { create } from "zustand";
import { fetchApiHealth } from "../services/apiClient";
import type { AIExplainAPIResponse } from "../types/ai";
import type {
  MatchAnalytics,
  TacticalOverlayFlags,
  TacticalScope,
} from "../types/analytics";
import type { HealthResponse, IncidentDetail } from "../types/matchContract";

export type ApiStatus = "checking" | "online" | "offline";
export type ActiveNav = "overview" | "arena" | "historical" | "live" | "learn";

export interface AIExchangeEntry {
  id: string;
  matchId: string;
  eventId: string | null;
  question: string;
  response: AIExplainAPIResponse;
}

export interface AIErrorState {
  status?: number;
  message: string;
}

const DEFAULT_TACTICAL_OVERLAYS: TacticalOverlayFlags = {
  heatmap: false,
  passingNetwork: false,
  movementTrails: false,
  shotMap: false,
  pitchControl: false,
  shotArcs: true,
  defensiveLines: false,
};

interface UIState {
  apiStatus: ApiStatus;
  apiHealth: HealthResponse | null;
  activeNav: ActiveNav;
  selectedPlayerId: string | null;
  hoveredPlayerId: string | null;
  activeIncident: IncidentDetail | null;
  showRuleOverlays: boolean;
  tacticalPanelOpen: boolean;
  tacticalOverlays: TacticalOverlayFlags;
  tacticalScope: TacticalScope;
  matchAnalytics: MatchAnalytics | null;
  isAnalyticsLoading: boolean;
  aiDrawerOpen: boolean;
  aiHistory: AIExchangeEntry[];
  isAiLoading: boolean;
  aiError: AIErrorState | null;
  setApiStatus: (status: ApiStatus) => void;
  setActiveNav: (nav: ActiveNav) => void;
  selectPlayer: (id: string | null) => void;
  setHoveredPlayerId: (id: string | null) => void;
  setActiveIncident: (incident: IncidentDetail | null) => void;
  setShowRuleOverlays: (show: boolean) => void;
  toggleRuleOverlays: () => void;
  setTacticalPanelOpen: (open: boolean) => void;
  toggleTacticalPanel: () => void;
  setTacticalOverlays: (overlays: Partial<TacticalOverlayFlags>) => void;
  toggleTacticalOverlay: (key: keyof TacticalOverlayFlags) => void;
  togglePitchControl: () => void;
  toggleShotArcs: () => void;
  toggleDefensiveLines: () => void;
  clearTacticalOverlays: () => void;
  setTacticalScope: (scope: TacticalScope) => void;
  setMatchAnalytics: (analytics: MatchAnalytics | null) => void;
  setAnalyticsLoading: (loading: boolean) => void;
  setAiDrawerOpen: (open: boolean) => void;
  toggleAiDrawer: () => void;
  setAiLoading: (loading: boolean) => void;
  setAiError: (error: AIErrorState | null) => void;
  appendAiExchange: (entry: AIExchangeEntry) => void;
  clearAiHistory: () => void;
  checkApiHealth: () => Promise<void>;
}

export const useUIStore = create<UIState>((set) => ({
  apiStatus: "checking",
  apiHealth: null,
  activeNav: "overview",
  selectedPlayerId: null,
  hoveredPlayerId: null,
  activeIncident: null,
  showRuleOverlays: true,
  tacticalPanelOpen: false,
  tacticalOverlays: { ...DEFAULT_TACTICAL_OVERLAYS },
  tacticalScope: "HOME",
  matchAnalytics: null,
  isAnalyticsLoading: false,
  aiDrawerOpen: false,
  aiHistory: [],
  isAiLoading: false,
  aiError: null,

  setApiStatus: (apiStatus) => set({ apiStatus }),

  setActiveNav: (activeNav) => set({ activeNav }),

  selectPlayer: (selectedPlayerId) =>
    set((state) => {
      const anyOverlayActive =
        state.tacticalOverlays.heatmap ||
        state.tacticalOverlays.passingNetwork ||
        state.tacticalOverlays.movementTrails ||
        state.tacticalOverlays.shotMap;

      if (
        selectedPlayerId !== null &&
        (state.tacticalPanelOpen || anyOverlayActive)
      ) {
        return {
          selectedPlayerId,
          tacticalScope: "SELECTED_PLAYER",
        };
      }

      if (
        selectedPlayerId === null &&
        state.tacticalScope === "SELECTED_PLAYER"
      ) {
        return {
          selectedPlayerId: null,
          tacticalScope: "HOME",
        };
      }

      return { selectedPlayerId };
    }),

  setHoveredPlayerId: (hoveredPlayerId) => set({ hoveredPlayerId }),

  setActiveIncident: (activeIncident) => set({ activeIncident }),

  setShowRuleOverlays: (showRuleOverlays) => set({ showRuleOverlays }),

  toggleRuleOverlays: () =>
    set((state) => ({ showRuleOverlays: !state.showRuleOverlays })),

  setTacticalPanelOpen: (open) =>
    set((state) => ({
      tacticalPanelOpen: open,
      aiDrawerOpen: open ? false : state.aiDrawerOpen,
    })),

  toggleTacticalPanel: () =>
    set((state) => {
      const next = !state.tacticalPanelOpen;
      return {
        tacticalPanelOpen: next,
        aiDrawerOpen: next ? false : state.aiDrawerOpen,
      };
    }),

  setTacticalOverlays: (overlays) =>
    set((state) => ({
      tacticalOverlays: { ...state.tacticalOverlays, ...overlays },
    })),

  toggleTacticalOverlay: (key) =>
    set((state) => ({
      tacticalOverlays: {
        ...state.tacticalOverlays,
        [key]: !state.tacticalOverlays[key],
      },
    })),

  clearTacticalOverlays: () =>
    set({ tacticalOverlays: { ...DEFAULT_TACTICAL_OVERLAYS } }),

  togglePitchControl: () =>
    set((state) => ({
      tacticalOverlays: {
        ...state.tacticalOverlays,
        pitchControl: !state.tacticalOverlays.pitchControl,
      },
    })),

  toggleShotArcs: () =>
    set((state) => ({
      tacticalOverlays: {
        ...state.tacticalOverlays,
        shotArcs: !state.tacticalOverlays.shotArcs,
      },
    })),

  toggleDefensiveLines: () =>
    set((state) => ({
      tacticalOverlays: {
        ...state.tacticalOverlays,
        defensiveLines: !state.tacticalOverlays.defensiveLines,
      },
    })),

  setTacticalScope: (tacticalScope) => set({ tacticalScope }),

  setMatchAnalytics: (matchAnalytics) =>
    set({ matchAnalytics, isAnalyticsLoading: false }),

  setAnalyticsLoading: (isAnalyticsLoading) => set({ isAnalyticsLoading }),

  setAiDrawerOpen: (open) =>
    set((state) => ({
      aiDrawerOpen: open,
      tacticalPanelOpen: open ? false : state.tacticalPanelOpen,
    })),

  toggleAiDrawer: () =>
    set((state) => {
      const next = !state.aiDrawerOpen;
      return {
        aiDrawerOpen: next,
        tacticalPanelOpen: next ? false : state.tacticalPanelOpen,
      };
    }),

  setAiLoading: (isAiLoading) => set({ isAiLoading }),

  setAiError: (aiError) => set({ aiError }),

  appendAiExchange: (entry) =>
    set((state) => ({
      aiHistory: [...state.aiHistory, entry],
      aiError: null,
    })),

  clearAiHistory: () => set({ aiHistory: [], aiError: null }),

  checkApiHealth: async () => {
    try {
      const health = await fetchApiHealth();
      set({ apiStatus: "online", apiHealth: health });
    } catch {
      set({ apiStatus: "offline", apiHealth: null });
    }
  },
}));
