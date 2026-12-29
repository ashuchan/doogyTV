import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";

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

interface FavoritesState {
  favorites: string[];
  toggleFavorite: (channelId: string) => void;
  addFavorite: (channelId: string) => void;
  removeFavorite: (channelId: string) => void;
}

export const useFavoritesStore = create<FavoritesState>()(
  persist(
    (set) => ({
      favorites: [],
      
      toggleFavorite: (channelId) => {
        set((state) => {
          if (state.favorites.includes(channelId)) {
            return {
              favorites: state.favorites.filter((id) => id !== channelId),
            };
          } else {
            return {
              favorites: [...state.favorites, channelId],
            };
          }
        });
      },
      
      addFavorite: (channelId) => {
        set((state) => {
          if (!state.favorites.includes(channelId)) {
            return {
              favorites: [...state.favorites, channelId],
            };
          }
          return state;
        });
      },
      
      removeFavorite: (channelId) => {
        set((state) => ({
          favorites: state.favorites.filter((id) => id !== channelId),
        }));
      },
    }),
    {
      name: "doggytv-favorites",
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);