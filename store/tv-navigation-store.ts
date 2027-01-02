import { create } from "zustand";

export type TVSourceMode = "iptv" | "jiotv";
export type SidebarFocusSlot = "source" | "tabs";

const ALLOWED_SCREEN_ROUTES = new Set([
  "home",
  "channels",
  "search",
  "favorites",
  "settings",
  "guide",
]);

function isAllowedScreenFocusKey(screenKey: string): boolean {
  const parts = screenKey.split(":");
  if (parts.length === 1) return ALLOWED_SCREEN_ROUTES.has(parts[0]);
  if (parts.length === 2) {
    return (parts[0] === "iptv" || parts[0] === "jiotv") && ALLOWED_SCREEN_ROUTES.has(parts[1]);
  }
  return false;
}

export interface TVNavigationState {
  activeZone: "content" | "sidebar";
  activeSource: TVSourceMode;
  sidebarFocusSlot: SidebarFocusSlot;
  sidebarIndex: number;
  lastFocusedCardKey: string | null;
  screenFocusMemory: Record<string, { row: number; col: number }>;
  focusScopeStack: string[];
  setActiveZone: (zone: "content" | "sidebar") => void;
  setActiveSource: (source: TVSourceMode) => void;
  setSidebarFocusSlot: (slot: SidebarFocusSlot) => void;
  setSidebarIndex: (index: number) => void;
  setLastFocusedCardKey: (key: string | null) => void;
  setScreenFocus: (screenKey: string, row: number, col: number) => void;
  clearJioTVFocusMemory: () => void;
  pushFocusScope: (scopeId: string) => void;
  popFocusScope: (scopeId: string) => void;
}

export const useTVNavigationStore = create<TVNavigationState>((set) => ({
  activeZone: "content",
  activeSource: "iptv",
  sidebarFocusSlot: "tabs",
  sidebarIndex: 0,
  lastFocusedCardKey: null,
  screenFocusMemory: {},
  focusScopeStack: [],
  setActiveZone: (zone) => set({ activeZone: zone }),
  setActiveSource: (source) => set({ activeSource: source }),
  setSidebarFocusSlot: (slot) => set({ sidebarFocusSlot: slot }),
  setSidebarIndex: (index) => set({ sidebarIndex: index }),
  setLastFocusedCardKey: (key) => set({ lastFocusedCardKey: key }),
  setScreenFocus: (screenKey, row, col) =>
    set((state) => {
      if (!isAllowedScreenFocusKey(screenKey)) return state;
      return {
        screenFocusMemory: {
          ...state.screenFocusMemory,
          [screenKey]: { row, col },
        },
      };
    }),
  clearJioTVFocusMemory: () =>
    set((state) => {
      const next: Record<string, { row: number; col: number }> = {};
      for (const [k, v] of Object.entries(state.screenFocusMemory)) {
        if (!k.startsWith("jiotv:")) next[k] = v;
      }
      return { screenFocusMemory: next };
    }),
  pushFocusScope: (scopeId) =>
    set((state) => {
      const filtered = state.focusScopeStack.filter((id) => id !== scopeId);
      const nextStack = [...filtered, scopeId];
      if (__DEV__ && nextStack.length > 3) {
        console.warn(`[TVNav] focusScopeStack depth=${nextStack.length} (>3): ${nextStack.join(" -> ")}`);
      }
      return { focusScopeStack: nextStack };
    }),
  popFocusScope: (scopeId) =>
    set((state) => ({
      focusScopeStack: state.focusScopeStack.filter((id) => id !== scopeId),
    })),
}));
