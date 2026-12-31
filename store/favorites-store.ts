import { create } from "zustand";
import { catalogDb } from "@/services/catalog-db";
import type { CatalogFavoriteItem } from "@/modules/tv-memory";

const EMPTY_FAVORITE_SET = new Set<string>();
const favoriteSetCache = new WeakMap<string[], Set<string>>();

export function getFavoriteSet(favorites: string[]): Set<string> {
  if (!Array.isArray(favorites)) return EMPTY_FAVORITE_SET;
  const cached = favoriteSetCache.get(favorites);
  if (cached) return cached;
  const set = new Set(favorites);
  favoriteSetCache.set(favorites, set);
  return set;
}

export interface FavoritesState {
  favorites: string[];
  favoriteItems: CatalogFavoriteItem[];
  toggleFavorite: (channelId: string, source?: "iptv" | "jiotv") => void;
  addFavorite: (channelId: string, source?: "iptv" | "jiotv") => void;
  removeFavorite: (channelId: string) => void;
  syncFromDb: () => Promise<void>;
}

export const useFavoritesStore = create<FavoritesState>()((set, get) => ({
  favorites: [],
  favoriteItems: [],

  toggleFavorite: (channelId, source) => {
    const current = get().favorites;
    const exists = current.includes(channelId);
    const next = exists ? current.filter((id) => id !== channelId) : [...current, channelId];

    // Optimistic UI update
    set({ favorites: next });

    // Asynchronous SQLite persistence
    const chSource = source ?? (channelId.startsWith("jiotv:") ? "jiotv" : "iptv");
    catalogDb.setFavorite(channelId, !exists, chSource).catch((err) => {
      console.error("[FavoritesStore] Failed to update favorite in SQLite:", err);
    });
  },

  addFavorite: (channelId, source) => {
    if (!get().favorites.includes(channelId)) {
      set((s) => ({ favorites: [...s.favorites, channelId] }));
      const chSource = source ?? (channelId.startsWith("jiotv:") ? "jiotv" : "iptv");
      catalogDb.setFavorite(channelId, true, chSource).catch(console.error);
    }
  },

  removeFavorite: (channelId) => {
    set((s) => ({ favorites: s.favorites.filter((id) => id !== channelId) }));
    catalogDb.setFavorite(channelId, false).catch(console.error);
  },

  syncFromDb: async () => {
    try {
      const items = await catalogDb.getFavorites();
      set({
        favoriteItems: items,
        favorites: items.map((i) => i.channelId),
      });
    } catch (e) {
      console.error("[FavoritesStore] Failed to sync from DB:", e);
    }
  },
}));

// Auto-sync on catalogDb hydration
catalogDb.onHydrated(() => {
  useFavoritesStore.getState().syncFromDb().catch(console.error);
});