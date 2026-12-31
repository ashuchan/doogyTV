import { usePlaylistStore } from "../playlist-store";
import { catalogDb } from "@/services/catalog-db";
import type { Channel } from "@/types/channel";

jest.mock("@/services/catalog-db", () => {
  // Generate 25,000 synthetic channels in mock SQLite database
  const TOTAL_SYNTHETIC = 25000;
  const mockCatalog: Channel[] = Array.from({ length: TOTAL_SYNTHETIC }, (_, i) => ({
    id: `synth-ch-${i + 1}`,
    name: `Channel ${i + 1}`,
    url: "",
    category: i % 2 === 0 ? "Sports" : "News",
    logo: `https://example.com/logo-${i + 1}.png`,
    source: "iptv",
    isLive: true,
  }));

  return {
    catalogDb: {
      init: jest.fn().mockResolvedValue(undefined),
      onHydrated: jest.fn(),
      getPlaylists: jest.fn().mockResolvedValue([]),
      getCategories: jest.fn().mockResolvedValue(["News", "Sports"]),
      syncPlaylist: jest.fn().mockResolvedValue({ status: "synced", channelCount: TOTAL_SYNTHETIC }),
      getCachedChannelsPaged: jest.fn().mockImplementation(({ category, cursor, limit = 60 }) => {
        let filtered = mockCatalog;
        if (category) {
          filtered = mockCatalog.filter((c) => c.category === category);
        }
        let startIndex = 0;
        if (cursor) {
          const foundIdx = filtered.findIndex((c) => c.id === cursor);
          if (foundIdx !== -1) {
            startIndex = foundIdx + 1;
          }
        }
        const slice = filtered.slice(startIndex, startIndex + limit);
        const nextCursor = slice.length > 0 ? slice[slice.length - 1].id : null;
        const hasMore = startIndex + slice.length < filtered.length;
        return Promise.resolve({
          channels: slice,
          nextCursor,
          hasMore,
          totalCount: filtered.length,
        });
      }),
      searchChannels: jest.fn().mockImplementation((query: string, limit = 120) => {
        const q = query.toLowerCase();
        return Promise.resolve(
          mockCatalog.filter((c) => c.name.toLowerCase().includes(q)).slice(0, limit)
        );
      }),
    },
  };
});

describe("Channels Viewport Memory Budget (< 1 MB JS RAM, max 120 rows)", () => {
  beforeEach(() => {
    usePlaylistStore.setState({
      pagedChannels: [],
      pagedCursor: null,
      pagedHasMore: false,
      pagedTotalCount: 0,
      activeCategory: null,
      activePlaylistId: null,
      loading: false,
    });
  });

  it("initial viewport load pulls exactly 60 rows", async () => {
    const { loadCategoryChannels } = usePlaylistStore.getState();
    await loadCategoryChannels(null);

    const state = usePlaylistStore.getState();
    expect(state.pagedChannels).toHaveLength(60);
    expect(state.pagedHasMore).toBe(true);
    expect(state.pagedTotalCount).toBe(25000);
    expect(state.pagedCursor).toBe("synth-ch-60");
  });

  it("loadMoreChannels grows viewport up to 120 rows", async () => {
    const { loadCategoryChannels, loadMoreChannels } = usePlaylistStore.getState();
    await loadCategoryChannels(null);
    expect(usePlaylistStore.getState().pagedChannels).toHaveLength(60);

    await loadMoreChannels();
    const state = usePlaylistStore.getState();
    expect(state.pagedChannels).toHaveLength(120);
    expect(state.pagedCursor).toBe("synth-ch-120");
  });

  it("repeated loadMoreChannels strictly clamps JS memory viewport to <= 120 rows", async () => {
    const { loadCategoryChannels, loadMoreChannels } = usePlaylistStore.getState();
    await loadCategoryChannels(null);

    // Call loadMoreChannels 10 times consecutively
    for (let i = 0; i < 10; i++) {
      await loadMoreChannels();
    }

    const state = usePlaylistStore.getState();
    // Budget invariant: Never exceed 120 items in JS RAM
    expect(state.pagedChannels.length).toBeLessThanOrEqual(120);
    expect(state.pagedChannels).toHaveLength(120);

    // Memory budget assertion: JSON payload of paged channels must be strictly < 1 MB (< 100 KB in practice)
    const jsonSize = JSON.stringify(state.pagedChannels).length;
    expect(jsonSize).toBeLessThan(1_000_000);
    expect(jsonSize).toBeLessThan(100_000); // Usually ~15-30 KB
  });

  it("category filtering switches viewport cleanly without leaking previous items", async () => {
    const { loadCategoryChannels } = usePlaylistStore.getState();

    await loadCategoryChannels("Sports");
    const sportsState = usePlaylistStore.getState();
    expect(sportsState.pagedChannels).toHaveLength(60);
    expect(sportsState.pagedChannels.every((c) => c.category === "Sports")).toBe(true);
    expect(sportsState.pagedTotalCount).toBe(12500);

    await loadCategoryChannels("News");
    const newsState = usePlaylistStore.getState();
    expect(newsState.pagedChannels).toHaveLength(60);
    expect(newsState.pagedChannels.every((c) => c.category === "News")).toBe(true);
    expect(newsState.pagedTotalCount).toBe(12500);
  });

  it("ignores stale async loadCategoryChannels and loadMoreChannels responses after rapid category switches", async () => {
    const mockedGetPaged = catalogDb.getCachedChannelsPaged as jest.Mock;
    const resolvers: Record<string, (val: any) => void> = {};
    const origImpl = mockedGetPaged.getMockImplementation();

    mockedGetPaged.mockImplementation(({ category, cursor }: any) => {
      const key = cursor ? `more:${category}` : `load:${category}`;
      return new Promise((resolve) => {
        resolvers[key] = resolve;
      });
    });

    try {
      const { loadCategoryChannels, loadMoreChannels } = usePlaylistStore.getState();

      // Start loading Sports, then immediately switch to News before Sports resolves
      const sportsPromise = loadCategoryChannels("Sports");
      const newsPromise = loadCategoryChannels("News");

      // News resolves first
      resolvers["load:News"]({
        channels: [{ id: "news-1", name: "News 1", url: "", category: "News" }],
        nextCursor: "news-1",
        hasMore: true,
        totalCount: 100,
      });
      await newsPromise;

      // Start paginating News, then switch to Movies before pagination resolves
      const moreNewsPromise = loadMoreChannels();
      const moviesPromise = loadCategoryChannels("Movies");

      // Stale Sports resolves last -> must be ignored
      resolvers["load:Sports"]({
        channels: [{ id: "sports-1", name: "Sports 1", url: "", category: "Sports" }],
        nextCursor: "sports-1",
        hasMore: true,
        totalCount: 50,
      });
      await sportsPromise;

      // Stale News loadMore resolves -> must be ignored
      resolvers["more:News"]({
        channels: [{ id: "news-2", name: "News 2", url: "", category: "News" }],
        nextCursor: "news-2",
        hasMore: false,
        totalCount: 100,
      });
      await moreNewsPromise;

      // Movies resolves -> must win cleanly
      resolvers["load:Movies"]({
        channels: [{ id: "movie-1", name: "Movie 1", url: "", category: "Movies" }],
        nextCursor: "movie-1",
        hasMore: false,
        totalCount: 1,
      });
      await moviesPromise;

      const state = usePlaylistStore.getState();
      expect(state.activeCategory).toBe("Movies");
      expect(state.pagedChannels).toEqual([
        { id: "movie-1", name: "Movie 1", url: "", category: "Movies" },
      ]);
      expect(state.pagedTotalCount).toBe(1);
      expect(state.pagedHasMore).toBe(false);
    } finally {
      if (origImpl) {
        mockedGetPaged.mockImplementation(origImpl);
      }
    }
  });

  it("clears pagedCursor and pagedHasMore immediately on category switch so loadMoreChannels cannot mix categories", async () => {
    const mockedGetPaged = catalogDb.getCachedChannelsPaged as jest.Mock;
    const origImpl = mockedGetPaged.getMockImplementation();
    const pending: { resolve?: (val: any) => void } = {};

    try {
      const { loadCategoryChannels, loadMoreChannels } = usePlaylistStore.getState();

      // Load Sports page 1 so pagedCursor & pagedHasMore are populated
      await loadCategoryChannels("Sports");
      expect(usePlaylistStore.getState().pagedHasMore).toBe(true);
      const sportsCursor = usePlaylistStore.getState().pagedCursor;
      expect(sportsCursor).toBeTruthy();

      mockedGetPaged.mockClear();
      mockedGetPaged.mockImplementation(({ category, cursor }: any) => {
        if (category === "News" && !cursor) {
          return new Promise((resolve) => {
            pending.resolve = resolve;
          });
        }
        throw new Error(`Unexpected mid-switch call: category=${category}, cursor=${cursor}`);
      });

      // Start switching to News (do NOT resolve yet)
      const newsPromise = loadCategoryChannels("News");
      expect(usePlaylistStore.getState().pagedCursor).toBeNull();
      expect(usePlaylistStore.getState().pagedHasMore).toBe(false);

      // Firing loadMoreChannels mid-switch must be a no-op (never reuse Sports cursor!)
      await loadMoreChannels();
      expect(mockedGetPaged).toHaveBeenCalledTimes(1);
      expect(mockedGetPaged).toHaveBeenCalledWith({
        category: "News",
        playlistId: undefined,
        limit: 60,
      });

      pending.resolve?.({
        channels: [{ id: "news-only-1", name: "News Only 1", url: "", category: "News" }],
        nextCursor: "news-only-1",
        hasMore: true,
        totalCount: 2,
      });
      await newsPromise;

      const state = usePlaylistStore.getState();
      expect(state.activeCategory).toBe("News");
      expect(state.pagedChannels).toEqual([
        { id: "news-only-1", name: "News Only 1", url: "", category: "News" },
      ]);
      expect(state.pagedCursor).toBe("news-only-1");
      expect(state.pagedHasMore).toBe(true);
    } finally {
      if (origImpl) {
        mockedGetPaged.mockImplementation(origImpl);
      }
    }
  });
});
