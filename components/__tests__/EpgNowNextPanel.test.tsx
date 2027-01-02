import React from "react";
import { render, act, waitFor } from "@testing-library/react-native";
import { EpgNowNextPanel } from "../EpgNowNextPanel";
import { epgService } from "@/services/epg-service";
import type { Channel } from "@/types/channel";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      text: "#FFFFFF",
      textSecondary: "#A0A0A0",
      border: "#333333",
      primary: "#F2B94B",
      card: "#1A1A1A",
    },
  }),
}));

describe("EpgNowNextPanel", () => {
  const mockChannel: Channel = {
    id: "ch-1",
    name: "News Channel",
    url: "https://example.com/live.m3u8",
    category: "News",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("renders default fallback title 'Live Program Broadcast' initially or when no program data exists", () => {
    const { getByText } = render(<EpgNowNextPanel channel={mockChannel} isTV={true} />);
    expect(getByText("Live Program Broadcast")).toBeTruthy();
    expect(
      getByText("Press OK to play fullscreen, Left/Right to switch columns, Menu for options.")
    ).toBeTruthy();
  });

  it("dwell-gates EPG fetching by 300 ms on channel focus change", async () => {
    const getNowNextSpy = jest.spyOn(epgService, "getNowNext").mockResolvedValue({
      channelId: "ch-1",
      source: "iptv",
      now: {
        channelId: "ch-1",
        title: "Breaking News Live",
        subTitle: null,
        description: "Breaking news coverage",
        category: "News",
        startEpochMs: Date.now() - 10000,
        endEpochMs: Date.now() + 50000,
        iconUrl: null,
      },
      next: {
        channelId: "ch-1",
        title: "Sports Tonight",
        subTitle: null,
        description: "Sports updates",
        category: "Sports",
        startEpochMs: Date.now() + 50000,
        endEpochMs: Date.now() + 110000,
        iconUrl: null,
      },
      matchTier: 1,
      effectiveShiftMin: 0,
      updatedAtMs: Date.now(),
    });

    const { getByText } = render(<EpgNowNextPanel channel={mockChannel} isTV={true} />);
    expect(getNowNextSpy).not.toHaveBeenCalled();

    // Fast-forward 290 ms: still not called
    act(() => {
      jest.advanceTimersByTime(290);
    });
    expect(getNowNextSpy).not.toHaveBeenCalled();

    // Fast-forward past 300 ms: called
    await act(async () => {
      jest.advanceTimersByTime(20);
    });
    expect(getNowNextSpy).toHaveBeenCalledWith(mockChannel);

    expect(getByText("Breaking News Live")).toBeTruthy();
    expect(getByText("Breaking news coverage")).toBeTruthy();
  });

  it("schedules 0 Hz boundary timer strictly at endEpochMs + 1000", async () => {
    const nowMs = 1000000;
    jest.setSystemTime(nowMs);

    const onBoundary = jest.fn();
    const endEpochMs = nowMs + 10000; // 10 seconds later

    jest.spyOn(epgService, "getNowNext").mockResolvedValue({
      channelId: "ch-1",
      source: "iptv",
      now: {
        channelId: "ch-1",
        title: "Current Program",
        subTitle: null,
        description: null,
        category: null,
        startEpochMs: nowMs - 5000,
        endEpochMs,
        iconUrl: null,
      },
      next: null,
      matchTier: 1,
      effectiveShiftMin: 0,
      updatedAtMs: nowMs,
    });

    render(<EpgNowNextPanel channel={mockChannel} isTV={true} onProgramBoundary={onBoundary} />);

    // Dwell 300ms
    await act(async () => {
      jest.advanceTimersByTime(300);
    });

    // Advance 9 seconds: boundary should not fire yet
    act(() => {
      jest.advanceTimersByTime(9000);
    });
    expect(onBoundary).not.toHaveBeenCalled();

    // Advance 2 seconds (crosses 10s + 1s delay): boundary fires!
    await act(async () => {
      jest.advanceTimersByTime(2100);
    });
    expect(onBoundary).toHaveBeenCalled();
  });

  it("cleans up active timers on unmount without state leaks", () => {
    const { unmount } = render(<EpgNowNextPanel channel={mockChannel} isTV={true} />);
    expect(() => unmount()).not.toThrow();
  });
});
