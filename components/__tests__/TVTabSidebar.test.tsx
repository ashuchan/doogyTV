import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, fireEvent, act } from "@testing-library/react-native";
import { TVTabSidebar } from "../TVTabSidebar";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

jest.mock("react-native", () => {
  const reactNative = jest.requireActual("react-native");
  const React = require("react");
  const MockPressable = React.forwardRef(({ children, onFocus, onBlur, style, ...props }: any, ref: any) => {
    return (
      <reactNative.View
        ref={ref}
        {...props}
        onFocus={onFocus}
        onBlur={onBlur}
        style={style}
      >
        {typeof children === "function" ? children({ focused: false }) : children}
      </reactNative.View>
    );
  });
  MockPressable.displayName = "Pressable";
  
  return new Proxy(reactNative, {
    get(target, prop) {
      if (prop === "Pressable") {
        return MockPressable;
      }
      return target[prop];
    }
  });
});

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#090D16",
      border: "rgba(255, 255, 255, 0.05)",
      info: "#06B6D4",
      text: "#F3F4F6",
    },
  }),
}));

// Mock tv-utils to force TV layout
jest.mock("@/utils/tv-utils", () => ({
  isTVDevice: jest.fn().mockReturnValue(true),
  isGoogleTV: jest.fn().mockReturnValue(false),
}));

describe("TVTabSidebar component", () => {
  const mockState = {
    routes: [
      { key: "index-tab", name: "index" },
      { key: "channels-tab", name: "channels" },
    ],
    index: 0,
  };

  const mockDescriptors = {
    "index-tab": { options: { title: "Home" } },
    "channels-tab": { options: { title: "Channels" } },
  };

  const mockNavigation = {
    emit: jest.fn().mockReturnValue({ defaultPrevented: false }),
    navigate: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should render collapsed sidebar routes correctly", () => {
    const { getByText, queryByText } = render(
      <TVTabSidebar
        state={mockState}
        descriptors={mockDescriptors}
        navigation={mockNavigation}
      />
    );

    expect(getByText("dTV")).toBeTruthy();
    expect(queryByText("Home")).toBeNull();
  });

  it("should expand on focus and call navigation emit on item press", () => {
    const { getByTestId, getByText } = render(
      <TVTabSidebar
        state={mockState}
        descriptors={mockDescriptors}
        navigation={mockNavigation}
      />
    );

    const indexItem = getByTestId("sidebar-nav-index");
    
    // Simulate focus
    act(() => {
      fireEvent(indexItem, "onFocus");
    });

    // Sidebar should expand and show logo title "doggyTV"
    expect(getByText("doggyTV")).toBeTruthy();
    expect(getByText("Home")).toBeTruthy();

    // Click index nav item
    fireEvent.press(indexItem);
    expect(mockNavigation.emit).toHaveBeenCalledWith({
      type: "tabPress",
      target: "index-tab",
      canPreventDefault: true,
    });
  });

  it("should collapse after blur timeout", () => {
    jest.useFakeTimers();

    const { getByTestId, getByText, queryByText } = render(
      <TVTabSidebar
        state={mockState}
        descriptors={mockDescriptors}
        navigation={mockNavigation}
      />
    );

    const indexItem = getByTestId("sidebar-nav-index");
    
    // First focus to expand
    act(() => {
      fireEvent(indexItem, "onFocus");
    });
    expect(getByText("doggyTV")).toBeTruthy();

    // Now blur
    act(() => {
      fireEvent(indexItem, "onBlur");
    });

    // Fast-forward timers for sidebar collapse timeout
    act(() => {
      jest.runAllTimers();
    });

    // Should be collapsed now
    expect(getByText("dTV")).toBeTruthy();
    expect(queryByText("Home")).toBeNull();

    jest.useRealTimers();
  });

  it("should stay expanded when focus moves from one nav item to another", () => {
    jest.useFakeTimers();

    const { getByTestId, getByText } = render(
      <TVTabSidebar
        state={mockState}
        descriptors={mockDescriptors}
        navigation={mockNavigation}
      />
    );

    const indexItem = getByTestId("sidebar-nav-index");
    const channelsItem = getByTestId("sidebar-nav-channels");

    act(() => {
      fireEvent(indexItem, "onFocus");
    });
    expect(getByText("doggyTV")).toBeTruthy();

    // Blur item 0 and immediately focus item 1
    act(() => {
      fireEvent(indexItem, "onBlur");
      fireEvent(channelsItem, "onFocus");
    });

    act(() => {
      jest.advanceTimersByTime(200);
    });

    // Blur timer must have been cancelled
    expect(getByText("doggyTV")).toBeTruthy();
    expect(getByText("Channels")).toBeTruthy();

    jest.useRealTimers();
  });

  it("should navigate Up/Down/Select and collapse on Back via TV remote", () => {
    jest.replaceProperty(Platform, "OS", "android");
    useTVNavigationStore.setState({ activeZone: "sidebar", sidebarIndex: 0, focusScopeStack: [] });

    render(
      <TVTabSidebar
        state={mockState}
        descriptors={mockDescriptors}
        navigation={mockNavigation}
      />
    );

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    expect(useTVNavigationStore.getState().sidebarIndex).toBe(1);

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockNavigation.navigate).toHaveBeenCalledWith({ name: "channels", merge: true });
    expect(useTVNavigationStore.getState().activeZone).toBe("content");

    act(() => {
      useTVNavigationStore.getState().setActiveZone("sidebar");
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(useTVNavigationStore.getState().activeZone).toBe("content");
  });
});
