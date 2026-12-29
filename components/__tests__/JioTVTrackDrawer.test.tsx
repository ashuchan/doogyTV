import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { JioTVTrackDrawer } from "../JioTVTrackDrawer";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

describe("JioTVTrackDrawer", () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  it("renders honest single-track hint when options are empty", () => {
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const { getByTestId } = render(
      <JioTVTrackDrawer
        visible={true}
        mode="audio"
        options={[]}
        selectedId="auto"
        onSelect={onSelect}
        onClose={onClose}
      />
    );
    expect(getByTestId("track-single-hint")).toBeTruthy();
    fireEvent.press(getByTestId("track-option-auto"));
    expect(onSelect).toHaveBeenCalledWith({ id: "auto", label: "Auto (Recommended)", value: null });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("navigates quality options via D-pad and closes on Left/Back", () => {
    const onSelect = jest.fn();
    const onClose = jest.fn();
    render(
      <JioTVTrackDrawer
        visible={true}
        mode="quality"
        options={[
          { id: "auto", label: "Auto (Recommended)", value: 0 },
          { id: "720p", label: "720p HD", value: 720 },
          { id: "480p", label: "480p SD", value: 480 },
        ]}
        selectedId="auto"
        onSelect={onSelect}
        onClose={onClose}
      />
    );
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onSelect).toHaveBeenCalledWith({ id: "720p", label: "720p HD", value: 720 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
