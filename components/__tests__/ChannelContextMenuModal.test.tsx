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

  it("appends Fix TV Guide Match / Time Offset strictly after groups/remove-group and hides for JioTV/disabled flag", async () => {
    jest.useFakeTimers();
    const group = useCustomGroupStore.getState().createGroup("News");
    useCustomGroupStore.getState().addChannelToGroup(group.id, "test-channel-1");

    const { getAllByText, getByText, queryByText, findByTestId, rerender } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        currentGroupId={group.id}
        onClose={jest.fn()}
      />
    );

    const labels = getAllByText(
      /Watch Live Stream|Add to Favorites|Manage Custom Groups|Remove from This Group|Fix TV Guide Match \/ Time Offset|Cancel/
    ).map((node) => node.props.children);
    expect(labels.indexOf("Manage Custom Groups (1)")).toBe(2);
    expect(labels.indexOf("Remove from This Group")).toBe(3);
    expect(labels.indexOf("Fix TV Guide Match / Time Offset")).toBe(4);
    expect(labels.indexOf("Cancel")).toBe(5);

    // Hidden for JioTV channels
    rerender(
      <ChannelContextMenuModal
        visible={true}
        channel={{ ...mockChannel, id: "jiotv:101", source: "jiotv" }}
        onClose={jest.fn()}
      />
    );
    expect(queryByText("Fix TV Guide Match / Time Offset")).toBeNull();

    // Hidden when EXPO_PUBLIC_IPTV_EPG_ENABLED === "false"
    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
    try {
      rerender(
        <ChannelContextMenuModal
          visible={true}
          channel={mockChannel}
          onClose={jest.fn()}
        />
      );
      expect(queryByText("Fix TV Guide Match / Time Offset")).toBeNull();
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }

    // 100ms handoff opens EpgMappingModal cleanly even after menu visible becomes false
    const onClose = jest.fn();
    rerender(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={onClose}
      />
    );
    fireEvent.press(getByText("Fix TV Guide Match / Time Offset"));
    expect(onClose).toHaveBeenCalled();
    rerender(
      <ChannelContextMenuModal
        visible={false}
        channel={mockChannel}
        onClose={onClose}
      />
    );
    await act(async () => {
      jest.advanceTimersByTime(120);
    });
    expect(await findByTestId("epg-mapping-modal")).toBeTruthy();
    jest.useRealTimers();
  });

  it("cancels stale handoff timers on overwrite/reopen/unmount and closes EpgMappingModal in both branches", async () => {
    jest.useFakeTimers();
    const { EpgMappingModal } = require("../EpgMappingModal");
    const onOpenGroupModal = jest.fn();
    const onClose = jest.fn();

    const { getByText, rerender, unmount, UNSAFE_getByType } = render(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={onClose}
        onOpenGroupModal={onOpenGroupModal}
      />
    );

    // Trigger groups -> immediately overwrite with EPG mapping (covers L169) -> immediately overwrite with groups (covers L132)
    fireEvent.press(getByText("Add to Custom Group"));
    fireEvent.press(getByText("Fix TV Guide Match / Time Offset"));
    fireEvent.press(getByText("Add to Custom Group"));

    // Reopen/switch channel before 100ms cancels stale handoffTimerRef (covers L70-71)
    rerender(
      <ChannelContextMenuModal
        visible={true}
        channel={{ ...mockChannel, id: "other-ch", name: "Other Channel" }}
        onClose={onClose}
        onOpenGroupModal={onOpenGroupModal}
      />
    );
    await act(async () => {
      jest.advanceTimersByTime(120);
    });
    expect(onOpenGroupModal).not.toHaveBeenCalled();

    // Open EpgMappingModal, close via open-menu branch onClose (L324)
    fireEvent.press(getByText("Fix TV Guide Match / Time Offset"));
    await act(async () => {
      jest.advanceTimersByTime(120);
    });
    act(() => {
      UNSAFE_getByType(EpgMappingModal).props.onClose();
    });

    // Open EpgMappingModal, close menu first, then close EpgMappingModal via closed-menu branch onClose (L216)
    fireEvent.press(getByText("Fix TV Guide Match / Time Offset"));
    rerender(
      <ChannelContextMenuModal
        visible={false}
        channel={{ ...mockChannel, id: "other-ch", name: "Other Channel" }}
        onClose={onClose}
        onOpenGroupModal={onOpenGroupModal}
      />
    );
    await act(async () => {
      jest.advanceTimersByTime(120);
    });
    act(() => {
      UNSAFE_getByType(EpgMappingModal).props.onClose();
    });

    // Reopen menu, schedule handoff timer, then unmount before 100ms (covers L59-60)
    rerender(
      <ChannelContextMenuModal
        visible={true}
        channel={mockChannel}
        onClose={onClose}
        onOpenGroupModal={onOpenGroupModal}
      />
    );
    fireEvent.press(getByText("Add to Custom Group"));
    unmount();
    await act(async () => {
      jest.advanceTimersByTime(120);
    });
    expect(onOpenGroupModal).not.toHaveBeenCalled();
    jest.useRealTimers();
  });
});
