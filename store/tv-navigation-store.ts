import { create } from "zustand";

export interface TVNavigationState {
  activeZone: "content" | "sidebar";
  sidebarIndex: number;
  lastFocusedCardKey: string | null;
  focusScopeStack: string[];
  setActiveZone: (zone: "content" | "sidebar") => void;
  setSidebarIndex: (index: number) => void;
  setLastFocusedCardKey: (key: string | null) => void;
  pushFocusScope: (scopeId: string) => void;
  popFocusScope: (scopeId: string) => void;
}

export const useTVNavigationStore = create<TVNavigationState>((set) => ({
  activeZone: "content",
  sidebarIndex: 0,
  lastFocusedCardKey: null,
  focusScopeStack: [],
  setActiveZone: (zone) => set({ activeZone: zone }),
  setSidebarIndex: (index) => set({ sidebarIndex: index }),
  setLastFocusedCardKey: (key) => set({ lastFocusedCardKey: key }),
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
