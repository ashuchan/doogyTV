import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { TVNumericDialpad } from "@/components/TVNumericDialpad";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { getJioTVAdapter } from "@/services/jiotv-adapter";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { TV_COLORS, TV_OVERSCAN_X, TV_OVERSCAN_Y, TV_TYPOGRAPHY } from "@/utils/tv-utils";
import type { JioErrorCode } from "../modules/jiotv-player/src/types";

export const JIOTV_LOGIN_SCOPE_ID = "jiotv-login";
const INDIAN_MOBILE_RE = /^[6-9]\d{9}$/;

const SAFE_ERROR_COPY: Partial<Record<JioErrorCode, string>> = {
  JIO_AUTH_INVALID_PHONE: "Enter a valid 10-digit Indian mobile number.",
  JIO_AUTH_NON_JIO_NUMBER: "Please enter an active Jio mobile number.",
  JIO_AUTH_INVALID_OTP: "Incorrect OTP. Please check the 6-digit code and try again.",
  JIO_AUTH_OTP_COOLDOWN: "Please wait before requesting another OTP.",
  JIO_AUTH_ATTEMPTS_EXCEEDED: "Too many attempts. Request a new OTP.",
  JIO_RATE_LIMITED_429: "JioTV is busy. Please wait a moment and retry.",
  JIO_NETWORK_ERROR: "Unable to reach JioTV. Check your internet connection.",
  JIO_VAULT_UNAVAILABLE: "Secure storage is unavailable on this device.",
};

type FocusZone = "dialpad" | "primary" | "secondary" | "keyboard" | "keyboard-input";

export interface JioTVLoginModalProps {
  visible: boolean;
  onSuccess: (returnToChannelId: string | null) => void;
  onCancel: () => void;
}

export function JioTVLoginModal({
  visible,
  onSuccess,
  onCancel,
}: JioTVLoginModalProps) {
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const sendOtpAction = useJioTVStore((s) => s.sendOtp);
  const verifyOtpAction = useJioTVStore((s) => s.verifyOtp);
  const syncCatalog = useJioTVStore((s) => s.syncCatalog);
  const returnToChannelId = useJioTVStore((s) => s.returnToChannelId);
  const setReturnToChannelId = useJioTVStore((s) => s.setReturnToChannelId);

  const adapter = getJioTVAdapter();
  const isSupported = Platform.OS !== "web" && adapter.isAvailable;

  const [step, setStep] = useState<1 | 2>(1);
  const [mobile, setMobile] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [focusZone, setFocusZone] = useState<FocusZone>("dialpad");
  const [resetFocusKey, setResetFocusKey] = useState(0);
  const [useKeyboard, setUseKeyboard] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const shakeX = useRef(new Animated.Value(0)).current;
  const reduceMotionRef = useRef(false);
  const autoSubmittedRef = useRef(false);
  const autoSubmitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const sessionGenRef = useRef(0);
  const mobileRef = useRef("");
  const otpRef = useRef("");
  const escapeSuppressUntilRef = useRef(0);
  const inputRef = useRef<TextInput>(null);

  const clearAutoSubmitTimer = useCallback(() => {
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionGenRef.current += 1;
      clearAutoSubmitTimer();
    };
  }, [clearAutoSubmitTimer]);

  useEffect(() => {
    AccessibilityInfo?.isReduceMotionEnabled?.()
      .then((enabled) => {
        reduceMotionRef.current = Boolean(enabled);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!visible) return undefined;
    sessionGenRef.current += 1;
    clearAutoSubmitTimer();
    pushFocusScope(JIOTV_LOGIN_SCOPE_ID);
    setStep(1);
    mobileRef.current = "";
    otpRef.current = "";
    setMobile("");
    setOtp("");
    setErrorText(null);
    setBusy(false);
    setUseKeyboard(false);
    setFocusZone("dialpad");
    autoSubmittedRef.current = false;
    setResetFocusKey((k) => k + 1);
    if (isSupported) {
      adapter.setSecureScreen(true);
      setCooldownSec(adapter.getOtpCooldownSec());
    }
    return () => {
      sessionGenRef.current += 1;
      clearAutoSubmitTimer();
      if (isSupported) {
        adapter.setSecureScreen(false);
      }
      Keyboard.dismiss();
      popFocusScope(JIOTV_LOGIN_SCOPE_ID);
    };
  }, [visible, pushFocusScope, popFocusScope, isSupported, adapter, clearAutoSubmitTimer]);

  useEffect(() => {
    if (!visible || cooldownSec <= 0) return undefined;
    if (cooldownSec === 60 || cooldownSec === 30 || cooldownSec === 10) {
      setAnnouncement(`Resend OTP available in ${cooldownSec} seconds`);
    }
    const timer = setTimeout(() => {
      const next = Math.max(0, cooldownSec - 1);
      setCooldownSec(next);
      if (next === 0) setAnnouncement("Resend OTP is now available");
    }, 1000);
    return () => clearTimeout(timer);
  }, [visible, cooldownSec]);

  const triggerShake = useCallback(() => {
    if (reduceMotionRef.current) {
      shakeX.setValue(0);
      return;
    }
    Animated.sequence([
      Animated.timing(shakeX, { toValue: -8, duration: 45, useNativeDriver: true }),
      Animated.timing(shakeX, { toValue: 8, duration: 45, useNativeDriver: true }),
      Animated.timing(shakeX, { toValue: -4, duration: 45, useNativeDriver: true }),
      Animated.timing(shakeX, { toValue: 0, duration: 45, useNativeDriver: true }),
    ]).start();
  }, [shakeX]);

  const handleSendOtp = useCallback(async () => {
    const currentMobile = mobileRef.current;
    if (busy) return;
    if (!INDIAN_MOBILE_RE.test(currentMobile)) {
      setErrorText(SAFE_ERROR_COPY.JIO_AUTH_INVALID_PHONE ?? "Enter a valid mobile number.");
      triggerShake();
      return;
    }
    const currentGen = sessionGenRef.current;
    setBusy(true);
    setErrorText(null);
    const res = await sendOtpAction(currentMobile);
    if (!mountedRef.current || currentGen !== sessionGenRef.current) return;
    setBusy(false);
    if (!res) {
      const errCode = useJioTVStore.getState().lastError;
      setErrorText(
        (errCode && SAFE_ERROR_COPY[errCode]) || "Unable to send OTP right now."
      );
      setCooldownSec(adapter.getOtpCooldownSec());
      triggerShake();
      return;
    }
    setCooldownSec(res.cooldownSec);
    setStep(2);
    otpRef.current = "";
    setOtp("");
    autoSubmittedRef.current = false;
    clearAutoSubmitTimer();
    setFocusZone("dialpad");
    setResetFocusKey((k) => k + 1);
  }, [busy, sendOtpAction, adapter, triggerShake, clearAutoSubmitTimer]);

  const handleVerifyOtp = useCallback(
    async (overrideOtp?: string) => {
      const code = overrideOtp ?? otpRef.current;
      const currentMobile = mobileRef.current;
      if (busy || code.length !== 6) return;
      const currentGen = sessionGenRef.current;
      setBusy(true);
      setErrorText(null);
      const ok = await verifyOtpAction(currentMobile, code);
      if (!mountedRef.current || currentGen !== sessionGenRef.current) return;
      setBusy(false);
      if (!ok) {
        const errCode = useJioTVStore.getState().lastError;
        setErrorText(
          (errCode && SAFE_ERROR_COPY[errCode]) || "Incorrect OTP. Please try again."
        );
        // Clear ONLY the 6 OTP digits, preserve phone number, and refocus center "5".
        otpRef.current = "";
        setOtp("");
        autoSubmittedRef.current = false;
        clearAutoSubmitTimer();
        setFocusZone("dialpad");
        setResetFocusKey((k) => k + 1);
        triggerShake();
        return;
      }
      const resumeId = returnToChannelId;
      setReturnToChannelId(null);
      syncCatalog().catch(() => {});
      onSuccess(resumeId);
    },
    [busy, verifyOtpAction, returnToChannelId, setReturnToChannelId, syncCatalog, onSuccess, triggerShake, clearAutoSubmitTimer]
  );

  const handleDigit = useCallback(
    (d: number) => {
      setErrorText(null);
      if (step === 1) {
        const prev = mobileRef.current;
        if (prev.length >= 10) return;
        const next = `${prev}${d}`;
        mobileRef.current = next;
        setMobile(next);
        if (next.length === 10 && INDIAN_MOBILE_RE.test(next)) {
          setFocusZone("primary");
        }
      } else {
        const prev = otpRef.current;
        if (prev.length >= 6) return;
        const next = `${prev}${d}`;
        otpRef.current = next;
        setOtp(next);
        if (next.length === 6 && !autoSubmittedRef.current) {
          autoSubmittedRef.current = true;
          clearAutoSubmitTimer();
          const scheduledGen = sessionGenRef.current;
          autoSubmitTimerRef.current = setTimeout(() => {
            autoSubmitTimerRef.current = null;
            if (!mountedRef.current || scheduledGen !== sessionGenRef.current) return;
            handleVerifyOtp(next);
          }, 0);
        }
      }
    },
    [step, handleVerifyOtp, clearAutoSubmitTimer]
  );

  const handleBackspace = useCallback(() => {
    setErrorText(null);
    if (step === 1) {
      const next = mobileRef.current.slice(0, -1);
      mobileRef.current = next;
      setMobile(next);
    } else {
      autoSubmittedRef.current = false;
      clearAutoSubmitTimer();
      const next = otpRef.current.slice(0, -1);
      otpRef.current = next;
      setOtp(next);
    }
  }, [step, clearAutoSubmitTimer]);

  const handleClear = useCallback(() => {
    setErrorText(null);
    if (step === 1) {
      mobileRef.current = "";
      setMobile("");
    } else {
      autoSubmittedRef.current = false;
      clearAutoSubmitTimer();
      otpRef.current = "";
      setOtp("");
    }
  }, [step, clearAutoSubmitTimer]);

  const isTop = visible && topScope === JIOTV_LOGIN_SCOPE_ID;

  // Recover focus zone if Android IME hides without firing TextInput.onBlur
  useEffect(() => {
    if (!isTop || !isSupported || focusZone !== "keyboard-input") return undefined;
    const sub = Keyboard.addListener("keyboardDidHide", () => {
      if (Date.now() < escapeSuppressUntilRef.current) return;
      inputRef.current?.blur();
      setFocusZone((prev) => (prev === "keyboard-input" ? "primary" : prev));
    });
    return () => {
      sub.remove();
    };
  }, [isTop, isSupported, focusZone]);

  // Unsupported Web fallback handler
  useTVRemoteControl({
    active: isTop && !isSupported,
    onSelect: onCancel,
    onBack: onCancel,
  });

  useEffect(() => {
    if (!useKeyboard) return undefined;
    const t = setTimeout(() => {
      if (mountedRef.current) {
        inputRef.current?.focus();
      }
    }, 0);
    return () => clearTimeout(t);
  }, [useKeyboard]);

  // Action button navigation when focus is off the dialpad (kept active for keyboard-input so UP/DOWN/Back never trap)
  useTVRemoteControl({
    active: isTop && isSupported && focusZone !== "dialpad",
    onUp: () => {
      if (focusZone === "keyboard-input") {
        escapeSuppressUntilRef.current = Date.now() + 250;
        inputRef.current?.blur();
        Keyboard.dismiss();
        setFocusZone("dialpad");
      } else if (focusZone === "keyboard") {
        setFocusZone(step === 2 ? "secondary" : "primary");
      } else if (focusZone === "secondary") {
        setFocusZone("primary");
      } else if (focusZone === "primary" && useKeyboard) {
        setFocusZone("keyboard-input");
        inputRef.current?.focus();
      }
    },
    onDown: () => {
      if (focusZone === "keyboard-input") {
        escapeSuppressUntilRef.current = Date.now() + 250;
        inputRef.current?.blur();
        Keyboard.dismiss();
        setFocusZone("primary");
      } else if (focusZone === "primary") {
        setFocusZone(step === 2 ? "secondary" : "keyboard");
      } else if (focusZone === "secondary") {
        setFocusZone("keyboard");
      }
    },
    onRight: () => {
      if (focusZone !== "keyboard-input") {
        setFocusZone("dialpad");
      }
    },
    onSelect: () => {
      if (focusZone === "keyboard-input") return;
      if (focusZone === "primary") {
        if (step === 1) handleSendOtp();
        else handleVerifyOtp();
      } else if (focusZone === "secondary") {
        if (cooldownSec === 0) handleSendOtp();
      } else if (focusZone === "keyboard") {
        const next = !useKeyboard;
        setUseKeyboard(next);
        if (next) setFocusZone("keyboard-input");
      }
    },
    onBack: () => {
      if (focusZone === "keyboard-input") {
        inputRef.current?.blur();
        Keyboard.dismiss();
      }
      onCancel();
    },
  });

  if (!visible) return null;

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.backdrop}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onCancel} />
        <Animated.View
          accessibilityViewIsModal={true}
          style={[styles.card, { transform: [{ translateX: shakeX }] }]}
        >
          {!isSupported ? (
            <View style={styles.unsupportedBox} testID="jiotv-web-unsupported">
              <Text style={styles.title}>JioTV Mode Requires Android TV</Text>
              <Text style={styles.subtitle}>
                Playback and secure OTP login are available on Android TV, Google TV, and Fire TV.
                Continue browsing M3U IPTV channels here.
              </Text>
              <TVFocusable
                testID="jiotv-login-close"
                isSpatialFocused={true}
                style={[styles.button, styles.primaryButton]}
                focusedStyle={{ borderColor: TV_COLORS.text }}
                onPress={onCancel}
              >
                <Text style={styles.primaryButtonText}>Close</Text>
              </TVFocusable>
            </View>
          ) : (
            <View style={styles.columns}>
              <View style={styles.leftCol}>
                <Text style={styles.stepLabel}>
                  Step {step} of 2 • JioTV Sign In
                </Text>
                <Text style={styles.title}>
                  {step === 1 ? "Enter Jio Mobile Number" : "Enter 6-Digit OTP"}
                </Text>

                {step === 1 ? (
                  <View style={styles.displayBox} testID="jiotv-mobile-display">
                    <Text style={styles.prefix}>+91</Text>
                    <Text style={styles.valueText}>
                      {mobile.padEnd(10, "•")}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.otpRow} testID="jiotv-otp-display">
                    {[0, 1, 2, 3, 4, 5].map((idx) => (
                      <View
                        key={idx}
                        style={[
                          styles.otpCell,
                          idx < otp.length && { borderColor: TV_COLORS.jioBadge },
                        ]}
                      >
                        <Text style={styles.otpDigit}>{otp[idx] ?? ""}</Text>
                      </View>
                    ))}
                  </View>
                )}

                {useKeyboard && (
                  <TextInput
                    ref={inputRef}
                    testID="jiotv-keyboard-input"
                    style={styles.keyboardInput}
                    value={step === 1 ? mobile : otp}
                    onChangeText={(txt) => {
                      const clean = txt.replace(/\D/g, "").slice(0, step === 1 ? 10 : 6);
                      if (step === 1) {
                        mobileRef.current = clean;
                        setMobile(clean);
                      } else {
                        autoSubmittedRef.current = false;
                        clearAutoSubmitTimer();
                        otpRef.current = clean;
                        setOtp(clean);
                      }
                    }}
                    keyboardType="number-pad"
                    disableFullscreenUI={true}
                    blurOnSubmit={true}
                    maxLength={step === 1 ? 10 : 6}
                    placeholder={step === 1 ? "10-digit mobile" : "6-digit OTP"}
                    placeholderTextColor={TV_COLORS.textSecondary}
                    onFocus={() => setFocusZone("keyboard-input")}
                    onBlur={() => {
                      if (Date.now() < escapeSuppressUntilRef.current) return;
                      setFocusZone((prev) => (prev === "keyboard-input" ? "primary" : prev));
                    }}
                    onSubmitEditing={() => {
                      Keyboard.dismiss();
                      setFocusZone("primary");
                    }}
                  />
                )}

                {errorText ? (
                  <Text
                    style={styles.errorText}
                    accessibilityLiveRegion="assertive"
                    testID="jiotv-login-error"
                  >
                    {errorText}
                  </Text>
                ) : null}

                {announcement ? (
                  <Text
                    style={styles.srOnly}
                    accessibilityLiveRegion="polite"
                  >
                    {announcement}
                  </Text>
                ) : null}

                <View style={styles.buttonCol}>
                  <TVFocusable
                    testID="jiotv-login-primary"
                    isSpatialFocused={isTop && focusZone === "primary"}
                    style={[styles.button, styles.primaryButton]}
                    focusedStyle={{ borderColor: TV_COLORS.text }}
                    onPress={() => (step === 1 ? handleSendOtp() : handleVerifyOtp())}
                  >
                    <Text style={styles.primaryButtonText}>
                      {busy
                        ? "Please wait..."
                        : step === 1
                        ? "Send OTP"
                        : "Verify OTP"}
                    </Text>
                  </TVFocusable>

                  {step === 2 && (
                    <TVFocusable
                      testID="jiotv-login-resend"
                      isSpatialFocused={isTop && focusZone === "secondary"}
                      style={[
                        styles.button,
                        styles.secondaryButton,
                        cooldownSec > 0 && { opacity: 0.6 },
                      ]}
                      focusedStyle={{ borderColor: TV_COLORS.focusRing }}
                      onPress={() => {
                        if (cooldownSec === 0) handleSendOtp();
                      }}
                    >
                      <Text style={styles.secondaryButtonText}>
                        {cooldownSec > 0 ? `Resend OTP (${cooldownSec}s)` : "Resend OTP"}
                      </Text>
                    </TVFocusable>
                  )}

                  <TVFocusable
                    testID="jiotv-login-keyboard-toggle"
                    isSpatialFocused={isTop && focusZone === "keyboard"}
                    style={[styles.button, styles.secondaryButton]}
                    focusedStyle={{ borderColor: TV_COLORS.focusRing }}
                    onPress={() => {
                      const next = !useKeyboard;
                      setUseKeyboard(next);
                      if (next) setFocusZone("keyboard-input");
                    }}
                  >
                    <Text style={styles.secondaryButtonText}>
                      {useKeyboard ? "Hide System Keyboard" : "Use System Keyboard"}
                    </Text>
                  </TVFocusable>
                </View>

                <Text style={styles.legend}>
                  Press OK to select • Press Back to cancel
                </Text>
              </View>

              <View style={styles.rightCol}>
                <TVNumericDialpad
                  active={isTop && focusZone === "dialpad"}
                  ownerId={JIOTV_LOGIN_SCOPE_ID}
                  resetFocusKey={resetFocusKey}
                  onDigit={handleDigit}
                  onBackspace={handleBackspace}
                  onClear={handleClear}
                  onExitLeft={() => setFocusZone("primary")}
                  onBack={onCancel}
                />
              </View>
            </View>
          )}
        </Animated.View>
      </View>
    </TVModalContainer>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(18, 19, 28, 0.92)",
    paddingHorizontal: TV_OVERSCAN_X,
    paddingTop: TV_OVERSCAN_Y,
    justifyContent: "flex-start",
    alignItems: "center",
  },
  card: {
    zIndex: 2,
    width: "100%",
    maxWidth: 760,
    backgroundColor: TV_COLORS.panel,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: "rgba(230, 226, 220, 0.14)",
    padding: 20,
  },
  unsupportedBox: {
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
  },
  columns: {
    flexDirection: "row",
    gap: 24,
    alignItems: "center",
  },
  leftCol: {
    flex: 1,
    gap: 10,
  },
  rightCol: {
    alignItems: "center",
    justifyContent: "center",
  },
  stepLabel: {
    color: TV_COLORS.jioBadge,
    fontSize: TV_TYPOGRAPHY.minFloor,
    fontWeight: "700",
  },
  title: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.sectionTitle,
    fontWeight: "700",
  },
  subtitle: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.epg,
    textAlign: "center",
    lineHeight: 22,
  },
  displayBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: TV_COLORS.chip,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  prefix: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.dialpadDigit,
    fontWeight: "700",
  },
  valueText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.dialpadDigit,
    fontWeight: "700",
    letterSpacing: 2,
  },
  otpRow: {
    flexDirection: "row",
    gap: 8,
  },
  otpCell: {
    width: 44,
    height: 48,
    borderRadius: 10,
    backgroundColor: TV_COLORS.chip,
    borderWidth: 2,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  otpDigit: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.dialpadDigit,
    fontWeight: "700",
  },
  keyboardInput: {
    backgroundColor: TV_COLORS.chip,
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.body,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1.5,
    borderColor: TV_COLORS.focusRing,
  },
  errorText: {
    color: TV_COLORS.error,
    fontSize: TV_TYPOGRAPHY.minFloor,
    fontWeight: "600",
  },
  srOnly: {
    height: 1,
    width: 1,
    opacity: 0,
  },
  buttonCol: {
    gap: 8,
  },
  button: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  primaryButton: {
    backgroundColor: TV_COLORS.focusRing,
  },
  primaryButtonText: {
    color: TV_COLORS.canvas,
    fontSize: TV_TYPOGRAPHY.epg,
    fontWeight: "700",
  },
  secondaryButton: {
    backgroundColor: TV_COLORS.chip,
  },
  secondaryButtonText: {
    color: TV_COLORS.text,
    fontSize: TV_TYPOGRAPHY.minFloor,
    fontWeight: "600",
  },
  legend: {
    color: TV_COLORS.textSecondary,
    fontSize: TV_TYPOGRAPHY.minFloor,
  },
});
