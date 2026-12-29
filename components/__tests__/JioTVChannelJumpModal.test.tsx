import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { JioTVChannelJumpModal } from "../JioTVChannelJumpModal";
import * as adapterMod from "@/services/jiotv-adapter";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

describe("JioTVChannelJumpModal", () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(adapterMod, "getJioTVAdapter").mockReturnValue({
      acquireClaimDigits: jest.fn(() => true),
      releaseClaimDigits: jest.fn(() => true),
    } as any);
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  it("matches channel number live and commits jump on button press", () => {
    const channels = [
      { id: "jiotv:101", name: "DD National", url: "jiotv://channel/101", category: "General", channelNumber: 101 },
      { id: "jiotv:202", name: "Aaj Tak", url: "jiotv://channel/202", category: "News", channelNumber: 202 },
    ];
    const onJump = jest.fn();
    const onClose = jest.fn();
    const { getByTestId } = render(
      <JioTVChannelJumpModal visible={true} channels={channels} onJump={onJump} onClose={onClose} />
    );

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 1 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7, digit: 0 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 1 });
    });

    expect(getByTestId("jump-number-display").props.children).toBe("101");
    expect(getByTestId("jump-match-preview").props.children).toContain("DD National");
    fireEvent.press(getByTestId("jump-commit-btn"));
    expect(onJump).toHaveBeenCalledWith(channels[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles backspace, clear, Left to jump button, Right back to dialpad, and OK commit", () => {
    const channels = [
      { id: "jiotv:101", name: "DD National", url: "jiotv://channel/101", category: "General", channelNumber: 101 },
    ];
    const onJump = jest.fn();
    const onClose = jest.fn();
    const { getByTestId } = render(
      <JioTVChannelJumpModal visible={true} channels={channels} onJump={onJump} onClose={onClose} />
    );

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 1 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7, digit: 0 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 2 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "backspace", keyCode: 67 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 1 });
    });
    expect(getByTestId("jump-number-display").props.children).toBe("101");

    // Left twice from center 5 -> exits left to jump button -> Right returns -> Left again -> Select commits
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onJump).toHaveBeenCalledWith(channels[0]);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.press(getByTestId("dialpad-key-clear"));
    expect(getByTestId("jump-number-display").props.children).toBe("---");
  });
});
