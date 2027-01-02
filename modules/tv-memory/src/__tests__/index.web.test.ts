import { createTvMemoryAdapter, WebCatalogState } from "../index.web";

describe("modules/tv-memory web adapter", () => {
  it("provides full type compatibility and exposes the shared budget contract on web", () => {
    const adapter = createTvMemoryAdapter();
    expect(adapter.isAvailable).toBe(true);

    const budget = adapter.getBudget();
    expect(budget.glideRam.memoryCacheMb).toBe(32);
    expect(budget.flatList.windowSize).toBe(7);
    expect(budget.flatList.removeClippedSubviews).toBe(false);
  });

  it("handles navigator.deviceMemory probe correctly", () => {
    const origNav = global.navigator;
    try {
      Object.defineProperty(global, "navigator", {
        value: { deviceMemory: 1, onLine: true },
        configurable: true,
      });
      const adapter = createTvMemoryAdapter();
      expect(adapter.getCapabilities().isLowRamDevice).toBe(true);
      expect(adapter.getStatus().ramTier).toBe("lowRam");
      const lowBudget = adapter.getBudget();
      expect(lowBudget.glideRam.memoryCacheMb).toBe(16);
      expect(lowBudget.flatList.windowSize).toBe(5);
    } finally {
      Object.defineProperty(global, "navigator", { value: origNav, configurable: true });
    }
  });

  it("supports web trim listeners and unsubscription", async () => {
    const adapter = createTvMemoryAdapter();
    const calls: number[] = [];
    const sub = adapter.addTrimListener((lvl) => calls.push(lvl));

    await adapter.trimMemory(15);
    expect(calls).toEqual([15]);

    sub.remove();
    await adapter.trimMemory(20);
    expect(calls).toEqual([15]);
  });

  it("manages web catalog playlists, paged channels, and search", async () => {
    const state = new WebCatalogState();
    const adapter = createTvMemoryAdapter(state);

    const m3u = `
      #EXTM3U
      #EXTINF:-1 tvg-logo="https://ex.com/logo1.png" group-title="Sports;HD",Star Sports 1 HD
      https://example.com/star1.m3u8
      #EXTINF:-1 group-title="News",BBC News
      https://example.com/bbc.m3u8
      #EXTINF:-1 group-title="Sports",Sony Sports
      https://example.com/sony.m3u8
    `;

    const ingestRes = await adapter.catalogIngestM3uContent("pl-web-1", "Web Sports", "https://ex.com/m.m3u", m3u);
    expect(ingestRes.status).toBe("synced");
    expect(ingestRes.channelCount).toBe(3);

    const playlists = await adapter.catalogGetPlaylists();
    expect(playlists.length).toBe(1);
    expect(playlists[0].name).toBe("Web Sports");

    const singlePl = await adapter.catalogGetPlaylist("pl-web-1");
    expect(singlePl?.id).toBe("pl-web-1");

    // Keyset pagination with limit clamp <= 120
    const page1 = await adapter.catalogGetChannelsPaged({ playlistId: "pl-web-1", limit: 2 });
    expect(page1.channels.length).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeDefined();

    const page2 = await adapter.catalogGetChannelsPaged({ playlistId: "pl-web-1", cursor: page1.nextCursor!, limit: 2 });
    expect(page2.channels.length).toBe(1);
    expect(page2.hasMore).toBe(false);

    // Category filter
    const sportsOnly = await adapter.catalogGetChannelsPaged({ playlistId: "pl-web-1", category: "sports" });
    expect(sportsOnly.channels.length).toBe(2);

    // Search channels
    const searchRes = await adapter.catalogSearchChannels("star sports");
    expect(searchRes.length).toBeGreaterThanOrEqual(1);
    expect(searchRes[0].name).toBe("Star Sports 1 HD");

    // Empty search
    expect(await adapter.catalogSearchChannels("")).toEqual([]);

    // Stream URL & Get Channel
    const chId = page1.channels[0].id;
    const streamUrl = await adapter.catalogGetDecryptedStreamUrl(chId);
    expect(streamUrl).toBe("https://example.com/star1.m3u8");

    const singleCh = await adapter.catalogGetChannel(chId);
    expect(singleCh?.name).toBe("Star Sports 1 HD");
    expect(await adapter.catalogGetChannel("non-existent")).toBeNull();

    const batchChs = await adapter.catalogGetChannelsByIds([chId, "other"]);
    expect(batchChs.length).toBe(1);
    expect(batchChs[0].id).toBe(chId);

    const categories = await adapter.catalogGetCategories("pl-web-1");
    expect(categories).toContain("Sports");
    expect(categories).toContain("News");

    // Sync playlist
    const syncRes = await adapter.catalogSyncPlaylist("pl-web-1", "https://ex.com/m.m3u");
    expect(syncRes.status).toBe("not_modified");

    // Delete playlist
    expect(await adapter.catalogDeletePlaylist("pl-web-1")).toBe(true);
    expect((await adapter.catalogGetPlaylists()).length).toBe(0);
  });

  it("manages web favorites, recently watched (capped at 10), and custom groups", async () => {
    const adapter = createTvMemoryAdapter();

    // Favorites
    expect(await adapter.catalogSetFavorite("ch-fav-1", true, "iptv")).toBe(true);
    const favs = await adapter.catalogGetFavorites();
    expect(favs.length).toBe(1);
    expect(favs[0].channelId).toBe("ch-fav-1");
    expect(await adapter.catalogSetFavorite("ch-fav-1", false)).toBe(true);
    expect((await adapter.catalogGetFavorites()).length).toBe(0);

    // Recently watched cap at 10
    for (let i = 1; i <= 15; i++) {
      await adapter.catalogRecordRecentlyWatched(`ch-recent-${i}`, "iptv", `Channel ${i}`);
    }
    const recents = await adapter.catalogGetRecentlyWatched(10);
    expect(recents.length).toBe(10);
    expect(recents[0].channelId).toBe("ch-recent-15");
    expect(recents[9].channelId).toBe("ch-recent-6");

    expect(await adapter.catalogClearRecentlyWatched()).toBe(true);
    expect((await adapter.catalogGetRecentlyWatched()).length).toBe(0);

    // Custom Groups
    const group = await adapter.catalogCreateCustomGroup("grp-1", "My Group");
    expect(group.name).toBe("My Group");
    expect(await adapter.catalogRenameCustomGroup("grp-1", "Updated Group")).toBe(true);
    expect(await adapter.catalogAddChannelToCustomGroup("grp-1", "ch-100")).toBe(true);
    let groups = await adapter.catalogGetCustomGroups();
    expect(groups[0].channelIds).toContain("ch-100");

    expect(await adapter.catalogRemoveChannelFromCustomGroup("grp-1", "ch-100")).toBe(true);
    groups = await adapter.catalogGetCustomGroups();
    expect(groups[0].channelIds).not.toContain("ch-100");

    expect(await adapter.catalogDeleteCustomGroup("grp-1")).toBe(true);
    expect((await adapter.catalogGetCustomGroups()).length).toBe(0);

    // Prune & DB size stubs
    expect(await adapter.catalogPrune()).toBe(0);
    expect(await adapter.catalogGetDatabaseSize()).toBe(0);
  });

  it("supports Stage 2C governor mode, pressure tier, diagnostics ring and cache purging on web", async () => {
    const adapter = createTvMemoryAdapter();
    expect(await adapter.getGovernorMode()).toBe("enforce");
    expect(await adapter.setGovernorMode("observe")).toBe(true);
    expect(await adapter.getGovernorMode()).toBe("observe");
    expect(await adapter.getPressureTier()).toBe("normal");

    const diag = await adapter.getDiagnostics();
    expect(diag.events.length).toBeGreaterThanOrEqual(1);
    expect(diag.events[0].actionSummary).toContain("Governor mode changed to observe");

    expect(await adapter.clearDiagnostics()).toBe(true);
    expect((await adapter.getDiagnostics()).events.length).toBe(0);

    const stats = await adapter.getProcessMemoryStats();
    expect(stats.governorMode).toBe("observe");
    expect(stats.activePressureTier).toBe("normal");

    const purge = await adapter.purgeAllCaches();
    expect(purge.cleared).toBe(true);
  });

  it("extracts and exposes tvgName and tvgShiftMin on web channels and favorites", async () => {
    const state = new WebCatalogState();
    const adapter = createTvMemoryAdapter(state);

    const m3u = `
      #EXTM3U tvg-shift="1.5"
      #EXTINF:-1 tvg-id="ch-shift-1" tvg-name="Shift Channel" tvg-shift="-2" group-title="General",Channel 1
      https://example.com/ch1.m3u8
      #EXTINF:-1 tvg-id="ch-shift-2" group-title="General",Channel 2
      https://example.com/ch2.m3u8
    `;

    await adapter.catalogIngestM3uContent("pl-shift", "Shift Playlist", "https://ex.com/list.m3u", m3u);

    const paged = await adapter.catalogGetChannelsPaged({ playlistId: "pl-shift" });
    expect(paged.channels).toHaveLength(2);

    // Channel 1 has explicit tvgName and tvgShiftMin override (-120 min)
    expect(paged.channels[0].tvgId).toBe("ch-shift-1");
    expect(paged.channels[0].tvgName).toBe("Shift Channel");
    expect(paged.channels[0].tvgShiftMin).toBe(-120);

    // Channel 2 inherits header shift (1.5h = 90 min)
    expect(paged.channels[1].tvgId).toBe("ch-shift-2");
    expect(paged.channels[1].tvgName).toBeNull();
    expect(paged.channels[1].tvgShiftMin).toBe(90);

    // Single lookup
    const single = await adapter.catalogGetChannel(paged.channels[0].id);
    expect(single?.tvgName).toBe("Shift Channel");
    expect(single?.tvgShiftMin).toBe(-120);

    // Batch lookup
    const batch = await adapter.catalogGetChannelsByIds([paged.channels[0].id]);
    expect(batch[0].tvgName).toBe("Shift Channel");
    expect(batch[0].tvgShiftMin).toBe(-120);

    // Search
    const search = await adapter.catalogSearchChannels("Shift Channel");
    expect(search.length).toBeGreaterThanOrEqual(1);
    expect(search[0].tvgName).toBe("Shift Channel");
    expect(search[0].tvgShiftMin).toBe(-120);

    // Favorites enrichment
    await adapter.catalogSetFavorite(paged.channels[0].id, true, "iptv");
    const favs = await adapter.catalogGetFavorites();
    expect(favs).toHaveLength(1);
    expect(favs[0].tvgName).toBe("Shift Channel");
    expect(favs[0].tvgShiftMin).toBe(-120);
  });

  it("supports stateful EPG override CRUD with ±720 clamp, source validation, cascade delete, and empty searches", async () => {
    const state = new WebCatalogState();
    const adapter = createTvMemoryAdapter(state);

    // Fails closed when source doesn't exist
    expect(await adapter.epgSetChannelOverride("c1", "missing", "x1", 30)).toBe(false);
    expect(await adapter.epgGetChannelOverride("c1")).toBeNull();

    const src = await adapter.epgAddSource("Web Src", "https://example.com/epg.xml");
    expect(src).not.toBeNull();
    expect(await adapter.epgSetChannelOverride("c1", src!.id, "xmltv.1", 9999)).toBe(true);
    const saved = await adapter.epgGetChannelOverride("c1");
    expect(saved?.xmltvId).toBe("xmltv.1");
    expect(saved?.timeShiftMin).toBe(720);

    // Blank inputs rejected
    expect(await adapter.epgSetChannelOverride(" ", src!.id, "xmltv.1", 0)).toBe(false);
    expect(await adapter.epgSetChannelOverride("c1", src!.id, " ", 0)).toBe(false);

    // Search fallbacks return []
    expect(await adapter.epgSearchSourceChannels(src!.id, "news", 30)).toEqual([]);
    expect(await adapter.epgSearchPrograms("news", 1000, 30)).toEqual([]);

    // Deleting source cascades matching overrides
    expect(await adapter.epgDeleteSource(src!.id)).toBe(true);
    expect(await adapter.epgGetChannelOverride("c1")).toBeNull();

    // Clear returns false when absent, true when present
    expect(await adapter.epgClearChannelOverride("c1")).toBe(false);
    const src2 = await adapter.epgAddSource("Web Src 2", "https://example.com/2.xml");
    await adapter.epgSetChannelOverride("c2", src2!.id, "xmltv.2", -9999);
    expect((await adapter.epgGetChannelOverride("c2"))?.timeShiftMin).toBe(-720);
    expect(await adapter.epgClearChannelOverride("c2")).toBe(true);
  });
});
