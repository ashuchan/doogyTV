import { EpgLruCache, MAX_EPG_LRU_ENTRIES, TRIM_EVICT_LEVELS, useEpgStore } from "../epg-store";
import { epgService, type EpgNowNext } from "@/services/epg-service";
import AsyncStorage from "@react-native-async-storage/async-storage";

describe("epgStore and EpgLruCache", () => {
  const createMockItem = (channelId: string): EpgNowNext => ({
    channelId,
    source: "iptv",
    now: {
      channelId,
      title: `Program ${channelId}`,
      subTitle: null,
      description: null,
      category: null,
      startEpochMs: Date.now() - 1000,
      endEpochMs: Date.now() + 3600000,
      iconUrl: null,
    },
    next: null,
    matchTier: 1,
    effectiveShiftMin: 0,
    updatedAtMs: Date.now(),
  });

  beforeEach(() => {
    useEpgStore.getState().clearCache();
    jest.clearAllMocks();
  });

  it("enforces max entries ceiling (60) in EpgLruCache", () => {
    const cache = new EpgLruCache(MAX_EPG_LRU_ENTRIES);
    expect(MAX_EPG_LRU_ENTRIES).toBe(60);

    for (let i = 0; i < 70; i++) {
      cache.set(`ch-${i}`, createMockItem(`ch-${i}`));
    }

    expect(cache.size).toBe(60);
    // Oldest items (0..9) should have been evicted
    expect(cache.get("ch-0")).toBeNull();
    expect(cache.get("ch-9")).toBeNull();
    // Newest items should be present
    expect(cache.get("ch-69")).not.toBeNull();
    expect(cache.get("ch-10")).not.toBeNull();
  });

  it("refreshes MRU order on get and update", () => {
    const cache = new EpgLruCache(3);
    cache.set("a", createMockItem("a"));
    cache.set("b", createMockItem("b"));
    cache.set("c", createMockItem("c"));

    // Access 'a', making it MRU
    expect(cache.get("a")).not.toBeNull();

    // Adding 'd' should evict 'b' (oldest), not 'a'
    cache.set("d", createMockItem("d"));
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")).not.toBeNull();
    expect(cache.get("c")).not.toBeNull();
    expect(cache.get("d")).not.toBeNull();
  });

  it("evicts on OS memory trim levels {5, 10, 15, 60, 80}", () => {
    expect(TRIM_EVICT_LEVELS).toEqual(new Set([5, 10, 15, 60, 80]));

    const store = useEpgStore.getState();
    const cache = new EpgLruCache(10);
    for (let i = 0; i < 10; i++) {
      cache.set(`ch-${i}`, createMockItem(`ch-${i}`));
    }

    cache.trimTo(5);
    expect(cache.size).toBe(5);

    cache.clear();
    expect(cache.size).toBe(0);

    // Verify store evictOnTrim method
    store.evictOnTrim(80);
    expect(useEpgStore.getState().nowNextByChannel).toEqual({});
  });

  it("never writes or reads from AsyncStorage (strict RAM-only budget)", () => {
    const setItemSpy = jest.spyOn(AsyncStorage, "setItem");
    const getItemSpy = jest.spyOn(AsyncStorage, "getItem");

    const store = useEpgStore.getState();
    store.clearCache();
    store.evictOnTrim(15);

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(getItemSpy).not.toHaveBeenCalled();
  });

  it("fetches, caches in LRU, and serves from cache on subsequent calls", async () => {
    const mockItem = createMockItem("ch-100");
    const getSpy = jest.spyOn(epgService, "getNowNext").mockResolvedValue(mockItem);

    const store = useEpgStore.getState();
    const res1 = await store.fetchNowNext("ch-100");
    expect(res1).toEqual(mockItem);
    expect(getSpy).toHaveBeenCalledTimes(1);

    // Second call serves from LRU cache without calling epgService again
    const res2 = await store.fetchNowNext("ch-100");
    expect(res2).toEqual(mockItem);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("prefetches channels batch bounded to 30", async () => {
    const getSpy = jest.spyOn(epgService, "getNowNext").mockImplementation(async (ch: any) => {
      const id = typeof ch === "string" ? ch : ch.id;
      return createMockItem(id);
    });

    const channels = Array.from({ length: 40 }, (_, i) => ({ id: `batch-ch-${i}` }));
    const store = useEpgStore.getState();
    await store.prefetchNowNextBatch(channels);

    // Only 30 items prefetched
    expect(getSpy).toHaveBeenCalledTimes(30);
  });

  it("triggers syncSources and tracks isSyncing and lastSyncMs", async () => {
    jest.spyOn(epgService, "syncAll").mockResolvedValue([]);
    const store = useEpgStore.getState();

    expect(store.lastSyncMs).toBeNull();
    await store.syncSources(true);

    expect(epgService.syncAll).toHaveBeenCalledWith(true);
    expect(useEpgStore.getState().lastSyncMs).not.toBeNull();
    expect(useEpgStore.getState().isSyncing).toBe(false);
  });

  it("prevents stale in-flight write-back and task clobber on invalidateChannel and clearCache", async () => {
    const cache = new EpgLruCache(5);
    cache.set("del-me", createMockItem("del-me"));
    expect(cache.delete("del-me")).toBe(true);
    expect(cache.get("del-me")).toBeNull();

    // 1. invalidateChannel mid-flight must reject old result and allow immediate fresh fetch
    let resolveStale!: (v: EpgNowNext | null) => void;
    let resolveFresh!: (v: EpgNowNext | null) => void;
    const stalePromise = new Promise<EpgNowNext | null>((r) => {
      resolveStale = r;
    });
    const freshPromise = new Promise<EpgNowNext | null>((r) => {
      resolveFresh = r;
    });
    const getSpy = jest
      .spyOn(epgService, "getNowNext")
      .mockReturnValueOnce(stalePromise)
      .mockReturnValueOnce(freshPromise);

    const store = useEpgStore.getState();
    const p1 = store.fetchNowNext("race-ch", true);
    store.invalidateChannel("race-ch");
    const p2 = store.fetchNowNext("race-ch", true);

    const freshItem = createMockItem("race-ch");
    (freshItem.now as any).title = "Fresh Override Show";
    resolveFresh(freshItem);
    await p2;
    expect(useEpgStore.getState().nowNextByChannel["race-ch"]?.now?.title).toBe(
      "Fresh Override Show"
    );

    const staleItem = createMockItem("race-ch");
    (staleItem.now as any).title = "Stale Old Show";
    resolveStale(staleItem);
    expect(await p1).toBeNull();
    expect(useEpgStore.getState().nowNextByChannel["race-ch"]?.now?.title).toBe(
      "Fresh Override Show"
    );
    expect(getSpy).toHaveBeenCalledTimes(2);

    // 2. clearCache mid-flight on an unmapped channel must also discard write-back
    let resolveUnmapped!: (v: EpgNowNext | null) => void;
    getSpy.mockReturnValueOnce(
      new Promise<EpgNowNext | null>((r) => {
        resolveUnmapped = r;
      })
    );
    const p3 = store.fetchNowNext("brand-new-ch", true);
    store.clearCache();
    resolveUnmapped(createMockItem("brand-new-ch"));
    expect(await p3).toBeNull();
    expect(useEpgStore.getState().nowNextByChannel["brand-new-ch"]).toBeUndefined();
  });
});
