import React from "react";
import { DeviceEventEmitter } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { EpgMappingModal, EPG_MAPPING_SCOPE_ID } from "../EpgMappingModal";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useEpgStore } from "@/store/epg-store";
import { tvMemory } from "@/modules/tv-memory";
import { epgService } from "@/services/epg-service";
import type { Channel } from "@/types/channel";
import type { EpgSourceItem } from "@/modules/tv-memory/src/types";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#12131C",
      surface: "#1E1F2E",
      surfaceElevated: "#2C3040",
      card: "#1E1F2E",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#101116",
      primary: "#FFB338",
      accent: "#FF7582",
      error: "#F07178",
      border: "rgba(255, 255, 255, 0.12)",
    },
  }),
}));

const mockIsTV = { value: true };
jest.mock("@/utils/tv-utils", () => ({
  isTVDevice: () => mockIsTV.value,
  isGoogleTV: () => false,
  getFontSize: (n: number) => n,
}));

const sampleChannel: Channel = {
  id: "ch-news-1",
  name: "World News",
  url: "https://example.com/news.m3u8",
  category: "News",
};

const makeSource = (overrides: Partial<EpgSourceItem> = {}): EpgSourceItem => ({
  id: "src-1",
  name: "Primary XMLTV",
  urlDisplay: "https://epg.example.com/guide.xml",
  origin: "user",
  playlistId: null,
  allowLan: false,
  priority: 100,
  enabled: true,
  etag: null,
  lastModified: null,
  lastSyncedMs: 0,
  consecutiveFailures: 0,
  nextRetryAfterMs: 0,
  status: "idle",
  lastErrorCode: null,
  matchedChannels: 10,
  programCount: 100,
  ...overrides,
});

describe("EpgMappingModal", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockIsTV.value = true;
    useTVNavigationStore.setState({ focusScopeStack: [] });
    useEpgStore.getState().clearCache();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("renders nothing when hidden or channel is null", () => {
    const { toJSON } = render(
      <EpgMappingModal visible={false} channel={sampleChannel} onClose={jest.fn()} />
    );
    expect(toJSON()).toBeNull();
  });

  it("shows empty state when no EPG sources are configured and keeps D-pad focus on cancel", async () => {
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([]);
    jest.spyOn(epgService, "getChannelOverride").mockResolvedValue(null);
    const onClose = jest.fn();

    const { findByTestId, unmount } = render(
      <EpgMappingModal visible={true} channel={sampleChannel} onClose={onClose} />
    );

    expect(useTVNavigationStore.getState().focusScopeStack).toContain(EPG_MAPPING_SCOPE_ID);
    expect(await findByTestId("epg-mapping-no-sources")).toBeTruthy();

    // Pressing Left must NOT move focus to unmounted "save"; Select closes via "cancel".
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain(EPG_MAPPING_SCOPE_ID);
  });

  it("loads masked sources + existing override, debounces search, adjusts offset, and clears override", async () => {
    const src1 = makeSource({ id: "src-1", name: "Source A", enabled: false, urlDisplay: "https://a.example.com/e.xml" });
    const src2 = makeSource({ id: "src-2", name: "Source B", enabled: true, urlDisplay: "https://b.example.com/e.xml" });
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([src1, src2]);
    jest.spyOn(epgService, "getChannelOverride").mockResolvedValue({
      channelId: "ch-news-1",
      sourceId: "src-1",
      xmltvId: "world.news.hd",
      timeShiftMin: 30,
      updatedAtMs: 1000,
    });
    const searchSpy = jest.spyOn(epgService, "searchSourceChannels").mockResolvedValue([
      { epgChannelPk: 1, sourceId: "src-1", xmltvId: "world.news.hd", displayName: "World News HD" },
    ]);
    const clearSpy = jest.spyOn(epgService, "clearChannelOverride").mockResolvedValue(true);
    const invalidateSpy = jest.spyOn(useEpgStore.getState(), "invalidateChannel");
    const onClose = jest.fn();
    const onSaved = jest.fn();

    const { findByText, getByTestId, getByText } = render(
      <EpgMappingModal visible={true} channel={sampleChannel} onClose={onClose} onSaved={onSaved} />
    );

    expect(await findByText("Source A")).toBeTruthy();
    expect(getByText("Disabled")).toBeTruthy();
    expect(getByText("https://a.example.com/e.xml")).toBeTruthy();
    expect(getByTestId("epg-shift-value").props.children).toBe("+0:30");

    // Advance debounce to load picker channels
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    expect(searchSpy).toHaveBeenCalledWith("src-1", "", 30);

    // Step offset +30 -> +1:00 and -30 -> +0:30
    fireEvent.press(getByTestId("epg-shift-plus"));
    expect(getByTestId("epg-shift-value").props.children).toBe("+1:00");
    fireEvent.press(getByTestId("epg-shift-minus"));
    expect(getByTestId("epg-shift-value").props.children).toBe("+0:30");

    // Cycle to Source B resets selection
    fireEvent.press(getByTestId("epg-source-next"));
    expect(await findByText("Source B")).toBeTruthy();

    // Clear existing override invalidates store and closes modal
    await act(async () => {
      fireEvent.press(getByTestId("epg-mapping-clear"));
    });
    await waitFor(() => {
      expect(clearSpy).toHaveBeenCalledWith("ch-news-1");
      expect(invalidateSpy).toHaveBeenCalledWith("ch-news-1");
      expect(onSaved).toHaveBeenCalledWith(sampleChannel);
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("saves manual selection, clamps offset to ±12h, and displays error on failure", async () => {
    mockIsTV.value = false;
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([makeSource()]);
    jest.spyOn(epgService, "getChannelOverride").mockResolvedValue(null);
    jest.spyOn(epgService, "searchSourceChannels").mockResolvedValue([
      { epgChannelPk: 10, sourceId: "src-1", xmltvId: "cnn.int", displayName: "CNN International" },
    ]);
    const saveSpy = jest
      .spyOn(epgService, "setChannelOverride")
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const onClose = jest.fn();

    const { findByTestId, getByTestId, queryByTestId } = render(
      <EpgMappingModal visible={true} channel={sampleChannel} onClose={onClose} />
    );

    await findByTestId("epg-mapping-search-input");
    expect(queryByTestId("epg-mapping-clear")).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    const row = await findByTestId("epg-picker-row-0");
    fireEvent.press(row);

    // Clamp past +12:00
    for (let i = 0; i < 30; i++) {
      fireEvent.press(getByTestId("epg-shift-plus"));
    }
    expect(getByTestId("epg-shift-value").props.children).toBe("+12:00");

    // First save fails -> shows inline error, modal remains open
    await act(async () => {
      fireEvent.press(getByTestId("epg-mapping-save"));
    });
    expect(await findByTestId("epg-mapping-error")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    // Second save succeeds -> closes
    await act(async () => {
      fireEvent.press(getByTestId("epg-mapping-save"));
    });
    expect(saveSpy).toHaveBeenLastCalledWith("ch-news-1", "src-1", "cnn.int", 720);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports D-pad navigation, Back close, and rejects stale search responses", async () => {
    const src1 = makeSource({ id: "src-1", name: "Source A" });
    const src2 = makeSource({ id: "src-2", name: "Source B" });
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([src1, src2]);
    jest.spyOn(epgService, "getChannelOverride").mockResolvedValue(null);

    let resolveFirst!: (rows: any[]) => void;
    const firstPromise = new Promise<any[]>((r) => {
      resolveFirst = r;
    });
    jest
      .spyOn(epgService, "searchSourceChannels")
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([
        { epgChannelPk: 2, sourceId: "src-1", xmltvId: "fresh.1", displayName: "Fresh Show" },
      ]);

    const onClose = jest.fn();
    const { findByTestId, queryByText } = render(
      <EpgMappingModal visible={true} channel={sampleChannel} onClose={onClose} />
    );

    await findByTestId("epg-source-next");
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    fireEvent.changeText(await findByTestId("epg-mapping-search-input"), "fresh");
    await act(async () => {
      jest.advanceTimersByTime(300);
    });

    // Resolve stale promise AFTER newer search finished -> must be ignored
    await act(async () => {
      resolveFirst([{ epgChannelPk: 1, sourceId: "src-1", xmltvId: "stale.1", displayName: "Stale Channel" }]);
    });
    expect(queryByText("Stale Channel")).toBeNull();

    // D-pad Back closes modal
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("covers full TV D-pad traversal across source/search/picker/offset/footer, save+clear errors, and keyboardDidHide", async () => {
    const src1 = makeSource({ id: "src-1", name: "Source A" });
    const src2 = makeSource({ id: "src-2", name: "Source B" });
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([src1, src2]);
    jest.spyOn(epgService, "getChannelOverride").mockResolvedValue({
      channelId: "ch-news-1",
      sourceId: "src-1",
      xmltvId: "xml.1",
      timeShiftMin: 0,
      updatedAtMs: 1000,
    });
    jest.spyOn(epgService, "searchSourceChannels").mockResolvedValue([
      { epgChannelPk: 1, sourceId: "src-1", xmltvId: "xml.1", displayName: "One" },
      { epgChannelPk: 2, sourceId: "src-1", xmltvId: "xml.2", displayName: "Two" },
    ]);
    const saveSpy = jest
      .spyOn(epgService, "setChannelOverride")
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(true);
    const clearSpy = jest
      .spyOn(epgService, "clearChannelOverride")
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("clear boom"));
    const onClose = jest.fn();

    const { findByTestId, findByText, getByTestId } = render(
      <EpgMappingModal visible={true} channel={sampleChannel} onClose={onClose} />
    );
    await findByText("Source A");
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    await findByTestId("epg-picker-row-0");

    const emitKey = (eventType: string, keyCode: number) =>
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType, keyCode });
      });

    // Source cycling via D-pad up -> source-next -> left -> source-prev -> select -> right -> select
    emitKey("up", 19);
    emitKey("left", 21);
    emitKey("select", 23);
    expect(await findByText("Source B")).toBeTruthy();
    emitKey("right", 22);
    emitKey("select", 23);
    expect(await findByText("Source A")).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    await findByTestId("epg-picker-row-1");

    // Down into search-input -> select (focus) -> keyboardDidHide -> down into picker rows 0 -> 1 -> up -> 0 -> select
    emitKey("down", 20);
    emitKey("select", 23);
    act(() => {
      DeviceEventEmitter.emit("keyboardDidHide", {});
    });
    emitKey("down", 20);
    emitKey("down", 20);
    emitKey("up", 19);
    emitKey("select", 23);
    emitKey("up", 19); // back to search-input
    emitKey("down", 20); // row 0
    emitKey("down", 20); // row 1

    // Down to shift-plus -> select (+0:30) -> left (shift-minus) -> select (0:00) -> right (shift-plus)
    emitKey("down", 20);
    emitKey("select", 23);
    expect(getByTestId("epg-shift-value").props.children).toBe("+0:30");
    emitKey("left", 21);
    emitKey("select", 23);
    expect(getByTestId("epg-shift-value").props.children).toBe("0:00");
    emitKey("up", 19); // back to last picker row
    emitKey("down", 20); // back to shift-plus
    emitKey("right", 22); // no-op stays on shift-plus

    // Down to footer save -> select (rejects) -> right (clear-override) -> select (false) -> select (rejects) -> right (cancel) -> left -> left -> select (save succeeds)
    emitKey("down", 20);
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
    });
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(await findByTestId("epg-mapping-error")).toBeTruthy();

    emitKey("right", 22); // clear-override
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
    });
    expect(clearSpy).toHaveBeenCalledTimes(2);

    emitKey("right", 22); // cancel
    emitKey("left", 21); // clear-override
    emitKey("left", 21); // save
    emitKey("up", 19); // shift-plus
    emitKey("down", 20); // save
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      await Promise.resolve();
    });
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles picker empty state, search rejection, and cancel button via D-pad", async () => {
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([makeSource()]);
    jest.spyOn(epgService, "getChannelOverride").mockResolvedValue(null);
    jest.spyOn(epgService, "searchSourceChannels").mockRejectedValueOnce(new Error("net err"));
    const onClose = jest.fn();

    const { findByTestId } = render(
      <EpgMappingModal visible={true} channel={sampleChannel} onClose={onClose} />
    );
    await findByTestId("epg-mapping-search-input");
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    expect(await findByTestId("epg-picker-empty")).toBeTruthy();

    // Down skips empty picker -> shift-plus -> down -> cancel (since save disabled) -> select closes
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
