import React, { useState, memo } from "react";
import { View, Text, Pressable } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";

describe("Channels Focus Isolation Budget (<= 2 cell renders)", () => {
  interface ChannelItemProps {
    id: string;
    name: string;
    index: number;
    isFocused: boolean;
    onRender: (index: number) => void;
  }

  const ChannelRowCell = memo(
    ({ id, name, index, isFocused, onRender }: ChannelItemProps) => {
      onRender(index);
      return (
        <View
          testID={`channel-cell-${index}`}
          accessibilityState={{ selected: isFocused }}
          style={{
            height: 50,
            backgroundColor: isFocused ? "#3B82F6" : "transparent",
          }}
        >
          <Text>{`${name} [${isFocused ? "ACTIVE" : "IDLE"}]`}</Text>
        </View>
      );
    },
    (prev, next) =>
      prev.id === next.id &&
      prev.name === next.name &&
      prev.isFocused === next.isFocused &&
      prev.index === next.index
  );

  interface ChannelListViewProps {
    channels: Array<{ id: string; name: string }>;
    initialFocusedIndex?: number;
    onRenderCell: (index: number) => void;
  }

  function VirtualizedChannelList({
    channels,
    initialFocusedIndex = 0,
    onRenderCell,
  }: ChannelListViewProps) {
    const [focusedIndex, setFocusedIndex] = useState(initialFocusedIndex);

    return (
      <View testID="channel-list-container">
        {channels.map((ch, idx) => (
          <ChannelRowCell
            key={ch.id}
            id={ch.id}
            name={ch.name}
            index={idx}
            isFocused={focusedIndex === idx}
            onRender={onRenderCell}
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

  it("navigating D-pad Down re-renders at most 2 cells (boundary budget <= 2)", () => {
    const channels = Array.from({ length: 10 }, (_, i) => ({
      id: `ch-${i}`,
      name: `Channel ${i + 1}`,
    }));
    const renderCounts = new Array(10).fill(0);
    const onRenderCell = (idx: number) => {
      renderCounts[idx] += 1;
    };

    const { getByTestId } = render(
      <VirtualizedChannelList
        channels={channels}
        initialFocusedIndex={0}
        onRenderCell={onRenderCell}
      />
    );

    // Initial mount: 1 render per cell
    expect(renderCounts).toEqual(new Array(10).fill(1));

    // Snapshot counts before D-pad DOWN
    const baseline = [...renderCounts];

    // Press D-pad DOWN (Focus 0 -> 1)
    act(() => {
      fireEvent.press(getByTestId("dpad-down"));
    });

    const diffs = renderCounts.map((c, i) => c - baseline[i]);
    const totalReRenders = diffs.reduce((a, b) => a + b, 0);

    // Assert boundary budget: exactly 2 cells re-rendered
    expect(totalReRenders).toBe(2);
    expect(diffs[0]).toBe(1); // Unfocused cell 0
    expect(diffs[1]).toBe(1); // Newly focused cell 1
    // Cells 2 through 9 are completely untouched
    for (let i = 2; i < 10; i++) {
      expect(diffs[i]).toBe(0);
    }

    // Press D-pad DOWN again (Focus 1 -> 2)
    const secondBaseline = [...renderCounts];
    act(() => {
      fireEvent.press(getByTestId("dpad-down"));
    });

    const secondDiffs = renderCounts.map((c, i) => c - secondBaseline[i]);
    const secondTotal = secondDiffs.reduce((a, b) => a + b, 0);

    expect(secondTotal).toBe(2);
    expect(secondDiffs[0]).toBe(0);
    expect(secondDiffs[1]).toBe(1);
    expect(secondDiffs[2]).toBe(1);
    for (let i = 3; i < 10; i++) {
      expect(secondDiffs[i]).toBe(0);
    }
  });
});
