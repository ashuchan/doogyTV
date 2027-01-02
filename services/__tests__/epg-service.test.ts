import {
  JIO_EPG_BATCH_CHUNK_SIZE,
  JIO_EPG_DWELL_MS,
  JIO_EPG_REFRESH_COOLDOWN_MS,
  JioEpgRefreshQueue,
  computeNowNext,
  computeProgramProgress,
  epgService,
  formatEpgTime,
  isIptvEpgBuildEnabled,
} from "../epg-service";
import * as webEpgMod from "../epg-service.web";
import { tvMemory } from "@/modules/tv-memory";
import * as jioAdapterMod from "@/services/jiotv-adapter";
import {
  acquireJioEpgSlot,
  resetJioEpgLimiterForTest,
} from "@/services/jio-epg-limiter";
import type { EpgProgramItem } from "@/modules/tv-memory/src/types";

describe("epgService core logic", () => {
  const p1: EpgProgramItem = {
    channelId: "c1",
    title: "Morning News",
    subTitle: null,
    description: "Daily morning briefing",
    category: "News",
    startEpochMs: 1000,
    endEpochMs: 2000,
    iconUrl: null,
  };

  const p2: EpgProgramItem = {
    channelId: "c1",
    title: "Afternoon Show",
    subTitle: null,
    description: "Entertainment",
    category: "Entertainment",
    startEpochMs: 2000,
    endEpochMs: 3000,
    iconUrl: null,
  };

  const p3: EpgProgramItem = {
    channelId: "c1",
    title: "Evening News",
    subTitle: null,
    description: "Evening briefing",
    category: "News",
    startEpochMs: 3000,
    endEpochMs: 4000,
    iconUrl: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    resetJioEpgLimiterForTest();
    epgService.cancelAndDrainRefreshQueue?.(true);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("computes Now and Next programs with exact boundary conditions", () => {
    let res = computeNowNext([p1, p2, p3], 1000);
    expect(res.now?.title).toBe("Morning News");
    expect(res.next?.title).toBe("Afternoon Show");

    res = computeNowNext([p1, p2, p3], 1500);
    expect(res.now?.title).toBe("Morning News");
    expect(res.next?.title).toBe("Afternoon Show");

    res = computeNowNext([p1, p2, p3], 2000);
    expect(res.now?.title).toBe("Afternoon Show");
    expect(res.next?.title).toBe("Evening News");

    res = computeNowNext([p1, p2, p3], 500);
    expect(res.now).toBeNull();
    expect(res.next?.title).toBe("Morning News");

    res = computeNowNext([p1, p2, p3], 5000);
    expect(res.now).toBeNull();
    expect(res.next).toBeNull();
  });

  it("handles empty or null program lists safely", () => {
    expect(computeNowNext([])).toEqual({ now: null, next: null });
    expect(computeNowNext(null as any)).toEqual({ now: null, next: null });
  });

  it("computes program progress ratio within [0.0, 1.0]", () => {
    expect(computeProgramProgress(p1, 1000)).toBe(0);
    expect(computeProgramProgress(p1, 1500)).toBe(0.5);
    expect(computeProgramProgress(p1, 2000)).toBe(1);
    expect(computeProgramProgress(p1, 2500)).toBe(1);
    expect(computeProgramProgress(p1, 500)).toBe(0);
    expect(computeProgramProgress(null)).toBe(0);
    const corrupt: EpgProgramItem = { ...p1, startEpochMs: 3000, endEpochMs: 2000 };
    expect(computeProgramProgress(corrupt, 2500)).toBe(0);
  });

  it("formats valid timestamps and returns empty string for invalid inputs", () => {
    expect(formatEpgTime(NaN)).toBe("");
    expect(formatEpgTime(Infinity)).toBe("");
    expect(formatEpgTime(1e20)).toBe("");
    const formatted = formatEpgTime(new Date(2027, 0, 2, 13, 5).getTime());
    expect(formatted).toBe("1:05 PM");
  });

  it("evaluates isIptvEpgBuildEnabled according to environment variable", () => {
    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    try {
      delete process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
      expect(isIptvEpgBuildEnabled()).toBe(true);

      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "true";
      expect(isIptvEpgBuildEnabled()).toBe(true);

      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
      expect(isIptvEpgBuildEnabled()).toBe(false);
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }
  });

  it("acquires and releases playback preemption through epgService", () => {
    expect(epgService.acquirePlaybackPreemption("test-owner")).toBe(true);
    expect(epgService.releasePlaybackPreemption("test-owner")).toBe(true);
  });

  it("chunks JioTV getGuideWindow calls at 48, isolates IPTV & chunk errors, and tracks staleness", async () => {
    const batchMock = jest.fn(async (ids: string[]) => {
      if (ids[0] === "j48") {
        throw new Error("DB closed");
      }
      const out: Record<string, any> = {};
      for (const id of ids) {
        out[id] = {
          isStale: id === "j0",
          programs:
            id === "j0"
              ? [{ title: "Stale Show", description: "", category: "News", startEpochMs: 100, endEpochMs: 500 }]
              : [],
        };
      }
      return out;
    });
    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({
      getEpgWindowBatch: batchMock,
      refreshEpg: jest.fn(),
    } as any);
    jest.spyOn(tvMemory, "epgGetGuideWindow").mockRejectedValueOnce(new Error("IPTV error"));

    const channels = [
      { id: "iptv-1", source: "iptv" },
      ...Array.from({ length: 50 }, (_, i) => ({ id: `jiotv:j${i}`, source: "jiotv" })),
      { id: "j0", source: "jiotv" }, // duplicate unprefixed caller ID mapping to same raw ID
    ];

    const res = await epgService.getGuideWindow(channels, 0, 1000);
    expect(batchMock).toHaveBeenCalledTimes(2);
    expect(batchMock.mock.calls[0][0]).toHaveLength(JIO_EPG_BATCH_CHUNK_SIZE);
    expect(batchMock.mock.calls[1][0]).toHaveLength(2);
    expect(res["jiotv:j0"][0].title).toBe("Stale Show");
    expect(res["j0"][0].title).toBe("Stale Show");
    // Fresh empty channel stays present with []
    expect(res["jiotv:j1"]).toEqual([]);
  });

  it("enforces 300ms dwell, shared <=2 concurrency, wakeup on slot release, and cooldown on failure", async () => {
    jest.useFakeTimers();
    const queue = new JioEpgRefreshQueue();
    queue.markStaleness("1", true);
    queue.markStaleness("2", true);
    queue.markStaleness("3", true);
    queue.markStaleness("2", false);
    expect(queue.isStale("2")).toBe(false);
    queue.markStaleness("2", true);

    const resolvers: Array<(v: any) => void> = [];
    const refreshMock = jest.fn((id: string) => {
      if (id === "3") {
        return Promise.reject(new Error("429"));
      }
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });
    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({
      refreshEpg: refreshMock,
    } as any);

    // Hold 1 external slot so queue can only run 1 concurrently
    const releaseExternal = acquireJioEpgSlot()!;
    const onUpdated1 = jest.fn();
    const onUpdated2 = jest.fn();
    const onUpdated3 = jest.fn();

    const cancel1 = queue.request("jiotv:1", 0, 1000, onUpdated1, () => true);
    expect(refreshMock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    expect(refreshMock).toHaveBeenCalledWith("1");

    // Enqueue 2 while external slot blocks 2nd fetch
    queue.request("jiotv:2", 0, 1000, onUpdated2, () => true);
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // Releasing external slot immediately wakes queued refresh for "2"
    releaseExternal();
    expect(refreshMock).toHaveBeenCalledWith("2");

    // Resolve both
    resolvers[0]({
      isStale: false,
      programs: [{ title: "Fresh 1", description: "", category: "News", startEpochMs: 100, endEpochMs: 500 }],
    });
    resolvers[1]({ isStale: false, programs: [] });
    await Promise.resolve();
    await Promise.resolve();
    expect(onUpdated1).toHaveBeenCalledTimes(1);
    expect(onUpdated2).toHaveBeenCalledTimes(1);
    expect(queue.isStale("1")).toBe(false);
    cancel1();

    // Failed refresh enters cooldown for 60s
    queue.request("jiotv:3", 0, 1000, onUpdated3, () => true);
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(refreshMock).toHaveBeenCalledWith("3");
    const callCountAfterFail = refreshMock.mock.calls.length;
    queue.request("jiotv:3", 0, 1000, onUpdated3, () => true);
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    expect(refreshMock).toHaveBeenCalledTimes(callCountAfterFail);

    // After cooldown expires, retry proceeds
    jest.advanceTimersByTime(JIO_EPG_REFRESH_COOLDOWN_MS + 10);
    queue.request("jiotv:3", 0, 1000, onUpdated3, () => true);
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    expect(refreshMock).toHaveBeenCalledTimes(callCountAfterFail + 1);

    queue.cancelAndDrain(true);
    expect(queue.isStale("3")).toBe(false);
  });

  it("exports shared helpers and getGuideWindow cleanly from epg-service.web.ts without self-import", async () => {
    expect(webEpgMod.MAX_WEB_EPG_CHANNELS).toBe(300);
    expect(webEpgMod.isIptvEpgBuildEnabled()).toBe(true);
    expect(webEpgMod.formatEpgTime(NaN)).toBe("");
    expect(webEpgMod.computeNowNext([p1], 1500).now?.title).toBe("Morning News");
    expect(webEpgMod.computeProgramProgress(p1, 1500)).toBe(0.5);

    const batchMock = jest.fn(async () => ({
      "173": {
        isStale: false,
        programs: [{ title: "Web Show", description: "", category: "News", startEpochMs: 100, endEpochMs: 400 }],
      },
    }));
    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({
      getEpgWindowBatch: batchMock,
    } as any);

    const res = await webEpgMod.epgService.getGuideWindow(
      [{ id: "jiotv:173", source: "jiotv" }, { id: "iptv-1", source: "iptv" }],
      0,
      1000
    );
    expect(res["jiotv:173"][0].title).toBe("Web Show");
    expect(res["iptv-1"]).toBeUndefined();
    const cancel = webEpgMod.epgService.requestFocusedJioRefresh?.(
      "jiotv:173",
      0,
      1000,
      jest.fn(),
      () => true
    );
    expect(() => cancel?.()).not.toThrow();
    expect(() => webEpgMod.epgService.cancelAndDrainRefreshQueue?.(true)).not.toThrow();

    // Cover all remaining WebEpgService methods
    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({
      getEpg: jest.fn()
        .mockResolvedValueOnce({
          isStale: false,
          programs: [{ title: "Web Now", description: "", category: "News", startEpochMs: 0, endEpochMs: 2000 }],
        })
        .mockResolvedValueOnce({ isStale: true, programs: [] }),
      getEpgWindowBatch: jest.fn().mockRejectedValueOnce(new Error("web err")),
    } as any);
    const webNow = await webEpgMod.epgService.getNowNext("jiotv:173", 500);
    expect(webNow?.now?.title).toBe("Web Now");
    expect(await webEpgMod.epgService.getNowNext("jiotv:173", 500)).toBeNull();
    expect(await webEpgMod.epgService.getNowNext("iptv-1", 500)).toBeNull();
    expect(await webEpgMod.epgService.getGuideWindow([{ id: "jiotv:173" }], 0, 1000)).toEqual({});
    expect(await webEpgMod.epgService.getGuideWindow([], 0, 1000)).toEqual({});
    expect(await webEpgMod.epgService.syncAll()).toEqual([]);
    expect((await webEpgMod.epgService.syncSource("s1")).status).toBe("disabled");
    expect(webEpgMod.epgService.acquirePlaybackPreemption("p")).toBe(true);
    expect(webEpgMod.epgService.releasePlaybackPreemption("p")).toBe(true);
    expect(webEpgMod.epgService.isPlaybackPreempted()).toBe(false);
    const setOvSpy = jest.spyOn(tvMemory, "epgSetChannelOverride").mockResolvedValueOnce(false);
    const getOvSpy = jest.spyOn(tvMemory, "epgGetChannelOverride").mockResolvedValueOnce(null);
    const clrOvSpy = jest.spyOn(tvMemory, "epgClearChannelOverride").mockResolvedValueOnce(false);
    expect(await webEpgMod.epgService.setChannelOverride("c1", "s1", "x1")).toBe(false);
    expect(setOvSpy).toHaveBeenCalledWith("c1", "s1", "x1", undefined);
    expect(await webEpgMod.epgService.getChannelOverride("c1")).toBeNull();
    expect(getOvSpy).toHaveBeenCalledWith("c1");
    expect(await webEpgMod.epgService.clearChannelOverride("c1")).toBe(false);
    expect(clrOvSpy).toHaveBeenCalledWith("c1");
    expect(await webEpgMod.epgService.setChannelOverride("jiotv:101", "s1", "x1")).toBe(false);
    expect(await webEpgMod.epgService.getChannelOverride("jiotv:101")).toBeNull();
    expect(await webEpgMod.epgService.clearChannelOverride("jiotv:101")).toBe(false);
    expect(await webEpgMod.epgService.searchSourceChannels("s1", "news")).toEqual([]);
    expect(await webEpgMod.epgService.searchPrograms("news")).toEqual([]);
    expect(typeof webEpgMod.epgService.validateUrl?.("https://example.com/a.xml")).toBe("boolean");

    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({} as any);
    expect(await webEpgMod.epgService.getGuideWindow([{ id: "jiotv:173" }], 0, 1000)).toEqual({});
  });

  it("covers EpgService getNowNext, sync, override, preemption, and missing batch fallback", async () => {
    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({
      getEpg: jest.fn()
        .mockResolvedValueOnce({
          isStale: false,
          programs: [{ title: "Jio Live", description: "", category: "News", startEpochMs: 100, endEpochMs: 900 }],
        })
        .mockResolvedValueOnce({ isStale: true, programs: [] }),
    } as any);
    const jioNow = await epgService.getNowNext("jiotv:173", 200);
    expect(jioNow?.now?.title).toBe("Jio Live");
    expect(await epgService.getNowNext("jiotv:173", 200)).toBeNull();

    jest.spyOn(tvMemory, "epgGetNowNext")
      .mockResolvedValueOnce({
        channelId: "iptv-1",
        now: p1,
        next: p2,
        matchTier: 1,
        effectiveShiftMin: 0,
      })
      .mockResolvedValueOnce(null);
    expect((await epgService.getNowNext("iptv-1", 1500))?.now?.title).toBe("Morning News");
    expect(await epgService.getNowNext("iptv-1", 1500)).toBeNull();

    jest.spyOn(tvMemory, "epgSyncAll").mockResolvedValueOnce([{ sourceId: "s1", status: "ok", matchedChannels: 1, programCount: 2 }]);
    jest.spyOn(tvMemory, "epgSyncSource").mockResolvedValueOnce({ sourceId: "s1", status: "ok", matchedChannels: 1, programCount: 2 });
    jest.spyOn(tvMemory, "epgIsPlaybackPreempted").mockReturnValueOnce(false);
    jest.spyOn(tvMemory, "epgSetChannelOverride").mockResolvedValueOnce(true);
    jest.spyOn(tvMemory, "epgClearChannelOverride").mockResolvedValueOnce(true);

    expect((await epgService.syncAll())[0].status).toBe("ok");
    expect((await epgService.syncSource("s1")).status).toBe("ok");
    expect(epgService.isPlaybackPreempted()).toBe(false);
    expect(await epgService.setChannelOverride("c1", "s1", "x1", 30)).toBe(true);
    expect(await epgService.clearChannelOverride("c1")).toBe(true);
    expect(await epgService.getGuideWindow([{ id: "jiotv:1" }], 0, 1000)).toEqual({});

    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    try {
      expect(await epgService.getNowNext("iptv-1", 1500)).toBeNull();
      expect(await epgService.syncAll()).toEqual([]);
      expect((await epgService.syncSource("s1")).status).toBe("disabled");
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }
  });

  it("handles JioEpgRefreshQueue dedupe, overflow eviction, cancellation, still-stale cooldown, and >240 LRU bounds", async () => {
    jest.useFakeTimers();
    const {
      getInFlightJioEpg,
      setInFlightJioEpg,
      deleteInFlightJioEpg,
    } = require("@/services/jio-epg-limiter");

    const queue = new JioEpgRefreshQueue();
    // Push > 240 stale IDs to exercise FIFO eviction
    for (let i = 0; i < 245; i++) {
      queue.markStaleness(`s${i}`, true);
    }
    expect(queue.isStale("s0")).toBe(false);
    expect(queue.isStale("s244")).toBe(true);

    // Re-add an existing stale ID (refresh order)
    queue.markStaleness("s244", true);
    queue.markStaleness("   ", true);

    // Dedupe against already-in-flight promise
    let resolveInflight!: (v: any) => void;
    const inflightTask = new Promise<any>((r) => { resolveInflight = r; });
    setInFlightJioEpg("s244", inflightTask);
    const onDup = jest.fn();
    queue.request("jiotv:s244", 0, 1000, onDup, () => true);
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    resolveInflight({ isStale: false, programs: [{ title: "Deduped", description: "", category: "", startEpochMs: 100, endEpochMs: 500 }] });
    await Promise.resolve();
    await Promise.resolve();
    expect(onDup).toHaveBeenCalledWith([
      expect.objectContaining({ title: "Deduped" }),
    ]);
    deleteInFlightJioEpg("s244", inflightTask);
    expect(getInFlightJioEpg("s244")).toBeUndefined();

    // Queue overflow (> 16) + cancel removes queued entry + still-stale cooldown
    const releaseA = acquireJioEpgSlot()!;
    const releaseB = acquireJioEpgSlot()!;
    const refreshMock = jest.fn().mockResolvedValue({ isStale: true, programs: [] });
    jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({ refreshEpg: refreshMock } as any);

    const cancels: Array<() => void> = [];
    for (let i = 100; i < 120; i++) {
      cancels.push(queue.request(`jiotv:s${i}`, 0, 1000, jest.fn(), () => true));
      jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
    }
    // Cancel last queued item and duplicate-push an existing queued ID
    cancels[cancels.length - 1]();
    queue.request("jiotv:s115", 0, 1000, jest.fn(), () => true);
    jest.advanceTimersByTime(JIO_EPG_DWELL_MS);

    // Release both slots -> pumps queue and hits still-stale cooldown
    releaseA();
    releaseB();
    await Promise.resolve();
    await Promise.resolve();
    expect(refreshMock).toHaveBeenCalled();

    // Cancel via epgService wrapper
    const c = epgService.requestFocusedJioRefresh?.("jiotv:999", 0, 1000, jest.fn(), () => false);
    c?.();
    epgService.cancelAndDrainRefreshQueue?.(true);
  });

  it("covers dwell timer replace/cancel, cancelAndDrain pending items, clearStaleIds, and existing in-flight dedupe", async () => {
    jest.useFakeTimers();
    const limiter = require("@/services/jio-epg-limiter");
    limiter.resetJioEpgLimiterForTest();
    try {
      const queue = new JioEpgRefreshQueue();
      queue.markStaleness("301", true);
      queue.markStaleness("302", true);
      expect(queue.isStale("301")).toBe(true);

      // Replace active dwell timer then cancel active dwell timer
      const c1 = queue.request("jiotv:301", 0, 2000, jest.fn(), () => true);
      const c2 = queue.request("jiotv:302", 0, 2000, jest.fn(), () => true);
      c1();
      c2();
      jest.advanceTimersByTime(JIO_EPG_DWELL_MS);

      // Re-queue and cancelAndDrain while dwell timer is active
      queue.request("jiotv:301", 0, 2000, jest.fn(), () => true);
      queue.cancelAndDrain(false);
      expect(queue.isStale("301")).toBe(true);

      // Queue item while slots busy, then cancelAndDrain with non-empty queue
      const releaseA = limiter.acquireJioEpgSlot()!;
      const releaseB = limiter.acquireJioEpgSlot()!;
      queue.request("jiotv:301", 0, 2000, jest.fn(), () => true);
      jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
      queue.cancelAndDrain(false);
      releaseA();
      releaseB();

      // Dwell hits an already-in-flight promise in jio-epg-limiter
      let resolveInFlight!: (val: any) => void;
      const inFlight = new Promise<any>((res) => {
        resolveInFlight = res;
      });
      limiter.setInFlightJioEpg("301", inFlight);
      const onUpdated = jest.fn();
      queue.request("jiotv:301", 0, 2000, onUpdated, () => true);
      jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
      resolveInFlight({
        isStale: false,
        programs: [{ title: "Shared", description: "", category: "", startEpochMs: 100, endEpochMs: 500 }],
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(onUpdated).toHaveBeenCalledWith([
        expect.objectContaining({ channelId: "jiotv:301", title: "Shared" }),
      ]);
      limiter.deleteInFlightJioEpg("301", inFlight);

      // Fill cooldown map past 240 entries + repeat an existing key to hit update/evict branches
      const refreshMock = jest.fn().mockResolvedValue({ isStale: true, programs: [] });
      jest.spyOn(jioAdapterMod, "getJioTVAdapter").mockReturnValue({ refreshEpg: refreshMock } as any);
      for (let i = 0; i < 245; i++) {
        const id = `c${i}`;
        queue.markStaleness(id, true);
        queue.request(`jiotv:${id}`, 0, 1000, jest.fn(), () => true);
        jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
        await Promise.resolve();
        await Promise.resolve();
      }
      queue.markStaleness("c244", true);
      jest.advanceTimersByTime(61_000);
      queue.request("jiotv:c244", 0, 1000, jest.fn(), () => true);
      jest.advanceTimersByTime(JIO_EPG_DWELL_MS);
      await Promise.resolve();
      await Promise.resolve();

      queue.clearStaleIds();
      expect(queue.isStale("301")).toBe(false);
    } finally {
      limiter.resetJioEpgLimiterForTest();
      jest.useRealTimers();
    }
  });

  it("formats time offsets cleanly and enforces Stage 4 EpgService gates and clamps", async () => {
    const { formatTimeOffset } = require("../epg-service.shared");
    expect(formatTimeOffset(0)).toBe("0:00");
    expect(formatTimeOffset(-0.1)).toBe("0:00");
    expect(formatTimeOffset(Number.NaN)).toBe("0:00");
    expect(formatTimeOffset(30)).toBe("+0:30");
    expect(formatTimeOffset(-60)).toBe("-1:00");
    expect(formatTimeOffset(90)).toBe("+1:30");
    expect(formatTimeOffset(999)).toBe("+12:00");
    expect(formatTimeOffset(-999)).toBe("-12:00");

    // JioTV and blank IDs rejected for overrides
    expect(await epgService.setChannelOverride("jiotv:101", "s1", "x1", 0)).toBe(false);
    expect(await epgService.getChannelOverride("jiotv:101")).toBeNull();
    expect(await epgService.clearChannelOverride("jiotv:101")).toBe(false);

    const getOvSpy = jest.spyOn(tvMemory, "epgGetChannelOverride").mockResolvedValueOnce({
      channelId: "c1",
      sourceId: "s1",
      xmltvId: "x1",
      timeShiftMin: 0,
      updatedAtMs: 1,
    });
    const srcChSpy = jest.spyOn(tvMemory, "epgSearchSourceChannels").mockResolvedValueOnce([]);
    const progSpy = jest.spyOn(tvMemory, "epgSearchPrograms").mockResolvedValueOnce([]);

    expect((await epgService.getChannelOverride("c1"))?.xmltvId).toBe("x1");
    expect(getOvSpy).toHaveBeenCalledWith("c1");
    expect(await epgService.searchSourceChannels(" ", "abc")).toEqual([]);
    await epgService.searchSourceChannels("s1", "abc", 999);
    expect(srcChSpy).toHaveBeenCalledWith("s1", "abc", 50);

    // minLen >= 3 non-whitespace enforced before native bridge
    expect(await epgService.searchPrograms("ab")).toEqual([]);
    expect(await epgService.searchPrograms("a b")).toEqual([]);
    expect(progSpy).not.toHaveBeenCalled();
    await epgService.searchPrograms("news", 5000, 100);
    expect(progSpy).toHaveBeenCalledWith("news", 5000, 30);

    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    try {
      expect(await epgService.setChannelOverride("c1", "s1", "x1", 0)).toBe(false);
      expect(await epgService.getChannelOverride("c1")).toBeNull();
      expect(await epgService.clearChannelOverride("c1")).toBe(false);
      expect(await epgService.searchSourceChannels("s1", "news")).toEqual([]);
      expect(await epgService.searchPrograms("news")).toEqual([]);
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }
  });
});
