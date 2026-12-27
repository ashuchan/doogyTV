import { create } from "zustand";

export interface TVNavigationState {
  activeZone: "content" | "sidebar";
  sidebarIndex: number;
  lastFocusedCardKey: string | null;
  screenFocusMemory: Record<string, { row: number; col: number }>;
  focusScopeStack: string[];
  setActiveZone: (zone: "content" | "sidebar") => void;
  setSidebarIndex: (index: number) => void;
  setLastFocusedCardKey: (key: string | null) => void;
  setScreenFocus: (screenKey: string, row: number, col: number) => void;
  pushFocusScope: (scopeId: string) => void;
  popFocusScope: (scopeId: string) => void;
}

export const useTVNavigationStore = create<TVNavigationState>((set) => ({
  activeZone: "content",
  sidebarIndex: 0,
  lastFocusedCardKey: null,
  screenFocusMemory: {},
  focusScopeStack: [],
  setActiveZone: (zone) => set({ activeZone: zone }),
  setSidebarIndex: (index) => set({ sidebarIndex: index }),
  setLastFocusedCardKey: (key) => set({ lastFocusedCardKey: key }),
  setScreenFocus: (screenKey, row, col) =>
    set((state) => ({
      screenFocusMemory: {
        ...state.screenFocusMemory,
        [screenKey]: { row, col },
      },
    })),
  pushFocusScope: (scopeId) =>
    set((state) => {
      const filtered = state.focusScopeStack.filter((id) => id !== scopeId);
      return { focusScopeStack: [...filtered, scopeId] };
    }),
  popFocusScope: (scopeId) =>
    set((state) => ({
      focusScopeStack: state.focusScopeStack.filter((id) => id !== scopeId),
    })),
}));
