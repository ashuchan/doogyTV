import React, { useCallback, useState } from "react";
import { View, Pressable } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";

const mockTv2RenderCounts: Record<string, number> = {};
let mockActiveChannelPrefix = "";

jest.mock("lucide-react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Tv2: (props: any) => {
      const key = `${mockActiveChannelPrefix}:${props.color}`;
      mockTv2RenderCounts[key] = (mockTv2RenderCounts[key] ?? 0) + 1;
      return <View testID="mock-tv2-icon" />;
    },
    Play: () => <View testID="mock-play-icon" />,
    MoreVertical: () => <View testID="mock-more-icon" />,
  };
});

import {
  ChannelCategoryRow,
  JioChannelRow,
  TivimateChannelRow,
  computeListScrollTarget,
  type FilterRowItem,
} from "../ChannelsListRows";
import type { Channel } from "@/types/channel";

describe("Channels Focus Isolation Budget (<= 2 real row renders)", () => {
  beforeEach(() => {
    for (const key of Object.keys(mockTv2RenderCounts)) {
      delete mockTv2RenderCounts[key];
    }
    mockActiveChannelPrefix = "";
  });

  it("TivimateChannelRow re-renders at most 2 cells on D-pad Down/Up without reaching into memo internals", () => {
    const channels: Channel[] = Array.from({ length: 10 }, (_, i) => ({
      id: `ch-${i}`,
      name: `Channel ${i + 1}`,
      url: `http://example.com/${i}.m3u8`,
      category: "News",
    }));
    function Harness() {
      const [focusedIndex, setFocusedIndex] = useState(0);
      const onFocusChannel = useCallback((_item: Channel, idx: number) => {
        setFocusedIndex(idx);
      }, []);
      const onPressChannel = useCallback((_id: string) => {}, []);

      return (
        <View>
          {channels.map((ch, idx) => (
            <TivimateChannelRow
              key={ch.id}
              item={ch}
              index={idx}
              height={46}
              isFocused={focusedIndex === idx}
              isSpatialFocused={focusedIndex === idx}
              primaryColor="#F2B94B"
              textColor={`#00000${idx}`}
              textSecondaryColor="#94A3B8"
              showWebOptions={false}
              onFocusChannel={onFocusChannel}
              onPressChannel={onPressChannel}
            />
          ))}
          <Pressable
            testID="dpad-down"
            onPress={() =>
              setFocusedIndex((prev) => Math.min(prev + 1, channels.length - 1))
            }
          />
          <Pressable
            testID="dpad-up"
            onPress={() => setFocusedIndex((prev) => Math.max(prev - 1, 0))}
          />
        </View>
      );
    }

    mockActiveChannelPrefix = "tivimate";
    const snapshot = () =>
      Array.from({ length: 10 }, (_, i) => mockTv2RenderCounts[`tivimate:#00000${i}`] ?? 0);

    const { getByTestId } = render(<Harness />);
    expect(snapshot()).toEqual(new Array(10).fill(1));

    const baseline = snapshot();
    act(() => {
      fireEvent.press(getByTestId("dpad-down"));
    });
    const afterDown = snapshot();
    const diffs = afterDown.map((c, i) => c - baseline[i]);
    expect(diffs.reduce((a, b) => a + b, 0)).toBe(2);
    expect(diffs[0]).toBe(1);
    expect(diffs[1]).toBe(1);

    const secondBaseline = snapshot();
    act(() => {
      fireEvent.press(getByTestId("dpad-down"));
    });
    const secondDiffs = snapshot().map((c, i) => c - secondBaseline[i]);
    expect(secondDiffs.reduce((a, b) => a + b, 0)).toBe(2);
    expect(secondDiffs[1]).toBe(1);
    expect(secondDiffs[2]).toBe(1);

    const thirdBaseline = snapshot();
    act(() => {
      fireEvent.press(getByTestId("dpad-up"));
    });
    const thirdDiffs = snapshot().map((c, i) => c - thirdBaseline[i]);
    expect(thirdDiffs.reduce((a, b) => a + b, 0)).toBe(2);
    expect(thirdDiffs[1]).toBe(1);
    expect(thirdDiffs[2]).toBe(1);
  });

  it("JioChannelRow re-renders at most 2 cells on D-pad Down/Up without reaching into memo internals", () => {
    const channels: Channel[] = Array.from({ length: 10 }, (_, i) => ({
      id: `jiotv:${100 + i}`,
      name: `Jio ${i + 1}`,
      url: `jiotv://channel/${100 + i}`,
      category: "News",
      language: "Hindi",
      channelNumber: i + 1,
    }));

    function Harness() {
      const [focusedIndex, setFocusedIndex] = useState(0);
      const onFocusChannel = useCallback((idx: number) => {
        setFocusedIndex(idx);
      }, []);
      const onPressChannel = useCallback((_id: string) => {}, []);

      return (
        <View>
          {channels.map((ch, idx) => (
            <JioChannelRow
              key={ch.id}
              item={ch}
              index={idx}
              height={50}
              isFocused={focusedIndex === idx}
              isSpatialFocused={focusedIndex === idx}
              primaryColor="#F2B94B"
              textColor="#FFFFFF"
              textSecondaryColor={`#10000${idx}`}
              onFocusChannel={onFocusChannel}
              onPressChannel={onPressChannel}
            />
          ))}
          <Pressable
            testID="jio-down"
            onPress={() =>
              setFocusedIndex((prev) => Math.min(prev + 1, channels.length - 1))
            }
          />
          <Pressable
            testID="jio-up"
            onPress={() => setFocusedIndex((prev) => Math.max(prev - 1, 0))}
          />
        </View>
      );
    }

    mockActiveChannelPrefix = "jio";
    const snapshot = () =>
      Array.from({ length: 10 }, (_, i) => mockTv2RenderCounts[`jio:#10000${i}`] ?? 0);

    const { getByTestId } = render(<Harness />);
    expect(snapshot()).toEqual(new Array(10).fill(1));

    const baseline = snapshot();
    act(() => {
      fireEvent.press(getByTestId("jio-down"));
    });
    const diffs = snapshot().map((c, i) => c - baseline[i]);
    expect(diffs.reduce((a, b) => a + b, 0)).toBe(2);
    expect(diffs[0]).toBe(1);
    expect(diffs[1]).toBe(1);

    const secondBaseline = snapshot();
    act(() => {
      fireEvent.press(getByTestId("jio-up"));
    });
    const secondDiffs = snapshot().map((c, i) => c - secondBaseline[i]);
    expect(secondDiffs.reduce((a, b) => a + b, 0)).toBe(2);
    expect(secondDiffs[0]).toBe(1);
    expect(secondDiffs[1]).toBe(1);
  });

  it("ChannelCategoryRow updates focus border only on affected rows", () => {
    const items: FilterRowItem[] = Array.from({ length: 10 }, (_, i) => ({
      id: i === 0 ? null : `cat-${i}`,
      type: i === 0 ? "all" : "category",
      label: i === 0 ? "All Channels" : `Category ${i}`,
    }));

    function Harness() {
      const [focusedIndex, setFocusedIndex] = useState(0);
      const onSelectItem = useCallback((_item: FilterRowItem, idx: number) => {
        setFocusedIndex(idx);
      }, []);

      return (
        <View>
          {items.map((item, idx) => (
            <ChannelCategoryRow
              key={item.id ?? "all"}
              testID={`cat-${idx}`}
              item={item}
              index={idx}
              label={item.label}
              isSelected={idx === 0}
              isSpatialFocused={focusedIndex === idx}
              primaryColor="#F2B94B"
              textColor="#FFFFFF"
              height={34}
              onSelectItem={onSelectItem}
            />
          ))}
          <Pressable
            testID="cat-down"
            onPress={() =>
              setFocusedIndex((prev) => Math.min(prev + 1, items.length - 1))
            }
          />
        </View>
      );
    }

    const { getByTestId } = render(<Harness />);
    expect(getByTestId("cat-0").props.accessibilityState).toEqual({ selected: true });
    expect(getByTestId("cat-1").props.accessibilityState).toEqual({ selected: false });

    act(() => {
      fireEvent.press(getByTestId("cat-down"));
    });
    expect(getByTestId("cat-0").props.accessibilityState).toEqual({ selected: false });
    expect(getByTestId("cat-1").props.accessibilityState).toEqual({ selected: true });
    expect(getByTestId("cat-2").props.accessibilityState).toEqual({ selected: false });
  });
});

describe("computeListScrollTarget", () => {
  it("skips scrolling when focused item lies inside viewport margins", () => {
    const res = computeListScrollTarget({
      index: 2,
      itemHeight: 50,
      listPaddingTop: 6,
      viewportHeight: 300,
      currentOffset: 0,
      totalItems: 30,
      isRapidRepeat: false,
    });
    expect(res).toEqual({ shouldScroll: false, offset: 0, animated: false });
  });

  it("scrolls smoothly on slow navigation and instantaneously on rapid repeat", () => {
    const slow = computeListScrollTarget({
      index: 6,
      itemHeight: 50,
      listPaddingTop: 6,
      viewportHeight: 300,
      currentOffset: 0,
      totalItems: 30,
      isRapidRepeat: false,
    });
    expect(slow.shouldScroll).toBe(true);
    expect(slow.animated).toBe(true);
    expect(slow.offset).toBe(106);

    const rapid = computeListScrollTarget({
      index: 6,
      itemHeight: 50,
      listPaddingTop: 6,
      viewportHeight: 300,
      currentOffset: 0,
      totalItems: 30,
      isRapidRepeat: true,
    });
    expect(rapid.shouldScroll).toBe(true);
    expect(rapid.animated).toBe(false);
    expect(rapid.offset).toBe(106);
  });

  it("handles unmeasured viewportHeight safely", () => {
    expect(
      computeListScrollTarget({
        index: 0,
        itemHeight: 50,
        listPaddingTop: 6,
        viewportHeight: 0,
        currentOffset: 0,
        totalItems: 30,
        isRapidRepeat: false,
      })
    ).toEqual({ shouldScroll: false, offset: 0, animated: false });

    expect(
      computeListScrollTarget({
        index: 5,
        itemHeight: 50,
        listPaddingTop: 6,
        viewportHeight: 0,
        currentOffset: 0,
        totalItems: 30,
        isRapidRepeat: true,
      })
    ).toEqual({ shouldScroll: true, offset: 156, animated: false });
  });

  it("scrolls upward and clamps at 0 and maxOffset", () => {
    const up = computeListScrollTarget({
      index: 1,
      itemHeight: 50,
      listPaddingTop: 6,
      viewportHeight: 300,
      currentOffset: 200,
      totalItems: 30,
      isRapidRepeat: false,
    });
    expect(up.shouldScroll).toBe(true);
    expect(up.offset).toBe(6);

    const bottom = computeListScrollTarget({
      index: 29,
      itemHeight: 50,
      listPaddingTop: 6,
      viewportHeight: 300,
      currentOffset: 0,
      totalItems: 30,
      isRapidRepeat: true,
    });
    expect(bottom.offset).toBe(1212);
    expect(bottom.animated).toBe(false);
  });
});
