import React from "react";
import { AccessibilityInfo, DeviceEventEmitter, Keyboard, Platform, Pressable } from "react-native";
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

    // Clear and enter valid phone, then simulate non-Jio number error copy
    fireEvent.press(getByTestId("dialpad-key-clear"));
    (useJioTVStore.getState().sendOtp as jest.Mock).mockResolvedValueOnce(null);
    useJioTVStore.setState({ lastError: "JIO_AUTH_NON_JIO_NUMBER" });
    act(() => {
      for (const d of [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });
    expect(getByTestId("jiotv-login-error").props.children).toBe(
      "Please enter an active Jio mobile number."
    );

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

  it("handles keyboard-input focus escape (Up/Down/Back/Blur) without trapping D-pad", () => {
    const onCancel = jest.fn();
    const { getByTestId } = render(
      <JioTVLoginModal visible={true} onSuccess={jest.fn()} onCancel={onCancel} />
    );

    fireEvent.press(getByTestId("jiotv-login-keyboard-toggle"));
    const input = getByTestId("jiotv-keyboard-input");
    fireEvent(input, "focus");

    // Pressing Down from keyboard-input must return focus to primary (no focus trap)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    // Re-focus and press Back -> cancels cleanly
    fireEvent(input, "focus");
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "back", keyCode: 4 });
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Blur resets focusZone back to primary
    fireEvent(input, "focus");
    fireEvent(input, "blur");
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
  });

  it("clears pending auto-submit timer and ignores in-flight verifyOtp after cancel/unmount", async () => {
    let resolveVerify: ((ok: boolean) => void) | null = null;
    const verifyMock = jest.fn().mockImplementation(
      () =>
        new Promise<boolean>((res) => {
          resolveVerify = res;
        })
    );
    const syncMock = jest.fn().mockResolvedValue(10);
    useJioTVStore.setState({
      sendOtp: jest.fn().mockResolvedValue({ cooldownSec: 60 }),
      verifyOtp: verifyMock,
      syncCatalog: syncMock,
      returnToChannelId: "jiotv:173",
    } as any);

    const onSuccess = jest.fn();
    const { getByTestId, rerender } = render(
      <JioTVLoginModal visible={true} onSuccess={onSuccess} onCancel={jest.fn()} />
    );

    // Step 1 -> Step 2
    act(() => {
      for (const d of [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });

    // Enter 6 OTP digits -> schedules auto-submit timer, then hide modal before timer fires
    act(() => {
      for (const d of [1, 2, 3, 4, 5, 6]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    rerender(<JioTVLoginModal visible={false} onSuccess={onSuccess} onCancel={jest.fn()} />);
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    expect(verifyMock).not.toHaveBeenCalled();

    // Reopen, submit OTP, then hide while verifyOtp promise is in-flight
    rerender(<JioTVLoginModal visible={true} onSuccess={onSuccess} onCancel={jest.fn()} />);
    act(() => {
      for (const d of [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });
    act(() => {
      for (const d of [1, 2, 3, 4, 5, 6]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
    });
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(verifyMock).toHaveBeenCalledTimes(1);

    rerender(<JioTVLoginModal visible={false} onSuccess={onSuccess} onCancel={jest.fn()} />);
    await act(async () => {
      resolveVerify?.(true);
      await Promise.resolve();
    });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(syncMock).not.toHaveBeenCalled();
  });

  it("covers backdrop order, Step 1 TextInput/submit/keyboardDidHide/up/right/exitLeft, and Step 2 backspace/clear/resend/D-pad paths", async () => {
    const sendOtpMock = jest.fn().mockResolvedValue({ cooldownSec: 0 });
    const verifyOtpMock = jest.fn().mockResolvedValue(true);
    useJioTVStore.setState({
      sendOtp: sendOtpMock,
      verifyOtp: verifyOtpMock,
      syncCatalog: jest.fn().mockResolvedValue(10),
      returnToChannelId: null,
    } as any);

    let keyboardHideCb: (() => void) | null = null;
    const kbSub = { remove: jest.fn() };
    const kbSpy = jest.spyOn(Keyboard, "addListener").mockImplementation((event, cb) => {
      if (event === "keyboardDidHide") keyboardHideCb = cb as () => void;
      return kbSub as any;
    });
    const dismissSpy = jest.spyOn(Keyboard, "dismiss");

    const onCancel = jest.fn();
    const onSuccess = jest.fn();
    const { getByTestId, UNSAFE_getAllByType } = render(
      <JioTVLoginModal visible={true} onSuccess={onSuccess} onCancel={onCancel} />
    );

    // Backdrop Pressable must precede the modal card (Animated.View) in tree order.
    const backdropPressable = UNSAFE_getAllByType(Pressable).find(
      (node) => node.props.onPress === onCancel
    );
    expect(backdropPressable).toBeTruthy();
    const parentChildren = backdropPressable?.parent?.props.children;
    expect(Array.isArray(parentChildren)).toBe(true);
    expect(parentChildren[0].props.onPress).toBe(onCancel);

    // Exit left from dialpad (center "5" -> col 0 -> exitLeft to primary).
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });

    // Step 1: toggle system keyboard, change text, test keyboardDidHide + onUp + onSelect no-op + submitEditing.
    fireEvent.press(getByTestId("jiotv-login-keyboard-toggle"));
    const input = getByTestId("jiotv-keyboard-input");
    fireEvent.changeText(input, "98765abc43210");
    fireEvent(input, "focus");
    expect(keyboardHideCb).not.toBeNull();
    // onSelect while focused in keyboard-input is a no-op
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(sendOtpMock).not.toHaveBeenCalled();

    // keyboardDidHide recovers focusZone to primary
    act(() => {
      keyboardHideCb?.();
    });
    expect(kbSub.remove).toHaveBeenCalled();

    // Re-focus keyboard-input and escape upward to dialpad
    fireEvent(input, "focus");
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });

    // Re-focus and submitEditing moves focus to primary
    fireEvent(input, "focus");
    act(() => {
      fireEvent(input, "submitEditing");
    });
    expect(dismissSpy).toHaveBeenCalled();

    // Right from primary returns to dialpad
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });

    // Step 1 -> Step 2 with cooldownSec=0
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-primary"));
    });
    expect(sendOtpMock).toHaveBeenCalledTimes(1);
    expect(getByTestId("jiotv-otp-display")).toBeTruthy();

    // Enter 6 digits then backspace -> cancels auto-submit timer
    act(() => {
      for (const d of [1, 2, 3, 4, 5, 6]) {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 7 + d, digit: d });
      }
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "backspace", keyCode: 67 });
    });
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    expect(verifyOtpMock).not.toHaveBeenCalled();

    // Enter 6th digit again then clear -> cancels auto-submit timer
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "digit", keyCode: 13, digit: 6 });
    });
    fireEvent.press(getByTestId("dialpad-key-clear"));
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    expect(verifyOtpMock).not.toHaveBeenCalled();

    // Step 2: resend via press when cooldownSec === 0
    await act(async () => {
      fireEvent.press(getByTestId("jiotv-login-resend"));
    });
    expect(sendOtpMock).toHaveBeenCalledTimes(2);

    // Exit left to primary -> Down to secondary -> Down to keyboard -> Up to secondary -> Select resend -> Up to primary
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(sendOtpMock).toHaveBeenCalledTimes(3);

    // After resend resets focusZone to dialpad, exit left -> primary -> down -> secondary -> up -> primary
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "left", keyCode: 21 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });

    // Type 6 digits via keyboard on Step 2 and press Select on primary to verify
    fireEvent.changeText(getByTestId("jiotv-keyboard-input"), "654321");
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(verifyOtpMock).toHaveBeenCalledWith("9876543210", "654321");
    expect(onSuccess).toHaveBeenCalledWith(null);

    kbSpy.mockRestore();
    dismissSpy.mockRestore();
  });
});
