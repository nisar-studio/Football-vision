import { create } from "zustand";
import { fetchApiHealth } from "../services/apiClient";
import type { HealthResponse } from "../types/matchContract";

export type ApiStatus = "checking" | "online" | "offline";
export type ActiveNav = "overview" | "arena";

interface UIState {
  apiStatus: ApiStatus;
  apiHealth: HealthResponse | null;
  activeNav: ActiveNav;
  selectedPlayerId: string | null;
  hoveredPlayerId: string | null;
  setApiStatus: (status: ApiStatus) => void;
  setActiveNav: (nav: ActiveNav) => void;
  selectPlayer: (id: string | null) => void;
  setHoveredPlayerId: (id: string | null) => void;
  checkApiHealth: () => Promise<void>;
}

export const useUIStore = create<UIState>((set) => ({
  apiStatus: "checking",
  apiHealth: null,
  activeNav: "overview",
  selectedPlayerId: null,
  hoveredPlayerId: null,

  setApiStatus: (apiStatus) => set({ apiStatus }),

  setActiveNav: (activeNav) => set({ activeNav }),

  selectPlayer: (selectedPlayerId) => set({ selectedPlayerId }),

  setHoveredPlayerId: (hoveredPlayerId) => set({ hoveredPlayerId }),

  checkApiHealth: async () => {
    try {
      const health = await fetchApiHealth();
      set({ apiStatus: "online", apiHealth: health });
    } catch {
      set({ apiStatus: "offline", apiHealth: null });
    }
  },
}));
