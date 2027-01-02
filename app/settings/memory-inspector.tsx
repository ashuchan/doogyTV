import React, { useState, useEffect, useCallback, useRef } from "react";
import { StyleSheet, View, Text, ScrollView, Pressable, ActivityIndicator } from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import {
  tvMemory,
  GovernorMode,
  PressureTier,
  ProcessMemoryStats,
  TvMemoryDiagnostics,
  MemoryBudget,
} from "@/modules/tv-memory";
import { Activity, Trash2, RefreshCw, ShieldAlert, CheckCircle2, AlertTriangle, ArrowLeft } from "lucide-react-native";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { TVConfirmModal } from "@/components/TVConfirmModal";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";

interface UsageItem {
  key: string;
  label: string;
  usedBytes: number;
  budgetBytes: number;
}

export default function MemoryInspectorScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const isScreenFocused = useIsFocused();
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);

  const [loading, setLoading] = useState(true);
  const [purging, setPurging] = useState(false);
  const [purgeSuccess, setPurgeSuccess] = useState<string | null>(null);
  const [confirmPurgeVisible, setConfirmPurgeVisible] = useState(false);

  const [governorMode, setGovernorMode] = useState<GovernorMode>("enforce");
  const [pressureTier, setPressureTier] = useState<PressureTier>("normal");
  const [stats, setStats] = useState<ProcessMemoryStats | null>(null);
  const [budget, setBudget] = useState<MemoryBudget | null>(null);
  const [diagnostics, setDiagnostics] = useState<TvMemoryDiagnostics | null>(null);

  // Focus navigation coordinates
  // Row 0: Modes (Enforce=0, Observe=1, Off=2)
  // Row 1: Actions (Purge=0, Refresh=1, ClearLog=2)
  // Row 2: Back button
  const [focusedRow, setFocusedRow] = useState(0);
  const [focusedCol, setFocusedCol] = useState(0);

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const scrollViewRef = useRef<ScrollView>(null);
  const actionRowYRef = useRef(0);

  const loadData = useCallback(async () => {
    try {
      const [m, tier, s, b, d] = await Promise.all([
        tvMemory.getGovernorMode(),
        tvMemory.getPressureTier(),
        tvMemory.getProcessMemoryStats(),
        Promise.resolve(tvMemory.getBudget()),
        tvMemory.getDiagnostics(),
      ]);
      setGovernorMode(m);
      setPressureTier(tier);
      setStats(s);
      setBudget(b);
      setDiagnostics(d);
    } catch (e) {
      console.error("Failed to load memory stats:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isScreenFocused) {
      loadData();
    }
  }, [isScreenFocused, loadData]);

  const handleSelectMode = async (mode: GovernorMode) => {
    setGovernorMode(mode);
    await tvMemory.setGovernorMode(mode);
    await loadData();
  };

  const handlePurgeConfirmed = async () => {
    setConfirmPurgeVisible(false);
    setPurging(true);
    setPurgeSuccess(null);
    try {
      const res = await tvMemory.purgeAllCaches();
      const freedMb = (res.bytesFreed / (1024 * 1024)).toFixed(1);
      setPurgeSuccess(`Purged successfully (Freed ${freedMb} MB)`);
      await loadData();
    } catch (err) {
      console.error("Purge caches error:", err);
    } finally {
      setPurging(false);
    }
  };

  const handleClearDiagnostics = async () => {
    await tvMemory.clearDiagnostics();
    await loadData();
  };

  const isNavActive = isTV && isScreenFocused && !loading && !confirmPurgeVisible && focusScopeStackLength === 0;

  useEffect(() => {
    if (!isTV || loading) return;
    if (focusedRow === 0) {
      scrollViewRef.current?.scrollTo({ y: 0, animated: true });
    } else if (focusedRow === 1) {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, actionRowYRef.current - 240),
        animated: true,
      });
    } else if (focusedRow === 2) {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }
  }, [focusedRow, isTV, loading]);

  useTVRemoteControl({
    active: isNavActive,
    onUp: () => {
      setFocusedRow((r) => Math.max(0, r - 1));
      setFocusedCol(0);
    },
    onDown: () => {
      setFocusedRow((r) => Math.min(2, r + 1));
      setFocusedCol(0);
    },
    onLeft: () => {
      setFocusedCol((c) => Math.max(0, c - 1));
    },
    onRight: () => {
      setFocusedCol((c) => {
        if (focusedRow === 0) return Math.min(2, c + 1);
        if (focusedRow === 1) return Math.min(2, c + 1);
        return c;
      });
    },
    onSelect: () => {
      if (focusedRow === 0) {
        const modes: GovernorMode[] = ["enforce", "observe", "off"];
        handleSelectMode(modes[focusedCol] || "enforce");
      } else if (focusedRow === 1) {
        if (focusedCol === 0) {
          setConfirmPurgeVisible(true);
        } else if (focusedCol === 1) {
          loadData();
        } else if (focusedCol === 2) {
          handleClearDiagnostics();
        }
      } else if (focusedRow === 2) {
        router.back();
      }
    },
    onBack: () => router.back(),
  });

  const getTierColor = (tier: PressureTier) => {
    switch (tier) {
      case "normal":
        return colors.success || "#4CAF50";
      case "tight":
        return "#FFB338";
      case "critical":
        return colors.error || "#FF5C5C";
      default:
        return colors.textSecondary;
    }
  };

  const getUsageItems = (): UsageItem[] => {
    if (!stats || !budget) return [];
    return [
      {
        key: "pss",
        label: "Process PSS",
        usedBytes: stats.processPssBytes,
        budgetBytes: budget.processPss.targetMb * 1024 * 1024,
      },
      {
        key: "anon",
        label: "Anon + Swap",
        usedBytes: stats.anonSwapBytes,
        budgetBytes: budget.anonSwap.targetMb * 1024 * 1024,
      },
      {
        key: "graphics",
        label: "Graphics Memory",
        usedBytes: stats.graphicsBytes,
        budgetBytes: budget.graphicsMemory.targetMb * 1024 * 1024,
      },
      {
        key: "glideDisk",
        label: "Glide Disk Cache",
        usedBytes: stats.glideDiskBytes,
        budgetBytes: budget.glideDiskCache.maxMb * 1024 * 1024,
      },
      {
        key: "catalogDb",
        label: "IPTV SQLite Catalog",
        usedBytes: stats.catalogDbBytes,
        budgetBytes: budget.iptvSqliteCatalog.maxMb * 1024 * 1024,
      },
      {
        key: "jioDb",
        label: "JioTV SQLite Catalog",
        usedBytes: stats.jioDbBytes,
        budgetBytes: budget.jiotvSqliteCatalog.maxMb * 1024 * 1024,
      },
      {
        key: "asyncStorage",
        label: "AsyncStorage Preferences",
        usedBytes: stats.asyncStorageBytes,
        budgetBytes: budget.asyncStorage.maxBytes,
      },
      {
        key: "epgDb",
        label: "IPTV EPG SQLite",
        usedBytes: stats.epgDbBytes,
        budgetBytes: budget.iptvEpgSqlite.maxMb * 1024 * 1024,
      },
    ];
  };

  const renderUsageBar = (item: UsageItem) => {
    const ratio = item.budgetBytes > 0 ? item.usedBytes / item.budgetBytes : 0;
    const pct = Math.min(Math.round(ratio * 100), 100);
    const usedMb = (item.usedBytes / (1024 * 1024)).toFixed(1);
    const budgetMb = (item.budgetBytes / (1024 * 1024)).toFixed(1);

    let barColor = colors.success || "#4CAF50";
    if (ratio > 0.9) {
      barColor = colors.error || "#FF5C5C";
    } else if (ratio > 0.75) {
      barColor = "#FFB338";
    }

    return (
      <View key={item.key} style={[styles.usageRow, { backgroundColor: colors.card }]}>
        <View style={styles.usageHeader}>
          <Text style={[styles.usageLabel, { color: colors.text }]}>{item.label}</Text>
          <Text style={[styles.usageStats, { color: colors.textSecondary }]}>
            {usedMb} / {budgetMb} MB ({pct}%)
          </Text>
        </View>
        <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
          <View style={[styles.progressBar, { width: `${pct}%`, backgroundColor: barColor }]} />
        </View>
      </View>
    );
  };

  return (
    <ResponsiveLayout includeSidebarOffset={false}>
      <ScrollView ref={scrollViewRef} style={styles.container} contentContainerStyle={styles.contentContainer}>
        {/* Header with Title and Pressure Tier */}
        <View style={styles.header}>
          <View style={styles.headerTitleRow}>
            <Activity size={24} color={colors.primary} style={styles.headerIcon} />
            <Text style={[styles.headerTitle, { color: colors.text }]}>Memory & Cache Inspector</Text>
          </View>
          <View style={[styles.tierBadge, { backgroundColor: getTierColor(pressureTier) }]}>
            <Text style={[styles.tierBadgeText, { color: colors.textInverted || "#12131C" }]}>
              {pressureTier.toUpperCase()}
            </Text>
          </View>
        </View>

        {loading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Reading memory snapshot...</Text>
          </View>
        ) : (
          <>
            {/* Governor Mode Toggle */}
            <View style={[styles.section, { backgroundColor: colors.card }]}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>TvMemoryGovernor Mode</Text>
              <Text style={[styles.sectionDescription, { color: colors.textSecondary }]}>
                Controls automatic memory trimming across registered subsystems (0 Hz background polling).
              </Text>
              <View style={styles.modeButtonGroup}>
                {(["enforce", "observe", "off"] as GovernorMode[]).map((mode, colIdx) => {
                  const isSelected = governorMode === mode;
                  const isFocused = isTV && focusedRow === 0 && focusedCol === colIdx;
                  return (
                    <TVFocusable
                      key={mode}
                      isSpatialFocused={isFocused}
                      style={[
                        styles.modeButton,
                        { borderColor: isSelected ? colors.primary : colors.border },
                        isSelected && { backgroundColor: "rgba(224, 161, 56, 0.16)" },
                      ]}
                      focusedStyle={{ borderColor: colors.text }}
                      onPress={() => handleSelectMode(mode)}
                    >
                      <Text
                        style={[
                          styles.modeButtonText,
                          { color: isSelected ? colors.primary : colors.text },
                          isSelected && { fontWeight: "bold" },
                        ]}
                      >
                        {mode.toUpperCase()}
                      </Text>
                    </TVFocusable>
                  );
                })}
              </View>
            </View>

            {/* Subsystem Usage Bars */}
            <View style={styles.sectionNoCard}>
              <Text style={[styles.sectionTitle, { color: colors.text, marginBottom: 8 }]}>
                Budget vs. Live Usage
              </Text>
              {getUsageItems().map(renderUsageBar)}
            </View>

            {/* Action Buttons */}
            <View
              style={[styles.actionRow, { marginVertical: 12 }]}
              onLayout={(e) => {
                actionRowYRef.current = e.nativeEvent.layout.y;
              }}
            >
              <TVFocusable
                isSpatialFocused={isTV && focusedRow === 1 && focusedCol === 0}
                style={[styles.actionButton, { backgroundColor: colors.error || "#FF5C5C" }]}
                focusedStyle={{ borderColor: colors.text }}
                onPress={() => setConfirmPurgeVisible(true)}
              >
                <Trash2 size={18} color={colors.textInverted || "#12131C"} />
                <Text style={[styles.actionButtonText, { color: colors.textInverted || "#12131C" }]}>
                  {purging ? "Purging..." : "Purge All Caches"}
                </Text>
              </TVFocusable>

              <TVFocusable
                isSpatialFocused={isTV && focusedRow === 1 && focusedCol === 1}
                style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}
                focusedStyle={{ borderColor: colors.text }}
                onPress={loadData}
              >
                <RefreshCw size={18} color={colors.text} />
                <Text style={[styles.actionButtonText, { color: colors.text }]}>Refresh</Text>
              </TVFocusable>

              <TVFocusable
                isSpatialFocused={isTV && focusedRow === 1 && focusedCol === 2}
                style={[styles.actionButton, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}
                focusedStyle={{ borderColor: colors.text }}
                onPress={handleClearDiagnostics}
              >
                <ShieldAlert size={18} color={colors.textSecondary} />
                <Text style={[styles.actionButtonText, { color: colors.textSecondary }]}>Clear Log</Text>
              </TVFocusable>
            </View>

            {purgeSuccess && (
              <View style={[styles.toastSuccess, { backgroundColor: "rgba(76, 175, 80, 0.16)", borderColor: colors.success || "#4CAF50" }]}>
                <CheckCircle2 size={18} color={colors.success || "#4CAF50"} />
                <Text style={[styles.toastSuccessText, { color: colors.success || "#4CAF50" }]}>{purgeSuccess}</Text>
              </View>
            )}

            {/* 200-Event Ring Viewer */}
            <View style={[styles.section, { backgroundColor: colors.card, marginTop: 14 }]}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>
                Telemetry Ring ({diagnostics?.events.length ?? 0} Events)
              </Text>
              {diagnostics && diagnostics.events.length > 0 ? (
                diagnostics.events.slice(0, 10).map((ev, idx) => (
                  <View key={`${ev.timestampMs}-${idx}`} style={[styles.eventRow, { borderBottomColor: colors.border }]}>
                    <View style={styles.eventRowTop}>
                      <Text style={[styles.eventTime, { color: colors.textSecondary }]}>
                        {new Date(ev.timestampMs).toLocaleTimeString()}
                      </Text>
                      <Text style={[styles.eventType, { color: colors.primary }]}>{ev.eventType}</Text>
                      <Text style={[styles.eventTier, { color: getTierColor(ev.pressureTier) }]}>
                        {ev.pressureTier.toUpperCase()}
                      </Text>
                    </View>
                    <Text style={[styles.eventSummary, { color: colors.text }]} numberOfLines={2}>
                      {ev.actionSummary}
                    </Text>
                  </View>
                ))
              ) : (
                <Text style={[styles.emptyEventsText, { color: colors.textSecondary }]}>
                  No memory trim events recorded yet.
                </Text>
              )}
            </View>

            {/* Back Button */}
            <TVFocusable
              isSpatialFocused={isTV && focusedRow === 2}
              style={[styles.backButton, { backgroundColor: colors.card, borderColor: colors.border }]}
              focusedStyle={{ borderColor: colors.primary }}
              onPress={() => router.back()}
            >
              <ArrowLeft size={18} color={colors.text} />
              <Text style={[styles.backButtonText, { color: colors.text }]}>Return to Settings</Text>
            </TVFocusable>
          </>
        )}

        <Footer />
      </ScrollView>

      {/* Purge Caches Confirmation Modal (Defaults to Cancel index 0) */}
      <TVConfirmModal
        visible={confirmPurgeVisible}
        title="Purge All Caches?"
        message="This immediately clears Glide memory and disk images, evicts cached stream tokens, and executes incremental vacuum across SQLite catalogs. Your playlists, favorites, and settings will remain safe."
        confirmLabel="Purge Caches"
        cancelLabel="Cancel"
        variant="danger"
        onCancel={() => setConfirmPurgeVisible(false)}
        onConfirm={handlePurgeConfirmed}
      />
    </ResponsiveLayout>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerIcon: {
    marginRight: 10,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: "bold",
  },
  tierBadge: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
  },
  tierBadgeText: {
    fontSize: 14,
    fontWeight: "bold",
  },
  loadingContainer: {
    padding: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
  },
  section: {
    padding: 16,
    borderRadius: 12,
    marginBottom: 14,
  },
  sectionNoCard: {
    marginBottom: 14,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "bold",
    marginBottom: 4,
  },
  sectionDescription: {
    fontSize: 14,
    lineHeight: 18,
    marginBottom: 12,
  },
  modeButtonGroup: {
    flexDirection: "row",
    gap: 10,
  },
  modeButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  modeButtonText: {
    fontSize: 14,
  },
  usageRow: {
    padding: 12,
    borderRadius: 10,
    marginBottom: 8,
  },
  usageHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  usageLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
  usageStats: {
    fontSize: 14,
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    overflow: "hidden",
  },
  progressBar: {
    height: "100%",
    borderRadius: 4,
  },
  actionRow: {
    flexDirection: "row",
    gap: 10,
  },
  actionButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    gap: 8,
  },
  actionButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
  toastSuccess: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    gap: 8,
    marginBottom: 10,
  },
  toastSuccessText: {
    fontSize: 14,
    fontWeight: "600",
  },
  eventRow: {
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  eventRowTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 2,
  },
  eventTime: {
    fontSize: 14,
  },
  eventType: {
    fontSize: 14,
    fontWeight: "bold",
  },
  eventTier: {
    fontSize: 14,
    fontWeight: "600",
  },
  eventSummary: {
    fontSize: 14,
  },
  emptyEventsText: {
    fontSize: 14,
    paddingVertical: 12,
    textAlign: "center",
  },
  backButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 10,
    gap: 8,
  },
  backButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
});
