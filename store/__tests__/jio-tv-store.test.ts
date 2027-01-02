import { useJioTVStore } from "../jio-tv-store";
import { useTVNavigationStore } from "../tv-navigation-store";
import * as adapterMod from "@/services/jiotv-adapter";
import { resetJioEpgLimiterForTest } from "@/services/jio-epg-limiter";

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn().mockResolvedValue(null),
  removeItem: jest.fn().mockResolvedValue(null),
  clear: jest.fn().mockResolvedValue(null),
}));

describe("useJioTVStore", () => {
  const mockAdapter = {
    isAvailable: true,
    getStatus: jest.fn(),
    getDeviceCapabilities: jest.fn(),
    getOtpCooldownSec: jest.fn(() => 0),
    acquireClaimDigits: jest.fn(() => true),
    releaseClaimDigits: jest.fn(() => true),
    setPlayWhenReady: jest.fn(() => true),
    setMuted: jest.fn(() => true),
    selectAudioTrack: jest.fn(() => true),
    selectVideoQuality: jest.fn(() => true),
    setKeepScreenOn: jest.fn(() => true),
    setSecureScreen: jest.fn(() => true),
    sendOtp: jest.fn(),
    verifyOtp: jest.fn(),
    syncCatalog: jest.fn(),
    listChannels: jest.fn(),
    searchChannels: jest.fn(),
    getEpg: jest.fn(),
    getEpgWindowBatch: jest.fn(),
    refreshEpg: jest.fn(),
    tuneChannel: jest.fn(),
    stopPlayback: jest.fn(),
    getDiagnostics: jest.fn(),
    resetQuarantine: jest.fn(),
    resetDrmPreference: jest.fn(),
    logout: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    resetJioEpgLimiterForTest();
    jest.spyOn(adapterMod, "getJioTVAdapter").mockReturnValue(mockAdapter as any);
    useJioTVStore.setState({
      enabled: false,
      previewEnabled: false,
      selectedLanguage: null,
      selectedCategory: null,
      authState: "LOGGED_OUT",
      maskedMobile: "",
      quarantined: false,
      forceWidevineL3: false,
      isLowRamDevice: false,
      isOnline: true,
      catalog: [],
      channelById: {},
      categories: [],
      languages: [],
      epgByChannel: Object.create(null),
      syncing: false,
      lastError: null,
      returnToChannelId: null,
    });
    useTVNavigationStore.setState({
      activeSource: "jiotv",
      screenFocusMemory: { "jiotv:channels": { row: 2, col: 1 }, "iptv:channels": { row: 1, col: 0 } },
    });
  });

  it("persists strictly lightweight prefs (< 4 KB) via partialize", () => {
    const partialize = useJioTVStore.persist.getOptions().partialize!;
    const out = partialize({
      ...useJioTVStore.getState(),
      enabled: true,
      previewEnabled: false,
      selectedLanguage: "Hindi",
      selectedCategory: "News",
      maskedMobile: "+91 ••••••1234",
      catalog: [{ id: "jiotv:1", name: "Big", url: "jiotv://channel/1", category: "News" }],
    });
    expect(out).toEqual({
      enabled: true,
      previewEnabled: false,
      selectedLanguage: "Hindi",
      selectedCategory: "News",
    });
    expect(JSON.stringify(out).length).toBeLessThan(4096);
  });

  it("refreshes status, forces preview off on low-RAM devices, and manages OTP/auth", async () => {
    mockAdapter.getStatus.mockReturnValue({
      authState: "LOGGED_IN",
      maskedMobile: "+91 ••••••3210",
      quarantined: true,
      forceWidevineL3: true,
    });
    mockAdapter.getDeviceCapabilities.mockReturnValue({ isLowRamDevice: true, isOnline: true });
    useJioTVStore.getState().setEnabled(true);
    useJioTVStore.getState().setPreviewEnabled(true);
    useJioTVStore.getState().refreshStatus();
    expect(useJioTVStore.getState().isLowRamDevice).toBe(true);
    expect(useJioTVStore.getState().previewEnabled).toBe(false);
    useJioTVStore.getState().setPreviewEnabled(true);
    expect(useJioTVStore.getState().previewEnabled).toBe(false);

    mockAdapter.sendOtp.mockResolvedValueOnce({ cooldownSec: 60 });
    expect(await useJioTVStore.getState().sendOtp("9876543210")).toEqual({ cooldownSec: 60 });
    mockAdapter.sendOtp.mockRejectedValueOnce(new Error("JIO_AUTH_OTP_COOLDOWN"));
    expect(await useJioTVStore.getState().sendOtp("9876543210")).toBeNull();
    expect(useJioTVStore.getState().lastError).toBe("JIO_AUTH_OTP_COOLDOWN");

    mockAdapter.verifyOtp.mockResolvedValueOnce({
      authState: "LOGGED_IN",
      maskedMobile: "+91 ••••••3210",
      quarantined: false,
      forceWidevineL3: false,
    });
    expect(await useJioTVStore.getState().verifyOtp("9876543210", "123456")).toBe(true);
    mockAdapter.verifyOtp.mockRejectedValueOnce("JIO_AUTH_INVALID_OTP");
    expect(await useJioTVStore.getState().verifyOtp("9876543210", "000000")).toBe(false);
    expect(useJioTVStore.getState().lastError).toBe("JIO_AUTH_INVALID_OTP");

    mockAdapter.resetQuarantine.mockResolvedValueOnce(true);
    expect(await useJioTVStore.getState().resetQuarantine()).toBe(true);
    expect(useJioTVStore.getState().quarantined).toBe(false);

    mockAdapter.resetDrmPreference.mockResolvedValueOnce(true);
    expect(await useJioTVStore.getState().resetDrmPreference()).toBe(true);
    expect(useJioTVStore.getState().forceWidevineL3).toBe(false);
  });

  it("syncs catalog, builds O(1) indices, throttles EPG fetches, and wipes runtime state on logout", async () => {
    mockAdapter.syncCatalog.mockResolvedValueOnce({ count: 2 });
    mockAdapter.listChannels.mockResolvedValueOnce([
      { id: "jiotv:173", channelId: "173", name: "Aaj Tak", logo: "", category: "News", language: "Hindi", isHd: true, drmType: "NONE" },
      { id: "jiotv:200", channelId: "200", name: "Star Sports", logo: "https://jiotvimages.cdn.jio.com/s.png", category: "Sports", language: "English", isHd: true, drmType: "WIDEVINE" },
    ]);
    expect(await useJioTVStore.getState().syncCatalog()).toBe(2);
    expect(useJioTVStore.getState().categories).toEqual(["News", "Sports"]);
    expect(useJioTVStore.getState().languages).toEqual(["English", "Hindi"]);
    expect(useJioTVStore.getState().channelById["jiotv:173"].url).toBe("jiotv://channel/173");

    useJioTVStore.getState().setSelectedCategory("News");
    useJioTVStore.getState().setSelectedLanguage("Hindi");
    useJioTVStore.getState().clearFilters();
    expect(useJioTVStore.getState().selectedCategory).toBeNull();
    expect(useJioTVStore.getState().selectedLanguage).toBeNull();
    useJioTVStore.getState().setReturnToChannelId("jiotv:173");
    expect(useJioTVStore.getState().returnToChannelId).toBe("jiotv:173");

    // EPG: fresh cache avoids refreshEpg; stale triggers refreshEpg.
    mockAdapter.getEpg.mockResolvedValueOnce({ isStale: false, programs: [{ title: "Show", description: "", category: "News", startEpochMs: 1, endEpochMs: 2 }] });
    const epg1 = await useJioTVStore.getState().loadEpg("173");
    expect(epg1?.programs[0].title).toBe("Show");
    expect(mockAdapter.refreshEpg).not.toHaveBeenCalled();

    mockAdapter.getEpg.mockResolvedValueOnce({ isStale: true, programs: [] });
    mockAdapter.refreshEpg.mockResolvedValueOnce({ isStale: false, programs: [{ title: "Live", description: "", category: "Sports", startEpochMs: 1, endEpochMs: 2 }] });
    const epg2 = await useJioTVStore.getState().loadEpg("200");
    expect(epg2?.programs[0].title).toBe("Live");

    // Logout resets runtime catalog/EPG, source mode -> iptv, and clears jiotv focus memory only.
    mockAdapter.logout.mockResolvedValueOnce(true);
    expect(await useJioTVStore.getState().logout()).toBe(true);
    expect(useJioTVStore.getState().catalog).toEqual([]);
    expect(useJioTVStore.getState().authState).toBe("LOGGED_OUT");
    expect(useTVNavigationStore.getState().activeSource).toBe("iptv");
    expect(useTVNavigationStore.getState().screenFocusMemory).toEqual({
      "iptv:channels": { row: 1, col: 0 },
    });
  });

  it("handles catalog errors and caps concurrent EPG fetches at 2", async () => {
    mockAdapter.syncCatalog.mockRejectedValueOnce(new Error("boom"));
    expect(await useJioTVStore.getState().syncCatalog()).toBe(0);
    expect(useJioTVStore.getState().lastError).toBe("JIO_CATALOG_ERROR");

    let resolve1!: (v: any) => void;
    let resolve2!: (v: any) => void;
    mockAdapter.getEpg
      .mockReturnValueOnce(new Promise((r) => { resolve1 = r; }))
      .mockReturnValueOnce(new Promise((r) => { resolve2 = r; }));

    const p1 = useJioTVStore.getState().loadEpg("1");
    const p1Dup = useJioTVStore.getState().loadEpg("1");
    expect(p1Dup).toBe(p1);
    const p2 = useJioTVStore.getState().loadEpg("2");
    // 3rd distinct channel should immediately return cached null while 2 are active.
    expect(await useJioTVStore.getState().loadEpg("3")).toBeNull();
    resolve1({ isStale: false, programs: [] });
    resolve2({ isStale: false, programs: [] });
    await Promise.all([p1, p2]);
  });

  it("reads typed error codes from err.code before falling back to message", async () => {
    const codedError = (code: string, message = "Safe user-facing copy") =>
      Object.assign(new Error(message), { code });

    for (const code of [
      "JIO_AUTH_NON_JIO_NUMBER",
      "JIO_AUTH_OTP_COOLDOWN",
      "JIO_AUTH_ATTEMPTS_EXCEEDED",
      "JIO_PLAN_3012",
      "JIO_GEO_BLOCKED",
      "JIO_RATE_LIMITED_429",
      "JIO_REAUTH_REQUIRED",
    ] as const) {
      mockAdapter.sendOtp.mockRejectedValueOnce(codedError(code));
      expect(await useJioTVStore.getState().sendOtp("9876543210")).toBeNull();
      expect(useJioTVStore.getState().lastError).toBe(code);
    }
  });

  it("cleans up JS state even if native logout throws and fences in-flight async calls", async () => {
    let resolveCatalog!: (v: any) => void;
    let resolveEpg!: (v: any) => void;
    let resolveSync!: (v: any) => void;

    mockAdapter.syncCatalog.mockReturnValueOnce(new Promise((r) => { resolveSync = r; }));
    mockAdapter.listChannels.mockReturnValueOnce(new Promise((r) => { resolveCatalog = r; }));
    mockAdapter.getEpg.mockReturnValueOnce(new Promise((r) => { resolveEpg = r; }));
    mockAdapter.logout.mockRejectedValueOnce(new Error("native logout boom"));

    const syncP = useJioTVStore.getState().syncCatalog();
    const cacheP = useJioTVStore.getState().loadCatalogFromCache();
    const epgP = useJioTVStore.getState().loadEpg("173");

    const ok = await useJioTVStore.getState().logout();
    expect(ok).toBe(false);
    expect(useJioTVStore.getState().authState).toBe("LOGGED_OUT");
    expect(useJioTVStore.getState().syncing).toBe(false);
    expect(useTVNavigationStore.getState().activeSource).toBe("iptv");
    expect(useTVNavigationStore.getState().screenFocusMemory).toEqual({
      "iptv:channels": { row: 1, col: 0 },
    });

    // Late-resolving pre-logout calls must NOT repopulate state.
    resolveSync({ count: 1 });
    resolveCatalog([
      { id: "jiotv:173", channelId: "173", name: "Stale", logo: "", category: "News", language: "Hindi", isHd: false, drmType: "NONE" },
    ]);
    resolveEpg({
      isStale: false,
      programs: [{ title: "Stale Show", description: "", category: "News", startEpochMs: 1, endEpochMs: 2 }],
    });
    await Promise.all([syncP, cacheP, epgP]);

    expect(useJioTVStore.getState().catalog).toEqual([]);
    expect(useJioTVStore.getState().epgByChannel).toEqual({});
  });

  it("preserves and persists stale cached EPG programs when offline refresh fails", async () => {
    const staleCached = {
      isStale: true,
      programs: [{ title: "Cached Offline Show", description: "", category: "News", startEpochMs: 10, endEpochMs: 20 }],
    };
    mockAdapter.getEpg.mockResolvedValueOnce(staleCached);
    mockAdapter.refreshEpg.mockRejectedValueOnce(new Error("offline"));

    const res = await useJioTVStore.getState().loadEpg("173");
    expect(res).toEqual(staleCached);
    expect(useJioTVStore.getState().epgByChannel["173"]).toEqual(staleCached);
  });

  it("evicts oldest entries from in-memory epgByChannel past MAX_IN_MEMORY_EPG (50)", () => {
    const { upsertEpgLru, MAX_IN_MEMORY_EPG } = require("../jio-tv-store");
    expect(MAX_IN_MEMORY_EPG).toBe(50);
    let cache: Record<string, any> = {};
    for (let i = 1; i <= 55; i++) {
      cache = upsertEpgLru(cache, String(i), { isStale: false, programs: [] });
    }
    expect(Object.keys(cache)).toHaveLength(50);
    expect(cache["1"]).toBeUndefined();
    expect(cache["5"]).toBeUndefined();
    expect(cache["6"]).toBeDefined();
    expect(cache["55"]).toBeDefined();

    // Refreshing "6" keeps it alive when adding "56"
    cache = upsertEpgLru(cache, "6", { isStale: false, programs: [] });
    cache = upsertEpgLru(cache, "56", { isStale: false, programs: [] });
    expect(cache["6"]).toBeDefined();
    expect(cache["7"]).toBeUndefined();
    expect(Object.keys(cache)).toHaveLength(50);
    expect(Object.getPrototypeOf(cache)).toBeNull();
  });

  it("initializes and resets epgByChannel with a null-prototype map on logout", async () => {
    const freshStore = useJioTVStore.getState();
    expect(Object.getPrototypeOf(freshStore.epgByChannel)).toBeNull();
    jest.isolateModules(() => {
      const { useJioTVStore: isolatedStore } = require("../jio-tv-store");
      expect(Object.getPrototypeOf(isolatedStore.getState().epgByChannel)).toBeNull();
    });

    // Populate epgByChannel via logout reset verification
    useJioTVStore.setState({
      epgByChannel: {
        "173": { isStale: false, programs: [] },
      },
    });
    mockAdapter.logout.mockResolvedValueOnce(true);
    await useJioTVStore.getState().logout();
    expect(Object.keys(useJioTVStore.getState().epgByChannel)).toHaveLength(0);
    expect(Object.getPrototypeOf(useJioTVStore.getState().epgByChannel)).toBeNull();
  });
});
