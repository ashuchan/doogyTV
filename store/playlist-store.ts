import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createDeduplicatingStorage } from "@/utils/deduplicating-storage";
import { Playlist } from "@/types/playlist";
import { Channel } from "@/types/channel";
import { catalogDb } from "@/services/catalog-db";
import { parseChannelCategories } from "@/utils/category-utils";
import { fetchM3uPlaylist } from "@/utils/m3u-parser";

export interface PlaylistIndex {
  allChannels: Channel[];
  channelById: Map<string, Channel>;
  categories: string[];
  channelsByCategory: Record<string, Channel[]>;
}

const playlistIndexCache = new WeakMap<Playlist[], PlaylistIndex>();

const EMPTY_INDEX: PlaylistIndex = {
  allChannels: [],
  channelById: new Map(),
  categories: [],
  channelsByCategory: Object.create(null) as Record<string, Channel[]>,
};

export function getPlaylistIndex(playlists: Playlist[]): PlaylistIndex {
  if (!Array.isArray(playlists) || playlists.length === 0) return EMPTY_INDEX;
  const cached = playlistIndexCache.get(playlists);
  if (cached) return cached;

  const allChannels: Channel[] = [];
  const channelById = new Map<string, Channel>();
  const channelsByCategory: Record<string, Channel[]> = Object.create(null);
  const categorySet = new Set<string>();

  for (const playlist of playlists) {
    if (!playlist || !Array.isArray(playlist.channels) || playlist.channels.length === 0) continue;
    for (const ch of playlist.channels) {
      if (!ch) continue;
      allChannels.push(ch);
      channelById.set(ch.id, ch);
      const parsedCategories = parseChannelCategories(ch.category);
      for (const cat of parsedCategories) {
        categorySet.add(cat);
        if (!channelsByCategory[cat]) {
          channelsByCategory[cat] = [];
        }
        channelsByCategory[cat].push(ch);
      }
    }
  }

  if (allChannels.length === 0) {
    return EMPTY_INDEX;
  }

  const index: PlaylistIndex = {
    allChannels,
    channelById,
    categories: Array.from(categorySet).sort(),
    channelsByCategory,
  };
  playlistIndexCache.set(playlists, index);
  return index;
}

let inFlightBulkFetch: Promise<void> | null = null;
let activeBatchCount = 0;
let categoryLoadSeq = 0;

export const DEFAULT_DEMO_PLAYLIST: Playlist = {
  id: "default-iptv-org",
  name: "Free Live IPTV Channels",
  url: "https://iptv-org.github.io/iptv/index.m3u",
  lastUpdated: Date.now(),
  channels: [
    {
      id: "demo-1",
      name: "Big Buck Bunny 1080p",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
      category: "Movies & Animation",
      logo: "https://upload.wikimedia.org/wikipedia/commons/c/c5/Big_buck_bunny_poster_big.jpg",
    },
    {
      id: "demo-2",
      name: "Sintel 4K Movie Stream",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
      category: "Movies & Animation",
      logo: "https://upload.wikimedia.org/wikipedia/commons/a/a7/Sintel_poster.jpg",
    },
    {
      id: "demo-3",
      name: "Tears of Steel Sci-Fi Stream",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
      category: "Sci-Fi & Action",
      logo: "https://upload.wikimedia.org/wikipedia/commons/e/ec/Tears_of_Steel_poster.jpg",
    },
    {
      id: "demo-4",
      name: "Elephants Dream HD",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4",
      category: "Documentary & Tech",
      logo: "https://upload.wikimedia.org/wikipedia/commons/0/0c/Elephants_Dream_poster.jpg",
    },
    {
      id: "demo-5",
      name: "For Bigger Blazes 4K",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4",
      category: "Sports & Action",
      logo: "https://storage.googleapis.com/gtv-videos-bucket/sample/images/ForBiggerBlazes.jpg",
    },
    {
      id: "demo-6",
      name: "NASA TV HD Live",
      url: "https://ntv1.akamaized.net/hls/live/2014075/NASA-NTV1-HLS/master.m3u8",
      category: "Documentary & Tech",
      logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e5/NASA_logo.svg/300px-NASA_logo.svg.png",
    },
    {
      id: "demo-7",
      name: "Red Bull TV Live",
      url: "https://rbmn-live.akamaized.net/hls/live/590964/BoRB-AT/master.m3u8",
      category: "Sports & Action",
      logo: "https://upload.wikimedia.org/wikipedia/en/thumb/f/f5/Red_Bull_GmbH_logo.svg/300px-Red_Bull_GmbH_logo.svg.png",
    },
    {
      id: "demo-8",
      name: "France 24 English Live",
      url: "https://static.france24.com/live/F24_EN_LO_HLS/live_tv.m3u8",
      category: "News & World",
      logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/82/France_24_logo.svg/300px-France_24_logo.svg.png",
    },
    {
      id: "demo-9",
      name: "DW English HD",
      url: "https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8",
      category: "News & World",
      logo: "https://upload.wikimedia.org/wikipedia/commons/thumb/7/75/Deutsche_Welle_symbol_2012.svg/300px-Deutsche_Welle_symbol_2012.svg.png",
    },
  ],
};

export interface PlaylistState {
  playlists: Playlist[];
  loading: boolean;
  isBackgroundSyncing: boolean;
  error: string | null;
  diskCacheHydrated: boolean;

  // Viewport Pagination State (< 1 MB JS RAM, max 120 rows)
  pagedChannels: Channel[];
  pagedCursor: string | null;
  pagedHasMore: boolean;
  pagedTotalCount: number;
  activeCategory: string | null;
  activePlaylistId: string | null;
  categories: string[];

  // Actions
  addPlaylist: (playlist: Playlist) => void;
  removePlaylist: (id: string) => void;
  resetToDefaultPlaylist: () => void;
  fetchPlaylists: (playlistId?: string, forceRefresh?: boolean) => Promise<void>;
  hydrateFromDisk: () => Promise<void>;

  // Viewport Actions
  loadCategoryChannels: (category: string | null, playlistId?: string) => Promise<void>;
  loadMoreChannels: () => Promise<void>;
  searchChannels: (query: string) => Promise<Channel[]>;
}

export const usePlaylistStore = create<PlaylistState>()(
  persist(
    (set, get) => ({
      playlists: [DEFAULT_DEMO_PLAYLIST],
      loading: false,
      isBackgroundSyncing: false,
      error: null,
      diskCacheHydrated: false,

      pagedChannels: [],
      pagedCursor: null,
      pagedHasMore: false,
      pagedTotalCount: 0,
      activeCategory: null,
      activePlaylistId: null,
      categories: [],

      addPlaylist: (playlist) => {
        set((state) => ({
          playlists: [...state.playlists, playlist],
        }));
        if (playlist.url && !playlist.url.startsWith("local://")) {
          catalogDb.syncPlaylist(playlist.id, playlist.url, playlist.name, false).catch(console.error);
        }
      },

      removePlaylist: (id) => {
        set((state) => ({
          playlists: state.playlists.filter((playlist) => playlist.id !== id),
        }));
        catalogDb.deletePlaylist(id).catch(console.error);
      },

      resetToDefaultPlaylist: () => {
        set({
          playlists: [DEFAULT_DEMO_PLAYLIST],
          error: null,
        });
      },

      hydrateFromDisk: async () => {
        try {
          await catalogDb.init();
          const dbPlaylists = await catalogDb.getPlaylists();
          const dbCategories = await catalogDb.getCategories();

          if (dbPlaylists.length > 0) {
            set((state) => ({
              playlists: dbPlaylists.map((dp) => {
                const existing = state.playlists.find((p) => p.id === dp.id);
                return {
                  id: dp.id,
                  name: dp.name,
                  url: existing?.url ?? "",
                  channels: existing?.url?.startsWith("local://") ? existing.channels : [],
                  lastUpdated: dp.lastSyncedMs,
                };
              }),
              categories: dbCategories,
              diskCacheHydrated: true,
            }));
          } else {
            set({
              categories: dbCategories.length > 0 ? dbCategories : ["Movies & Animation", "News & World", "Sports & Action"],
              diskCacheHydrated: true,
            });
          }
        } catch (e) {
          console.error("[PlaylistStore] Error hydrating from disk:", e);
          set({ diskCacheHydrated: true });
        }
      },

      fetchPlaylists: async (playlistId?: string, forceRefresh: boolean = false) => {
        if (!playlistId && inFlightBulkFetch) {
          return inFlightBulkFetch;
        }

        const run = async () => {
          const initialChannelCountById = new Map<string, number>();
          for (const p of get().playlists) {
            initialChannelCountById.set(p.id, Array.isArray(p?.channels) ? p.channels.length : 0);
          }
          let countedThisRun = false;
          const markBatchActive = () => {
            if (!countedThisRun) {
              countedThisRun = true;
              activeBatchCount += 1;
            }
          };
          const releaseBatchActive = () => {
            if (countedThisRun) {
              countedThisRun = false;
              activeBatchCount = Math.max(0, activeBatchCount - 1);
            }
          };

          set({ loading: true, error: null });

          try {
            catalogDb.init().catch(console.error);
            const { playlists } = get();

            const handlePartialBatch = (targetId: string, partial: Playlist, done: boolean) => {
              const initialCount = initialChannelCountById.get(targetId) ?? 0;
              if (done || partial.channels.length <= initialCount) return;
              markBatchActive();
              set((state) => {
                if (!state.playlists.some((p) => p.id === targetId)) {
                  return state;
                }
                return {
                  playlists: state.playlists.map((p) => (p.id === targetId ? partial : p)),
                  loading: false,
                  isBackgroundSyncing: activeBatchCount > 0,
                };
              });
            };

            if (playlistId) {
              // Update a specific playlist
              const playlist = playlists.find((p) => p.id === playlistId);
              if (playlist) {
                if (playlist.url.startsWith("local://")) {
                  releaseBatchActive();
                  set({ loading: false, isBackgroundSyncing: activeBatchCount > 0 });
                  return;
                }
                const updatedPlaylist = await fetchM3uPlaylist(
                  playlist.url,
                  playlist.name,
                  playlist.id,
                  {
                    onBatch: (partial, done) => handlePartialBatch(playlistId, partial, done),
                  }
                );
                releaseBatchActive();
                set((state) => ({
                  playlists: state.playlists.map((p) =>
                    p.id === playlistId ? updatedPlaylist : p
                  ),
                  loading: false,
                  isBackgroundSyncing: activeBatchCount > 0,
                }));
                catalogDb.syncPlaylist(playlist.id, playlist.url, playlist.name, forceRefresh).catch(console.error);
              } else {
                releaseBatchActive();
                set({ loading: false, isBackgroundSyncing: activeBatchCount > 0 });
              }
            } else {
              // Update all playlists without overwriting concurrent/rehydrated state
              let remoteCount = 0;
              let failedCount = 0;
              const succeededById = new Map<string, Playlist>();
              await Promise.all(
                playlists.map(async (playlist) => {
                  if (typeof playlist?.url !== "string" || playlist.url.startsWith("local://")) {
                    return;
                  }
                  remoteCount += 1;
                  try {
                    const updated = await fetchM3uPlaylist(
                      playlist.url,
                      playlist.name,
                      playlist.id,
                      {
                        onBatch: (partial, done) => handlePartialBatch(playlist.id, partial, done),
                      }
                    );
                    succeededById.set(playlist.id, updated);
                    catalogDb.syncPlaylist(playlist.id, playlist.url, playlist.name, forceRefresh).catch(console.error);
                  } catch (error) {
                    failedCount += 1;
                    console.error(`Failed to update playlist ${playlist.id}:`, error);
                  }
                })
              );

              releaseBatchActive();
              const allRemoteFailed = remoteCount > 0 && failedCount === remoteCount;
              set((state) => ({
                playlists: state.playlists.map((p) => succeededById.get(p.id) ?? p),
                loading: false,
                isBackgroundSyncing: activeBatchCount > 0,
                diskCacheHydrated: true,
                error: allRemoteFailed
                  ? "Failed to fetch playlists. Please check your connection and try again."
                  : null,
              }));
            }

            const dbCategories = await catalogDb.getCategories().catch(() => []);
            if (dbCategories.length > 0) {
              set({ categories: dbCategories });
            }
          } catch (error) {
            releaseBatchActive();
            console.error("Error fetching playlists:", error);
            set({
              error: "Failed to fetch playlists. Please try again later.",
              loading: false,
              isBackgroundSyncing: activeBatchCount > 0,
              diskCacheHydrated: true,
            });
          }
        };

        if (!playlistId) {
          inFlightBulkFetch = run().finally(() => {
            inFlightBulkFetch = null;
          });
          return inFlightBulkFetch;
        }
        return run();
      },

      loadCategoryChannels: async (category: string | null, playlistId?: string) => {
        const seq = ++categoryLoadSeq;
        set({
          activeCategory: category,
          activePlaylistId: playlistId ?? null,
          pagedCursor: null,
          pagedHasMore: false,
        });
        try {
          const res = await catalogDb.getCachedChannelsPaged({
            category: category ?? undefined,
            playlistId: playlistId ?? undefined,
            limit: 60,
          });
          if (seq !== categoryLoadSeq) return;

          // Fallback to local demo channels if SQLite is empty
          if (res.channels.length === 0 && (!category || category === "all")) {
            const demoChannels = get().playlists.flatMap((p) => p.channels);
            if (demoChannels.length > 0) {
              set({
                pagedChannels: demoChannels.slice(0, 60),
                pagedCursor: null,
                pagedHasMore: false,
                pagedTotalCount: demoChannels.length,
              });
              return;
            }
          }

          set({
            pagedChannels: res.channels,
            pagedCursor: res.nextCursor,
            pagedHasMore: res.hasMore,
            pagedTotalCount: res.totalCount,
          });
        } catch (e: any) {
          if (seq !== categoryLoadSeq) return;
          console.error("[PlaylistStore] loadCategoryChannels error:", e);
          set({ error: e?.message || "Failed to load channels" });
        }
      },

      loadMoreChannels: async () => {
        const { pagedCursor, pagedHasMore, activeCategory, activePlaylistId, pagedChannels, loading } = get();
        if (!pagedHasMore || !pagedCursor || loading) return;
        const startSeq = categoryLoadSeq;

        try {
          const res = await catalogDb.getCachedChannelsPaged({
            category: activeCategory ?? undefined,
            playlistId: activePlaylistId ?? undefined,
            cursor: pagedCursor,
            limit: 60,
          });
          if (startSeq !== categoryLoadSeq) return;

          // Clamp maximum in-memory channels to <= 120
          const combined = [...pagedChannels, ...res.channels];
          const bounded = combined.length > 120 ? combined.slice(combined.length - 120) : combined;

          set({
            pagedChannels: bounded,
            pagedCursor: res.nextCursor,
            pagedHasMore: res.hasMore,
          });
        } catch (e) {
          if (startSeq !== categoryLoadSeq) return;
          console.error("[PlaylistStore] loadMoreChannels error:", e);
        }
      },

      searchChannels: async (query: string) => {
        const trimmed = query.trim();
        if (!trimmed) return [];
        return catalogDb.searchChannels(trimmed, 120, 0);
      },
    }),
    {
      name: "doggytv-playlists",
      storage: createJSONStorage(() => createDeduplicatingStorage(AsyncStorage)),
      partialize: (state) => ({
        playlists: state.playlists
          .filter((p) => Boolean(p) && typeof p.url === "string")
          .map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            lastUpdated: p.lastUpdated,
            channels: p.url.startsWith("local://") ? p.channels : [], // Strip remote channels
          })),
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<PlaylistState> | undefined;
        const raw = persisted?.playlists;
        const valid = Array.isArray(raw)
          ? raw.filter((p): p is Playlist => Boolean(p) && typeof p.url === "string")
          : [];
        if (
          valid.length === 0 ||
          (valid.length === 1 && valid[0].url === "local://doggytv-demo-channels")
        ) {
          return { ...currentState, playlists: [DEFAULT_DEMO_PLAYLIST] };
        }
        return {
          ...currentState,
          playlists: valid.map((p) => ({
            ...p,
            channels: Array.isArray(p.channels) ? p.channels : [],
          })),
        };
      },
    }
  )
);

// Trigger initial hydration from disk
usePlaylistStore.getState().hydrateFromDisk().catch(console.error);