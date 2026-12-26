import React from "react";
import { DeviceEventEmitter } from "react-native";
import { render, fireEvent, act, waitFor } from "@testing-library/react-native";
import { AddPlaylistModal } from "../AddPlaylistModal";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as m3uParser from "@/utils/m3u-parser";
import * as tvUtils from "@/utils/tv-utils";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#12131C",
      surface: "#1E1F2E",
      card: "#1E1F2E",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      primary: "#FFB338",
      textInverted: "#12131C",
      error: "#FF7582",
      border: "rgba(255, 255, 255, 0.1)",
    },
  }),
}));

describe("AddPlaylistModal", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    usePlaylistStore.setState({ playlists: [], loading: false, error: null });
    useTVNavigationStore.setState({ focusScopeStack: [] });
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
  });

  it("renders nothing when not visible", () => {
    const { toJSON } = render(<AddPlaylistModal visible={false} onClose={jest.fn()} />);
    expect(toJSON()).toBeNull();
  });

  it("shows validation error when URL is empty", async () => {
    const { getAllByText, getByText } = render(
      <AddPlaylistModal visible={true} onClose={jest.fn()} />
    );

    fireEvent.press(getAllByText("Add Playlist")[0]);
    expect(getByText("Please enter a valid M3U playlist URL")).toBeTruthy();
  });

  it("submits valid playlist and calls onClose/onSuccess", async () => {
    const onClose = jest.fn();
    const onSuccess = jest.fn();
    const mockPlaylist = {
      id: "p-custom",
      name: "My List",
      url: "https://example.com/list.m3u",
      channels: [],
      lastUpdated: Date.now(),
    };
    jest.spyOn(m3uParser, "fetchM3uPlaylist").mockResolvedValueOnce(mockPlaylist);

    const { getByPlaceholderText, getAllByText } = render(
      <AddPlaylistModal visible={true} onClose={onClose} onSuccess={onSuccess} />
    );

    fireEvent.changeText(getByPlaceholderText("e.g. My Sports Channels"), "My List");
    fireEvent.changeText(
      getByPlaceholderText("https://example.com/playlist.m3u"),
      "https://example.com/list.m3u"
    );

    await act(async () => {
      fireEvent.press(getAllByText("Add Playlist")[0]);
    });

    await waitFor(() => {
      expect(usePlaylistStore.getState().playlists).toHaveLength(1);
      expect(onClose).toHaveBeenCalled();
      expect(onSuccess).toHaveBeenCalled();
    });
  });

  it("shows error when fetchM3uPlaylist rejects", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(m3uParser, "fetchM3uPlaylist").mockRejectedValueOnce(new Error("Bad URL"));

    const { getByPlaceholderText, getAllByText, getByText } = render(
      <AddPlaylistModal visible={true} onClose={jest.fn()} />
    );

    fireEvent.changeText(
      getByPlaceholderText("https://example.com/playlist.m3u"),
      "https://example.com/bad.m3u"
    );

    await act(async () => {
      fireEvent.press(getAllByText("Add Playlist")[0]);
    });

    await waitFor(() => {
      expect(getByText("Bad URL")).toBeTruthy();
    });
  });

  it("pushes/pops focusScopeStack and handles TV D-pad Down + Select on Cancel", () => {
    const onClose = jest.fn();
    const { unmount } = render(<AddPlaylistModal visible={true} onClose={onClose} />);

    expect(useTVNavigationStore.getState().focusScopeStack).toContain("add-playlist");

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("add-playlist");
  });

  it("renders mobile layout when not on TV", () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    const onClose = jest.fn();
    const { getByText } = render(<AddPlaylistModal visible={true} onClose={onClose} />);
    fireEvent.press(getByText("Cancel"));
    expect(onClose).toHaveBeenCalled();
  });

  it("ignores late resolved fetch when cancelled via Cancel button mid-flight", async () => {
    let resolveFetch!: (val: any) => void;
    jest.spyOn(m3uParser, "fetchM3uPlaylist").mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    );
    const onClose = jest.fn();
    const onSuccess = jest.fn();

    const { getByPlaceholderText, getAllByText, getByText } = render(
      <AddPlaylistModal visible={true} onClose={onClose} onSuccess={onSuccess} />
    );

    fireEvent.changeText(
      getByPlaceholderText("https://example.com/playlist.m3u"),
      "https://example.com/slow.m3u"
    );

    await act(async () => {
      fireEvent.press(getAllByText("Add Playlist")[0]);
    });

    // Cancel remains enabled while loading
    act(() => {
      fireEvent.press(getByText("Cancel"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Resolve late request — must be ignored
    await act(async () => {
      resolveFetch({
        id: "p-late",
        name: "Late List",
        url: "https://example.com/slow.m3u",
        channels: [],
        lastUpdated: Date.now(),
      });
      await Promise.resolve();
    });

    expect(usePlaylistStore.getState().playlists).toHaveLength(0);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores late rejected fetch after Back cancel and late resolution after unmount", async () => {
    let rejectFetch!: (err: Error) => void;
    jest.spyOn(m3uParser, "fetchM3uPlaylist").mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectFetch = reject;
      })
    );
    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const onClose = jest.fn();
    const { getByPlaceholderText, getAllByText, queryByText } = render(
      <AddPlaylistModal visible={true} onClose={onClose} />
    );

    fireEvent.changeText(
      getByPlaceholderText("https://example.com/playlist.m3u"),
      "https://example.com/fail-slow.m3u"
    );
    await act(async () => {
      fireEvent.press(getAllByText("Add Playlist")[0]);
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFetch(new Error("Should be ignored"));
      await Promise.resolve();
    });
    expect(queryByText("Should be ignored")).toBeNull();
    expect(errSpy).not.toHaveBeenCalled();

    // Unmount mid-flight ignores late resolution
    let resolveUnmount!: (val: any) => void;
    jest.spyOn(m3uParser, "fetchM3uPlaylist").mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUnmount = resolve;
      })
    );
    const onClose2 = jest.fn();
    const onSuccess2 = jest.fn();
    const inst = render(
      <AddPlaylistModal visible={true} onClose={onClose2} onSuccess={onSuccess2} />
    );
    fireEvent.changeText(
      inst.getByPlaceholderText("https://example.com/playlist.m3u"),
      "https://example.com/unmount.m3u"
    );
    await act(async () => {
      fireEvent.press(inst.getAllByText("Add Playlist")[0]);
    });
    inst.unmount();

    await act(async () => {
      resolveUnmount({
        id: "p-unmounted",
        name: "Unmounted",
        url: "https://example.com/unmount.m3u",
        channels: [],
        lastUpdated: Date.now(),
      });
      await Promise.resolve();
    });
    expect(usePlaylistStore.getState().playlists).toHaveLength(0);
    expect(onClose2).not.toHaveBeenCalled();
    expect(onSuccess2).not.toHaveBeenCalled();
  });
});
