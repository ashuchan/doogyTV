import { CatalogDbService } from "../catalog-db";
import { summaryToChannel, catalogPlaylistToPlaylist } from "../catalog-db.types";
import { tvMemory } from "@/modules/tv-memory";
import type { CatalogChannelSummary, CatalogPlaylist } from "@/modules/tv-memory";

jest.mock("@/modules/tv-memory", () => {
  const mockTvMemory = {
    catalogGetPlaylists: jest.fn().mockResolvedValue([
      { id: "pl-1", name: "News", channelCount: 50, lastSyncedMs: 1000, lastAccessedMs: 1000 },
    ]),
    catalogGetPlaylist: jest.fn().mockImplementation((id: string) => {
      if (id === "pl-1") {
        return Promise.resolve({
          id: "pl-1",
          name: "News",
          channelCount: 50,
          lastSyncedMs: 1000,
          lastAccessedMs: 1000,
        });
      }
      return Promise.resolve(null);
    }),
    catalogSyncPlaylist: jest.fn().mockResolvedValue({
      status: "synced",
      channelCount: 50,
    }),
    catalogIngestM3uContent: jest.fn().mockResolvedValue({
      status: "synced",
      channelCount: 10,
    }),
    catalogDeletePlaylist: jest.fn().mockResolvedValue(true),
    catalogGetChannelsPaged: jest.fn().mockResolvedValue({
      channels: [
        {
          id: "ch-1",
          playlistId: "pl-1",
          name: "CNN HD",
          logoUrl: "https://example.com/cnn.png",
          groupTitle: "News;Live",
          categories: ["News", "Live"],
          tvgId: "cnn.us",
          tvgName: "CNN",
          channelNumber: 101,
          sortOrder: 0,
        },
      ],
      nextCursor: "ch-1",
      hasMore: false,
      totalCount: 1,
    }),
    catalogGetChannel: jest.fn().mockImplementation((id: string) => {
      if (id === "ch-1") {
        return Promise.resolve({
          id: "ch-1",
          playlistId: "pl-1",
          name: "CNN HD",
          logoUrl: "https://example.com/cnn.png",
          groupTitle: "News",
          categories: ["News"],
          tvgId: "cnn.us",
          tvgName: "CNN",
          channelNumber: 101,
          sortOrder: 0,
        });
      }
      return Promise.resolve(null);
    }),
    catalogGetChannelsByIds: jest.fn().mockResolvedValue([
      {
        id: "ch-1",
        playlistId: "pl-1",
        name: "CNN HD",
        logoUrl: "https://example.com/cnn.png",
        groupTitle: "News",
        categories: ["News"],
        sortOrder: 0,
      },
    ]),
    catalogGetCategories: jest.fn().mockResolvedValue(["News", "Sports", "Movies"]),
    catalogSearchChannels: jest.fn().mockResolvedValue([
      {
        id: "ch-1",
        playlistId: "pl-1",
        name: "CNN HD",
        groupTitle: "News",
        categories: ["News"],
        sortOrder: 0,
      },
    ]),
    catalogGetDecryptedStreamUrl: jest.fn().mockImplementation((id: string) => {
      if (id === "ch-1") return Promise.resolve("https://stream.example.com/cnn.m3u8");
      return Promise.resolve(null);
    }),
    catalogGetFavorites: jest.fn().mockResolvedValue([
      { channelId: "ch-1", source: "iptv", addedAtMs: 12345 },
    ]),
    catalogSetFavorite: jest.fn().mockResolvedValue(true),
    catalogGetRecentlyWatched: jest.fn().mockResolvedValue([
      { channelId: "ch-1", name: "CNN HD", source: "iptv", watchedAtMs: 12345 },
    ]),
    catalogRecordRecentlyWatched: jest.fn().mockResolvedValue(true),
    catalogClearRecentlyWatched: jest.fn().mockResolvedValue(true),
    catalogGetCustomGroups: jest.fn().mockResolvedValue([
      { id: "grp-1", name: "My Favorites", channelIds: ["ch-1"] },
    ]),
    catalogCreateCustomGroup: jest.fn().mockResolvedValue({
      id: "grp-2",
      name: "Sports Only",
      channelIds: [],
    }),
    catalogRenameCustomGroup: jest.fn().mockResolvedValue(true),
    catalogDeleteCustomGroup: jest.fn().mockResolvedValue(true),
    catalogAddChannelToCustomGroup: jest.fn().mockResolvedValue(true),
    catalogRemoveChannelFromCustomGroup: jest.fn().mockResolvedValue(true),
  };
  return { tvMemory: mockTvMemory };
});

jest.mock("../async-storage-migration", () => ({
  runAsyncStorageMigration: jest.fn().mockResolvedValue({
    playlistsMigrated: 1,
    favoritesMigrated: 1,
    recentlyWatchedMigrated: 1,
    customGroupsMigrated: 1,
    alreadyMigrated: false,
  }),
}));

describe("CatalogDbService", () => {
  let service: CatalogDbService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CatalogDbService();
  });

  describe("Lifecycle and Hydration", () => {
    it("initializes once and notifies listeners", async () => {
      const listener = jest.fn();
      const unsubscribe = service.onHydrated(listener);

      expect(service.isHydrated).toBe(false);
      await service.init();
      expect(service.isHydrated).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);

      // Calling onHydrated after hydration executes callback immediately
      const postListener = jest.fn();
      service.onHydrated(postListener);
      expect(postListener).toHaveBeenCalledTimes(1);

      unsubscribe();
    });

    it("idempotently handles multiple concurrent init calls", async () => {
      const init1 = service.init();
      const init2 = service.init();
      await Promise.all([init1, init2]);
      expect(tvMemory.catalogGetPlaylists).toHaveBeenCalledTimes(1);
    });
  });

  describe("Playlists and Ingestion", () => {
    it("retrieves playlists and single playlist", async () => {
      const playlists = await service.getPlaylists();
      expect(playlists).toHaveLength(1);
      expect(playlists[0].name).toBe("News");

      const p1 = await service.getPlaylist("pl-1");
      expect(p1?.id).toBe("pl-1");

      const pNone = await service.getPlaylist("unknown");
      expect(pNone).toBeNull();
    });

    it("syncs, ingests, and deletes playlists", async () => {
      const syncRes = await service.syncPlaylist("pl-1", "https://example.com/news.m3u", "News");
      expect(syncRes.channelCount).toBe(50);

      const ingestRes = await service.ingestM3uContent("pl-local", "Local", "local://custom", "#EXTM3U");
      expect(ingestRes.channelCount).toBe(10);

      const deleted = await service.deletePlaylist("pl-1");
      expect(deleted).toBe(true);
    });
  });

  describe("Paged Channels and Cursor Operations", () => {
    it("retrieves paged channels and maps summaries to Channel instances", async () => {
      const page = await service.getCachedChannelsPaged({ limit: 60 });
      expect(page.channels).toHaveLength(1);
      const ch = page.channels[0];
      expect(ch.id).toBe("ch-1");
      expect(ch.name).toBe("CNN HD");
      expect(ch.url).toBe(""); // Plaintext stream URLs never stored in summaries
      expect(ch.category).toBe("News");
      expect(ch.logo).toBe("https://example.com/cnn.png");
    });

    it("retrieves single channel and batch resolution", async () => {
      const ch = await service.getChannel("ch-1");
      expect(ch?.name).toBe("CNN HD");

      const missing = await service.getChannel("ch-missing");
      expect(missing).toBeNull();

      const batch = await service.getChannelsByIds(["ch-1"]);
      expect(batch).toHaveLength(1);
      expect(batch[0].id).toBe("ch-1");
    });

    it("retrieves categories and searches channels", async () => {
      const categories = await service.getCategories();
      expect(categories).toEqual(["News", "Sports", "Movies"]);

      const results = await service.searchChannels("CNN");
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe("CNN HD");
    });

    it("decrypts ephemeral stream URL Just-In-Time", async () => {
      const url = await service.getDecryptedStreamUrl("ch-1");
      expect(url).toBe("https://stream.example.com/cnn.m3u8");

      const missingUrl = await service.getDecryptedStreamUrl("ch-missing");
      expect(missingUrl).toBeNull();
    });
  });

  describe("Favorites and Recently Watched", () => {
    it("manages favorites", async () => {
      const favs = await service.getFavorites();
      expect(favs).toHaveLength(1);
      expect(favs[0].channelId).toBe("ch-1");

      const added = await service.setFavorite("ch-2", true, "iptv");
      expect(added).toBe(true);
      expect(tvMemory.catalogSetFavorite).toHaveBeenCalledWith("ch-2", true, "iptv");
    });

    it("manages recently watched", async () => {
      const recents = await service.getRecentlyWatched(10);
      expect(recents).toHaveLength(1);
      expect(recents[0].channelId).toBe("ch-1");

      const recorded = await service.recordRecentlyWatched("ch-2", "iptv", "Sports HD", null);
      expect(recorded).toBe(true);
      expect(tvMemory.catalogRecordRecentlyWatched).toHaveBeenCalledWith("ch-2", "iptv", "Sports HD", null);

      const cleared = await service.clearRecentlyWatched();
      expect(cleared).toBe(true);
    });
  });

  describe("Custom Groups", () => {
    it("handles full CRUD for custom groups", async () => {
      const groups = await service.getCustomGroups();
      expect(groups).toHaveLength(1);
      expect(groups[0].name).toBe("My Favorites");

      const created = await service.createCustomGroup("grp-2", "Sports Only");
      expect(created.name).toBe("Sports Only");

      const renamed = await service.renameCustomGroup("grp-1", "Updated Favs");
      expect(renamed).toBe(true);

      const addedCh = await service.addChannelToCustomGroup("grp-1", "ch-2");
      expect(addedCh).toBe(true);

      const removedCh = await service.removeChannelFromCustomGroup("grp-1", "ch-2");
      expect(removedCh).toBe(true);

      const deleted = await service.deleteCustomGroup("grp-1");
      expect(deleted).toBe(true);
    });
  });

  describe("Mappers", () => {
    it("summaryToChannel converts CatalogChannelSummary to Channel with empty url", () => {
      const summary: CatalogChannelSummary = {
        id: "ch-99",
        playlistId: "pl-99",
        name: "BBC World",
        logoUrl: "https://example.com/bbc.png",
        groupTitle: "News",
        categories: ["News"],
        tvgId: "bbc.world",
        channelNumber: 5,
        sortOrder: 0,
      };
      const channel = summaryToChannel(summary);
      expect(channel.id).toBe("ch-99");
      expect(channel.name).toBe("BBC World");
      expect(channel.url).toBe("");
      expect(channel.logo).toBe("https://example.com/bbc.png");
      expect(channel.category).toBe("News");
      expect(channel.tvgId).toBe("bbc.world");
      expect(channel.channelNumber).toBe(5);
      expect(channel.source).toBe("iptv");
    });

    it("catalogPlaylistToPlaylist converts CatalogPlaylist to Playlist with empty channels and url", () => {
      const catPlaylist: CatalogPlaylist = {
        id: "pl-abc",
        name: "Global IPTV",
        channelCount: 1500,
        lastSyncedMs: 1700000000000,
        lastAccessedMs: 1700000000000,
      };
      const playlist = catalogPlaylistToPlaylist(catPlaylist);
      expect(playlist.id).toBe("pl-abc");
      expect(playlist.name).toBe("Global IPTV");
      expect(playlist.url).toBe("");
      expect(playlist.channels).toEqual([]);
      expect(playlist.lastUpdated).toBe(1700000000000);
    });
  });
});
