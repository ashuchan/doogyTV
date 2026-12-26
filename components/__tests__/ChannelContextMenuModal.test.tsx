import React from "react";
import { DeviceEventEmitter } from "react-native";
import { render, fireEvent, act } from "@testing-library/react-native";
import { ChannelContextMenuModal } from "../ChannelContextMenuModal";
import { useFavoritesStore } from "@/store/favorites-store";
import { useCustomGroupStore } from "@/store/custom-group-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { Channel } from "@/types/channel";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#12131C",
      surface: "#1E1F2E",
      card: "#1E1F2E",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      primary: "#FFB338",
      accent: "#FF7582",
      error: "#FF7582",
      border: "rgba(255, 255, 255, 0.1)",
    },
  }),
}));

const mockChannel: Channel = {
  id: "test-channel-1",
  name: "Puppy News 24/7",
  url: "https://example.com/live.m3u8",
  category: "News",
};

describe("ChannelContextMenuModal", () => {
  beforeEach(() => {
    useFavoritesStore.setState({ favorites: [] });
    useCustomGroupStore.setState({ groups: [] });
  });

  it("should render nothing when not visible", () => {
    const { toJSON } = render(
      <ChannelContextMenuModal
        visible={false}
        channel={mockChannel}
        onClose={jest.fn()}
      />
    );
    expect(toJSON()).toBeNull();
  });

  it("should render channel title and options when visible", () => {
    const { getByText } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={jest.fn()}
      />
    );

    expect(getByText("Puppy News 24/7")).toBeTruthy();
    expect(getByText("Watch Live Stream")).toBeTruthy();
    expect(getByText("Add to Favorites")).toBeTruthy();
    expect(getByText("Add to Custom Group")).toBeTruthy();
  });

  it("should toggle favorite when favorite button is pressed", () => {
    const mockClose = jest.fn();
    const { getByText } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={mockClose}
      />
    );

    fireEvent.press(getByText("Add to Favorites"));
    expect(useFavoritesStore.getState().favorites).toContain("test-channel-1");
    expect(mockClose).toHaveBeenCalled();
  });

  it("should call onPlay when Watch Live Stream is pressed", () => {
    const mockPlay = jest.fn();
    const mockClose = jest.fn();
    const { getByText } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={mockClose}
        onPlay={mockPlay}
      />
    );

    fireEvent.press(getByText("Watch Live Stream"));
    expect(mockPlay).toHaveBeenCalledWith(mockChannel);
    expect(mockClose).toHaveBeenCalled();
  });

  it("should push/pop focusScopeStack and support TV D-pad Down + Select", () => {
    useTVNavigationStore.setState({ focusScopeStack: [] });
    const mockClose = jest.fn();
    const { unmount } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={mockClose}
      />
    );

    expect(useTVNavigationStore.getState().focusScopeStack).toContain("channel-context-menu");

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    // Item 1 is "Add to Favorites"
    expect(useFavoritesStore.getState().favorites).toContain("test-channel-1");
    expect(mockClose).toHaveBeenCalled();

    unmount();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("channel-context-menu");
  });

  it("should support Remove from This Group and Manage Custom Groups timer cleanup", () => {
    jest.useFakeTimers();
    const group = useCustomGroupStore.getState().createGroup("Morning");
    useCustomGroupStore.getState().addChannelToGroup(group.id, "test-channel-1");
    const onClose = jest.fn();
    const onOpenGroupModal = jest.fn();

    const { getByText, unmount } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        currentGroupId={group.id}
        onClose={onClose}
        onOpenGroupModal={onOpenGroupModal}
      />
    );

    fireEvent.press(getByText("Manage Custom Groups (1)"));
    expect(onClose).toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(120); });
    expect(onOpenGroupModal).toHaveBeenCalledWith(mockChannel);

    fireEvent.press(getByText("Remove from This Group"));
    expect(useCustomGroupStore.getState().isChannelInGroup(group.id, "test-channel-1")).toBe(false);
    unmount();
    jest.useRealTimers();
  });
});
