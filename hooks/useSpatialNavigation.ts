import { useState, useEffect, useCallback, useRef } from "react";
import { ScrollView } from "react-native";
import { useTVRemoteControl } from "./useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

export interface SpatialGridRow {
  row: number;
  itemCount: number;
  onSelects?: Array<() => void>;
  onMenus?: Array<() => void>;
  onFocusCol?: (col: number) => void;
}

export interface UseSpatialNavigationOptions {
  enabled?: boolean;
  rows?: SpatialGridRow[];
  initialRow?: number;
  initialCol?: number;
  onBack?: () => void;
  onFocusChange?: (row: number, col: number) => void;
  onMenu?: (row: number, col: number) => void;
  onScrollToRow?: (rowIdx: number) => void;
  scrollViewRef?: React.RefObject<ScrollView | null>;
  rowOffsetsRef?: React.RefObject<Record<number, number>>;
  onNavigateToSidebar?: () => void;
  onGuide?: () => void;
}

export function useSpatialNavigation({
  enabled = true,
  rows = [],
  initialRow = 0,
  initialCol = 0,
  onBack,
  onFocusChange,
  onMenu,
  onScrollToRow,
  scrollViewRef,
  rowOffsetsRef,
  onNavigateToSidebar,
  onGuide,
}: UseSpatialNavigationOptions) {
  const [focusState, setFocusState] = useState<{ row: number; col: number }>({
    row: initialRow,
    col: initialCol,
  });

  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);

  const focusRef = useRef(focusState);
  focusRef.current = focusState;

  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const onFocusChangeRef = useRef(onFocusChange);
  onFocusChangeRef.current = onFocusChange;

  const onMenuRef = useRef(onMenu);
  onMenuRef.current = onMenu;

  // Clamp focusState whenever rows topology changes so focus never strands out of bounds
  useEffect(() => {
    const validRows = rows.filter((r) => r.itemCount > 0);
    if (validRows.length === 0) return;

    const { row, col } = focusRef.current;
    const currentRow = validRows.find((r) => r.row === row);
    if (!currentRow) {
      const next = { row: validRows[0].row, col: 0 };
      focusRef.current = next;
      setFocusState(next);
      onFocusChangeRef.current?.(next.row, next.col);
      return;
    }
    if (col >= currentRow.itemCount) {
      const next = { row: currentRow.row, col: Math.max(0, currentRow.itemCount - 1) };
      focusRef.current = next;
      setFocusState(next);
      onFocusChangeRef.current?.(next.row, next.col);
    }
  }, [rows]);

  const onScrollToRowRef = useRef(onScrollToRow);
  onScrollToRowRef.current = onScrollToRow;

  const scrollToRow = useCallback(
    (rowIdx: number) => {
      if (onScrollToRowRef.current) {
        onScrollToRowRef.current(rowIdx);
        return;
      }
      if (!scrollViewRef?.current) return;
      try {
        const measuredY = rowOffsetsRef?.current?.[rowIdx];
        const y = typeof measuredY === "number" ? Math.max(0, measuredY - 40) : Math.max(0, rowIdx * 260);
        scrollViewRef.current.scrollTo({ y, animated: true });
      } catch {
        // Ignore scroll errors
      }
    },
    [scrollViewRef, rowOffsetsRef]
  );

  const handleRight = useCallback(() => {
    const { row, col } = focusRef.current;
    const currentRow = rowsRef.current.find((r) => r.row === row);
    if (!currentRow) return;

    if (col < currentRow.itemCount - 1) {
      const next = { row, col: col + 1 };
      focusRef.current = next;
      setFocusState(next);
      currentRow.onFocusCol?.(next.col);
      onFocusChangeRef.current?.(next.row, next.col);
    }
  }, []);

  const handleLeft = useCallback(() => {
    const { row, col } = focusRef.current;
    if (col > 0) {
      const currentRow = rowsRef.current.find((r) => r.row === row);
      const next = { row, col: col - 1 };
      focusRef.current = next;
      setFocusState(next);
      currentRow?.onFocusCol?.(next.col);
      onFocusChangeRef.current?.(next.row, next.col);
    } else if (col === 0) {
      setActiveZone("sidebar");
      if (onNavigateToSidebar) {
        onNavigateToSidebar();
      }
    }
  }, [onNavigateToSidebar, setActiveZone]);

  const handleDown = useCallback(() => {
    const { row, col } = focusRef.current;
    const maxRow = rowsRef.current.reduce((max, r) => Math.max(max, r.row), 0);

    for (let nextRowIdx = row + 1; nextRowIdx <= maxRow; nextRowIdx++) {
      const targetRow = rowsRef.current.find((r) => r.row === nextRowIdx);
      if (targetRow && targetRow.itemCount > 0) {
        const nextCol = Math.min(col, targetRow.itemCount - 1);
        const next = { row: nextRowIdx, col: nextCol };
        focusRef.current = next;
        setFocusState(next);
        targetRow.onFocusCol?.(nextCol);
        onFocusChangeRef.current?.(nextRowIdx, nextCol);
        scrollToRow(nextRowIdx);
        return;
      }
    }
  }, [scrollToRow]);

  const handleUp = useCallback(() => {
    const { row, col } = focusRef.current;
    for (let prevRowIdx = row - 1; prevRowIdx >= 0; prevRowIdx--) {
      const targetRow = rowsRef.current.find((r) => r.row === prevRowIdx);
      if (targetRow && targetRow.itemCount > 0) {
        const nextCol = Math.min(col, targetRow.itemCount - 1);
        const next = { row: prevRowIdx, col: nextCol };
        focusRef.current = next;
        setFocusState(next);
        targetRow.onFocusCol?.(nextCol);
        onFocusChangeRef.current?.(prevRowIdx, nextCol);
        scrollToRow(prevRowIdx);
        return;
      }
    }
  }, [scrollToRow]);

  const handleSelect = useCallback(() => {
    const { row, col } = focusRef.current;
    const currentRow = rowsRef.current.find((r) => r.row === row);
    if (currentRow && currentRow.onSelects && currentRow.onSelects[col]) {
      currentRow.onSelects[col]();
    }
  }, []);

  const handleMenu = useCallback(() => {
    const { row, col } = focusRef.current;
    const currentRow = rowsRef.current.find((r) => r.row === row);
    if (currentRow && currentRow.onMenus && currentRow.onMenus[col]) {
      currentRow.onMenus[col]();
    } else if (onMenuRef.current) {
      onMenuRef.current(row, col);
    }
  }, []);

  // TV Remote hook: handles D-pad, Select, Menu, and Back on ALL platforms.
  useTVRemoteControl({
    active: enabled && activeZone === "content" && focusScopeStackLength === 0,
    onUp: handleUp,
    onDown: handleDown,
    onLeft: handleLeft,
    onRight: handleRight,
    onSelect: handleSelect,
    onMenu: handleMenu,
    onBack: onBack,
    onGuide: onGuide,
  });

  const isItemFocused = useCallback(
    (rowIndex: number, colIndex: number) => {
      return (
        enabled &&
        activeZone === "content" &&
        focusScopeStackLength === 0 &&
        focusState.row === rowIndex &&
        focusState.col === colIndex
      );
    },
    [enabled, activeZone, focusScopeStackLength, focusState.row, focusState.col]
  );

  const setItemFocus = useCallback((row: number, col: number) => {
    const next = { row, col };
    focusRef.current = next;
    setFocusState(next);
  }, []);

  return {
    focusedRow: focusState.row,
    focusedCol: focusState.col,
    isItemFocused,
    setItemFocus,
    handleUp,
    handleDown,
    handleLeft,
    handleRight,
    handleSelect,
    handleMenu,
  };
}
