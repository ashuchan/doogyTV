import { renderHook, act } from "@testing-library/react-native";
import { Platform } from "react-native";
import { useSpatialNavigation } from "../useSpatialNavigation";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

jest.mock("@/utils/tv-utils", () => ({
  isTVDevice: jest.fn().mockReturnValue(true),
  isGoogleTV: jest.fn().mockReturnValue(false),
}));

beforeAll(() => {
  global.window = {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  } as any;
});

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "web");
  useTVNavigationStore.setState({
    activeZone: "content",
    sidebarIndex: 0,
    focusScopeStack: [],
  });
});

describe("useSpatialNavigation hook", () => {
  const mockOnSelect00 = jest.fn();
  const mockOnSelect01 = jest.fn();
  const mockOnSelect10 = jest.fn();
  const mockOnBack = jest.fn();

  const testRows = [
    { row: 0, itemCount: 3, onSelects: [mockOnSelect00, mockOnSelect01, jest.fn()] },
    { row: 1, itemCount: 2, onSelects: [mockOnSelect10, jest.fn()] },
  ];

  it("should initialize at [0, 0] and report isItemFocused correctly", () => {
    const { result } = renderHook(() =>
      useSpatialNavigation({
        enabled: true,
        rows: testRows,
        onBack: mockOnBack,
      })
    );

    expect(result.current.focusedRow).toBe(0);
    expect(result.current.focusedCol).toBe(0);
    expect(result.current.isItemFocused(0, 0)).toBe(true);
    expect(result.current.isItemFocused(0, 1)).toBe(false);
  });

  it("should navigate right and left across columns", () => {
    const { result } = renderHook(() =>
      useSpatialNavigation({
        enabled: true,
        rows: testRows,
      })
    );

    act(() => {
      result.current.handleRight();
    });
    expect(result.current.focusedCol).toBe(1);
    expect(result.current.isItemFocused(0, 1)).toBe(true);

    act(() => {
      result.current.handleLeft();
    });
    expect(result.current.focusedCol).toBe(0);
    expect(result.current.isItemFocused(0, 0)).toBe(true);
  });

  it("should navigate down and up across rows", () => {
    const { result } = renderHook(() =>
      useSpatialNavigation({
        enabled: true,
        rows: testRows,
      })
    );

    act(() => {
      result.current.handleDown();
    });
    expect(result.current.focusedRow).toBe(1);
    expect(result.current.isItemFocused(1, 0)).toBe(true);

    act(() => {
      result.current.handleUp();
    });
    expect(result.current.focusedRow).toBe(0);
    expect(result.current.isItemFocused(0, 0)).toBe(true);
  });

  it("should trigger onSelect for currently focused item on handleSelect", () => {
    const { result } = renderHook(() =>
      useSpatialNavigation({
        enabled: true,
        rows: testRows,
      })
    );

    act(() => {
      result.current.handleSelect();
    });
    expect(mockOnSelect00).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.handleRight();
      result.current.handleSelect();
    });
    expect(mockOnSelect01).toHaveBeenCalledTimes(1);
  });

  it("should clamp focus when rows shrink", () => {
    const initialRows = [
      { row: 0, itemCount: 5, onSelects: [] },
      { row: 1, itemCount: 4, onSelects: [] },
    ];
    const { result, rerender } = renderHook(
      ({ rows }) => useSpatialNavigation({ enabled: true, rows, initialRow: 1, initialCol: 3 }),
      { initialProps: { rows: initialRows } }
    );

    expect(result.current.focusedRow).toBe(1);
    expect(result.current.focusedCol).toBe(3);

    rerender({ rows: [{ row: 0, itemCount: 2, onSelects: [] }] });
    expect(result.current.focusedRow).toBe(0);
    expect(result.current.focusedCol).toBe(0);
  });

  it("should call onFocusCol and onMenu callbacks", () => {
    const onFocusCol = jest.fn();
    const onMenu01 = jest.fn();
    const rows = [
      {
        row: 0,
        itemCount: 3,
        onFocusCol,
        onMenus: [jest.fn(), onMenu01, jest.fn()],
      },
    ];

    const { result } = renderHook(() => useSpatialNavigation({ enabled: true, rows }));

    act(() => {
      result.current.handleRight();
    });
    expect(onFocusCol).toHaveBeenCalledWith(1);

    act(() => {
      result.current.handleMenu();
    });
    expect(onMenu01).toHaveBeenCalledTimes(1);
  });

  it("should pause item focus reporting when a modal focusScope is pushed", () => {
    const { result } = renderHook(() =>
      useSpatialNavigation({ enabled: true, rows: testRows })
    );
    expect(result.current.isItemFocused(0, 0)).toBe(true);

    act(() => {
      useTVNavigationStore.getState().pushFocusScope("channel-context-menu");
    });
    expect(result.current.isItemFocused(0, 0)).toBe(false);

    act(() => {
      useTVNavigationStore.getState().popFocusScope("channel-context-menu");
    });
    expect(result.current.isItemFocused(0, 0)).toBe(true);
  });

  it("should navigate to sidebar from col 0, scroll with rowOffsetsRef, and invoke fallback onMenu", () => {
    const onNavigateToSidebar = jest.fn();
    const onMenu = jest.fn();
    const scrollTo = jest.fn();
    const scrollViewRef = { current: { scrollTo } } as any;
    const rowOffsetsRef = { current: { 0: 0, 1: 420 } };

    const { result } = renderHook(() =>
      useSpatialNavigation({
        enabled: true,
        rows: testRows,
        scrollViewRef,
        rowOffsetsRef,
        onNavigateToSidebar,
        onMenu,
      })
    );

    act(() => { result.current.handleDown(); });
    expect(scrollTo).toHaveBeenCalledWith({ y: 380, animated: true });
    act(() => { result.current.handleMenu(); });
    expect(onMenu).toHaveBeenCalledWith(1, 0);
    act(() => { result.current.handleLeft(); });
    expect(onNavigateToSidebar).toHaveBeenCalledTimes(1);
    act(() => { result.current.setItemFocus(0, 2); });
    expect(result.current.focusedCol).toBe(2);
  });

  it("forwards onGuide without affecting Col 0 sidebar transition", () => {
    const onGuide = jest.fn();
    const onNavigateToSidebar = jest.fn();
    renderHook(() =>
      useSpatialNavigation({
        enabled: true,
        rows: testRows,
        onGuide,
        onNavigateToSidebar,
      })
    );

    const addListener = global.window.addEventListener as jest.Mock;
    const keydown = addListener.mock.calls[addListener.mock.calls.length - 1][1];
    const preventDefault = jest.fn();
    act(() => {
      keydown({ key: "g", preventDefault });
    });
    expect(onGuide).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
});
