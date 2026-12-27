import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { TVConfirmModal } from "../TVConfirmModal";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import * as tvUtils from "@/utils/tv-utils";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#12131C",
      surface: "#1B1C2A",
      card: "#1B1C2A",
      border: "rgba(230,226,220,0.1)",
      primary: "#E0A138",
      error: "#E86E6E",
      text: "#E6E2DC",
      textSecondary: "#9D9791",
      textInverted: "#12131C",
    },
  }),
}));

describe("TVConfirmModal", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  it("renders nothing when hidden", () => {
    const { toJSON } = render(
      <TVConfirmModal
        visible={false}
        title="Delete?"
        message="Are you sure?"
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    expect(toJSON()).toBeNull();
  });

  it("defaults focus to Cancel and supports D-pad Select/Right/Left/Back on TV", () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    const { unmount } = render(
      <TVConfirmModal
        visible={true}
        title="Delete Playlist?"
        message="Remove playlist?"
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    expect(useTVNavigationStore.getState().focusScopeStack).toContain("tv-confirm-modal");

    // Default Select hits Cancel (never accidentally confirms!)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    // Right -> Confirm -> Select invokes onConfirm
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // Up returns focus to Cancel
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onCancel).toHaveBeenCalledTimes(2);

    // Back cancels
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(onCancel).toHaveBeenCalledTimes(3);

    unmount();
    expect(useTVNavigationStore.getState().focusScopeStack).not.toContain("tv-confirm-modal");
  });

  it("handles mobile button presses", () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    const { getByTestId } = render(
      <TVConfirmModal
        visible={true}
        title="Delete?"
        message="Confirm delete."
        variant="primary"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    fireEvent.press(getByTestId("confirm-modal-cancel"));
    fireEvent.press(getByTestId("confirm-modal-confirm"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("picks WCAG-compliant foreground contrast text on dark danger button (#E86E6E -> #12131C)", () => {
    const { getByText } = render(
      <TVConfirmModal
        visible={true}
        title="Delete?"
        message="Confirm delete."
        confirmLabel="Delete"
        variant="danger"
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    const label = getByText("Delete");
    const flatStyle = Object.assign({}, ...[label.props.style].flat(Infinity).filter(Boolean));
    expect(flatStyle.color).toBe("#12131C");
  });

  it("picks white text on light-mode danger button (#DC3545 -> #FFFFFF)", () => {
    const themeCtx = require("@/context/theme-context");
    const spy = jest.spyOn(themeCtx, "useTheme").mockReturnValue({
      theme: "light",
      toggleTheme: jest.fn(),
      colors: {
        background: "#FFF8F0",
        surface: "#FFFFFF",
        card: "#FFFFFF",
        border: "#EADFD5",
        primary: "#FFB338",
        error: "#DC3545",
        text: "#12131C",
        textSecondary: "#7A726B",
        textInverted: "#12131C",
      },
    });
    const { getByText } = render(
      <TVConfirmModal
        visible={true}
        title="Delete?"
        message="Confirm delete."
        confirmLabel="Delete"
        variant="danger"
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    const label = getByText("Delete");
    const flatStyle = Object.assign({}, ...[label.props.style].flat(Infinity).filter(Boolean));
    expect(flatStyle.color).toBe("#FFFFFF");
    spy.mockRestore();
  });
});
