import { create } from "zustand";
import { fetchApiHealth } from "../services/apiClient";
import type {
  MatchAnalytics,
  TacticalOverlayFlags,
  TacticalScope,
} from "../types/analytics";
import type { HealthResponse, IncidentDetail } from "../types/matchContract";

export type ApiStatus = "checking" | "online" | "offline";
export type ActiveNav = "overview" | "arena";

const DEFAULT_TACTICAL_OVERLAYS: TacticalOverlayFlags = {
  heatmap: false,
  passingNetwork: false,
  movementTrails: false,
  shotMap: false,
};

interface UIState {
  apiStatus: ApiStatus;
  apiHealth: HealthResponse | null;
  activeNav: ActiveNav;
  selectedPlayerId: string | null;
  hoveredPlayerId: string | null;
  activeIncident: IncidentDetail | null;
  showRuleOverlays: boolean;
  tacticalOverlays: TacticalOverlayFlags;
  tacticalScope: TacticalScope;
  matchAnalytics: MatchAnalytics | null;
  setApiStatus: (status: ApiStatus) => void;
  setActiveNav: (nav: ActiveNav) => void;
  selectPlayer: (id: string | null) => void;
  setHoveredPlayerId: (id: string | null) => void;
  setActiveIncident: (incident: IncidentDetail | null) => void;
  setShowRuleOverlays: (show: boolean) => void;
  toggleRuleOverlays: () => void;
  setTacticalOverlays: (overlays: Partial<TacticalOverlayFlags>) => void;
  toggleTacticalOverlay: (key: keyof TacticalOverlayFlags) => void;
  setTacticalScope: (scope: TacticalScope) => void;
  setMatchAnalytics: (analytics: MatchAnalytics | null) => void;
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
  tacticalOverlays: { ...DEFAULT_TACTICAL_OVERLAYS },
  tacticalScope: "HOME",
  matchAnalytics: null,

  setApiStatus: (apiStatus) => set({ apiStatus }),

  setActiveNav: (activeNav) => set({ activeNav }),

  selectPlayer: (selectedPlayerId) => set({ selectedPlayerId }),

  setHoveredPlayerId: (hoveredPlayerId) => set({ hoveredPlayerId }),

  setActiveIncident: (activeIncident) => set({ activeIncident }),

  setShowRuleOverlays: (showRuleOverlays) => set({ showRuleOverlays }),

  toggleRuleOverlays: () =>
    set((state) => ({ showRuleOverlays: !state.showRuleOverlays })),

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

  setTacticalScope: (tacticalScope) => set({ tacticalScope }),

  setMatchAnalytics: (matchAnalytics) => set({ matchAnalytics }),

  checkApiHealth: async () => {
    try {
      const health = await fetchApiHealth();
      set({ apiStatus: "online", apiHealth: health });
    } catch {
      set({ apiStatus: "offline", apiHealth: null });
    }
  },
}));
