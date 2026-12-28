import React, { useState, useMemo, useRef, useEffect } from "react";
import { StyleSheet, View, Text, ScrollView, Switch, Pressable, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, DEFAULT_DEMO_PLAYLIST } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import {
  Plus,
  Moon,
  Sun,
  Trash2,
  RefreshCw,
  Info,
  ChevronRight,
  Clock,
} from "lucide-react-native";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";
import { TVConfirmModal } from "@/components/TVConfirmModal";
import { Playlist } from "@/types/playlist";

interface SettingsRow {
  actions: Array<{ id: string; onPress: () => void }>;
}

export default function SettingsScreen() {
  const router = useRouter();
  const { theme, toggleTheme, colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const removePlaylist = usePlaylistStore((s) => s.removePlaylist);
  const fetchPlaylists = usePlaylistStore((s) => s.fetchPlaylists);
  const resetToDefaultPlaylist = usePlaylistStore((s) => s.resetToDefaultPlaylist);
  const loading = usePlaylistStore((s) => s.loading);
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const isDarkMode = theme === "dark";
  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const scrollViewRef = useRef<ScrollView>(null);
  const [focusedRow, setFocusedRow] = useState(0);
  const [focusedCol, setFocusedCol] = useState(0);
  const [pendingDeletePlaylist, setPendingDeletePlaylist] = useState<Playlist | null>(null);

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);

  const handleAddPlaylist = () => router.push("/settings/add-playlist");
  const handleAbout = () => router.push("/settings/about");
  const handleUpdateSettings = () => router.push("/settings/update-settings");

  const handleRestoreDefaultPlaylist = () => {
    resetToDefaultPlaylist();
    fetchPlaylists(DEFAULT_DEMO_PLAYLIST.id);
  };

  const navRows: SettingsRow[] = useMemo(() => {
    const rows: SettingsRow[] = [
      { actions: [{ id: "theme", onPress: toggleTheme }] },
      { actions: [{ id: "add-playlist", onPress: handleAddPlaylist }] },
    ];
    if (safePlaylists.length === 0) {
      rows.push({ actions: [{ id: "restore-demo", onPress: handleRestoreDefaultPlaylist }] });
    } else {
      safePlaylists.forEach((p) => {
        rows.push({
          actions: [
            { id: `refresh-${p.id}`, onPress: () => !loading && fetchPlaylists(p.id) },
            { id: `delete-${p.id}`, onPress: () => setPendingDeletePlaylist(p) },
          ],
        });
      });
    }
    rows.push({ actions: [{ id: "update-settings", onPress: handleUpdateSettings }] });
    rows.push({ actions: [{ id: "about", onPress: handleAbout }] });
    return rows;
  }, [safePlaylists, loading, toggleTheme, resetToDefaultPlaylist, fetchPlaylists]);

  useEffect(() => {
    if (focusedRow >= navRows.length) {
      setFocusedRow(Math.max(0, navRows.length - 1));
      setFocusedCol(0);
    } else if (navRows[focusedRow] && focusedCol >= navRows[focusedRow].actions.length) {
      setFocusedCol(Math.max(0, navRows[focusedRow].actions.length - 1));
    }
  }, [navRows, focusedRow, focusedCol]);

  const isNavActive =
    isTV &&
    isScreenFocused &&
    activeZone === "content" &&
    focusScopeStackLength === 0 &&
    !pendingDeletePlaylist;

  const isFocusedId = (id: string) => {
    if (!isNavActive) return false;
    const action = navRows[focusedRow]?.actions[focusedCol];
    return action?.id === id;
  };

  useTVRemoteControl({
    active: isNavActive,
    onUp: () => {
      if (focusedRow > 0) {
        const nextRow = focusedRow - 1;
        setFocusedRow(nextRow);
        setFocusedCol(Math.min(focusedCol, navRows[nextRow].actions.length - 1));
        scrollViewRef.current?.scrollTo({ y: Math.max(0, nextRow * 80 - 40), animated: true });
      }
    },
    onDown: () => {
      if (focusedRow < navRows.length - 1) {
        const nextRow = focusedRow + 1;
        setFocusedRow(nextRow);
        setFocusedCol(Math.min(focusedCol, navRows[nextRow].actions.length - 1));
        scrollViewRef.current?.scrollTo({ y: Math.max(0, nextRow * 80 - 40), animated: true });
      }
    },
    onLeft: () => {
      if (focusedCol > 0) {
        setFocusedCol(focusedCol - 1);
      } else {
        setActiveZone("sidebar");
        setSidebarIndex(4); // Settings tab index
      }
    },
    onRight: () => {
      const row = navRows[focusedRow];
      if (row && focusedCol < row.actions.length - 1) {
        setFocusedCol(focusedCol + 1);
      }
    },
    onSelect: () => {
      const action = navRows[focusedRow]?.actions[focusedCol];
      action?.onPress();
    },
  });

  const renderAddButton = () => {
    const inverted = colors.textInverted || "#12131C";
    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={isFocusedId("add-playlist")}
          style={[
            styles.addButton,
            {
              backgroundColor: colors.primary,
              paddingHorizontal: 12,
              paddingVertical: 6,
            },
          ]}
          focusedStyle={{ borderColor: colors.text }}
          onPress={handleAddPlaylist}
        >
          <Plus size={16} color={inverted} />
          <Text
            style={[
              styles.addButtonText,
              {
                color: inverted,
                fontSize: getFontSize(14),
                marginLeft: 6,
              },
            ]}
          >
            Add
          </Text>
        </TVFocusable>
      );
    }

    return (
      <Pressable
        style={[styles.addButton, { backgroundColor: colors.primary }]}
        onPress={handleAddPlaylist}
      >
        <Plus size={isLarge ? 20 : 16} color={inverted} />
        <Text
          style={[
            styles.addButtonText,
            {
              color: inverted,
              fontSize: isLarge ? 16 : 14,
            },
          ]}
        >
          Add
        </Text>
      </Pressable>
    );
  };

  const renderMenuButton = (
    id: string,
    icon: React.ReactNode,
    text: string,
    onPress: () => void
  ) => {
    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={isFocusedId(id)}
          style={[
            styles.menuButton,
            {
              backgroundColor: colors.card,
              paddingVertical: 10,
              paddingHorizontal: 14,
            },
          ]}
          onPress={onPress}
        >
          <View style={styles.menuContent}>
            {icon}
            <Text
              style={[
                styles.settingText,
                {
                  color: colors.text,
                  fontSize: getFontSize(15),
                  marginLeft: 10,
                },
              ]}
            >
              {text}
            </Text>
          </View>
          <ChevronRight size={20} color={colors.textSecondary} />
        </TVFocusable>
      );
    }

    return (
      <Pressable
        style={[styles.menuButton, { backgroundColor: colors.card }]}
        onPress={onPress}
      >
        <View style={styles.menuContent}>
          {icon}
          <Text
            style={[
              styles.settingText,
              {
                color: colors.text,
                fontSize: isLarge ? 18 : 16,
              },
            ]}
          >
            {text}
          </Text>
        </View>
        <ChevronRight size={isLarge ? 24 : 20} color={colors.textSecondary} />
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["bottom"]}>
      <ResponsiveLayout>
        <ScrollView
          ref={scrollViewRef}
          style={styles.scrollView}
          contentContainerStyle={isTV ? { padding: 8 } : isLarge ? { padding: getSpacing(12) } : undefined}
        >
          <View
            style={[
              styles.section,
              (isTV || isLarge) && { marginBottom: isTV ? 14 : getSpacing(18) },
            ]}
          >
            <Text
              style={[
                styles.sectionTitle,
                {
                  color: colors.text,
                  fontSize: isTV ? getFontSize(18) : isLarge ? getFontSize(20) : 18,
                  marginBottom: isTV ? 6 : isLarge ? 10 : 12,
                },
              ]}
            >
              Appearance
            </Text>

            {isTV ? (
              <TVFocusable
                isSpatialFocused={isFocusedId("theme")}
                style={[
                  styles.settingItem,
                  {
                    backgroundColor: colors.card,
                    paddingVertical: 10,
                    paddingHorizontal: 14,
                  },
                ]}
                onPress={toggleTheme}
              >
                <View style={styles.settingContent}>
                  {isDarkMode ? (
                    <Moon size={20} color={colors.text} style={styles.settingIcon} />
                  ) : (
                    <Sun size={20} color={colors.text} style={styles.settingIcon} />
                  )}
                  <Text
                    style={[
                      styles.settingText,
                      {
                        color: colors.text,
                        fontSize: getFontSize(15),
                      },
                    ]}
                  >
                    Dark Mode: {isDarkMode ? "On" : "Off"}
                  </Text>
                </View>
              </TVFocusable>
            ) : (
              <View
                style={[
                  styles.settingItem,
                  {
                    backgroundColor: colors.card,
                    padding: isLarge ? 20 : 16,
                  },
                ]}
              >
                <View style={styles.settingContent}>
                  {isDarkMode ? (
                    <Moon size={isLarge ? 24 : 20} color={colors.text} style={styles.settingIcon} />
                  ) : (
                    <Sun size={isLarge ? 24 : 20} color={colors.text} style={styles.settingIcon} />
                  )}
                  <Text
                    style={[
                      styles.settingText,
                      {
                        color: colors.text,
                        fontSize: isLarge ? 18 : 16,
                      },
                    ]}
                  >
                    Dark Mode
                  </Text>
                </View>
                <Switch
                  value={isDarkMode}
                  onValueChange={toggleTheme}
                  trackColor={{ false: colors.border, true: colors.primary }}
                  thumbColor={colors.white}
                />
              </View>
            )}
          </View>

          <View
            style={[
              styles.section,
              (isTV || isLarge) && { marginBottom: isTV ? 14 : getSpacing(18) },
            ]}
          >
            <View style={styles.sectionHeader}>
              <Text
                style={[
                  styles.sectionTitle,
                  {
                    color: colors.text,
                    fontSize: isTV ? getFontSize(18) : isLarge ? getFontSize(20) : 18,
                  },
                ]}
              >
                Playlists
              </Text>
              {renderAddButton()}
            </View>

            {safePlaylists.length === 0 ? (
              <View
                style={[
                  styles.emptyPlaylists,
                  {
                    backgroundColor: colors.card,
                    padding: isTV || isLarge ? getSpacing(18) : 16,
                    alignItems: "center",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.emptyPlaylistsText,
                    {
                      color: colors.textSecondary,
                      fontSize: isTV || isLarge ? getFontSize(15) : 14,
                      textAlign: "center",
                      marginBottom: 14,
                    },
                  ]}
                >
                  No playlists added yet. Add an M3U playlist or restore the default demo channels.
                </Text>
                {isTV ? (
                  <TVFocusable
                    isSpatialFocused={isFocusedId("restore-demo")}
                    style={[styles.addButton, { backgroundColor: colors.primary, paddingHorizontal: 18, paddingVertical: 10 }]}
                    focusedStyle={{ borderColor: colors.text }}
                    onPress={handleRestoreDefaultPlaylist}
                  >
                    <RefreshCw size={16} color={colors.textInverted || "#12131C"} />
                    <Text style={[styles.addButtonText, { color: colors.textInverted || "#12131C", marginLeft: 8 }]}>
                      Restore Default Playlist
                    </Text>
                  </TVFocusable>
                ) : (
                  <Pressable
                    style={[styles.addButton, { backgroundColor: colors.primary, paddingHorizontal: 20 }]}
                    onPress={handleRestoreDefaultPlaylist}
                  >
                    <RefreshCw size={16} color={colors.textInverted || "#12131C"} />
                    <Text style={[styles.addButtonText, { color: colors.textInverted || "#12131C", marginLeft: 8 }]}>
                      Restore Default Playlist
                    </Text>
                  </Pressable>
                )}
              </View>
            ) : (
              safePlaylists.map((playlist, index) => {
                if (isTV) {
                  return (
                    <View
                      key={playlist.id}
                      style={[
                        styles.playlistItem,
                        {
                          backgroundColor: colors.card,
                          padding: 12,
                          marginBottom: 8,
                        },
                      ]}
                    >
                      <View style={styles.playlistInfo}>
                        <Text
                          style={[
                            styles.playlistName,
                            {
                              color: colors.text,
                              fontSize: getFontSize(15),
                            },
                          ]}
                        >
                          {playlist.name || "Unnamed Playlist"}
                        </Text>
                        <Text
                          style={[
                            styles.playlistUrl,
                            {
                              color: colors.textSecondary,
                              fontSize: getFontSize(14),
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {playlist.url}
                        </Text>
                        <Text
                          style={[
                            styles.playlistStats,
                            {
                              color: colors.textSecondary,
                              fontSize: getFontSize(14),
                            },
                          ]}
                        >
                          {playlist.channels?.length || 0} channels • Last updated:{" "}
                          {playlist.lastUpdated
                            ? new Date(playlist.lastUpdated).toLocaleString()
                            : "Never"}
                        </Text>
                      </View>
                      <View style={styles.playlistActions}>
                        <TVFocusable
                          isSpatialFocused={isFocusedId(`refresh-${playlist.id}`)}
                          style={[styles.playlistAction, { padding: 8 }]}
                          focusedStyle={{
                            borderColor: colors.primary,
                            backgroundColor: "rgba(224, 161, 56, 0.16)",
                          }}
                          accessibilityLabel={loading ? "Refreshing playlist" : "Refresh playlist"}
                          onPress={() => {
                            if (!loading) fetchPlaylists(playlist.id);
                          }}
                        >
                          {loading ? (
                            <ActivityIndicator size="small" color={colors.primary} />
                          ) : (
                            <RefreshCw size={20} color={colors.primary} />
                          )}
                        </TVFocusable>
                        <TVFocusable
                          isSpatialFocused={isFocusedId(`delete-${playlist.id}`)}
                          style={[styles.playlistAction, { padding: 8 }]}
                          focusedStyle={{
                            borderColor: colors.primary,
                            backgroundColor: "rgba(232, 110, 110, 0.16)",
                          }}
                          accessibilityLabel="Delete playlist"
                          onPress={() => setPendingDeletePlaylist(playlist)}
                        >
                          <Trash2 size={20} color={colors.error} />
                        </TVFocusable>
                      </View>
                    </View>
                  );
                }

                return (
                  <View
                    key={playlist.id}
                    style={[
                      styles.playlistItem,
                      {
                        backgroundColor: colors.card,
                        padding: isLarge ? 20 : 16,
                      },
                      index === safePlaylists.length - 1 && styles.lastItem,
                    ]}
                  >
                    <View style={styles.playlistInfo}>
                      <Text
                        style={[
                          styles.playlistName,
                          {
                            color: colors.text,
                            fontSize: isLarge ? 18 : 16,
                          },
                        ]}
                      >
                        {playlist.name || "Unnamed Playlist"}
                      </Text>
                      <Text
                        style={[
                          styles.playlistUrl,
                          {
                            color: colors.textSecondary,
                            fontSize: isLarge ? 16 : 14,
                          },
                        ]}
                      >
                        {playlist.url}
                      </Text>
                      <Text
                        style={[
                          styles.playlistStats,
                          {
                            color: colors.textSecondary,
                            fontSize: isLarge ? 14 : 12,
                          },
                        ]}
                      >
                        {playlist.channels?.length || 0} channels • Last updated:{" "}
                        {playlist.lastUpdated
                          ? new Date(playlist.lastUpdated).toLocaleString()
                          : "Never"}
                      </Text>
                    </View>
                    <View style={styles.playlistActions}>
                      <Pressable
                        style={styles.playlistAction}
                        onPress={() => fetchPlaylists(playlist.id)}
                        disabled={loading}
                      >
                        {loading ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                          <RefreshCw size={isLarge ? 24 : 20} color={colors.primary} />
                        )}
                      </Pressable>
                      <Pressable
                        style={styles.playlistAction}
                        onPress={() => setPendingDeletePlaylist(playlist)}
                      >
                        <Trash2 size={isLarge ? 24 : 20} color={colors.error} />
                      </Pressable>
                    </View>
                  </View>
                );
              })
            )}
          </View>

          {renderMenuButton(
            "update-settings",
            <Clock size={isTV || isLarge ? 22 : 20} color={colors.text} style={styles.settingIcon} />,
            "Update Settings",
            handleUpdateSettings
          )}

          {renderMenuButton(
            "about",
            <Info size={isTV || isLarge ? 22 : 20} color={colors.text} style={styles.settingIcon} />,
            "About",
            handleAbout
          )}

          <Footer />
        </ScrollView>
      </ResponsiveLayout>

      <TVConfirmModal
        visible={Boolean(pendingDeletePlaylist)}
        title="Delete Playlist?"
        message={`Remove "${pendingDeletePlaylist?.name || "this playlist"}" and its channels from DoggyTV?`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onCancel={() => setPendingDeletePlaylist(null)}
        onConfirm={() => {
          if (pendingDeletePlaylist) {
            removePlaylist(pendingDeletePlaylist.id);
          }
          setPendingDeletePlaylist(null);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  section: {
    marginBottom: 14,
    paddingHorizontal: 14,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 6,
  },
  settingItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
  },
  settingContent: {
    flexDirection: "row",
    alignItems: "center",
  },
  settingIcon: {
    marginRight: 12,
  },
  settingText: {
    fontSize: 16,
  },
  addButton: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
  },
  addButtonText: {
    fontSize: 14,
    fontWeight: "700",
    marginLeft: 4,
  },
  emptyPlaylists: {
    padding: 16,
    borderRadius: 12,
    alignItems: "center",
  },
  emptyPlaylistsText: {
    fontSize: 14,
    textAlign: "center",
  },
  playlistItem: {
    borderRadius: 12,
    marginBottom: 12,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  lastItem: {
    marginBottom: 0,
  },
  playlistInfo: {
    flex: 1,
    marginRight: 12,
  },
  playlistName: {
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 4,
  },
  playlistUrl: {
    fontSize: 14,
    marginBottom: 4,
  },
  playlistStats: {
    fontSize: 14,
  },
  playlistActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  playlistAction: {
    padding: 8,
    borderRadius: 10,
  },
  menuButton: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginHorizontal: 14,
    marginBottom: 8,
    borderRadius: 10,
  },
  menuContent: {
    flexDirection: "row",
    alignItems: "center",
  },
});
