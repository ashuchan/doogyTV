import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, fireEvent, act, waitFor } from "@testing-library/react-native";
import MemoryInspectorScreen from "../settings/memory-inspector";
import { tvMemory } from "@/modules/tv-memory";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

const mockBack = jest.fn();
const mockPush = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, push: mockPush }),
}));

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    theme: "dark",
    colors: {
      background: "#12131C",
      card: "#1E1F2E",
      border: "rgba(255,255,255,0.1)",
      primary: "#FFB338",
      success: "#4CAF50",
      error: "#FF5C5C",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#12131C",
      white: "#FFFFFF",
    },
  }),
}));

describe("MemoryInspectorScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ focusScopeStack: [] });

    jest.spyOn(tvMemory, "getGovernorMode").mockResolvedValue("enforce");
    jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("normal");
    jest.spyOn(tvMemory, "setGovernorMode").mockResolvedValue(true);
    jest.spyOn(tvMemory, "getProcessMemoryStats").mockResolvedValue({
      processPssBytes: 150 * 1024 * 1024,
      anonSwapBytes: 80 * 1024 * 1024,
      graphicsBytes: 25 * 1024 * 1024,
      catalogDbBytes: 4 * 1024 * 1024,
      jioDbBytes: 8 * 1024 * 1024,
      epgDbBytes: 2 * 1024 * 1024,
      glideDiskBytes: 12 * 1024 * 1024,
      asyncStorageBytes: 100 * 1024,
      activePressureTier: "normal",
      governorMode: "enforce",
    });
    jest.spyOn(tvMemory, "getBudget").mockReturnValue({
      processPss: { targetMb: 210, maxCeilingMb: 260, osCeilingMb: 280 },
      anonSwap: { targetMb: 120, maxCeilingMb: 160 },
      graphicsMemory: { targetMb: 35, maxCeilingMb: 40 },
      glideRam: { memoryCacheMb: 16, bitmapPoolMb: 8, totalMb: 24 },
      glideDiskCache: { maxMb: 40, directory: "image_manager_disk_cache" },
      iptvSqliteCatalog: { maxMb: 15, autoVacuum: "INCREMENTAL", walMode: true },
      jiotvSqliteCatalog: { maxMb: 25, epgRetentionHours: 24 },
      iptvEpgSqlite: {
        maxMb: 12,
        retentionPastHours: 2,
        retentionFutureHours: 24,
        maxCompressedMb: 12,
        maxDecompressedMb: 64,
        maxProgramsPerSync: 25000,
      },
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
      imagePolicy: { cachePolicy: "memory-disk", format: "RGB_565" },
      performanceTargets: {
        maxJankPercent: 15,
        p95FrameTimeMs: 24,
        coldBootSplashCeilingMs: 3500,
        bypassIntroVideo: true,
      },
    });
    jest.spyOn(tvMemory, "getDiagnostics").mockResolvedValue({
      events: [
        {
          timestampMs: 1700000000000,
          eventType: "TRIM_MEMORY",
          source: "SYSTEM",
          level: 15,
          governorMode: "enforce",
          pressureTier: "normal",
          availableMemBytes: 500 * 1024 * 1024,
          totalMemBytes: 1024 * 1024 * 1024,
          lowMemory: false,
          actionSummary: "Enforced trim level 15",
        },
      ],
      governorMode: "enforce",
      activePressureTier: "normal",
      registeredTrimmers: ["CatalogCacheDb", "JioTVCacheDb"],
    });
    jest.spyOn(tvMemory, "clearDiagnostics").mockResolvedValue(true);
    jest.spyOn(tvMemory, "purgeAllCaches").mockResolvedValue({ cleared: true, bytesFreed: 5 * 1024 * 1024 });
  });

  it("renders header, pressure tier badge, usage bars, mode options and event list", async () => {
    const { getByText, getAllByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getByText("Memory & Cache Inspector")).toBeTruthy();
      expect(getAllByText("NORMAL").length).toBeGreaterThanOrEqual(1);
      expect(getByText("ENFORCE")).toBeTruthy();
      expect(getByText("OBSERVE")).toBeTruthy();
      expect(getByText("OFF")).toBeTruthy();
      expect(getByText("Process PSS")).toBeTruthy();
      expect(getByText("Anon + Swap")).toBeTruthy();
      expect(getByText("Graphics Memory")).toBeTruthy();
      expect(getByText("Glide Disk Cache")).toBeTruthy();
      expect(getByText("IPTV SQLite Catalog")).toBeTruthy();
      expect(getByText("JioTV SQLite Catalog")).toBeTruthy();
      expect(getByText("IPTV EPG SQLite")).toBeTruthy();
      expect(getByText("Purge All Caches")).toBeTruthy();
      expect(getByText("Refresh")).toBeTruthy();
      expect(getByText("Clear Log")).toBeTruthy();
      expect(getByText("Enforced trim level 15")).toBeTruthy();
      expect(getByText("Return to Settings")).toBeTruthy();
    });
  });

  it("supports mode switching via TV D-pad Select", async () => {
    const { getByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getByText("ENFORCE")).toBeTruthy();
    });

    // Row 0 Col 0 is ENFORCE. Move Right -> Col 1 (OBSERVE) -> Select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(tvMemory.setGovernorMode).toHaveBeenCalledWith("observe");
  });

  it("opens confirm modal on Purge All Caches, defaults to Cancel, and purges on Confirm", async () => {
    const { getByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getByText("Purge All Caches")).toBeTruthy();
    });

    // Move Down from Row 0 to Row 1 (Col 0 = Purge All Caches) -> Select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    // Modal opens, defaulting to Cancel (focus index 0)
    expect(getByText("Purge All Caches?")).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    // Dismissed without calling purgeAllCaches
    expect(tvMemory.purgeAllCaches).not.toHaveBeenCalled();

    // Open modal again
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(getByText("Purge All Caches?")).toBeTruthy();

    // Press Right to "Purge Caches" (Confirm button) -> Select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(tvMemory.purgeAllCaches).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(getByText(/Purged successfully/)).toBeTruthy();
    });
  });

  it("supports navigation to Return to Settings and hardware back button", async () => {
    const { getByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getByText("Return to Settings")).toBeTruthy();
    });

    // Move Down twice: Row 0 -> Row 1 -> Row 2 (Return to Settings) -> Select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(mockBack).toHaveBeenCalledTimes(1);

    // Hardware/remote Back button
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(mockBack).toHaveBeenCalledTimes(2);
  });

  it("supports Clear Log action via TV D-pad", async () => {
    const { getByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getByText("Clear Log")).toBeTruthy();
    });

    // Row 1: Col 0 = Purge, Col 1 = Refresh, Col 2 = Clear Log
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(tvMemory.clearDiagnostics).toHaveBeenCalled();
  });

  it("supports D-pad Up/Left navigation and Refresh action at Row 1 Col 1", async () => {
    const { getByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getByText("Refresh")).toBeTruthy();
    });

    // Move to Row 1 Col 1 (Refresh)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    // Move Up back to Row 0, then Left to Col 0, then Down back to Row 1 Col 0, Right to Col 1
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    // Select Refresh
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(tvMemory.getProcessMemoryStats).toHaveBeenCalled();

    // Move Down to Row 2 (Return to Settings) and confirm ScrollView scrolling runs via effect
    const { ScrollView } = require("react-native");
    const scrollToSpy = jest.spyOn(ScrollView.prototype, "scrollTo").mockImplementation(() => {});
    const scrollToEndSpy = jest.spyOn(ScrollView.prototype, "scrollToEnd").mockImplementation(() => {});
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    expect(scrollToEndSpy).toHaveBeenCalledWith({ animated: true });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    expect(scrollToSpy).toHaveBeenCalled();
    scrollToSpy.mockRestore();
    scrollToEndSpy.mockRestore();
  });

  it("supports direct touch/mouse interactions and handles tight/critical tiers", async () => {
    jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("tight");
    jest.spyOn(tvMemory, "getProcessMemoryStats").mockResolvedValue({
      processPssBytes: 200 * 1024 * 1024, // > 90% of 210 MB target
      anonSwapBytes: 95 * 1024 * 1024,   // > 75% of 120 MB target
      graphicsBytes: 25 * 1024 * 1024,
      catalogDbBytes: 4 * 1024 * 1024,
      jioDbBytes: 8 * 1024 * 1024,
      epgDbBytes: 2 * 1024 * 1024,
      glideDiskBytes: 12 * 1024 * 1024,
      asyncStorageBytes: 100 * 1024,
      activePressureTier: "tight",
      governorMode: "enforce",
    });

    const { getByText, getAllByText } = render(<MemoryInspectorScreen />);

    await waitFor(() => {
      expect(getAllByText("TIGHT").length).toBeGreaterThanOrEqual(1);
    });

    // Direct press on OFF mode
    await act(async () => {
      fireEvent.press(getByText("OFF"));
    });
    expect(tvMemory.setGovernorMode).toHaveBeenCalledWith("off");

    // Direct press on Return to Settings
    fireEvent.press(getByText("Return to Settings"));
    expect(mockBack).toHaveBeenCalled();

    // Critical tier
    jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("critical");
    const crit = render(<MemoryInspectorScreen />);
    await waitFor(() => {
      expect(crit.getAllByText("CRITICAL").length).toBeGreaterThanOrEqual(1);
    });
  });

  it("handles errors gracefully in loadData and purgeAllCaches", async () => {
    const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(tvMemory, "getProcessMemoryStats").mockRejectedValueOnce(new Error("Simulated stats failure"));

    const { getByText } = render(<MemoryInspectorScreen />);
    await waitFor(() => {
      expect(getByText("Purge All Caches")).toBeTruthy();
    });

    // Trigger purgeAllCaches rejection
    jest.spyOn(tvMemory, "purgeAllCaches").mockRejectedValueOnce(new Error("Simulated purge failure"));
    fireEvent.press(getByText("Purge All Caches"));
    await act(async () => {
      fireEvent.press(getByText("Purge Caches"));
    });

    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});
