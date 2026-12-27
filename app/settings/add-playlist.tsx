import React, { useState, useRef } from "react";
import { StyleSheet, View, Text, TextInput, Pressable, ActivityIndicator, Keyboard } from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { fetchM3uPlaylist } from "@/utils/m3u-parser";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";

export default function AddPlaylistScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const addPlaylist = usePlaylistStore((s) => s.addPlaylist);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focusIdx, setFocusIdx] = useState(0); // 0=name, 1=url, 2=submit

  const nameRef = useRef<TextInput>(null);
  const urlRef = useRef<TextInput>(null);

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const inverted = colors.textInverted || "#12131C";

  const handleAddPlaylist = async () => {
    if (!url.trim()) {
      setError("Please enter a valid M3U playlist URL");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const playlist = await fetchM3uPlaylist(url.trim(), name.trim() || undefined);
      addPlaylist(playlist);
      router.back();
    } catch (err) {
      setError("Failed to load playlist. Please check the URL and try again.");
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useTVRemoteControl({
    active: isTV && isScreenFocused && focusScopeStackLength === 0,
    onUp: () => setFocusIdx((i) => Math.max(0, i - 1)),
    onDown: () => setFocusIdx((i) => Math.min(2, i + 1)),
    onSelect: () => {
      if (focusIdx === 0) nameRef.current?.focus();
      else if (focusIdx === 1) urlRef.current?.focus();
      else if (focusIdx === 2 && !loading) handleAddPlaylist();
    },
    onBack: () => router.back(),
  });

  const renderAddButton = () => {
    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={focusIdx === 2}
          style={[
            styles.addButton,
            {
              backgroundColor: colors.primary,
              height: 54,
              opacity: loading ? 0.7 : 1,
            },
          ]}
          focusedStyle={{ borderColor: colors.text }}
          onPress={handleAddPlaylist}
          disabled={loading}
        >
          {loading ? (
            <ActivityIndicator size="small" color={inverted} />
          ) : (
            <Text
              style={[
                styles.addButtonText,
                {
                  color: inverted,
                  fontSize: getFontSize(16),
                },
              ]}
            >
              Add Playlist
            </Text>
          )}
        </TVFocusable>
      );
    }

    return (
      <Pressable
        style={[
          styles.addButton,
          {
            backgroundColor: colors.primary,
            height: isLarge ? 56 : 48,
          },
          loading && { opacity: 0.7 },
        ]}
        onPress={handleAddPlaylist}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator size="small" color={inverted} />
        ) : (
          <Text
            style={[
              styles.addButtonText,
              {
                color: inverted,
                fontSize: isLarge ? 18 : 16,
              },
            ]}
          >
            Add Playlist
          </Text>
        )}
      </Pressable>
    );
  };

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.background,
          padding: isTV || isLarge ? getSpacing(18) : 16,
        },
      ]}
    >
      <ResponsiveLayout includeSidebarOffset={false}>
        <View style={styles.form}>
          <Text
            style={[
              styles.label,
              {
                color: colors.text,
                fontSize: isTV || isLarge ? getFontSize(16) : 16,
                marginBottom: 8,
              },
            ]}
          >
            Playlist Name (Optional)
          </Text>
          <TextInput
            ref={nameRef}
            style={[
              styles.input,
              {
                backgroundColor: colors.card,
                color: colors.text,
                borderColor: isTV && focusIdx === 0 ? colors.primary : colors.border,
                borderWidth: isTV && focusIdx === 0 ? 2.5 : 1,
                height: isTV || isLarge ? 54 : 48,
                fontSize: isTV || isLarge ? getFontSize(16) : 16,
                marginBottom: isTV || isLarge ? getSpacing(14) : 16,
              },
            ]}
            placeholder="My doggyTV Playlist"
            placeholderTextColor={colors.textSecondary}
            value={name}
            onChangeText={setName}
            autoCapitalize="none"
            keyboardType="default"
            disableFullscreenUI={true}
            blurOnSubmit={true}
            onSubmitEditing={() => {
              nameRef.current?.blur();
              Keyboard.dismiss();
            }}
            onFocus={() => setFocusIdx(0)}
          />

          <Text
            style={[
              styles.label,
              {
                color: colors.text,
                fontSize: isTV || isLarge ? getFontSize(16) : 16,
                marginBottom: 8,
              },
            ]}
          >
            M3U Playlist URL
          </Text>
          <TextInput
            ref={urlRef}
            style={[
              styles.input,
              {
                backgroundColor: colors.card,
                color: colors.text,
                borderColor: isTV && focusIdx === 1 ? colors.primary : colors.border,
                borderWidth: isTV && focusIdx === 1 ? 2.5 : 1,
                height: isTV || isLarge ? 54 : 48,
                fontSize: isTV || isLarge ? getFontSize(16) : 16,
                marginBottom: isTV || isLarge ? getSpacing(14) : 16,
              },
            ]}
            placeholder="https://example.com/playlist.m3u"
            placeholderTextColor={colors.textSecondary}
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            keyboardType="url"
            disableFullscreenUI={true}
            blurOnSubmit={true}
            onSubmitEditing={() => {
              urlRef.current?.blur();
              Keyboard.dismiss();
            }}
            onFocus={() => setFocusIdx(1)}
          />

          {error && (
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.error,
                  fontSize: isTV || isLarge ? getFontSize(14) : 14,
                  marginBottom: 12,
                },
              ]}
            >
              {error}
            </Text>
          )}

          {renderAddButton()}
        </View>

        <View style={styles.helpSection}>
          <Text
            style={[
              styles.helpTitle,
              {
                color: colors.text,
                fontSize: isTV || isLarge ? getFontSize(18) : 18,
              },
            ]}
          >
            How to add a playlist
          </Text>
          <Text
            style={[
              styles.helpText,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(14) : 14,
              },
            ]}
          >
            1. Enter a name for your playlist (optional)
          </Text>
          <Text
            style={[
              styles.helpText,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(14) : 14,
              },
            ]}
          >
            2. Enter the URL of your M3U playlist
          </Text>
          <Text
            style={[
              styles.helpText,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(14) : 14,
              },
            ]}
          >
            {isTV
              ? '3. Select "Add Playlist" to import your channels'
              : '3. Tap "Add Playlist" to import your channels'}
          </Text>
          <Text
            style={[
              styles.helpNote,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(14) : 14,
              },
            ]}
          >
            Note: The app supports standard M3U and M3U8 playlists. Make sure your playlist URL is accessible.
          </Text>
        </View>

        <Footer />
      </ResponsiveLayout>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 16,
  },
  form: {
    marginBottom: 24,
  },
  label: {
    fontSize: 16,
    fontWeight: "500",
    marginBottom: 8,
  },
  input: {
    height: 48,
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 16,
    marginBottom: 16,
    borderWidth: 1,
  },
  errorText: {
    fontSize: 14,
    marginBottom: 16,
  },
  addButton: {
    height: 48,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    marginTop: 8,
  },
  addButtonText: {
    fontSize: 16,
    fontWeight: "700",
  },
  helpSection: {
    padding: 16,
    borderRadius: 12,
    backgroundColor: "rgba(255, 255, 255, 0.04)",
  },
  helpTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 10,
  },
  helpText: {
    fontSize: 14,
    marginBottom: 6,
  },
  helpNote: {
    fontSize: 14,
    marginTop: 6,
    fontStyle: "italic",
  },
});
