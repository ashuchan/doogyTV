import { createTvMemoryAdapter, tvMemory } from "../index";
import type { TvMemoryNativeBinding } from "../index";

describe("modules/tv-memory native adapter", () => {
  it("provides fallback behavior when native module is unavailable", async () => {
    const adapter = createTvMemoryAdapter(null);
    expect(adapter.isAvailable).toBe(false);

    const caps = adapter.getCapabilities();
    expect(caps.isLowRamDevice).toBe(false);
    expect(caps.ramTier).toBe("standard");

    const status = adapter.getStatus();
    expect(status.lowMemory).toBe(false);
    expect(status.ramTier).toBe("standard");

    const budget = adapter.getBudget();
    expect(budget.glideRam.memoryCacheMb).toBe(32);
    expect(budget.flatList.windowSize).toBe(7);

    expect(await adapter.clearGlideCaches()).toEqual({ cleared: false, bytesFreed: 0 });
    expect(await adapter.trimMemory(15)).toBe(false);

    const sub = adapter.addTrimListener(() => {});
    expect(typeof sub.remove).toBe("function");
    sub.remove();
  });

  it("delegates to native binding when available", async () => {
    const mockBinding: TvMemoryNativeBinding = {
      getCapabilities: jest.fn().mockReturnValue({
        isLowRamDevice: true,
        isOnline: true,
        totalMemBytes: 1024 * 1024 * 1024,
        ramTier: "lowRam",
      }),
      getStatus: jest.fn().mockReturnValue({
        isLowRamDevice: true,
        totalMemBytes: 1024 * 1024 * 1024,
        availableMemBytes: 256 * 1024 * 1024,
        thresholdBytes: 128 * 1024 * 1024,
        lowMemory: true,
        ramTier: "lowRam",
      }),
      getBudget: jest.fn().mockReturnValue({
        processPss: { targetMb: 210, maxCeilingMb: 260, osCeilingMb: 280 },
        anonSwap: { targetMb: 120, maxCeilingMb: 160 },
        graphicsMemory: { targetMb: 35, maxCeilingMb: 40 },
        glideRam: { memoryCacheMb: 16, bitmapPoolMb: 8, totalMb: 24 },
        glideDiskCache: { maxMb: 40, directory: "image_manager_disk_cache" },
        iptvSqliteCatalog: { maxMb: 15, autoVacuum: "INCREMENTAL", walMode: true },
        jiotvSqliteCatalog: { maxMb: 25, epgRetentionHours: 24 },
        asyncStorage: { maxKb: 512, maxBytes: 524288 },
        tokenCoordinator: { maxEntries: 64 },
        jioTvMedia3Buffer: {
          minBufferMs: 4000,
          maxBufferMs: 12000,
          bufferForPlaybackMs: 1000,
          bufferForPlaybackAfterRebufferMs: 2000,
          backBufferMs: 0,
          targetBufferBytes: 12582912,
          enableLivePreviews: false,
        },
        flatList: {
          windowSize: 5,
          removeClippedSubviews: false,
          maxToRenderPerBatch: 5,
          initialNumToRender: 6,
          updateCellsBatchingPeriod: 50,
          cachePolicy: "memory-disk",
        },
        imagePolicy: { cachePolicy: "memory-disk", format: "ARGB_8888" },
        performanceTargets: {
          maxJankPercent: 15,
          p95FrameTimeMs: 24,
          coldBootSplashCeilingMs: 3500,
          bypassIntroVideo: true,
        },
      }),
      clearGlideCaches: jest.fn().mockResolvedValue({ cleared: true, bytesFreed: 1024 }),
      trimMemory: jest.fn().mockResolvedValue(true),
      addListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
    };

    const adapter = createTvMemoryAdapter(mockBinding);
    expect(adapter.isAvailable).toBe(true);

    const caps = adapter.getCapabilities();
    expect(caps.isLowRamDevice).toBe(true);
    expect(caps.ramTier).toBe("lowRam");

    const status = adapter.getStatus();
    expect(status.lowMemory).toBe(true);

    const budget = adapter.getBudget();
    expect(budget.glideRam.memoryCacheMb).toBe(16);

    expect(await adapter.clearGlideCaches()).toEqual({ cleared: true, bytesFreed: 1024 });
    expect(await adapter.trimMemory(20)).toBe(true);

    const listener = jest.fn();
    adapter.addTrimListener(listener);
    expect(mockBinding.addListener).toHaveBeenCalledWith("onMemoryTrim", expect.any(Function));
  });

  it("exports default singleton", () => {
    expect(tvMemory).toBeDefined();
    expect(typeof tvMemory.getBudget).toBe("function");
  });
});
