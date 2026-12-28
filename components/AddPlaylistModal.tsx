import React, { useState, useEffect, useRef } from "react";
import {
  StyleSheet,
  View,
  Text,
  Pressable,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
} from "react-native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { fetchM3uPlaylist } from "@/utils/m3u-parser";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { isTVDevice, isLargeScreen, getFontSize, isGoogleTV } from "@/utils/tv-utils";
import { ListPlus, AlertCircle } from "lucide-react-native";

const MODAL_SCOPE_ID = "add-playlist";

interface AddPlaylistModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export function AddPlaylistModal({
  visible,
  onClose,
  onSuccess,
}: AddPlaylistModalProps) {
  const { colors } = useTheme();
  const addPlaylist = usePlaylistStore((s) => s.addPlaylist);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focusIdx, setFocusIdx] = useState(0); // 0=name, 1=url, 2=submit, 3=cancel

  const nameRef = useRef<TextInput>(null);
  const urlRef = useRef<TextInput>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (visible) {
      setFocusIdx(0);
      pushFocusScope(MODAL_SCOPE_ID);
      return () => {
        popFocusScope(MODAL_SCOPE_ID);
      };
    }
    return undefined;
  }, [visible, pushFocusScope, popFocusScope]);

  const handleSubmit = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setError("Please enter a valid M3U playlist URL");
      return;
    }

    const reqId = ++requestIdRef.current;
    Keyboard.dismiss();

    try {
      setLoading(true);
      setError(null);

      const playlist = await fetchM3uPlaylist(trimmedUrl, name.trim() || undefined);
      if (requestIdRef.current !== reqId) return;
      addPlaylist(playlist);

      setName("");
      setUrl("");
      setLoading(false);
      onClose();
      if (onSuccess) onSuccess();
    } catch (err: any) {
      if (requestIdRef.current !== reqId) return;
      console.error("Failed to add custom playlist:", err);
      setError(err?.message || "Failed to parse M3U playlist. Check the URL and try again.");
      setLoading(false);
    }
  };

  const handleCancel = () => {
    requestIdRef.current += 1;
    Keyboard.dismiss();
    setName("");
    setUrl("");
    setError(null);
    setLoading(false);
    onClose();
  };

  useTVRemoteControl({
    active: visible && topScope === MODAL_SCOPE_ID,
    onUp: () => setFocusIdx((i) => Math.max(0, i - 1)),
    onDown: () => setFocusIdx((i) => Math.min(3, i + 1)),
    onSelect: () => {
      if (focusIdx === 0) nameRef.current?.focus();
      else if (focusIdx === 1) urlRef.current?.focus();
      else if (focusIdx === 2 && !loading) handleSubmit();
      else if (focusIdx === 3) handleCancel();
    },
    onBack: handleCancel,
  });

  if (!visible) return null;

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const inverted = colors.textInverted || "#12131C";

  return (
    <TVModalContainer visible={visible}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.backdrop}>
          <Pressable
            accessible={false}
            style={StyleSheet.absoluteFill}
            onPress={handleCancel}
          />
          <View
            accessibilityViewIsModal={true}
            style={[
              styles.dialog,
              {
                backgroundColor: colors.background || "#12131C",
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.header}>
              <View style={[styles.badge, { backgroundColor: "rgba(255, 179, 56, 0.15)" }]}>
                <Text style={[styles.badgeText, { color: colors.primary }]}>📺 CUSTOM PLAYLIST</Text>
              </View>
              <Text
                style={[
                  styles.title,
                  { color: colors.text, fontSize: isTV || isLarge ? getFontSize(20) : 18 },
                ]}
              >
                Add M3U Playlist
              </Text>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                Enter an M3U or M3U8 stream URL to load custom channels into DoggyTV.
              </Text>
            </View>

            {error && (
              <View
                style={[
                  styles.errorBox,
                  {
                    backgroundColor: "rgba(255, 117, 130, 0.12)",
                    borderColor: colors.error || "#E86E6E",
                  },
                ]}
              >
                <AlertCircle size={16} color={colors.error || "#E86E6E"} />
                <Text style={[styles.errorText, { color: colors.error || "#E86E6E" }]}>
                  {error}
                </Text>
              </View>
            )}

            <View style={styles.form}>
              <View style={styles.fieldGroup}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  PLAYLIST NAME (OPTIONAL)
                </Text>
                <TextInput
                  ref={nameRef}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surface || colors.card,
                      color: colors.text,
                      borderColor: isTV && focusIdx === 0 ? colors.primary : colors.border,
                      borderWidth: isTV && focusIdx === 0 ? 2.5 : 1,
                      fontSize: isTV || isLarge ? getFontSize(15) : 14,
                    },
                  ]}
                  placeholder="e.g. My Sports Channels"
                  placeholderTextColor={colors.textSecondary}
                  value={name}
                  onChangeText={setName}
                  keyboardType="default"
                  editable={!loading}
                  disableFullscreenUI={true}
                  blurOnSubmit={true}
                  onSubmitEditing={() => {
                    nameRef.current?.blur();
                    Keyboard.dismiss();
                  }}
                  onFocus={() => setFocusIdx(0)}
                />
              </View>

              <View style={styles.fieldGroup}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  M3U URL (REQUIRED)
                </Text>
                <TextInput
                  ref={urlRef}
                  style={[
                    styles.input,
                    {
                      backgroundColor: colors.surface || colors.card,
                      color: colors.text,
                      borderColor: isTV && focusIdx === 1 ? colors.primary : colors.border,
                      borderWidth: isTV && focusIdx === 1 ? 2.5 : 1,
                      fontSize: isTV || isLarge ? getFontSize(15) : 14,
                    },
                  ]}
                  placeholder="https://example.com/playlist.m3u"
                  placeholderTextColor={colors.textSecondary}
                  value={url}
                  onChangeText={setUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  editable={!loading}
                  disableFullscreenUI={true}
                  blurOnSubmit={true}
                  onSubmitEditing={() => {
                    urlRef.current?.blur();
                    Keyboard.dismiss();
                  }}
                  onFocus={() => setFocusIdx(1)}
                />
              </View>
            </View>

            <View style={styles.actions}>
              {isTV ? (
                <>
                  <TVFocusable
                    isSpatialFocused={focusIdx === 2}
                    style={[styles.submitButton, { backgroundColor: colors.primary }]}
                    focusedStyle={{ borderColor: colors.text }}
                    onPress={handleSubmit}
                    disabled={loading}
                  >
                    {loading ? (
                      <ActivityIndicator color={inverted} size="small" />
                    ) : (
                      <>
                        <ListPlus size={18} color={inverted} />
                        <Text
                          style={[
                            styles.submitButtonText,
                            { color: inverted, fontSize: getFontSize(15) },
                          ]}
                        >
                          Add Playlist
                        </Text>
                      </>
                    )}
                  </TVFocusable>

                  <TVFocusable
                    isSpatialFocused={focusIdx === 3}
                    style={[styles.cancelButton, { backgroundColor: colors.surface || colors.card }]}
                    focusedStyle={{ borderColor: colors.primary }}
                    onPress={handleCancel}
                  >
                    <Text
                      style={[
                        styles.cancelButtonText,
                        { color: colors.textSecondary, fontSize: getFontSize(15) },
                      ]}
                    >
                      Cancel
                    </Text>
                  </TVFocusable>
                </>
              ) : (
                <>
                  <Pressable
                    style={[
                      styles.submitButton,
                      { backgroundColor: colors.primary, opacity: loading ? 0.7 : 1 },
                    ]}
                    onPress={handleSubmit}
                    disabled={loading}
                  >
                    {loading ? (
                      <ActivityIndicator color={inverted} size="small" />
                    ) : (
                      <>
                        <ListPlus size={18} color={inverted} />
                        <Text
                          style={[
                            styles.submitButtonText,
                            { color: inverted, fontSize: isLarge ? 15 : 14 },
                          ]}
                        >
                          Add Playlist
                        </Text>
                      </>
                    )}
                  </Pressable>

                  <Pressable
                    style={[styles.cancelButton, { backgroundColor: colors.surface || colors.card }]}
                    onPress={handleCancel}
                  >
                    <Text
                      style={[
                        styles.cancelButtonText,
                        { color: colors.textSecondary, fontSize: isLarge ? 15 : 14 },
                      ]}
                    >
                      Cancel
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </TVModalContainer>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(18, 19, 28, 0.85)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  dialog: {
    width: "100%",
    maxWidth: 500,
    borderRadius: 20,
    borderWidth: 1.5,
    padding: 22,
  },
  header: {
    marginBottom: 16,
  },
  badge: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    marginBottom: 6,
  },
  badgeText: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  title: {
    fontWeight: "700",
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 14,
  },
  errorText: {
    fontSize: 14,
    flex: 1,
  },
  form: {
    gap: 12,
    marginBottom: 16,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  actions: {
    flexDirection: "column",
    gap: 10,
  },
  submitButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
  },
  submitButtonText: {
    fontWeight: "700",
  },
  cancelButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 12,
  },
  cancelButtonText: {
    fontWeight: "600",
  },
});
