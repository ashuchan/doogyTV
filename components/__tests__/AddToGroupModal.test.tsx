import React from "react";
import { DeviceEventEmitter } from "react-native";
import { render, fireEvent, act } from "@testing-library/react-native";
import { AddToGroupModal } from "../AddToGroupModal";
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
      textInverted: "#12131C",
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

describe("AddToGroupModal", () => {
  beforeEach(() => {
    useCustomGroupStore.setState({ groups: [] });
  });

  it("should render nothing when not visible", () => {
    const { toJSON } = render(
      <AddToGroupModal
        visible={false}
        channel={mockChannel}
        onClose={jest.fn()}
      />
    );
    expect(toJSON()).toBeNull();
  });

  it("should render title and allow in-place group creation", () => {
    const { getByText, getByPlaceholderText } = render(
      <AddToGroupModal
        visible={true}
        channel={mockChannel}
        onClose={jest.fn()}
      />
    );

    expect(getByText('Add "Puppy News 24/7" to Groups')).toBeTruthy();
    
    // Create new group
    const input = getByPlaceholderText("New group (e.g. Sports)");
    fireEvent.changeText(input, "Morning Shows");
    fireEvent.press(getByText("Create"));

    const groups = useCustomGroupStore.getState().groups;
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe("Morning Shows");
    expect(groups[0].channelIds).toContain("test-channel-1");
  });

  it("should toggle channel in existing group", () => {
    const { createGroup } = useCustomGroupStore.getState();
    const group = createGroup("Cartoons");

    const { getByText } = render(
      <AddToGroupModal
        visible={true}
        channel={mockChannel}
        onClose={jest.fn()}
      />
    );

    expect(getByText("Cartoons")).toBeTruthy();
    fireEvent.press(getByText("Cartoons"));

    expect(useCustomGroupStore.getState().isChannelInGroup(group.id, "test-channel-1")).toBe(true);
  });

  it("should push/pop focusScopeStack and toggle group via TV D-pad Select", () => {
    useTVNavigationStore.setState({ focusScopeStack: [] });
    const group = useCustomGroupStore.getState().createGroup("Movies");
    const mockClose = jest.fn();

    const { unmount } = render(
      <AddToGroupModal
        visible={true}
        channel={mockChannel}
        onClose={mockClose}
      />
    );

    expect(useTVNavigationStore.getState().focusScopeStack).toContain("add-to-group");

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(useCustomGroupStore.getState().isChannelInGroup(group.id, "test-channel-1")).toBe(true);

    unmount();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("add-to-group");
  });

  it("should handle D-pad Up/Down/Left/Right/Back across input, create, groups, and done", () => {
    useTVNavigationStore.setState({ focusScopeStack: [] });
    useCustomGroupStore.getState().createGroup("Movies");
    const mockClose = jest.fn();

    render(
      <AddToGroupModal visible={true} channel={mockChannel} onClose={mockClose} />
    );

    // 0 -> "input" -> "create" -> "input" -> 0 -> "done" -> Select closes
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });

    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it("should render TV layout, create group in-place, toggle group, and close on Done", () => {
    const tvUtils = require("@/utils/tv-utils");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useCustomGroupStore.setState({ groups: [] });
    const onClose = jest.fn();

    const { getByPlaceholderText, getByText } = render(
      <AddToGroupModal visible={true} channel={mockChannel} onClose={onClose} />
    );

    expect(getByText("No custom groups yet. Type a group name above to create your first collection!")).toBeTruthy();
    fireEvent.changeText(getByPlaceholderText("New group (e.g. Sports)"), "SciFi");
    fireEvent.press(getByText("Create"));
    expect(useCustomGroupStore.getState().groups).toHaveLength(1);
    fireEvent.press(getByText("SciFi"));
    expect(useCustomGroupStore.getState().groups[0].channelIds).toHaveLength(0);
    fireEvent.press(getByText("Done"));
    expect(onClose).toHaveBeenCalled();

    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
  });

  it("registers and cleans up keyboardDidHide listener when open on TV", () => {
    const { Keyboard } = require("react-native");
    const tvUtils = require("@/utils/tv-utils");
    const isTVSpy = jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    let hideHandler: (() => void) | null = null;
    const removeMock = jest.fn();
    const addListenerSpy = jest.spyOn(Keyboard, "addListener").mockImplementation((...args: any[]) => {
      if (args[0] === "keyboardDidHide") {
        hideHandler = args[1];
        return { remove: removeMock };
      }
      return { remove: jest.fn() };
    });

    try {
      const { rerender, unmount } = render(
        <AddToGroupModal visible={true} channel={mockChannel} onClose={jest.fn()} />
      );
      expect(hideHandler).not.toBeNull();
      act(() => {
        hideHandler?.();
      });
      rerender(<AddToGroupModal visible={false} channel={mockChannel} onClose={jest.fn()} />);
      expect(removeMock).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      addListenerSpy.mockRestore();
      isTVSpy.mockRestore();
    }
  });

  it("should rename, cancel rename, and delete a group on mobile/web", () => {
    const tvUtils = require("@/utils/tv-utils");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    useCustomGroupStore.setState({ groups: [] });
    const group = useCustomGroupStore.getState().createGroup("Kids");

    const { getByTestId, queryByTestId } = render(
      <AddToGroupModal visible={true} channel={mockChannel} onClose={jest.fn()} />
    );

    // Start rename then cancel — original name preserved
    fireEvent.press(getByTestId(`rename-group-${group.id}`));
    fireEvent.changeText(getByTestId(`rename-input-${group.id}`), "Ignored Name");
    fireEvent.press(getByTestId(`cancel-rename-${group.id}`));
    expect(useCustomGroupStore.getState().groups[0].name).toBe("Kids");
    expect(queryByTestId(`rename-input-${group.id}`)).toBeNull();

    // Start rename then save — name updated
    fireEvent.press(getByTestId(`rename-group-${group.id}`));
    fireEvent.changeText(getByTestId(`rename-input-${group.id}`), "Family Shows");
    fireEvent.press(getByTestId(`save-rename-${group.id}`));
    expect(useCustomGroupStore.getState().groups[0].name).toBe("Family Shows");

    // Delete opens confirmation modal — cancel keeps group, confirm removes it
    fireEvent.press(getByTestId(`delete-group-${group.id}`));
    expect(useCustomGroupStore.getState().groups).toHaveLength(1);
    fireEvent.press(getByTestId("confirm-modal-cancel"));
    expect(useCustomGroupStore.getState().groups).toHaveLength(1);
    fireEvent.press(getByTestId(`delete-group-${group.id}`));
    fireEvent.press(getByTestId("confirm-modal-confirm"));
    expect(useCustomGroupStore.getState().groups).toHaveLength(0);
  });

  it("should handle TV D-pad rename cancel/save and delete with focus clamping", () => {
    const tvUtils = require("@/utils/tv-utils");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);
    useTVNavigationStore.setState({ focusScopeStack: [] });
    useCustomGroupStore.setState({ groups: [] });
    const g1 = useCustomGroupStore.getState().createGroup("Sports");
    const g2 = useCustomGroupStore.getState().createGroup("News");
    const onClose = jest.fn();

    const { getByTestId, queryByTestId, getByText } = render(
      <AddToGroupModal visible={true} channel={mockChannel} onClose={onClose} />
    );

    // Row 0: toggle -> rename -> Select enters inline edit mode
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(getByTestId(`rename-input-${g1.id}`)).toBeTruthy();

    // Back cancels inline rename WITHOUT closing the modal
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 }); });
    expect(queryByTestId(`rename-input-${g1.id}`)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Enter rename again, change text, Right to save, Select confirms rename
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    fireEvent.changeText(getByTestId(`rename-input-${g1.id}`), "Live Sports");
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(useCustomGroupStore.getState().groups[0].name).toBe("Live Sports");
    expect(getByText("Live Sports")).toBeTruthy();

    // Right -> rename, Right -> delete, Select opens confirm modal -> Right -> Select deletes first group
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(useCustomGroupStore.getState().groups.map((g) => g.id)).toEqual([g2.id]);

    // Test edit-cancel navigation (edit-input -> edit-save -> edit-cancel -> Select)
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(queryByTestId(`rename-input-${g2.id}`)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Delete last remaining group via confirm modal -> empty state & focus clamped to input
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 }); });
    act(() => { DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 }); });
    expect(useCustomGroupStore.getState().groups).toHaveLength(0);
    expect(getByText("No custom groups yet. Type a group name above to create your first collection!")).toBeTruthy();

    // Direct TV button presses (rename -> save, rename -> cancel, delete) + external group removal while editing
    let g3!: any;
    act(() => {
      g3 = useCustomGroupStore.getState().createGroup("Docs");
    });
    fireEvent.press(getByTestId(`rename-group-${g3.id}`));
    fireEvent.changeText(getByTestId(`rename-input-${g3.id}`), "Docs HD");
    fireEvent.press(getByTestId(`save-rename-${g3.id}`));
    expect(useCustomGroupStore.getState().groups[0].name).toBe("Docs HD");
    fireEvent.press(getByTestId(`rename-group-${g3.id}`));
    fireEvent.press(getByTestId(`cancel-rename-${g3.id}`));
    expect(useCustomGroupStore.getState().groups[0].name).toBe("Docs HD");
    fireEvent.press(getByTestId(`rename-group-${g3.id}`));
    act(() => {
      useCustomGroupStore.setState({ groups: [] });
    });
    expect(queryByTestId(`rename-input-${g3.id}`)).toBeNull();
    let g4!: any;
    act(() => {
      g4 = useCustomGroupStore.getState().createGroup("Music");
    });
    fireEvent.press(getByTestId(`delete-group-${g4.id}`));
    fireEvent.press(getByTestId("confirm-modal-confirm"));
    expect(useCustomGroupStore.getState().groups).toHaveLength(0);

    // Closing AddToGroupModal while confirm dialog is open clears stale pendingDelete on reopen
    let g5!: any;
    act(() => {
      g5 = useCustomGroupStore.getState().createGroup("Temp");
    });
    const reopen = render(
      <AddToGroupModal visible={true} channel={mockChannel} onClose={jest.fn()} />
    );
    fireEvent.press(reopen.getByTestId(`delete-group-${g5.id}`));
    expect(reopen.getByText("Delete Custom Group?")).toBeTruthy();
    reopen.rerender(
      <AddToGroupModal visible={false} channel={mockChannel} onClose={jest.fn()} />
    );
    reopen.rerender(
      <AddToGroupModal visible={true} channel={mockChannel} onClose={jest.fn()} />
    );
    expect(reopen.queryByText("Delete Custom Group?")).toBeNull();
    reopen.unmount();

    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
  });
});
