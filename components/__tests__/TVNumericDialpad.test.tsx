import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { TVNumericDialpad } from "../TVNumericDialpad";
import * as adapterMod from "@/services/jiotv-adapter";

describe("TVNumericDialpad", () => {
  const acquireClaimDigits = jest.fn(() => true);
  const releaseClaimDigits = jest.fn(() => true);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(adapterMod, "getJioTVAdapter").mockReturnValue({
      acquireClaimDigits,
      releaseClaimDigits,
    } as any);
  });

  it("focuses center 5 initially, claims digits while active, and handles D-pad + hardware digits", () => {
    const onDigit = jest.fn();
    const onBackspace = jest.fn();
    const onClear = jest.fn();
    const onExitLeft = jest.fn();
    const onBack = jest.fn();

    const { getByTestId, unmount } = render(
      <TVNumericDialpad
        active={true}
        ownerId="test-pad"
        onDigit={onDigit}
        onBackspace={onBackspace}
        onClear={onClear}
        onExitLeft={onExitLeft}
        onBack={onBack}
      />
    );

    expect(acquireClaimDigits).toHaveBeenCalledWith("test-pad");

    // Center "5" is selected initially
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onDigit).toHaveBeenCalledWith(5);

    // Move Down twice to row 3 col 1 ("0"), press OK
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onDigit).toHaveBeenCalledWith(0);

    // Move Right to CLR, press OK
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onClear).toHaveBeenCalledTimes(1);

    // Move Left twice to Backspace, press OK, then Left again calls onExitLeft
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    expect(onBackspace).toHaveBeenCalledTimes(1);
    expect(onExitLeft).toHaveBeenCalledTimes(1);

    // Hardware digit & backspace
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 16, digit: 9 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "backspace", keyCode: 67 });
    });
    expect(onDigit).toHaveBeenCalledWith(9);
    expect(onBackspace).toHaveBeenCalledTimes(2);

    // Direct press on a key
    fireEvent.press(getByTestId("dialpad-key-3"));
    expect(onDigit).toHaveBeenCalledWith(3);

    unmount();
    expect(releaseClaimDigits).toHaveBeenCalledWith("test-pad");
  });

  it("invokes onExitUp and onExitDown at grid edges and navigates Up", () => {
    const onExitUp = jest.fn();
    const onExitDown = jest.fn();
    render(
      <TVNumericDialpad
        active={true}
        ownerId="edge-pad"
        onDigit={jest.fn()}
        onBackspace={jest.fn()}
        onClear={jest.fn()}
        onExitUp={onExitUp}
        onExitDown={onExitDown}
      />
    );
    // Start at row 1 (5) -> Up -> row 0 (2) -> Up -> onExitUp
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    expect(onExitUp).toHaveBeenCalledTimes(1);

    // Move Down 3 times -> row 3 (0) -> Down -> onExitDown
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    expect(onExitDown).toHaveBeenCalledTimes(1);
  });
});
