import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { JioTVErrorRecoveryModal } from "../JioTVErrorRecoveryModal";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

describe("JioTVErrorRecoveryModal", () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  it.each([
    ["JIO_PLAN_3012", "next-channel"],
    ["JIO_REAUTH_REQUIRED", "sign-in"],
    ["JIO_GEO_BLOCKED", "switch-iptv"],
    ["JIO_DRM_UNSUPPORTED", "next-channel"],
    ["JIO_QUARANTINED", "open-settings"],
    ["JIO_PLAYBACK_ERROR", "retry"],
  ] as const)("defaults primary action for %s to %s", (code, expectedAction) => {
    const onAction = jest.fn();
    const { getByTestId, unmount } = render(
      <JioTVErrorRecoveryModal
        visible={true}
        errorCode={code}
        onAction={onAction}
        onDismiss={jest.fn()}
      />
    );
    expect(getByTestId(`error-action-${expectedAction}`)).toBeTruthy();
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onAction).toHaveBeenCalledWith(expectedAction);
    unmount();
  });

  it("supports secondary action press and Back dismiss", () => {
    const onAction = jest.fn();
    const onDismiss = jest.fn();
    const { getByTestId } = render(
      <JioTVErrorRecoveryModal
        visible={true}
        errorCode="JIO_GEO_BLOCKED"
        onAction={onAction}
        onDismiss={onDismiss}
      />
    );
    fireEvent.press(getByTestId("error-action-retry"));
    expect(onAction).toHaveBeenCalledWith("retry");
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("navigates between actions with Left/Right/Up/Down keys", () => {
    const onAction = jest.fn();
    render(
      <JioTVErrorRecoveryModal
        visible={true}
        errorCode="JIO_PLAN_3012"
        onAction={onAction}
        onDismiss={jest.fn()}
      />
    );
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onAction).toHaveBeenCalledWith("open-guide");
  });
});
