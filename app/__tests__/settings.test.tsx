import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act } from "@testing-library/react-native";
import SettingsScreen from "../(tabs)/settings";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

const mockPush = jest.fn();
const mockToggleTheme = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    theme: "dark",
    toggleTheme: mockToggleTheme,
    colors: {
      background: "#12131C",
      card: "#1B1C2A",
      border: "rgba(230,226,220,0.1)",
      primary: "#E0A138",
      error: "#E86E6E",
      text: "#E6E2DC",
      textSecondary: "#9D9791",
      textInverted: "#12131C",
      white: "#FFFFFF",
    },
  }),
}));

describe("SettingsScreen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ activeZone: "content", sidebarIndex: 0, focusScopeStack: [] });
    usePlaylistStore.setState({
      playlists: [
        {
          id: "p1",
          name: "Main List",
          url: "https://example.com/list.m3u",
          channels: [],
          lastUpdated: Date.now(),
        },
      ],
      loading: false,
      error: null,
    });
  });

  it("supports TV D-pad navigation across theme, add playlist, playlist actions, update settings, and about", () => {
    const { getByText } = render(<SettingsScreen />);
    expect(getByText("Dark Mode: On")).toBeTruthy();

    // Row 0: toggle dark mode
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockToggleTheme).toHaveBeenCalledTimes(1);

    // Row 1: Add Playlist
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(mockPush).toHaveBeenCalledWith("/settings/add-playlist");

    // Row 2: playlist row (refresh/delete) -> right (Col 1) -> select opens confirm modal defaulting to Cancel
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    // Confirm modal defaults to Cancel — pressing Select cancels and keeps playlist!
    expect(getByText("Delete Playlist?")).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(usePlaylistStore.getState().playlists).toHaveLength(1);

    // Re-open confirm modal, press Right -> Delete -> Select actually removes playlist
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(usePlaylistStore.getState().playlists).toHaveLength(0);

    // Navigate up/down clamping and verify Left escapes to sidebar index 4
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });

    // Left escapes to sidebar index 4
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    expect(useTVNavigationStore.getState().activeZone).toBe("sidebar");
    expect(useTVNavigationStore.getState().sidebarIndex).toBe(4);
  });

  it("renders Restore Default Playlist when empty and mobile layout", () => {
    usePlaylistStore.setState({ playlists: [] });
    const { getByText } = render(<SettingsScreen />);
    expect(getByText("Restore Default Playlist")).toBeTruthy();

    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    act(() => {
      usePlaylistStore.setState({
        playlists: [
          { id: "p1", name: "Mobile List", url: "https://a.com/m.m3u", channels: [], lastUpdated: 0 },
        ],
      });
    });
    const mobile = render(<SettingsScreen />);
    expect(mobile.getByText("Mobile List")).toBeTruthy();
    expect(mobile.getByText("Dark Mode")).toBeTruthy();
  });

  it("navigates to Update Settings and About via TV D-pad and handles Restore Default press", () => {
    const { fireEvent } = require("@testing-library/react-native");
    const fetchMock = jest.fn().mockResolvedValue(undefined);
    usePlaylistStore.setState({ playlists: [], fetchPlaylists: fetchMock });

    const { getByText } = render(<SettingsScreen />);
    fireEvent.press(getByText("Restore Default Playlist"));
    expect(usePlaylistStore.getState().playlists).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith("default-iptv-org");

    // Move Down across Theme (0) -> Add (1) -> Playlist (2) -> Update Settings (3) -> Select
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(mockPush).toHaveBeenCalledWith("/settings/update-settings");

    // Down to About (4) -> Select
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(mockPush).toHaveBeenCalledWith("/settings/about");

    // Down to Memory & Cache Inspector (5) -> Select
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(mockPush).toHaveBeenCalledWith("/settings/memory-inspector");

    // Mobile playlist refresh & delete
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    act(() => {
      usePlaylistStore.setState({
        playlists: [{ id: "p-m", name: "Mob", url: "https://a.com/m.m3u", channels: [], lastUpdated: 1 }],
        fetchPlaylists: fetchMock,
      });
    });
    const mob = render(<SettingsScreen />);
    expect(mob.getByText("Mob")).toBeTruthy();
    fireEvent.press(mob.getByText("Update Settings"));
    expect(mockPush).toHaveBeenCalledWith("/settings/update-settings");
    fireEvent.press(mob.getByText("Memory & Cache Inspector"));
    expect(mockPush).toHaveBeenCalledWith("/settings/memory-inspector");
  });

  it("refreshes playlist via TV Select (Row 2 Col 0) and restores default playlist on mobile", () => {
    const { fireEvent } = require("@testing-library/react-native");
    const fetchMock = jest.fn().mockResolvedValue(undefined);
    usePlaylistStore.setState({
      playlists: [
        { id: "p1", name: "Main List", url: "https://example.com/list.m3u", channels: [], lastUpdated: Date.now() },
      ],
      loading: false,
      fetchPlaylists: fetchMock,
    });

    const tv = render(<SettingsScreen />);
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(fetchMock).toHaveBeenCalledWith("p1");
    tv.unmount();

    // Mobile Restore Default Playlist button press
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    usePlaylistStore.setState({ playlists: [], fetchPlaylists: fetchMock });
    const mob = render(<SettingsScreen />);
    fireEvent.press(mob.getByText("Restore Default Playlist"));
    expect(usePlaylistStore.getState().playlists).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith("default-iptv-org");
    mob.unmount();
  });

  it("renders JioTV Mode section after About and supports toggle, sign out confirm, and low-RAM preview lock", () => {
    const { fireEvent } = require("@testing-library/react-native");
    const { useJioTVStore } = require("@/store/jio-tv-store");
    const jioAdapter = require("@/services/jiotv-adapter");
    const adapterSpy = jest.spyOn(jioAdapter, "getJioTVAdapter").mockReturnValue({
      isAvailable: true,
      getStatus: () => ({
        authState: "LOGGED_OUT",
        maskedMobile: "",
        quarantined: false,
        forceWidevineL3: false,
      }),
      getDeviceCapabilities: () => ({
        isLowRamDevice: true,
        isOnline: true,
      }),
      getDiagnostics: () => Promise.resolve({ events: [], counters: {} }),
    } as any);
    const logoutMock = jest.fn().mockResolvedValue(true);
    const syncMock = jest.fn().mockResolvedValue(10);
    const resetDrmMock = jest.fn().mockResolvedValue(true);
    const resetQuarMock = jest.fn().mockResolvedValue(true);

    useJioTVStore.setState({
      enabled: false,
      authState: "LOGGED_OUT",
      maskedMobile: "",
      isLowRamDevice: true,
      previewEnabled: false,
      forceWidevineL3: false,
      quarantined: false,
      syncing: false,
      logout: logoutMock,
      syncCatalog: syncMock,
      resetDrmPreference: resetDrmMock,
      resetQuarantine: resetQuarMock,
    });

    const { getByText, queryByText, getByTestId, unmount } = render(<SettingsScreen />);
    expect(getByText("JioTV Mode")).toBeTruthy();
    expect(getByText("Enable JioTV Mode: Off")).toBeTruthy();
    expect(queryByText("Sync Channels")).toBeNull();

    // Enable JioTV Mode
    fireEvent.press(getByTestId("jiotv-toggle-row"));
    expect(useJioTVStore.getState().enabled).toBe(true);
    expect(getByText("Not signed in")).toBeTruthy();
    expect(getByText("Browse Preview: Unavailable")).toBeTruthy();
    expect(getByText(/Disabled on low-RAM TV devices/)).toBeTruthy();

    // Sign in -> shows masked mobile + Sign Out button + DRM/Quarantine recovery rows
    act(() => {
      useJioTVStore.setState({
        authState: "LOGGED_IN",
        maskedMobile: "+91 ••••••1234",
        forceWidevineL3: true,
        quarantined: true,
      });
    });
    expect(getByText("Signed in: +91 ••••••1234")).toBeTruthy();
    fireEvent.press(getByText("Sync Channels"));
    expect(syncMock).toHaveBeenCalledTimes(1);
    fireEvent.press(getByText("Reset DRM Preference"));
    expect(resetDrmMock).toHaveBeenCalledTimes(1);
    fireEvent.press(getByText("Reset Quarantine"));
    expect(resetQuarMock).toHaveBeenCalledTimes(1);

    // Sign Out opens danger confirm modal defaulting to Cancel
    fireEvent.press(getByTestId("jiotv-auth-btn"));
    expect(getByText("Sign Out of JioTV?")).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(logoutMock).not.toHaveBeenCalled();

    // Re-open, Right -> Sign Out -> Select invokes logout
    fireEvent.press(getByTestId("jiotv-auth-btn"));
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);

    // Disabling JioTV restores activeSource to iptv
    useTVNavigationStore.setState({ activeSource: "jiotv" });
    fireEvent.press(getByTestId("jiotv-toggle-row"));
    expect(useTVNavigationStore.getState().activeSource).toBe("iptv");
    unmount();
    adapterSpy.mockRestore();
    useJioTVStore.setState({ enabled: false, authState: "LOGGED_OUT", forceWidevineL3: false, quarantined: false });
  });

  it("keeps TV refresh focusable with ActivityIndicator while loading and guards duplicate refresh presses", () => {
    const fetchMock = jest.fn().mockResolvedValue(undefined);
    usePlaylistStore.setState({
      playlists: [
        { id: "p1", name: "Main List", url: "https://example.com/list.m3u", channels: [], lastUpdated: Date.now() },
      ],
      loading: true,
      fetchPlaylists: fetchMock,
    });

    const { getByLabelText, UNSAFE_getByType } = render(<SettingsScreen />);
    const { ActivityIndicator } = require("react-native");

    expect(UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
    const refreshBtn = getByLabelText("Refreshing playlist Main List");
    expect(refreshBtn.props.disabled).toBeFalsy();
    expect(refreshBtn.props.accessibilityState?.disabled).toBe(false);

    // Move to Row 2 (playlist refresh) and press Select — should be ignored while loading
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
