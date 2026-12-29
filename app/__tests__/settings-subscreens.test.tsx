import React from "react";
import { DeviceEventEmitter, Platform, Linking } from "react-native";
import { render, fireEvent, act, waitFor } from "@testing-library/react-native";
import AddPlaylistScreen from "../settings/add-playlist";
import UpdateSettingsScreen from "../settings/update-settings";
import AboutScreen from "../settings/about";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as m3uParser from "@/utils/m3u-parser";
import * as bgFetch from "@/utils/background-fetch";
import * as tvUtils from "@/utils/tv-utils";

const mockBack = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack }),
}));

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "1.0.0" } },
  expoConfig: { version: "1.0.0" },
}));

jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { Image: (props: any) => <View {...props} /> };
});

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#12131C",
      card: "#1E1F2E",
      border: "rgba(255,255,255,0.1)",
      primary: "#FFB338",
      success: "#4CAF50",
      error: "#FF5C5C",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#12131C",
      white: "#FFFFFF",
    },
  }),
}));

describe("Settings Sub-screens", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ focusScopeStack: [] });
    usePlaylistStore.setState({ playlists: [], loading: false, error: null });
  });

  describe("AddPlaylistScreen", () => {
    it("validates URL, submits playlist, and supports Back", async () => {
      jest.spyOn(m3uParser, "fetchM3uPlaylist").mockResolvedValueOnce({
        id: "p-new",
        name: "Test",
        url: "https://example.com/p.m3u",
        channels: [],
        lastUpdated: 1,
      });

      const { getByPlaceholderText, getByText } = render(<AddPlaylistScreen />);
      fireEvent.press(getByText("Add Playlist"));
      expect(getByText("Please enter a valid M3U playlist URL")).toBeTruthy();

      fireEvent.changeText(
        getByPlaceholderText("https://example.com/playlist.m3u"),
        "https://example.com/p.m3u"
      );

      await act(async () => {
        fireEvent.press(getByText("Add Playlist"));
      });

      await waitFor(() => {
        expect(usePlaylistStore.getState().playlists).toHaveLength(1);
        expect(mockBack).toHaveBeenCalled();
      });
    });

    it("navigates back on TV Back event and supports D-pad Up/Down/Select", () => {
      render(<AddPlaylistScreen />);
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it("shows error when fetchM3uPlaylist rejects and renders mobile layout", async () => {
      jest.spyOn(console, "error").mockImplementation(() => {});
      jest.spyOn(m3uParser, "fetchM3uPlaylist").mockRejectedValueOnce(new Error("fail"));
      jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
      jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
      const { getByPlaceholderText, getByText } = render(<AddPlaylistScreen />);
      fireEvent.changeText(
        getByPlaceholderText("https://example.com/playlist.m3u"),
        "https://example.com/fail.m3u"
      );
      fireEvent(getByPlaceholderText("My doggyTV Playlist"), "submitEditing");
      fireEvent(getByPlaceholderText("https://example.com/playlist.m3u"), "submitEditing");
      await act(async () => {
        fireEvent.press(getByText("Add Playlist"));
      });
      await waitFor(() => {
        expect(getByText("Failed to load playlist. Please check the URL and try again.")).toBeTruthy();
      });
    });
  });

  describe("UpdateSettingsScreen", () => {
    it("loads intervals, selects interval, runs manual update, and handles Back", async () => {
      jest.spyOn(bgFetch, "getUpdateInterval").mockResolvedValue(bgFetch.UPDATE_INTERVALS[0].value);
      jest.spyOn(bgFetch, "getLastUpdateTime").mockResolvedValue(Date.now());
      jest.spyOn(bgFetch, "setUpdateInterval").mockResolvedValue(undefined);
      jest.spyOn(bgFetch, "performUpdate").mockResolvedValue(true);

      const { getByText } = render(<UpdateSettingsScreen />);
      await waitFor(() => {
        expect(getByText("Update Now")).toBeTruthy();
      });

      await act(async () => {
        fireEvent.press(getByText("Update Now"));
      });

      await waitFor(() => {
        expect(getByText("Playlists updated successfully!")).toBeTruthy();
      });

      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it("handles interval selection and failed manual update on mobile", async () => {
      jest.spyOn(console, "error").mockImplementation(() => {});
      jest.spyOn(bgFetch, "getUpdateInterval").mockResolvedValue(60);
      jest.spyOn(bgFetch, "getLastUpdateTime").mockResolvedValue(0);
      const setSpy = jest.spyOn(bgFetch, "setUpdateInterval").mockResolvedValue(undefined);
      jest.spyOn(bgFetch, "performUpdate").mockRejectedValueOnce(new Error("fail"));
      jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
      jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);

      const { getByText } = render(<UpdateSettingsScreen />);
      await waitFor(() => expect(getByText("1 hour")).toBeTruthy());
      await act(async () => {
        fireEvent.press(getByText("6 hours"));
      });
      expect(setSpy).toHaveBeenCalledWith(360);
      await act(async () => {
        fireEvent.press(getByText("Update Now"));
      });
      await waitFor(() => {
        expect(getByText("Failed to update playlists. Please try again.")).toBeTruthy();
      });
    });
  });

  describe("AboutScreen", () => {
    it("renders info and opens GitHub/Profile via TV D-pad", async () => {
      const canOpenSpy = jest.spyOn(Linking, "canOpenURL").mockResolvedValue(true);
      const openSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as any);
      const { getAllByText, getByText, queryByText } = render(<AboutScreen />);
      expect(getAllByText("doggyTV")).toHaveLength(2);
      expect(getByText("ashuchan")).toBeTruthy();
      expect(getByText("© 2026 doggyTV")).toBeTruthy();
      expect(queryByText(/Jehadur/i)).toBeNull();

      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      });
      await act(async () => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      });
      expect(canOpenSpy).toHaveBeenCalledWith("https://github.com/ashuchan");
      expect(openSpy).toHaveBeenCalledWith("https://github.com/ashuchan");

      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
      });
      expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it("handles TV Up/Down scroll, missing browser fallback, and mobile link press", async () => {
      const canOpenSpy = jest.spyOn(Linking, "canOpenURL").mockResolvedValue(true);
      const openSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as any);
      const tv = render(<AboutScreen />);
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
      act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
      await act(async () => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      });
      expect(openSpy).toHaveBeenCalledWith("https://github.com/ashuchan/doogyTV");

      canOpenSpy.mockResolvedValueOnce(false);
      await act(async () => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      });
      expect(tv.getByText(/No browser available/)).toBeTruthy();
      tv.unmount();

      jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
      jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
      const mobile = render(<AboutScreen />);
      await act(async () => {
        fireEvent.press(mobile.getByText("Profile"));
      });
      expect(openSpy).toHaveBeenCalledWith("https://github.com/ashuchan");
    });
  });
});
