import AsyncStorage from "@react-native-async-storage/async-storage";
import { runAsyncStorageMigration, MIGRATION_SENTINEL_KEY } from "../async-storage-migration";
import { tvMemory } from "@/modules/tv-memory";

jest.mock("@/modules/tv-memory", () => ({
  tvMemory: {
    catalogCreateCustomGroup: jest.fn().mockResolvedValue({ id: "g1", name: "News" }),
    catalogAddChannelToCustomGroup: jest.fn().mockResolvedValue(true),
    catalogSetFavorite: jest.fn().mockResolvedValue(true),
    catalogRecordRecentlyWatched: jest.fn().mockResolvedValue(true),
    catalogSyncPlaylist: jest.fn().mockResolvedValue({ status: "synced", channelCount: 10 }),
  },
}));

describe("runAsyncStorageMigration", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it("returns alreadyMigrated: true and does nothing if sentinel is already set", async () => {
    await AsyncStorage.setItem(MIGRATION_SENTINEL_KEY, "true");

    const summary = await runAsyncStorageMigration();

    expect(summary.alreadyMigrated).toBe(true);
    expect(summary.playlistsMigrated).toBe(0);
    expect(summary.favoritesMigrated).toBe(0);
    expect(tvMemory.catalogSyncPlaylist).not.toHaveBeenCalled();
    expect(tvMemory.catalogSetFavorite).not.toHaveBeenCalled();
  });

  it("migrates legacy custom groups, favorites, recently watched, and playlists", async () => {
    const legacyGroups = {
      state: {
        groups: [
          { id: "grp-1", name: "News Channels", icon: "📰", channelIds: ["ch-1", "ch-2"] },
        ],
      },
      version: 0,
    };

    const legacyFavorites = {
      state: {
        favorites: ["ch-1", "jiotv:101"],
      },
      version: 0,
    };

    const legacyRecentlyWatched = {
      state: {
        recentlyWatched: ["ch-1", "ch-2"],
      },
      version: 0,
    };

    const legacyPlaylists = {
      state: {
        playlists: [
          {
            id: "pl-1",
            name: "IPTV Org",
            url: "https://example.com/playlist.m3u",
            lastUpdated: 1000,
            channels: [{ id: "ch-1", name: "Channel 1", url: "https://stream.m3u8" }],
          },
          {
            id: "pl-local",
            name: "Local",
            url: "local://custom",
            lastUpdated: 2000,
            channels: [],
          },
        ],
      },
      version: 0,
    };

    await AsyncStorage.setItem("doggytv-custom-groups", JSON.stringify(legacyGroups));
    await AsyncStorage.setItem("doggytv-favorites", JSON.stringify(legacyFavorites));
    await AsyncStorage.setItem("doggytv-recently-watched", JSON.stringify(legacyRecentlyWatched));
    await AsyncStorage.setItem("doggytv-playlists", JSON.stringify(legacyPlaylists));

    const summary = await runAsyncStorageMigration();

    expect(summary.alreadyMigrated).toBe(false);
    expect(summary.customGroupsMigrated).toBe(1);
    expect(summary.favoritesMigrated).toBe(2);
    expect(summary.recentlyWatchedMigrated).toBe(2);
    expect(summary.playlistsMigrated).toBe(2);

    // Verify custom groups created and channels added
    expect(tvMemory.catalogCreateCustomGroup).toHaveBeenCalledWith("grp-1", "News Channels");
    expect(tvMemory.catalogAddChannelToCustomGroup).toHaveBeenCalledWith("grp-1", "ch-1");
    expect(tvMemory.catalogAddChannelToCustomGroup).toHaveBeenCalledWith("grp-1", "ch-2");

    // Verify favorites
    expect(tvMemory.catalogSetFavorite).toHaveBeenCalledWith("ch-1", true, "iptv");
    expect(tvMemory.catalogSetFavorite).toHaveBeenCalledWith("jiotv:101", true, "jiotv");

    // Verify recently watched
    expect(tvMemory.catalogRecordRecentlyWatched).toHaveBeenCalledWith("ch-2", "iptv", "ch-2", null);
    expect(tvMemory.catalogRecordRecentlyWatched).toHaveBeenCalledWith("ch-1", "iptv", "ch-1", null);

    // Verify remote playlist synced, local skipped
    expect(tvMemory.catalogSyncPlaylist).toHaveBeenCalledWith("pl-1", "https://example.com/playlist.m3u", "IPTV Org", false);

    // Verify legacy keys were purged
    const favs = await AsyncStorage.getItem("doggytv-favorites");
    expect(favs).toBeNull();
    const recents = await AsyncStorage.getItem("doggytv-recently-watched");
    expect(recents).toBeNull();
    const grps = await AsyncStorage.getItem("doggytv-custom-groups");
    expect(grps).toBeNull();

    // Verify sentinel was set
    const sentinel = await AsyncStorage.getItem(MIGRATION_SENTINEL_KEY);
    expect(sentinel).toBe("true");

    // Verify compacted playlists in AsyncStorage has empty channels array
    const compacted = await AsyncStorage.getItem("doggytv-playlists");
    expect(compacted).not.toBeNull();
    const parsedCompacted = JSON.parse(compacted!);
    expect(parsedCompacted.state.playlists[0].channels).toEqual([]);
  });

  it("handles corrupted JSON gracefully without failing closed permanently", async () => {
    await AsyncStorage.setItem("doggytv-custom-groups", "invalid-json{{{{");
    await AsyncStorage.setItem("doggytv-favorites", "{corrupt}");

    const summary = await runAsyncStorageMigration();

    expect(summary.alreadyMigrated).toBe(false);
    expect(summary.customGroupsMigrated).toBe(0);
    expect(summary.favoritesMigrated).toBe(0);

    const sentinel = await AsyncStorage.getItem(MIGRATION_SENTINEL_KEY);
    expect(sentinel).toBe("true");
  });
});
