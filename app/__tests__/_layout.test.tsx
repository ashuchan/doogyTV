import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import RootLayout from "../_layout";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

jest.mock("expo-router", () => {
  const React = require("react");
  const { View } = require("react-native");
  const Stack = ({ children }: any) => <View testID="mock-stack">{children}</View>;
  Stack.Screen = () => null;
  return { Stack };
});

jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: jest.fn().mockResolvedValue(undefined),
  hideAsync: jest.fn().mockResolvedValue(undefined),
}));

const mockStopBackgroundFetch = jest.fn();
jest.mock("@/utils/background-fetch", () => ({
  setupBackgroundFetch: jest.fn(),
  stopBackgroundFetch: () => mockStopBackgroundFetch(),
}));

jest.mock("@/context/theme-context", () => ({
  ThemeProvider: ({ children }: any) => children,
  useTheme: () => ({
    theme: "dark",
    colors: { background: "#12131C", text: "#FFF8F0", primary: "#FFB338" },
    toggleTheme: jest.fn(),
  }),
}));

const mockIntroUnloadAsync = jest.fn().mockResolvedValue(undefined);
const mockSetAudioModeAsync = jest.fn().mockResolvedValue(undefined);
jest.mock("expo-av", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Audio: {
      setAudioModeAsync: (...args: any[]) => mockSetAudioModeAsync(...args),
    },
    InterruptionModeAndroid: { DoNotMix: 1, DuckOthers: 2 },
    InterruptionModeIOS: { DoNotMix: 1, DuckOthers: 2, MixWithOthers: 0 },
    ResizeMode: { COVER: "cover", CONTAIN: "contain" },
    Video: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        unloadAsync: mockIntroUnloadAsync,
      }));
      return <View testID="intro-video" {...props} />;
    }),
  };
});

describe("RootLayout", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    usePlaylistStore.setState({ playlists: [], loading: true, error: null });
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("shows intro splash with intro-splash focus scope and dismisses immediately on TV key even while loading", () => {
    const { getByTestId, queryByTestId, unmount } = render(<RootLayout />);

    expect(getByTestId("intro-splash-overlay")).toBeTruthy();
    expect(useTVNavigationStore.getState().focusScopeStack).toContain("intro-splash");
    expect(mockSetAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        interruptionModeAndroid: 1,
        shouldDuckAndroid: false,
      })
    );

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(queryByTestId("intro-splash-overlay")).toBeNull();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("intro-splash");
    expect(mockIntroUnloadAsync).toHaveBeenCalled();
    unmount();
    expect(mockStopBackgroundFetch).toHaveBeenCalledTimes(1);
  });

  it("dismisses intro splash immediately when Video triggers onError while loading", () => {
    const { getByTestId, queryByTestId } = render(<RootLayout />);
    const video = getByTestId("intro-video");

    act(() => {
      fireEvent(video, "onError");
    });

    expect(queryByTestId("intro-splash-overlay")).toBeNull();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("intro-splash");
  });

  it("dismisses intro splash when video finishes and data is loaded", () => {
    usePlaylistStore.setState({
      playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels: [], lastUpdated: 1 }],
      loading: false,
      error: null,
    });
    const { getByTestId, queryByTestId } = render(<RootLayout />);
    const video = getByTestId("intro-video");

    act(() => {
      fireEvent(video, "onPlaybackStatusUpdate", { didJustFinish: true });
    });

    expect(queryByTestId("intro-splash-overlay")).toBeNull();
  });

  it("dismisses intro splash via 8s fallback timer when data never loads", () => {
    const { getByTestId, queryByTestId } = render(<RootLayout />);
    expect(getByTestId("intro-splash-overlay")).toBeTruthy();
    const video = getByTestId("intro-video");

    act(() => {
      jest.advanceTimersByTime(8100);
    });
    act(() => {
      fireEvent(video, "onPlaybackStatusUpdate", { didJustFinish: true });
    });
    expect(queryByTestId("intro-splash-overlay")).toBeNull();
  });

  it("handles web intro video onError skip and injects outline reset style", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const origDoc = (global as any).document;
    const origWin = (global as any).window;
    const styleEl: any = { id: "", textContent: "" };
    (global as any).document = {
      getElementById: jest.fn().mockReturnValue(null),
      createElement: jest.fn().mockReturnValue(styleEl),
      head: { appendChild: jest.fn() },
    };
    (global as any).window = { addEventListener: jest.fn(), removeEventListener: jest.fn() };

    const { getByTestId, queryByTestId, UNSAFE_getByType } = render(<RootLayout />);
    expect(getByTestId("intro-splash-overlay")).toBeTruthy();
    expect(styleEl.id).toBe("doggytv-remove-browser-outline");

    const webVideo = UNSAFE_getByType("video" as any);
    act(() => {
      webVideo.props.onError();
    });
    expect(queryByTestId("intro-splash-overlay")).toBeNull();

    (global as any).document = origDoc;
    (global as any).window = origWin;
  });

  it("installs URLSearchParams polyfill when global URLSearchParams is absent", () => {
    const origUSP = (globalThis as any).URLSearchParams;
    delete (globalThis as any).URLSearchParams;
    jest.isolateModules(() => {
      require("../_layout");
      const P = (globalThis as any).URLSearchParams;
      expect(P).toBeDefined();
      const params = new P([["a", "1"]]);
      params.append("b", "2");
      params.set("a", "3");
      expect(params.get("a")).toBe("3");
      expect(params.getAll("a")).toEqual(["3"]);
      expect(params.has("b")).toBe(true);
      expect(params.get("missing")).toBeNull();
      params.delete("b");
      expect(params.toString()).toBe("a=3");
    });
    (globalThis as any).URLSearchParams = origUSP;
  });

  it("hydrates JioTV device capabilities on native mount and clears expo-image memory cache on background", () => {
    const { AppState } = require("react-native");
    const { Image } = require("expo-image");
    const { useJioTVStore } = require("@/store/jio-tv-store");

    const refreshSpy = jest.spyOn(useJioTVStore.getState(), "refreshStatus").mockImplementation(() => {});
    const clearMemSpy = jest.spyOn(Image, "clearMemoryCache").mockResolvedValue(true as any);
    let appStateCb: ((state: string) => void) | null = null;
    const appStateSpy = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((...args: any[]) => {
        if (args[0] === "change") appStateCb = args[1];
        return { remove: jest.fn() } as any;
      });

    try {
      const { unmount } = render(<RootLayout />);
      expect(refreshSpy).toHaveBeenCalledTimes(1);

      act(() => {
        appStateCb?.("background");
      });
      expect(clearMemSpy).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      appStateSpy.mockRestore();
      refreshSpy.mockRestore();
      clearMemSpy.mockRestore();
    }
  });

  it("bypasses Video component and renders static dark splash with 3500ms ceiling on low-RAM TV devices", () => {
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const { tvMemory } = require("@/modules/tv-memory/src");
    const tvMemorySpy = jest.spyOn(tvMemory, "getCapabilities").mockReturnValue({
      isLowRamDevice: true,
      isOnline: true,
      totalMemBytes: 1024 * 1024 * 1024,
      ramTier: "lowRam",
    });
    const refreshSpy = jest.spyOn(useJioTVStore.getState(), "refreshStatus").mockImplementation(() => {});
    useJioTVStore.setState({ isLowRamDevice: true });
    usePlaylistStore.setState({
      playlists: [{ id: "p1", name: "Main", url: "https://a.com/p.m3u", channels: [], lastUpdated: 1 }],
      loading: false,
      error: null,
    });

    try {
      const { getByTestId, queryByTestId, getByText } = render(<RootLayout />);
      expect(getByTestId("intro-splash-overlay")).toBeTruthy();
      expect(queryByTestId("intro-video")).toBeNull();
      expect(getByText("DoggyTV")).toBeTruthy();
      expect(getByText("Press any button to skip")).toBeTruthy();

      act(() => {
        jest.advanceTimersByTime(3400);
      });
      expect(getByTestId("intro-splash-overlay")).toBeTruthy();

      act(() => {
        jest.advanceTimersByTime(200);
      });
      expect(queryByTestId("intro-splash-overlay")).toBeNull();
    } finally {
      tvMemorySpy.mockRestore();
      refreshSpy.mockRestore();
    }
  });

  it("registers root-stack guide screen with headerShown false", () => {
    const router = require("expo-router");
    const screenSpy = jest.spyOn(router.Stack, "Screen");
    render(<RootLayout />);
    expect(screenSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "guide",
        options: { headerShown: false },
      }),
      expect.anything()
    );
    screenSpy.mockRestore();
  });
});
