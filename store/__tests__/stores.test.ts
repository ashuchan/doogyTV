import { useRecentlyWatchedStore } from "../recently-watched-store";
import { useFavoritesStore } from "../favorites-store";
import { usePlaylistStore, DEFAULT_DEMO_PLAYLIST } from "../playlist-store";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn().mockResolvedValue(null),
  removeItem: jest.fn().mockResolvedValue(null),
  clear: jest.fn().mockResolvedValue(null),
}));

describe("Store Tests", () => {
  beforeEach(() => {
    useRecentlyWatchedStore.setState({ recentlyWatched: [] });
    useFavoritesStore.setState({ favorites: [] });
    usePlaylistStore.setState({
      playlists: [],
      loading: false,
      error: null,
    });
  });

  describe("useRecentlyWatchedStore", () => {
    it("should start with an empty recently watched list", () => {
      const state = useRecentlyWatchedStore.getState();
      expect(state.recentlyWatched).toEqual([]);
    });

    it("should add a channel to the beginning of the list", () => {
      const { addToRecentlyWatched } = useRecentlyWatchedStore.getState();
      addToRecentlyWatched("channel-1");
      expect(useRecentlyWatchedStore.getState().recentlyWatched).toEqual(["channel-1"]);

      addToRecentlyWatched("channel-2");
      expect(useRecentlyWatchedStore.getState().recentlyWatched).toEqual(["channel-2", "channel-1"]);
    });

    it("should move existing channel to front without creating duplicate entries", () => {
      const { addToRecentlyWatched } = useRecentlyWatchedStore.getState();
      addToRecentlyWatched("channel-1");
      addToRecentlyWatched("channel-2");
      addToRecentlyWatched("channel-3");
      addToRecentlyWatched("channel-1");

      expect(useRecentlyWatchedStore.getState().recentlyWatched).toEqual([
        "channel-1",
        "channel-3",
        "channel-2",
      ]);
    });

    it("should cap items at MAX_RECENT_ITEMS (10)", () => {
      const { addToRecentlyWatched } = useRecentlyWatchedStore.getState();
      for (let i = 1; i <= 15; i++) {
        addToRecentlyWatched(`channel-${i}`);
      }

      const list = useRecentlyWatchedStore.getState().recentlyWatched;
      expect(list.length).toBe(10);
      expect(list[0]).toBe("channel-15");
      expect(list[9]).toBe("channel-6");
    });

    it("should clear recently watched items", () => {
      const { addToRecentlyWatched, clearRecentlyWatched } = useRecentlyWatchedStore.getState();
      addToRecentlyWatched("channel-1");
      addToRecentlyWatched("channel-2");
      clearRecentlyWatched();

      expect(useRecentlyWatchedStore.getState().recentlyWatched).toEqual([]);
    });
  });

  describe("useFavoritesStore", () => {
    it("should start with an empty favorites list", () => {
      const state = useFavoritesStore.getState();
      expect(state.favorites).toEqual([]);
    });

    it("should add and remove favorite when toggled", () => {
      const { toggleFavorite } = useFavoritesStore.getState();
      
      toggleFavorite("channel-1");
      expect(useFavoritesStore.getState().favorites).toContain("channel-1");

      toggleFavorite("channel-1");
      expect(useFavoritesStore.getState().favorites).not.toContain("channel-1");
    });

    it("should add unique favorite items", () => {
      const { addFavorite } = useFavoritesStore.getState();
      addFavorite("channel-1");
      addFavorite("channel-1");

      expect(useFavoritesStore.getState().favorites).toEqual(["channel-1"]);
    });

    it("should remove existing favorite item", () => {
      const { addFavorite, removeFavorite } = useFavoritesStore.getState();
      addFavorite("channel-1");
      addFavorite("channel-2");
      removeFavorite("channel-1");

      expect(useFavoritesStore.getState().favorites).toEqual(["channel-2"]);
    });
  });

  describe("usePlaylistStore", () => {
    it("should default to https://iptv-org.github.io/iptv/index.m3u", async () => {
      expect(DEFAULT_DEMO_PLAYLIST.id).toBe("default-iptv-org");
      expect(DEFAULT_DEMO_PLAYLIST.url).toBe("https://iptv-org.github.io/iptv/index.m3u");
      // Missing playlistId cleanly resets loading to false
      await usePlaylistStore.getState().fetchPlaylists("nonexistent-id");
      expect(usePlaylistStore.getState().loading).toBe(false);
    });

    it("should have initial state with empty playlists", () => {
      const state = usePlaylistStore.getState();
      expect(state.playlists).toEqual([]);
      expect(state.loading).toBe(false);
      expect(state.error).toBeNull();
    });

    it("should add a playlist", () => {
      const { addPlaylist } = usePlaylistStore.getState();
      const mockPlaylist = {
        id: "p1",
        name: "Test Playlist",
        url: "http://example.com/playlist.m3u",
        channels: [
          { id: "c1", name: "News 24", url: "http://example.com/stream1.m3u8", category: "News" }
        ],
        lastUpdated: Date.now(),
      };

      addPlaylist(mockPlaylist);
      expect(usePlaylistStore.getState().playlists).toHaveLength(1);
      expect(usePlaylistStore.getState().playlists[0].name).toBe("Test Playlist");
    });

    it("should remove a playlist", () => {
      const { addPlaylist, removePlaylist } = usePlaylistStore.getState();
      const mockPlaylist = {
        id: "p1",
        name: "Test Playlist",
        url: "http://example.com/playlist.m3u",
        channels: [],
        lastUpdated: Date.now(),
      };

      addPlaylist(mockPlaylist);
      expect(usePlaylistStore.getState().playlists).toHaveLength(1);

      removePlaylist("p1");
      expect(usePlaylistStore.getState().playlists).toHaveLength(0);
    });

    it("should reset to default demo playlist", () => {
      const { resetToDefaultPlaylist } = usePlaylistStore.getState();
      resetToDefaultPlaylist();
      const playlists = usePlaylistStore.getState().playlists;
      expect(playlists).toHaveLength(1);
      expect(playlists[0].id).toBe("default-iptv-org");
      expect(playlists[0].url).toBe("https://iptv-org.github.io/iptv/index.m3u");
    });

    it("should fetch and update a single playlist and skip local:// playlists", async () => {
      const m3uParser = require("@/utils/m3u-parser");
      const spy = jest.spyOn(m3uParser, "fetchM3uPlaylist").mockResolvedValue({
        id: "p-remote",
        name: "Remote Updated",
        url: "https://example.com/list.m3u",
        channels: [{ id: "ch-1", name: "Live 1", url: "https://example.com/1.m3u8", category: "News" }],
        lastUpdated: Date.now(),
      });

      usePlaylistStore.setState({
        playlists: [
          { id: "p-remote", name: "Remote", url: "https://example.com/list.m3u", channels: [], lastUpdated: 0 },
          { id: "p-local", name: "Local", url: "local://demo", channels: [], lastUpdated: 0 },
        ],
      });

      await usePlaylistStore.getState().fetchPlaylists("p-remote");
      expect(usePlaylistStore.getState().playlists[0].name).toBe("Remote Updated");

      await usePlaylistStore.getState().fetchPlaylists("p-local");
      expect(spy).toHaveBeenCalledTimes(1);

      await usePlaylistStore.getState().fetchPlaylists();
      expect(spy).toHaveBeenCalledTimes(2);
      spy.mockRestore();
    });

    it("should set error when all remote playlists fail while keeping metadata", async () => {
      jest.spyOn(console, "error").mockImplementation(() => {});
      const m3uParser = require("@/utils/m3u-parser");
      const spy = jest.spyOn(m3uParser, "fetchM3uPlaylist").mockRejectedValueOnce(new Error("boom"));

      usePlaylistStore.setState({
        playlists: [
          { id: "p-fail", name: "Fail", url: "https://example.com/fail.m3u", channels: [], lastUpdated: 0 },
        ],
      });

      await usePlaylistStore.getState().fetchPlaylists();
      expect(usePlaylistStore.getState().playlists[0].name).toBe("Fail");
      expect(usePlaylistStore.getState().loading).toBe(false);
      expect(usePlaylistStore.getState().error).toMatch(/Failed to fetch playlists/);
      spy.mockRestore();
    });

    it("partialize strips remote channels but keeps metadata and local:// channels", () => {
      const options = usePlaylistStore.persist.getOptions();
      const partialize = options.partialize!;
      const sampleChannel = {
        id: "ch-1",
        name: "Channel 1",
        url: "https://example.com/1.m3u8",
        category: "News",
      };
      const result = partialize({
        playlists: [
          { id: "remote", name: "Remote", url: "https://iptv-org.github.io/iptv/index.m3u", channels: [sampleChannel], lastUpdated: 123 },
          { id: "local", name: "Local", url: "local://custom", channels: [sampleChannel], lastUpdated: 456 },
        ],
        loading: true,
        isBackgroundSyncing: false,
        error: "temp",
        addPlaylist: jest.fn(),
        removePlaylist: jest.fn(),
        resetToDefaultPlaylist: jest.fn(),
        fetchPlaylists: jest.fn(),
      } as any) as { playlists: Array<{ id: string; channels: unknown[]; lastUpdated: number }> };

      expect(result.playlists[0]).toEqual({
        id: "remote",
        name: "Remote",
        url: "https://iptv-org.github.io/iptv/index.m3u",
        lastUpdated: 123,
        channels: [],
      });
      expect(result.playlists[1].channels).toHaveLength(1);
    });

    it("merges only succeeded remote updates and preserves concurrent/rehydrated playlists", async () => {
      jest.spyOn(console, "error").mockImplementation(() => {});
      const m3uParser = require("@/utils/m3u-parser");
      let resolveOld!: (val: any) => void;
      const pendingOld = new Promise((r) => { resolveOld = r; });
      const spy = jest.spyOn(m3uParser, "fetchM3uPlaylist").mockImplementation((url: unknown) => {
        const u = String(url);
        if (u.includes("default")) return pendingOld;
        if (u.includes("ok.m3u")) {
          return Promise.resolve({
            id: "p-ok",
            name: "OK Updated",
            url: u,
            channels: [{ id: "ch-1", name: "Live 1", url: "https://example.com/1.m3u8", category: "News" }],
            lastUpdated: 2,
          });
        }
        return Promise.reject(new Error("boom"));
      });

      // Race: start bulk fetch with default, then rehydrate custom playlist before it finishes
      usePlaylistStore.setState({
        playlists: [{ id: "def", name: "Def", url: "https://example.com/default.m3u", channels: [], lastUpdated: 0 }],
      });
      const inFlight = usePlaylistStore.getState().fetchPlaylists();
      usePlaylistStore.setState({
        playlists: [{ id: "custom", name: "Custom 10k", url: "https://example.com/10k.m3u", channels: [], lastUpdated: 1 }],
      });
      resolveOld({ id: "def", name: "Def", url: "https://example.com/default.m3u", channels: [{ id: "x", name: "X", url: "https://x.com/1", category: "News" }], lastUpdated: 9 });
      await inFlight;
      expect(usePlaylistStore.getState().playlists).toHaveLength(1);
      expect(usePlaylistStore.getState().playlists[0].id).toBe("custom");

      // Partial failure: 1 ok, 1 fail -> error stays null and ok playlist updates
      usePlaylistStore.setState({
        playlists: [
          { id: "p-ok", name: "OK", url: "https://example.com/ok.m3u", channels: [], lastUpdated: 0 },
          { id: "p-fail", name: "Fail", url: "https://example.com/fail.m3u", channels: [], lastUpdated: 0 },
        ],
      });
      await usePlaylistStore.getState().fetchPlaylists();
      expect(usePlaylistStore.getState().error).toBeNull();
      expect(usePlaylistStore.getState().playlists[0].name).toBe("OK Updated");
      expect(usePlaylistStore.getState().playlists[1].name).toBe("Fail");
      spy.mockRestore();
    });

    it("merge preserves a custom remote playlist with empty channels and normalizes invalid entries", () => {
      const merge = usePlaylistStore.persist.getOptions().merge!;
      const customMerged = merge(
        {
          playlists: [
            { id: "custom-1", name: "My 10k List", url: "https://example.com/10k.m3u", channels: [], lastUpdated: 99 },
            { id: "bad", name: "Corrupt" } as any,
          ],
        },
        usePlaylistStore.getState()
      ) as ReturnType<typeof usePlaylistStore.getState>;
      expect(customMerged.playlists).toHaveLength(1);
      expect(customMerged.playlists[0].id).toBe("custom-1");
      expect(customMerged.playlists[0].channels).toEqual([]);

      // Empty array or legacy demo still resets to DEFAULT_DEMO_PLAYLIST
      const emptyMerged = merge(
        { playlists: [] },
        usePlaylistStore.getState()
      ) as ReturnType<typeof usePlaylistStore.getState>;
      expect(emptyMerged.playlists[0].id).toBe(DEFAULT_DEMO_PLAYLIST.id);

      const legacyMerged = merge(
        { playlists: [{ id: "old", name: "Demo", url: "local://doggytv-demo-channels", channels: [], lastUpdated: 1 }] },
        usePlaylistStore.getState()
      ) as ReturnType<typeof usePlaylistStore.getState>;
      expect(legacyMerged.playlists[0].id).toBe(DEFAULT_DEMO_PLAYLIST.id);
    });

    it("caches getPlaylistIndex via WeakMap and indexes channels by id and category", () => {
      const { getPlaylistIndex } = require("../playlist-store");
      const playlists = [
        {
          id: "p1",
          name: "Main",
          url: "https://example.com/p1.m3u",
          lastUpdated: 1,
          channels: [
            { id: "c1", name: "A", url: "https://example.com/a.m3u8", category: "News" },
            { id: "c2", name: "B", url: "https://example.com/b.m3u8", category: "Sports" },
          ],
        },
      ];
      const idx1 = getPlaylistIndex(playlists);
      const idx2 = getPlaylistIndex(playlists);
      expect(idx1).toBe(idx2);
      expect(idx1.allChannels).toHaveLength(2);
      expect(idx1.channelById.get("c2")?.name).toBe("B");
      expect(idx1.categories).toEqual(["News", "Sports"]);
      expect(idx1.channelsByCategory.News).toHaveLength(1);
    });

    it("handles semicolon-delimited and prototype-key categories safely in getPlaylistIndex", () => {
      const { getPlaylistIndex } = require("../playlist-store");
      const playlists = [
        {
          id: "p-proto",
          name: "Untrusted",
          url: "https://example.com/proto.m3u",
          lastUpdated: 1,
          channels: [
            {
              id: "c1",
              name: "Proto Safe",
              url: "https://example.com/1.m3u8",
              category: "constructor;toString;__proto__;News",
            },
          ],
        },
      ];
      const idx = getPlaylistIndex(playlists);
      expect(idx.channelsByCategory.constructor).toHaveLength(1);
      expect(idx.channelsByCategory.toString).toHaveLength(1);
      expect(idx.channelsByCategory["__proto__"]).toHaveLength(1);
      expect(idx.channelsByCategory.News).toHaveLength(1);
      expect(Object.getPrototypeOf(idx.channelsByCategory)).toBeNull();
    });

    it("coalesces concurrent bulk fetchPlaylists() calls and commits progressive batches", async () => {
      const m3uParser = require("@/utils/m3u-parser");
      let resolveFetch!: (val: any) => void;
      const pending = new Promise((r) => { resolveFetch = r; });
      const spy = jest.spyOn(m3uParser, "fetchM3uPlaylist").mockImplementation(
        (_url: unknown, _name: unknown, id: unknown, opts: any) => {
          opts?.onBatch?.(
            {
              id: String(id),
              name: "Batch",
              url: "https://example.com/big.m3u",
              channels: [{ id: "ch-1", name: "Early", url: "https://example.com/1.m3u8", category: "News" }],
              lastUpdated: 1,
            },
            false
          );
          return pending;
        }
      );

      usePlaylistStore.setState({
        playlists: [{ id: "big", name: "Big", url: "https://example.com/big.m3u", channels: [], lastUpdated: 0 }],
      });

      const pA = usePlaylistStore.getState().fetchPlaylists();
      const pB = usePlaylistStore.getState().fetchPlaylists();
      expect(spy).toHaveBeenCalledTimes(1);
      // After initial partial batch, loading unlocks while background sync continues
      expect(usePlaylistStore.getState().loading).toBe(false);
      expect(usePlaylistStore.getState().isBackgroundSyncing).toBe(true);
      expect(usePlaylistStore.getState().playlists[0].channels).toHaveLength(1);

      resolveFetch({
        id: "big",
        name: "Big",
        url: "https://example.com/big.m3u",
        channels: [
          { id: "ch-1", name: "Early", url: "https://example.com/1.m3u8", category: "News" },
          { id: "ch-2", name: "Late", url: "https://example.com/2.m3u8", category: "Sports" },
        ],
        lastUpdated: 2,
      });
      await Promise.all([pA, pB]);

      expect(usePlaylistStore.getState().isBackgroundSyncing).toBe(false);
      expect(usePlaylistStore.getState().playlists[0].channels).toHaveLength(2);
      spy.mockRestore();
    });

    it("commits progressive batch over small starter demo playlist and skips truncating larger playlists", async () => {
      const m3uParser = require("@/utils/m3u-parser");
      const makeChannels = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          id: `ch-${i}`,
          name: `Ch ${i}`,
          url: `https://example.com/${i}.m3u8`,
          category: "News",
        }));

      // 1. Fresh launch: 9 demo channels -> 200-channel partial batch MUST commit progressively
      let resolveDemo!: (val: any) => void;
      const demoPending = new Promise((r) => { resolveDemo = r; });
      const spy = jest.spyOn(m3uParser, "fetchM3uPlaylist").mockImplementation(
        (_url: unknown, _name: unknown, id: unknown, opts: any) => {
          opts?.onBatch?.(
            { id: String(id), name: "Demo", url: "https://iptv-org.github.io/iptv/index.m3u", channels: makeChannels(200), lastUpdated: 1 },
            false
          );
          return demoPending;
        }
      );

      usePlaylistStore.setState({ playlists: [DEFAULT_DEMO_PLAYLIST] });
      const demoFetch = usePlaylistStore.getState().fetchPlaylists();
      expect(usePlaylistStore.getState().loading).toBe(false);
      expect(usePlaylistStore.getState().isBackgroundSyncing).toBe(true);
      expect(usePlaylistStore.getState().playlists[0].channels).toHaveLength(200);
      resolveDemo({ ...DEFAULT_DEMO_PLAYLIST, channels: makeChannels(350), lastUpdated: 2 });
      await demoFetch;
      expect(usePlaylistStore.getState().playlists[0].channels).toHaveLength(350);
      expect(usePlaylistStore.getState().isBackgroundSyncing).toBe(false);

      // 2. Refresh: 500 existing channels -> 200-channel partial batch must NOT truncate
      let resolveRefresh!: (val: any) => void;
      const refreshPending = new Promise((r) => { resolveRefresh = r; });
      spy.mockImplementation((_url: unknown, _name: unknown, id: unknown, opts: any) => {
        opts?.onBatch?.(
          { id: String(id), name: "Big", url: "https://example.com/big.m3u", channels: makeChannels(200), lastUpdated: 1 },
          false
        );
        return refreshPending;
      });
      usePlaylistStore.setState({
        playlists: [{ id: "big", name: "Big", url: "https://example.com/big.m3u", channels: makeChannels(500), lastUpdated: 1 }],
      });
      const refreshFetch = usePlaylistStore.getState().fetchPlaylists();
      expect(usePlaylistStore.getState().playlists[0].channels).toHaveLength(500);
      resolveRefresh({ id: "big", name: "Big", url: "https://example.com/big.m3u", channels: makeChannels(600), lastUpdated: 2 });
      await refreshFetch;
      expect(usePlaylistStore.getState().playlists[0].channels).toHaveLength(600);
      spy.mockRestore();
    });
  });

  describe("useTVNavigationStore", () => {
    it("bounds screenFocusMemory, clears jiotv entries, tracks source/slot, and warns on deep scope stack", () => {
      const { useTVNavigationStore } = require("../tv-navigation-store");
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
      useTVNavigationStore.setState({
        activeSource: "iptv",
        sidebarFocusSlot: "tabs",
        screenFocusMemory: {},
        focusScopeStack: [],
      });

      const store = useTVNavigationStore.getState();
      store.setActiveZone("sidebar");
      store.setSidebarIndex(2);
      store.setLastFocusedCardKey("card-1");
      store.setActiveSource("jiotv");
      store.setSidebarFocusSlot("source");
      store.setScreenFocus("home", 1, 2);
      store.setScreenFocus("guide", 2, 1);
      store.setScreenFocus("jiotv:channels", 3, 1);
      store.setScreenFocus("iptv:channels", 2, 0);
      store.setScreenFocus("unbounded:arbitrary-key", 9, 9);
      store.setScreenFocus("a:b:c", 1, 1);

      expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");
      expect(useTVNavigationStore.getState().sidebarIndex).toBe(2);
      expect(useTVNavigationStore.getState().lastFocusedCardKey).toBe("card-1");
      expect(useTVNavigationStore.getState().activeSource).toBe("jiotv");
      expect(useTVNavigationStore.getState().sidebarFocusSlot).toBe("source");
      expect(useTVNavigationStore.getState().screenFocusMemory).toEqual({
        home: { row: 1, col: 2 },
        guide: { row: 2, col: 1 },
        "jiotv:channels": { row: 3, col: 1 },
        "iptv:channels": { row: 2, col: 0 },
      });

      store.clearJioTVFocusMemory();
      expect(useTVNavigationStore.getState().screenFocusMemory).toEqual({
        home: { row: 1, col: 2 },
        guide: { row: 2, col: 1 },
        "iptv:channels": { row: 2, col: 0 },
      });

      store.pushFocusScope("s1");
      store.pushFocusScope("s2");
      store.pushFocusScope("s3");
      store.pushFocusScope("s4");
      expect(warnSpy).toHaveBeenCalledTimes(1);
      store.popFocusScope("s4");
      expect(useTVNavigationStore.getState().focusScopeStack).toEqual(["s1", "s2", "s3"]);
      warnSpy.mockRestore();
    });
  });

  describe("WeakMap store index helpers", () => {
    it("getGroupCountMap memoizes, deduplicates per group, and uses null-prototype map", () => {
      const { getGroupCountMap } = require("../custom-group-store");
      const groups = [
        {
          id: "g1",
          name: "G1",
          channelIds: ["c1", "c1", "constructor", "toString", "__proto__"],
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: "g2",
          name: "G2",
          channelIds: ["c1", "c2", "__proto__"],
          createdAt: 1,
          updatedAt: 1,
        },
      ];
      const counts1 = getGroupCountMap(groups);
      const counts2 = getGroupCountMap(groups);
      expect(counts1).toBe(counts2);
      expect(Object.getPrototypeOf(counts1)).toBeNull();
      expect(counts1.c1).toBe(2);
      expect(counts1.c2).toBe(1);
      expect(counts1.constructor).toBe(1);
      expect(counts1.toString).toBe(1);
      expect(counts1["__proto__"]).toBe(2);
    });

    it("getFavoriteSet memoizes and provides O(1) membership checks", () => {
      const { getFavoriteSet } = require("../favorites-store");
      const favs = ["c1", "c3", "c1"];
      const set1 = getFavoriteSet(favs);
      const set2 = getFavoriteSet(favs);
      expect(set1).toBe(set2);
      expect(set1.size).toBe(2);
      expect(set1.has("c1")).toBe(true);
      expect(set1.has("c2")).toBe(false);
      expect(set1.has("c3")).toBe(true);
    });
  });
});
