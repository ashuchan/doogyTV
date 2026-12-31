import { create } from "zustand";
import { catalogDb } from "@/services/catalog-db";
import type { CatalogRecentlyWatchedItem } from "@/modules/tv-memory";

export interface RecentlyWatchedState {
  recentlyWatched: string[];
  recentItems: CatalogRecentlyWatchedItem[];
  addToRecentlyWatched: (
    channelId: string,
    metadata?: { name?: string; logo?: string | null; source?: "iptv" | "jiotv" }
  ) => void;
  clearRecentlyWatched: () => void;
  syncFromDb: () => Promise<void>;
}

const MAX_RECENT_ITEMS = 10;

export const useRecentlyWatchedStore = create<RecentlyWatchedState>()((set, get) => ({
  recentlyWatched: [],
  recentItems: [],

  addToRecentlyWatched: (channelId, metadata) => {
    set((state) => {
      // Remove channel if it already exists
      const filtered = state.recentlyWatched.filter((id) => id !== channelId);
      const updated = [channelId, ...filtered].slice(0, MAX_RECENT_ITEMS);
      return { recentlyWatched: updated };
    });

    const source = metadata?.source ?? (channelId.startsWith("jiotv:") ? "jiotv" : "iptv");
    catalogDb
      .recordRecentlyWatched(channelId, source, metadata?.name ?? channelId, metadata?.logo ?? null)
      .catch((err) => console.error("[RecentlyWatched] Failed to record:", err));
  },

  clearRecentlyWatched: () => {
    set({ recentlyWatched: [], recentItems: [] });
    catalogDb.clearRecentlyWatched().catch((err) =>
      console.error("[RecentlyWatched] Failed to clear:", err)
    );
  },

  syncFromDb: async () => {
    try {
      const items = await catalogDb.getRecentlyWatched(MAX_RECENT_ITEMS);
      set({
        recentItems: items,
        recentlyWatched: items.map((i) => i.channelId),
      });
    } catch (e) {
      console.error("[RecentlyWatched] Failed to sync from DB:", e);
    }
  },
}));

// Auto-sync on catalogDb hydration
catalogDb.onHydrated(() => {
  useRecentlyWatchedStore.getState().syncFromDb().catch(console.error);
});