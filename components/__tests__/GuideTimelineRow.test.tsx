import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import {
  GUIDE_WINDOW_MS,
  GuideTimelineRow,
  buildWindowSegments,
} from "../GuideTimelineRow";
import type { EpgProgramItem } from "@/modules/tv-memory/src/types";
import type { Channel } from "@/types/channel";

jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Image: (props: any) => <View testID="guide-logo-image" {...props} />,
  };
});

const baseChannel: Channel = {
  id: "ch-1",
  name: "Star News",
  url: "https://example.com/star.m3u8",
  logo: "https://example.com/star.png",
  category: "News",
};

const winStart = 1_700_000_000_000;
const winEnd = winStart + GUIDE_WINDOW_MS; // 2.5h = 150m

function makeProgram(
  startMin: number,
  endMin: number,
  title: string
): EpgProgramItem {
  return {
    channelId: "ch-1",
    title,
    subTitle: null,
    description: "",
    category: "News",
    startEpochMs: winStart + startMin * 60_000,
    endEpochMs: winStart + endMin * 60_000,
    iconUrl: null,
  };
}

describe("buildWindowSegments", () => {
  it("returns empty array for invalid window bounds", () => {
    expect(buildWindowSegments([], NaN, winEnd)).toEqual([]);
    expect(buildWindowSegments([], winStart, winStart)).toEqual([]);
    expect(buildWindowSegments([], winEnd, winStart)).toEqual([]);
  });

  it("fills unscheduled window with a single No schedule segment", () => {
    const segs = buildWindowSegments([], winStart, winEnd);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      kind: "empty",
      title: "No schedule",
      startEpochMs: winStart,
      endEpochMs: winEnd,
    });
  });

  it("filters NaN/corrupt intervals BEFORE sorting, clips overlaps via cursor, and breaks at winEndMs", () => {
    const programs: EpgProgramItem[] = [
      // Corrupt / NaN entries that would break sort transitivity if unfiltered
      { ...makeProgram(0, 30, "NaN Start"), startEpochMs: NaN },
      { ...makeProgram(0, 30, "Reversed"), startEpochMs: winStart + 60_000, endEpochMs: winStart },
      // Future out-of-window entry (e.g., stale state during -2h shift)
      makeProgram(180, 240, "Future Show"),
      // Overlapping pair inside window
      makeProgram(30, 90, "Show B"),
      makeProgram(-30, 60, "Show A"), // clipped to [0, 60]
      makeProgram(120, 180, "Show C"), // clipped to [120, 150]
    ];

    const segs = buildWindowSegments(programs, winStart, winEnd);
    const total = segs.reduce((sum, s) => sum + (s.endEpochMs - s.startEpochMs), 0);
    expect(total).toBe(GUIDE_WINDOW_MS);

    for (const seg of segs) {
      expect(seg.endEpochMs).toBeGreaterThan(seg.startEpochMs);
    }

    expect(segs.map((s) => [s.kind, s.title, (s.startEpochMs - winStart) / 60_000, (s.endEpochMs - winStart) / 60_000])).toEqual([
      ["program", "Show A", 0, 60],
      ["program", "Show B", 60, 90],
      ["empty", "No schedule", 90, 120],
      ["program", "Show C", 120, 150],
    ]);
  });
});

describe("GuideTimelineRow", () => {
  it("renders 2D grid row with memory-disk logo, omits text on narrow slots, and handles presses", () => {
    const onPressChannel = jest.fn();
    const onPressSegment = jest.fn();
    const programs = [
      makeProgram(0, 5, "Tiny"), // 5 / 150 = 0.033 < 0.045 -> text omitted
      makeProgram(5, 65, "Morning Bulletin"),
      makeProgram(65, 150, "Midday Live"),
    ];
    const segments = buildWindowSegments(programs, winStart, winEnd);

    const { getByTestId, queryByText, getByText, getByLabelText } = render(
      <GuideTimelineRow
        channel={baseChannel}
        rowIndex={0}
        segments={segments}
        programs={programs}
        windowStartMs={winStart}
        windowEndMs={winEnd}
        referenceMs={winStart + 10 * 60_000}
        nowMs={winStart + 10 * 60_000}
        isRowFocused
        focusedSegIdx={1}
        compactMode={false}
        onPressChannel={onPressChannel}
        onPressSegment={onPressSegment}
      />
    );

    expect(getByTestId("guide-logo-image").props.cachePolicy).toBe("memory-disk");
    expect(queryByText("Tiny")).toBeNull();
    expect(getByText("Morning Bulletin")).toBeTruthy();

    fireEvent.press(getByLabelText("Tune Star News"));
    expect(onPressChannel).toHaveBeenCalledWith(baseChannel, 0);

    fireEvent.press(getByText("Midday Live"));
    expect(onPressSegment).toHaveBeenCalledWith(baseChannel, 0, 2, segments[2]);
  });

  it("renders monogram fallback when channel has no logo and compact degraded mode omits Image", () => {
    const noLogoChannel: Channel = { ...baseChannel, id: "ch-2", logo: undefined };
    const programs = [
      makeProgram(0, 60, "Now Show"),
      makeProgram(60, 120, "Next Show"),
    ];
    const segments = buildWindowSegments(programs, winStart, winEnd);
    const onPressChannel = jest.fn();

    const { queryByTestId, getByText, rerender } = render(
      <GuideTimelineRow
        channel={noLogoChannel}
        rowIndex={1}
        segments={segments}
        programs={programs}
        windowStartMs={winStart}
        windowEndMs={winEnd}
        referenceMs={winStart + 10 * 60_000}
        nowMs={winStart + 10 * 60_000}
        isRowFocused={false}
        focusedSegIdx={0}
        compactMode={false}
        onPressChannel={onPressChannel}
        onPressSegment={jest.fn()}
      />
    );
    expect(queryByTestId("guide-logo-image")).toBeNull();
    expect(getByText("SN")).toBeTruthy();

    // Switch to compact mode: zero Image decodes, shows NOW/NEXT
    rerender(
      <GuideTimelineRow
        channel={baseChannel}
        rowIndex={1}
        segments={segments}
        programs={programs}
        windowStartMs={winStart}
        windowEndMs={winEnd}
        referenceMs={winStart + 10 * 60_000}
        nowMs={winStart + 10 * 60_000}
        isRowFocused
        focusedSegIdx={0}
        compactMode
        onPressChannel={onPressChannel}
        onPressSegment={jest.fn()}
      />
    );
    expect(queryByTestId("guide-logo-image")).toBeNull();
    expect(getByText("NOW: Now Show")).toBeTruthy();
    expect(getByText("NEXT: Next Show")).toBeTruthy();
    fireEvent.press(getByText("NOW: Now Show"));
    expect(onPressChannel).toHaveBeenCalledWith(baseChannel, 1);
  });

  it("memo comparator prevents unnecessary re-renders when unfocused row receives focusedSegIdx change", () => {
    const segments = buildWindowSegments([], winStart, winEnd);
    const onPressChannel = jest.fn();
    const onPressSegment = jest.fn();
    const baseProps = {
      channel: baseChannel,
      rowIndex: 0,
      segments,
      programs: [],
      windowStartMs: winStart,
      windowEndMs: winEnd,
      referenceMs: winStart,
      nowMs: winStart,
      isRowFocused: false,
      focusedSegIdx: 0,
      compactMode: false,
      onPressChannel,
      onPressSegment,
    };
    const compare = (GuideTimelineRow as unknown as {
      compare: (prev: typeof baseProps, next: typeof baseProps) => boolean;
    }).compare;
    expect(compare(baseProps, { ...baseProps, focusedSegIdx: 2 })).toBe(true);
    expect(compare({ ...baseProps, isRowFocused: true }, { ...baseProps, isRowFocused: true, focusedSegIdx: 2 })).toBe(false);
    expect(compare(baseProps, { ...baseProps, compactMode: true })).toBe(false);
    const { rerender, getByText } = render(<GuideTimelineRow {...baseProps} />);
    rerender(<GuideTimelineRow {...baseProps} focusedSegIdx={2} />);
    expect(getByText("No schedule")).toBeTruthy();
  });
});
