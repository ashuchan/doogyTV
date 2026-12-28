import React from "react";
import { AccessibilityInfo, DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { JioTVLoginModal, JIOTV_LOGIN_SCOPE_ID } from "../JioTVLoginModal";
import * as adapterMod from "@/services/jiotv-adapter";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

describe("JioTVLoginModal", () => {
  const mockAdapter = {
    isAvailable: true,
    setSecureScreen: jest.fn(() => true),
    getOtpCooldownSec: jest.fn(() => 0),
    acquireClaimDigits: jest.fn(() => true),
    releaseClaimDigits: jest.fn(() => true),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    jest.spyOn(adapterMod, "getJioTVAdapter").mockReturnValue(mockAdapter as any);
    useTVNavigationStore.setState({ focusScopeStack: [] });
    useJioTVStore.setState({
      lastError: null,
      returnToChannelId: "jiotv:173",
      sendOtp: jest.fn().mockResolvedValue({ cooldownSec: 60 }),
      verifyOtp: jest.fn().mockResolvedValue(true),
      syncCatalog: jest.fn().mockResolvedValue(100),
    } as any);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("shows honest unsupported fallback card on Web", () => {
    const origWin = (global as any).window;
    (global as any).window = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    jest.replaceProperty(Platform, "OS", "web");
    const onCancel = jest.fn();
    try {
      const { getByTestId, unmount } = render(
        <JioTVLoginModal visible={true} onSuccess={jest.fn()} onCancel={onCancel} />
      );
      expect(getByTestId("jiotv-web-unsupported")).toBeTruthy();
      fireEvent.press(getByTestId("jiotv-login-close"));
      expect(onCancel).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      (global as any).window = origWin;
    }
  });

  it("sets FLAG_SECURE on mount, clears on unmount, completes 2-step OTP flow, and auto-resumes", async () => {
    const onSuccess = jest.fn();
    const onCancel = jest.fn();
    const { getByTestId, unmount } = render(
      <JioTVLoginModal visible={true} onSuccess={onSuccess} onCancel={onCancel} />
    );

    expect(mockAdapter.setSecureScreen).toHaveBeenCalledWith(true);
    expect(useTVNavigationStore.getState().focusScopeStack).toContain(JIOTV_LOGIN_SCOPE_ID);

    // Enter valid 10-digit mobile via hardware digits
    act(() => {
      for (const d of [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });

    // Primary button auto-focused -> send OTP
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });
    expect(useJioTVStore.getState().sendOtp).toHaveBeenCalledWith("9876543210");
    expect(getByTestId("jiotv-otp-display")).toBeTruthy();

    // Advance cooldown 1s
    act(() => {
      jest.advanceTimersByTime(1000);
    });

    // Wrong OTP clears only OTP and keeps mobile
    (useJioTVStore.getState().verifyOtp as jest.Mock).mockResolvedValueOnce(false);
    useJioTVStore.setState({ lastError: "JIO_AUTH_INVALID_OTP" });
    act(() => {
      for (const d of [1, 1, 1, 1, 1, 1]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(getByTestId("jiotv-login-error")).toBeTruthy();

    // Toggle system keyboard fallback
    fireEvent.press(getByTestId("jiotv-login-keyboard-toggle"));
    expect(getByTestId("jiotv-keyboard-input")).toBeTruthy();

    // Valid OTP completes login and returns returnToChannelId
    (useJioTVStore.getState().verifyOtp as jest.Mock).mockResolvedValueOnce(true);
    fireEvent.changeText(getByTestId("jiotv-keyboard-input"), "654321");
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });
    expect(onSuccess).toHaveBeenCalledWith("jiotv:173");

    unmount();
    expect(mockAdapter.setSecureScreen).toHaveBeenLastCalledWith(false);
  });

  it("validates invalid mobile, handles sendOtp error, backspace/clear, and D-pad action navigation", async () => {
    const onCancel = jest.fn();
    const { getByTestId } = render(
      <JioTVLoginModal visible={true} onSuccess={jest.fn()} onCancel={onCancel} />
    );

    // Invalid phone number triggers error & shake
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 8, digit: 1 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 9, digit: 2 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "backspace", keyCode: 67 });
    });
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });
    expect(getByTestId("jiotv-login-error")).toBeTruthy();

    // Clear and enter valid phone, then simulate sendOtp failure
    fireEvent.press(getByTestId("dialpad-key-clear"));
    (useJioTVStore.getState().sendOtp as jest.Mock).mockResolvedValueOnce(null);
    useJioTVStore.setState({ lastError: "JIO_RATE_LIMITED_429" });
    act(() => {
      for (const d of [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    // Primary button auto-focused -> Down to keyboard -> Up to primary -> Select triggers sendOtp
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(getByTestId("jiotv-login-error")).toBeTruthy();

    // Down to keyboard toggle, Select toggles keyboard on, Right returns to dialpad
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(getByTestId("jiotv-keyboard-input")).toBeTruthy();

    // Back cancels modal
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
