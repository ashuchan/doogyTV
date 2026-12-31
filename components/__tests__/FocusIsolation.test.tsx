import React, { useState, memo } from "react";
import { View, Text, Pressable } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";

describe("FocusIsolation Boundary Budget", () => {
  interface CellProps {
    id: string;
    index: number;
    isFocused: boolean;
    onRender: (index: number) => void;
  }

  const MemoizedCell = memo(({ id, index, isFocused, onRender }: CellProps) => {
    onRender(index);
    return (
      <View testID={`cell-${index}`} accessibilityState={{ selected: isFocused }}>
        <Text>{`Item ${id} - ${isFocused ? "focused" : "unfocused"}`}</Text>
      </View>
    );
  });

  interface CellListProps {
    itemCount: number;
    initialIndex?: number;
    onRenderCell: (index: number) => void;
  }

  function FocusList({ itemCount, initialIndex = 0, onRenderCell }: CellListProps) {
    const [focusedIndex, setFocusedIndex] = useState(initialIndex);

    return (
      <View testID="focus-list">
        {Array.from({ length: itemCount }).map((_, idx) => (
          <MemoizedCell
            key={`cell-${idx}`}
            id={`id-${idx}`}
            index={idx}
            isFocused={focusedIndex === idx}
            onRender={onRenderCell}
          />
        ))}
        <Pressable
          testID="move-focus-button"
          onPress={() => setFocusedIndex((prev) => (prev + 1) % itemCount)}
        />
      </View>
    );
  }

  it("moving D-pad focus between cells re-renders at most 2 cells (boundary budget <= 2)", () => {
    const renderCounts = [0, 0, 0, 0, 0];
    const onRenderCell = (index: number) => {
      renderCounts[index] += 1;
    };

    const { getByTestId } = render(
      <FocusList itemCount={5} initialIndex={0} onRenderCell={onRenderCell} />
    );

    // Initial mount: each of the 5 cells renders once
    expect(renderCounts).toEqual([1, 1, 1, 1, 1]);

    // Snapshot counts before D-pad focus movement
    const beforeCounts = [...renderCounts];

    // Move focus from Index 0 -> Index 1
    act(() => {
      fireEvent.press(getByTestId("move-focus-button"));
    });

    // Calculate re-renders caused strictly by the focus transition
    const reRenders = renderCounts.map((count, idx) => count - beforeCounts[idx]);
    const totalReRenders = reRenders.reduce((sum, n) => sum + n, 0);

    // Assert boundary budget: strictly <= 2 cells re-rendered
    expect(totalReRenders).toBeLessThanOrEqual(2);
    expect(totalReRenders).toBe(2);

    // Only cell 0 (unfocused) and cell 1 (focused) re-rendered; cells 2, 3, 4 were untouched
    expect(reRenders[0]).toBe(1);
    expect(reRenders[1]).toBe(1);
    expect(reRenders[2]).toBe(0);
    expect(reRenders[3]).toBe(0);
    expect(reRenders[4]).toBe(0);

    // Move focus again: Index 1 -> Index 2
    const beforeSecondMove = [...renderCounts];
    act(() => {
      fireEvent.press(getByTestId("move-focus-button"));
    });

    const secondMoveReRenders = renderCounts.map((count, idx) => count - beforeSecondMove[idx]);
    const secondMoveTotal = secondMoveReRenders.reduce((sum, n) => sum + n, 0);

    // Boundary budget holds across all focus transitions
    expect(secondMoveTotal).toBeLessThanOrEqual(2);
    expect(secondMoveTotal).toBe(2);
    expect(secondMoveReRenders[0]).toBe(0);
    expect(secondMoveReRenders[1]).toBe(1);
    expect(secondMoveReRenders[2]).toBe(1);
    expect(secondMoveReRenders[3]).toBe(0);
    expect(secondMoveReRenders[4]).toBe(0);
  });
});
