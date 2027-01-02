import React, { useState, useMemo, useRef, useEffect } from "react";
import { StyleSheet, View, Text, ScrollView, Switch, Pressable, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, DEFAULT_DEMO_PLAYLIST } from "@/store/playlist-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { getJioTVAdapter } from "@/services/jiotv-adapter";
import {
  Plus,
  Moon,
  Sun,
  Trash2,
  RefreshCw,
  Info,
  ChevronRight,
  Clock,
  Tv2,
  LogIn,
  LogOut,
  ShieldAlert,
  Activity,
} from "lucide-react-native";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";
import { TVConfirmModal } from "@/components/TVConfirmModal";
import { JioTVLoginModal } from "@/components/JioTVLoginModal";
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
  const setActiveSource = useTVNavigationStore((s) => s.setActiveSource);
  const activeSource = useTVNavigationStore((s) => s.activeSource);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const jioEnabled = useJioTVStore((s) => s.enabled);
  const jioAuthState = useJioTVStore((s) => s.authState);
  const jioMaskedMobile = useJioTVStore((s) => s.maskedMobile);
  const jioQuarantined = useJioTVStore((s) => s.quarantined);
  const jioForceWidevineL3 = useJioTVStore((s) => s.forceWidevineL3);
  const jioIsLowRam = useJioTVStore((s) => s.isLowRamDevice);
  const jioPreviewEnabled = useJioTVStore((s) => s.previewEnabled);
  const jioSyncing = useJioTVStore((s) => s.syncing);
  const jioSetEnabled = useJioTVStore((s) => s.setEnabled);
  const jioSetPreviewEnabled = useJioTVStore((s) => s.setPreviewEnabled);
  const jioRefreshStatus = useJioTVStore((s) => s.refreshStatus);
  const jioSyncCatalog = useJioTVStore((s) => s.syncCatalog);
  const jioResetDrmPreference = useJioTVStore((s) => s.resetDrmPreference);
  const jioResetQuarantine = useJioTVStore((s) => s.resetQuarantine);
  const isScreenFocused = useIsFocused();

  const isDarkMode = theme === "dark";
  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const scrollViewRef = useRef<ScrollView>(null);
  const [focusedRow, setFocusedRow] = useState(0);
  const [focusedCol, setFocusedCol] = useState(0);
  const [pendingDeletePlaylist, setPendingDeletePlaylist] = useState<Playlist | null>(null);
  const [jioLoginVisible, setJioLoginVisible] = useState(false);
  const [signOutConfirmVisible, setSignOutConfirmVisible] = useState(false);
  const [diagEventCount, setDiagEventCount] = useState<number | null>(null);

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);

  const refreshDiagnostics = () => {
    getJioTVAdapter()
      .getDiagnostics()
      .then((snap) => setDiagEventCount(snap.events.length))
      .catch(() => setDiagEventCount(0));
  };

  useEffect(() => {
    if (isScreenFocused && jioEnabled) {
      jioRefreshStatus();
      refreshDiagnostics();
    }
  }, [isScreenFocused, jioEnabled, jioRefreshStatus]);

  const handleAddPlaylist = () => router.push("/settings/add-playlist");
  const handleAbout = () => router.push("/settings/about");
  const handleUpdateSettings = () => router.push("/settings/update-settings");
  const handleMemoryInspector = () => router.push("/settings/memory-inspector");
  const handleEpgSources = () => router.push("/settings/epg-sources");

  const handleRestoreDefaultPlaylist = () => {
    resetToDefaultPlaylist();
    fetchPlaylists(DEFAULT_DEMO_PLAYLIST.id);
  };

  const handleToggleJioTV = () => {
    if (jioEnabled) {
      jioSetEnabled(false);
      if (activeSource === "jiotv") {
        setActiveSource("iptv");
      }
    } else {
      jioSetEnabled(true);
      jioRefreshStatus();
      refreshDiagnostics();
    }
  };

  const handleToggleJioPreview = () => {
    if (jioIsLowRam) return;
    jioSetPreviewEnabled(!jioPreviewEnabled);
  };

  const jioAccountStatusText =
    jioAuthState === "LOGGED_IN"
      ? `Signed in: ${jioMaskedMobile || "+91 ••••••"}`
      : jioAuthState === "REAUTH_REQUIRED"
      ? "Session expired — sign in again"
      : jioAuthState === "VAULT_UNAVAILABLE"
      ? "Secure storage unavailable"
      : "Not signed in";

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
    rows.push({ actions: [{ id: "memory-inspector", onPress: handleMemoryInspector }] });
    rows.push({ actions: [{ id: "epg-sources", onPress: handleEpgSources }] });

    // Append JioTV Mode rows strictly AFTER About & Memory Inspector so existing row indices stay intact
    rows.push({ actions: [{ id: "jiotv-toggle", onPress: handleToggleJioTV }] });
    if (jioEnabled) {
      rows.push({
        actions: [
          {
            id: "jiotv-auth",
            onPress: () =>
              jioAuthState === "LOGGED_IN"
                ? setSignOutConfirmVisible(true)
                : setJioLoginVisible(true),
          },
        ],
      });
      rows.push({
        actions: [{ id: "jiotv-sync", onPress: () => !jioSyncing && jioSyncCatalog() }],
      });
      rows.push({
        actions: [{ id: "jiotv-preview", onPress: handleToggleJioPreview }],
      });
      if (jioForceWidevineL3) {
        rows.push({
          actions: [{ id: "jiotv-reset-drm", onPress: () => jioResetDrmPreference() }],
        });
      }
      if (jioQuarantined) {
        rows.push({
          actions: [{ id: "jiotv-reset-quarantine", onPress: () => jioResetQuarantine() }],
        });
      }
      rows.push({
        actions: [{ id: "jiotv-diagnostics", onPress: refreshDiagnostics }],
      });
    }
    return rows;
  }, [
    safePlaylists,
    loading,
    toggleTheme,
    resetToDefaultPlaylist,
    fetchPlaylists,
    jioEnabled,
    jioAuthState,
    jioSyncing,
    jioIsLowRam,
    jioPreviewEnabled,
    jioForceWidevineL3,
    jioQuarantined,
    activeSource,
    jioSetEnabled,
    jioSetPreviewEnabled,
    jioSyncCatalog,
    jioResetDrmPreference,
    jioResetQuarantine,
    jioRefreshStatus,
    setActiveSource,
  ]);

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
    topScope === undefined &&
    !pendingDeletePlaylist &&
    !jioLoginVisible &&
    !signOutConfirmVisible;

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
    onPress: () => void,
    subtitle?: string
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
            <View style={{ marginLeft: 10, flexShrink: 1 }}>
              <Text
                style={[
                  styles.settingText,
                  {
                    color: colors.text,
                    fontSize: getFontSize(15),
                  },
                ]}
              >
                {text}
              </Text>
              {subtitle ? (
                <Text
                  style={{
                    color: colors.textSecondary,
                    fontSize: getFontSize(12),
                    marginTop: 2,
                  }}
                  numberOfLines={1}
                >
                  {subtitle}
                </Text>
              ) : null}
            </View>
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
          <View style={{ marginLeft: 10, flexShrink: 1 }}>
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
            {subtitle ? (
              <Text
                style={{
                  color: colors.textSecondary,
                  fontSize: isLarge ? 14 : 12,
                  marginTop: 2,
                }}
                numberOfLines={1}
              >
                {subtitle}
              </Text>
            ) : null}
          </View>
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
                          accessibilityLabel={
                            loading
                              ? `Refreshing playlist ${playlist.name || "Unnamed"}`
                              : `Refresh playlist ${playlist.name || "Unnamed"}`
                          }
                          style={[styles.playlistAction, { padding: 8 }]}
                          focusedStyle={{
                            borderColor: colors.primary,
                            backgroundColor: "rgba(224, 161, 56, 0.16)",
                          }}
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
                          accessibilityLabel={`Delete playlist ${playlist.name || "Unnamed"}`}
                          style={[styles.playlistAction, { padding: 8 }]}
                          focusedStyle={{
                            borderColor: colors.primary,
                            backgroundColor: "rgba(232, 110, 110, 0.16)",
                          }}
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
                        accessibilityRole="button"
                        accessibilityLabel={
                          loading
                            ? `Refreshing playlist ${playlist.name || "Unnamed"}`
                            : `Refresh playlist ${playlist.name || "Unnamed"}`
                        }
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
                        accessibilityRole="button"
                        accessibilityLabel={`Delete playlist ${playlist.name || "Unnamed"}`}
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

          {renderMenuButton(
            "memory-inspector",
            <Activity size={isTV || isLarge ? 22 : 20} color={colors.text} style={styles.settingIcon} />,
            "Memory & Cache Inspector",
            handleMemoryInspector
          )}

          {renderMenuButton(
            "epg-sources",
            <Tv2 size={isTV || isLarge ? 22 : 20} color={colors.text} style={styles.settingIcon} />,
            "EPG Sources",
            handleEpgSources,
            "XMLTV guides & sync status"
          )}

          {/* JioTV Mode Section (placed after About to preserve existing D-pad row indices) */}
          <View
            style={[
              styles.section,
              { marginTop: isTV ? 14 : 18 },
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
              JioTV Mode
            </Text>

            <Text
              style={[
                styles.jioDisclosureText,
                {
                  color: colors.textSecondary,
                  fontSize: isTV ? getFontSize(14) : 14,
                },
              ]}
            >
              Unofficial JioTV integration using your own Jio mobile OTP on any Indian network. Subject to JioTV terms; credentials stay encrypted on this device.
            </Text>

            {isTV ? (
              <TVFocusable
                testID="jiotv-toggle-row"
                isSpatialFocused={isFocusedId("jiotv-toggle")}
                style={[
                  styles.settingItem,
                  { backgroundColor: colors.card, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 8 },
                ]}
                onPress={handleToggleJioTV}
              >
                <View style={styles.settingContent}>
                  <Tv2 size={20} color={colors.primary} style={styles.settingIcon} />
                  <Text style={[styles.settingText, { color: colors.text, fontSize: getFontSize(15) }]}>
                    Enable JioTV Mode: {jioEnabled ? "On" : "Off"}
                  </Text>
                </View>
              </TVFocusable>
            ) : (
              <View
                style={[
                  styles.settingItem,
                  { backgroundColor: colors.card, padding: isLarge ? 20 : 16, marginBottom: 8 },
                ]}
              >
                <View style={styles.settingContent}>
                  <Tv2 size={isLarge ? 24 : 20} color={colors.primary} style={styles.settingIcon} />
                  <Text style={[styles.settingText, { color: colors.text, fontSize: isLarge ? 18 : 16 }]}>
                    Enable JioTV Mode
                  </Text>
                </View>
                <Switch
                  value={jioEnabled}
                  onValueChange={handleToggleJioTV}
                  trackColor={{ false: colors.border, true: colors.primary }}
                  thumbColor={colors.white}
                />
              </View>
            )}

            {jioEnabled && (
              <>
                <View
                  style={[
                    styles.settingItem,
                    { backgroundColor: colors.card, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 8 },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.jioStatusLabel, { color: colors.textSecondary, fontSize: 14 }]}>
                      Account Status
                    </Text>
                    <Text
                      testID="jiotv-account-status"
                      style={[styles.settingText, { color: colors.text, fontSize: isTV ? getFontSize(15) : 15, fontWeight: "600" }]}
                    >
                      {jioAccountStatusText}
                    </Text>
                  </View>
                  {isTV ? (
                    <TVFocusable
                      testID="jiotv-auth-btn"
                      isSpatialFocused={isFocusedId("jiotv-auth")}
                      style={[
                        styles.addButton,
                        {
                          backgroundColor: jioAuthState === "LOGGED_IN" ? colors.error : colors.primary,
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                        },
                      ]}
                      focusedStyle={{ borderColor: colors.text }}
                      onPress={() =>
                        jioAuthState === "LOGGED_IN"
                          ? setSignOutConfirmVisible(true)
                          : setJioLoginVisible(true)
                      }
                    >
                      {jioAuthState === "LOGGED_IN" ? (
                        <LogOut size={16} color={colors.textInverted || "#12131C"} />
                      ) : (
                        <LogIn size={16} color={colors.textInverted || "#12131C"} />
                      )}
                      <Text style={[styles.addButtonText, { color: colors.textInverted || "#12131C", marginLeft: 6 }]}>
                        {jioAuthState === "LOGGED_IN" ? "Sign Out" : "Sign In"}
                      </Text>
                    </TVFocusable>
                  ) : (
                    <Pressable
                      testID="jiotv-auth-btn"
                      style={[
                        styles.addButton,
                        {
                          backgroundColor: jioAuthState === "LOGGED_IN" ? colors.error : colors.primary,
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                        },
                      ]}
                      onPress={() =>
                        jioAuthState === "LOGGED_IN"
                          ? setSignOutConfirmVisible(true)
                          : setJioLoginVisible(true)
                      }
                    >
                      <Text style={[styles.addButtonText, { color: colors.textInverted || "#12131C" }]}>
                        {jioAuthState === "LOGGED_IN" ? "Sign Out" : "Sign In"}
                      </Text>
                    </Pressable>
                  )}
                </View>

                {renderMenuButton(
                  "jiotv-sync",
                  <RefreshCw size={20} color={colors.primary} style={styles.settingIcon} />,
                  jioSyncing ? "Syncing JioTV Channels..." : "Sync Channels",
                  () => {
                    if (!jioSyncing) {
                      jioSyncCatalog();
                    }
                  }
                )}

                {isTV ? (
                  <TVFocusable
                    testID="jiotv-preview-row"
                    isSpatialFocused={isFocusedId("jiotv-preview")}
                    style={[
                      styles.settingItem,
                      {
                        backgroundColor: colors.card,
                        paddingVertical: 10,
                        paddingHorizontal: 14,
                        marginBottom: 8,
                        opacity: jioIsLowRam ? 0.6 : 1,
                      },
                    ]}
                    onPress={handleToggleJioPreview}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.settingText, { color: colors.text, fontSize: getFontSize(15) }]}>
                        Browse Preview: {jioIsLowRam ? "Unavailable" : jioPreviewEnabled ? "On" : "Off"}
                      </Text>
                      {jioIsLowRam && (
                        <Text style={{ color: colors.textSecondary, fontSize: 14, marginTop: 2 }}>
                          Disabled on low-RAM TV devices to save memory
                        </Text>
                      )}
                    </View>
                  </TVFocusable>
                ) : (
                  <View
                    style={[
                      styles.settingItem,
                      { backgroundColor: colors.card, padding: isLarge ? 20 : 16, marginBottom: 8 },
                    ]}
                  >
                    <View style={{ flex: 1, marginRight: 8 }}>
                      <Text style={[styles.settingText, { color: colors.text, fontSize: isLarge ? 18 : 16 }]}>
                        Browse Preview
                      </Text>
                      {jioIsLowRam && (
                        <Text style={{ color: colors.textSecondary, fontSize: 14, marginTop: 2 }}>
                          Disabled on low-RAM TV devices
                        </Text>
                      )}
                    </View>
                    <Switch
                      value={!jioIsLowRam && jioPreviewEnabled}
                      disabled={jioIsLowRam}
                      onValueChange={handleToggleJioPreview}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor={colors.white}
                    />
                  </View>
                )}

                {jioForceWidevineL3 &&
                  renderMenuButton(
                    "jiotv-reset-drm",
                    <ShieldAlert size={20} color={colors.primary} style={styles.settingIcon} />,
                    "Reset DRM Preference",
                    () => {
                      jioResetDrmPreference();
                    }
                  )}

                {jioQuarantined &&
                  renderMenuButton(
                    "jiotv-reset-quarantine",
                    <ShieldAlert size={20} color={colors.error} style={styles.settingIcon} />,
                    "Reset Quarantine",
                    () => {
                      jioResetQuarantine();
                    }
                  )}

                {renderMenuButton(
                  "jiotv-diagnostics",
                  <Activity size={20} color={colors.textSecondary} style={styles.settingIcon} />,
                  `Diagnostics (${diagEventCount ?? 0} events)`,
                  refreshDiagnostics
                )}
              </>
            )}
          </View>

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

      <TVConfirmModal
        visible={signOutConfirmVisible}
        title="Sign Out of JioTV?"
        message="This clears your encrypted session and cached catalog. Your favorites and custom groups are kept."
        confirmLabel="Sign Out"
        cancelLabel="Cancel"
        variant="danger"
        onCancel={() => setSignOutConfirmVisible(false)}
        onConfirm={() => {
          setSignOutConfirmVisible(false);
          useJioTVStore.getState().logout();
        }}
      />

      <JioTVLoginModal
        visible={jioLoginVisible}
        onSuccess={() => {
          setJioLoginVisible(false);
          jioRefreshStatus();
          refreshDiagnostics();
        }}
        onCancel={() => setJioLoginVisible(false)}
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
  jioDisclosureText: {
    fontSize: 14,
    lineHeight: 19,
    marginBottom: 10,
  },
  jioStatusLabel: {
    fontSize: 14,
    marginBottom: 2,
  },
});
