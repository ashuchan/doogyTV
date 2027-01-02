import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Tv2,
} from "lucide-react-native";
import { useTheme } from "@/context/theme-context";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { TVFocusable } from "@/components/TVFocusable";
import { TVConfirmModal } from "@/components/TVConfirmModal";
import { TVModalContainer } from "@/components/TVModalContainer";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";
import { Footer } from "@/components/Footer";
import { tvMemory } from "@/modules/tv-memory";
import type { EpgSourceItem } from "@/modules/tv-memory/src/types";
import { epgService } from "@/services/epg-service";
import {
  getFontSize,
  getSpacing,
  isGoogleTV,
  isLargeScreen,
  isTVDevice,
} from "@/utils/tv-utils";

type EpgSyncMode = "off" | "manual" | "auto";

const QUARANTINE_FAILURE_THRESHOLD = 5;

export function isEpgSourceQuarantined(
  src: Pick<EpgSourceItem, "status" | "consecutiveFailures"> | undefined
): boolean {
  return (
    src?.status === "quarantined" ||
    (src?.consecutiveFailures ?? 0) >= QUARANTINE_FAILURE_THRESHOLD
  );
}

export function isEpgSourceSynced(
  src: Pick<EpgSourceItem, "status" | "lastSyncedMs" | "consecutiveFailures">
): boolean {
  return (
    src.status === "synced" ||
    (src.status === "idle" && src.lastSyncedMs > 0 && src.consecutiveFailures === 0)
  );
}

export default function EpgSourcesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const isScreenFocused = useIsFocused();
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();

  const [sources, setSources] = useState<EpgSourceItem[]>([]);
  const [epgMode, setEpgMode] = useState<EpgSyncMode>("auto");
  const [loading, setLoading] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Add Source Modal state
  const [addModalVisible, setAddModalVisible] = useState(false);

  useEffect(() => {
    if (addModalVisible) {
      pushFocusScope("epg-add-modal");
      return () => {
        popFocusScope("epg-add-modal");
      };
    }
  }, [addModalVisible, pushFocusScope, popFocusScope]);

  const [inputUrl, setInputUrl] = useState("");
  const [validating, setValidating] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const urlInputRef = useRef<TextInput>(null);

  // Confirm modals
  const [lanConfirmVisible, setLanConfirmVisible] = useState(false);
  const [pendingLanUrl, setPendingLanUrl] = useState("");
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);
  const [pendingDeleteSource, setPendingDeleteSource] = useState<EpgSourceItem | null>(null);

  // TV Navigation state
  // Section IDs:
  // 0: Mode selection (subIdx: 0=off, 1=manual, 2=auto)
  // 1: Actions row (subIdx: 0=refresh-all, 1=add-source)
  // 2..N: Source items (subIdx: 0=toggle, 1=priority-up, 2=priority-down, 3=reset-quarantine (if quar), 4=delete)
  const [focusSection, setFocusSection] = useState(1);
  const [focusSubIdx, setFocusSubIdx] = useState(0);

  const loadData = useCallback(async () => {
    try {
      const [srcList, mode] = await Promise.all([
        tvMemory.epgGetSources(),
        tvMemory.epgGetMode(),
      ]);
      setSources(srcList || []);
      if (mode === "off" || mode === "manual" || mode === "auto") {
        setEpgMode(mode);
      }
    } catch (err) {
      console.warn("[EpgSources] Failed to load sources:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isScreenFocused) {
      loadData();
    }
  }, [isScreenFocused, loadData]);

  const handleModeChange = async (newMode: EpgSyncMode) => {
    setEpgMode(newMode);
    try {
      await tvMemory.epgSetMode(newMode);
    } catch (err) {
      console.error("[EpgSources] Failed to set mode:", err);
    }
  };

  const handleSyncAll = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    setSyncMessage(null);
    try {
      const results = await epgService.syncAll(true);
      const totalPrograms = results.reduce((acc, r) => acc + (r.programCount || 0), 0);
      setSyncMessage(`Sync complete: ${totalPrograms} programs indexed`);
      await loadData();
    } catch (err: any) {
      setSyncMessage(err?.message || "Sync failed");
    } finally {
      setSyncingAll(false);
    }
  };

  const handleOpenAddModal = () => {
    setInputUrl("");
    setInputError(null);
    setAddModalVisible(true);
  };

  const handleValidateAndAdd = async () => {
    const rawUrl = inputUrl.trim();
    if (!rawUrl) {
      setInputError("Please enter an XMLTV or GZ URL");
      return;
    }
    setValidating(true);
    setInputError(null);

    try {
      const validation = await tvMemory.epgValidateSourceUrl(rawUrl, false);
      if (!validation.valid) {
        if (validation.isLan) {
          // Private LAN detected: open confirmation modal
          setPendingLanUrl(rawUrl);
          setAddModalVisible(false);
          setLanConfirmVisible(true);
          return;
        }
        setInputError(validation.errorMessage || "Invalid URL. Ensure it starts with http:// or https://");
        return;
      }

      await tvMemory.epgAddSource("XMLTV Guide", rawUrl, false);
      setAddModalVisible(false);
      setInputUrl("");
      await loadData();
    } catch (err: any) {
      setInputError(err?.message || "Failed to add source");
    } finally {
      setValidating(false);
    }
  };

  const handleConfirmLanSource = async () => {
    setLanConfirmVisible(false);
    try {
      await tvMemory.epgAddSource("LAN XMLTV Guide", pendingLanUrl, true);
      setPendingLanUrl("");
      await loadData();
    } catch (err) {
      Alert.alert("Error", "Failed to add local LAN source");
    }
  };

  const handleToggleSource = async (source: EpgSourceItem) => {
    try {
      await tvMemory.epgSetSourceEnabled(source.id, !source.enabled);
      await loadData();
    } catch (err) {
      console.error("Failed to toggle source:", err);
    }
  };

  const handleChangePriority = async (source: EpgSourceItem, delta: number) => {
    const nextPriority = Math.max(1, Math.min(999, source.priority + delta));
    try {
      await tvMemory.epgSetSourcePriority(source.id, nextPriority);
      await loadData();
    } catch (err) {
      console.error("Failed to set priority:", err);
    }
  };

  const handleResetQuarantine = async (source: EpgSourceItem) => {
    try {
      await tvMemory.epgResetSourceQuarantine(source.id);
      await loadData();
    } catch (err) {
      console.error("Failed to reset quarantine:", err);
    }
  };

  const handleDeleteSource = (source: EpgSourceItem) => {
    setPendingDeleteSource(source);
    setDeleteConfirmVisible(true);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDeleteSource) return;
    try {
      await tvMemory.epgDeleteSource(pendingDeleteSource.id);
      setPendingDeleteSource(null);
      setDeleteConfirmVisible(false);
      await loadData();
    } catch (err) {
      Alert.alert("Error", "Failed to delete source");
    }
  };

  // TV navigation limits
  const maxSection = 2 + sources.length - 1;

  useTVRemoteControl({
    active:
      isTV &&
      isScreenFocused &&
      focusScopeStackLength === 0 &&
      !addModalVisible &&
      !lanConfirmVisible &&
      !deleteConfirmVisible,
    onUp: () => {
      setFocusSection((prev) => {
        const next = Math.max(0, prev - 1);
        setFocusSubIdx(0);
        return next;
      });
    },
    onDown: () => {
      setFocusSection((prev) => {
        const next = Math.min(maxSection, prev + 1);
        setFocusSubIdx(0);
        return next;
      });
    },
    onLeft: () => {
      setFocusSubIdx((prev) => Math.max(0, prev - 1));
    },
    onRight: () => {
      setFocusSubIdx((prev) => {
        if (focusSection === 0) return Math.min(2, prev + 1);
        if (focusSection === 1) return Math.min(1, prev + 1);
        const sourceIdx = focusSection - 2;
        const source = sources[sourceIdx];
        const isQuar = isEpgSourceQuarantined(source);
        const maxSub = isQuar ? 4 : 3;
        return Math.min(maxSub, prev + 1);
      });
    },
    onSelect: () => {
      if (focusSection === 0) {
        const modes: EpgSyncMode[] = ["off", "manual", "auto"];
        handleModeChange(modes[focusSubIdx] || "auto");
      } else if (focusSection === 1) {
        if (focusSubIdx === 0) handleSyncAll();
        else handleOpenAddModal();
      } else {
        const sourceIdx = focusSection - 2;
        const source = sources[sourceIdx];
        if (!source) return;
        const isQuar = isEpgSourceQuarantined(source);

        if (focusSubIdx === 0) {
          handleToggleSource(source);
        } else if (focusSubIdx === 1) {
          handleChangePriority(source, 10);
        } else if (focusSubIdx === 2) {
          handleChangePriority(source, -10);
        } else if (isQuar && focusSubIdx === 3) {
          handleResetQuarantine(source);
        } else {
          handleDeleteSource(source);
        }
      }
    },
    onBack: () => {
      router.back();
    },
  });

  const formatLastSync = (epochMs: number) => {
    if (!epochMs) return "Never synced";
    const d = new Date(epochMs);
    return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  };

  return (
    <ResponsiveLayout>
      <ScrollView
        style={[styles.container, { backgroundColor: colors.background }]}
        contentContainerStyle={styles.contentContainer}
      >
        {/* Header */}
        <View style={styles.headerRow}>
          <Pressable
            testID="back-button"
            style={[styles.backButton, { backgroundColor: colors.card }]}
            onPress={() => router.back()}
          >
            <ArrowLeft size={20} color={colors.text} />
          </Pressable>
          <View style={{ marginLeft: 12 }}>
            <Text style={[styles.screenTitle, { color: colors.text }]}>EPG Sources</Text>
            <Text style={[styles.screenSubtitle, { color: colors.textSecondary }]}>
              Manage XMLTV guide feeds, synchronization schedule, and source priorities
            </Text>
          </View>
        </View>

        {/* Sync Mode Selection */}
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <Text style={[styles.cardTitle, { color: colors.text }]}>Sync Mode</Text>
          <Text style={[styles.cardSubtitle, { color: colors.textSecondary }]}>
            Auto syncs every 4h opportunistically when idle. Manual requires explicit refresh. Off disables matching.
          </Text>

          <View style={styles.modeRow}>
            {(["off", "manual", "auto"] as EpgSyncMode[]).map((mode, idx) => {
              const isSelected = epgMode === mode;
              const isSpatial = isTV && focusSection === 0 && focusSubIdx === idx;
              return (
                <TVFocusable
                  key={mode}
                  testID={`mode-button-${mode}`}
                  isSpatialFocused={isSpatial}
                  style={[
                    styles.modeButton,
                    {
                      backgroundColor: isSelected ? colors.primary : colors.background,
                      borderColor: isSelected ? colors.primary : colors.border,
                    },
                  ]}
                  onPress={() => handleModeChange(mode)}
                >
                  <Text
                    style={[
                      styles.modeButtonText,
                      { color: isSelected ? colors.textInverted || "#12131C" : colors.text },
                    ]}
                  >
                    {mode.toUpperCase()}
                  </Text>
                </TVFocusable>
              );
            })}
          </View>
        </View>

        {/* Controls: Refresh All & Add Guide */}
        <View style={styles.actionRow}>
          <TVFocusable
            testID="refresh-all-button"
            isSpatialFocused={isTV && focusSection === 1 && focusSubIdx === 0}
            style={[
              styles.primaryButton,
              { backgroundColor: colors.primary, opacity: syncingAll ? 0.7 : 1 },
            ]}
            onPress={handleSyncAll}
          >
            {syncingAll ? (
              <ActivityIndicator size="small" color={colors.textInverted || "#12131C"} />
            ) : (
              <RefreshCw size={18} color={colors.textInverted || "#12131C"} />
            )}
            <Text
              style={[
                styles.primaryButtonText,
                { color: colors.textInverted || "#12131C", marginLeft: 8 },
              ]}
            >
              {syncingAll ? "Syncing Guides..." : "Refresh All Guides"}
            </Text>
          </TVFocusable>

          <TVFocusable
            testID="add-guide-button"
            isSpatialFocused={isTV && focusSection === 1 && focusSubIdx === 1}
            style={[styles.secondaryButton, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={handleOpenAddModal}
          >
            <Plus size={18} color={colors.text} />
            <Text style={[styles.secondaryButtonText, { color: colors.text, marginLeft: 8 }]}>
              Add XMLTV Guide
            </Text>
          </TVFocusable>
        </View>

        {syncMessage && (
          <View style={[styles.syncMessageBanner, { backgroundColor: colors.card }]}>
            <Text style={[styles.syncMessageText, { color: colors.info }]}>{syncMessage}</Text>
          </View>
        )}

        {/* Sources List */}
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Configured XMLTV Sources ({sources.length})
          </Text>
        </View>

        {loading ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 24 }} />
        ) : sources.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card }]}>
            <Tv2 size={40} color={colors.textSecondary} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>No XMLTV Sources Configured</Text>
            <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
              M3U playlists with x-tvg-url automatically appear here, or you can add custom XMLTV (.xml / .xml.gz) URLs above.
            </Text>
          </View>
        ) : (
          sources.map((src, srcIdx) => {
            const sectionIdx = 2 + srcIdx;
            const isQuarantined = isEpgSourceQuarantined(src);
            const isSynced = isEpgSourceSynced(src);

            return (
              <View
                key={src.id}
                testID={`source-row-${src.id}`}
                style={[
                  styles.sourceCard,
                  {
                    backgroundColor: colors.card,
                    borderColor: isQuarantined ? "#E74C3C" : colors.border,
                  },
                ]}
              >
                <View style={styles.sourceHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.sourceName, { color: colors.text }]} numberOfLines={1}>
                      {src.name || src.urlDisplay || "XMLTV Guide Feed"}
                    </Text>
                    <Text style={[styles.sourceMeta, { color: colors.textSecondary }]}>
                      {src.urlDisplay && src.name ? `${src.urlDisplay} • ` : ""}Priority: {src.priority} • Origin: {src.origin} • {formatLastSync(src.lastSyncedMs)}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.statusBadge,
                      {
                        backgroundColor:
                          isQuarantined
                            ? "rgba(231, 76, 60, 0.2)"
                            : isSynced
                            ? "rgba(46, 204, 113, 0.2)"
                            : "rgba(242, 185, 75, 0.2)",
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusBadgeText,
                        {
                          color:
                            isQuarantined
                              ? "#E74C3C"
                              : isSynced
                              ? "#2ECC71"
                              : "#F2B94B",
                        },
                      ]}
                    >
                      {isQuarantined ? "QUARANTINED" : isSynced ? "SYNCED" : src.status.toUpperCase()}
                    </Text>
                  </View>
                </View>

                {isQuarantined && (
                  <View style={styles.quarantineAlert}>
                    <ShieldAlert size={16} color="#E74C3C" />
                    <Text style={styles.quarantineAlertText}>
                      Feed quarantined after repeated failures. Sync backoff active.
                    </Text>
                  </View>
                )}

                {/* Source Stats */}
                <View style={styles.sourceStatsRow}>
                  <Text style={[styles.statItem, { color: colors.textSecondary }]}>
                    Matched Channels: <Text style={{ color: colors.text }}>{src.matchedChannels}</Text>
                  </Text>
                  <Text style={[styles.statItem, { color: colors.textSecondary }]}>
                    Programs: <Text style={{ color: colors.text }}>{src.programCount}</Text>
                  </Text>
                </View>

                {/* Source Actions Row */}
                <View style={styles.sourceActionsRow}>
                  <TVFocusable
                    testID={`toggle-source-${src.id}`}
                    isSpatialFocused={isTV && focusSection === sectionIdx && focusSubIdx === 0}
                    style={[
                      styles.sourceActionButton,
                      {
                        backgroundColor: src.enabled ? "rgba(46, 204, 113, 0.15)" : "rgba(255, 255, 255, 0.05)",
                      },
                    ]}
                    onPress={() => handleToggleSource(src)}
                  >
                    <Text
                      style={{
                        color: src.enabled ? "#2ECC71" : colors.textSecondary,
                        fontSize: 14,
                        fontWeight: "600",
                      }}
                    >
                      {src.enabled ? "Enabled" : "Disabled"}
                    </Text>
                  </TVFocusable>

                  <TVFocusable
                    testID={`priority-up-${src.id}`}
                    isSpatialFocused={isTV && focusSection === sectionIdx && focusSubIdx === 1}
                    style={[styles.sourceIconActionButton, { backgroundColor: "rgba(255, 255, 255, 0.05)" }]}
                    onPress={() => handleChangePriority(src, 10)}
                  >
                    <ArrowUp size={16} color={colors.text} />
                  </TVFocusable>

                  <TVFocusable
                    testID={`priority-down-${src.id}`}
                    isSpatialFocused={isTV && focusSection === sectionIdx && focusSubIdx === 2}
                    style={[styles.sourceIconActionButton, { backgroundColor: "rgba(255, 255, 255, 0.05)" }]}
                    onPress={() => handleChangePriority(src, -10)}
                  >
                    <ArrowDown size={16} color={colors.text} />
                  </TVFocusable>

                  {isQuarantined && (
                    <TVFocusable
                      testID={`reset-quarantine-${src.id}`}
                      isSpatialFocused={isTV && focusSection === sectionIdx && focusSubIdx === 3}
                      style={[
                        styles.sourceActionButton,
                        { backgroundColor: "rgba(231, 76, 60, 0.15)", borderColor: "#E74C3C" },
                      ]}
                      onPress={() => handleResetQuarantine(src)}
                    >
                      <Text style={{ color: "#E74C3C", fontSize: 14, fontWeight: "600" }}>
                        Reset Quarantine
                      </Text>
                    </TVFocusable>
                  )}

                  <TVFocusable
                    testID={`delete-source-${src.id}`}
                    isSpatialFocused={
                      isTV &&
                      focusSection === sectionIdx &&
                      focusSubIdx === (isQuarantined ? 4 : 3)
                    }
                    style={[
                      styles.sourceIconActionButton,
                      { backgroundColor: "rgba(231, 76, 60, 0.15)" },
                    ]}
                    onPress={() => handleDeleteSource(src)}
                  >
                    <Trash2 size={16} color="#E74C3C" />
                  </TVFocusable>
                </View>
              </View>
            );
          })
        )}

        <Footer />
      </ScrollView>

      {/* Add Source Modal */}
      <TVModalContainer visible={addModalVisible}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: colors.card }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>Add XMLTV Guide Feed</Text>
            <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
              Enter a direct HTTP/HTTPS URL to an XMLTV file (.xml or compressed .xml.gz).
            </Text>

            <TextInput
              ref={urlInputRef}
              testID="add-source-input-url"
              style={[
                styles.modalInput,
                {
                  color: colors.text,
                  backgroundColor: colors.background,
                  borderColor: inputError ? "#E74C3C" : colors.border,
                },
              ]}
              placeholder="https://example.com/epg.xml.gz"
              placeholderTextColor={colors.textSecondary}
              value={inputUrl}
              onChangeText={(t) => {
                setInputUrl(t);
                if (inputError) setInputError(null);
              }}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={true}
              keyboardType="url"
              disableFullscreenUI={true}
              blurOnSubmit={true}
              onSubmitEditing={() => {
                urlInputRef.current?.blur();
                Keyboard.dismiss();
              }}
            />

            {inputError && (
              <Text style={styles.modalErrorText}>{inputError}</Text>
            )}

            <View style={styles.modalButtonsRow}>
              <Pressable
                testID="modal-cancel-button"
                style={[styles.modalButton, { backgroundColor: colors.background }]}
                onPress={() => setAddModalVisible(false)}
              >
                <Text style={[styles.modalButtonText, { color: colors.text }]}>Cancel</Text>
              </Pressable>

              <Pressable
                testID="modal-submit-button"
                style={[
                  styles.modalButton,
                  { backgroundColor: colors.primary, opacity: validating ? 0.7 : 1 },
                ]}
                onPress={handleValidateAndAdd}
                disabled={validating}
              >
                {validating ? (
                  <ActivityIndicator size="small" color={colors.textInverted || "#12131C"} />
                ) : (
                  <Text style={[styles.modalButtonText, { color: colors.textInverted || "#12131C" }]}>
                    Add Guide
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </TVModalContainer>

      {/* LAN Confirmation Modal */}
      <TVConfirmModal
        visible={lanConfirmVisible}
        title="Private Network Access"
        message={`This XMLTV URL is hosted on a private local network (${pendingLanUrl.slice(0, 48)}...). Enable private LAN access for this guide source?`}
        confirmLabel="Allow LAN Source"
        cancelLabel="Cancel"
        variant="primary"
        onConfirm={handleConfirmLanSource}
        onCancel={() => {
          setLanConfirmVisible(false);
          setPendingLanUrl("");
        }}
      />

      {/* Delete Confirmation Modal */}
      <TVConfirmModal
        visible={deleteConfirmVisible}
        title="Delete Guide Source"
        message={`Are you sure you want to delete this XMLTV source? All cached programs for this source will be removed.`}
        confirmLabel="Delete"
        cancelLabel="Keep"
        variant="danger"
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          setDeleteConfirmVisible(false);
          setPendingDeleteSource(null);
        }}
      />
    </ResponsiveLayout>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    padding: 16,
    paddingBottom: 40,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 20,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  screenTitle: {
    fontSize: 22,
    fontWeight: "700",
  },
  screenSubtitle: {
    fontSize: 14,
    marginTop: 2,
  },
  card: {
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: "600",
    marginBottom: 4,
  },
  cardSubtitle: {
    fontSize: 14,
    lineHeight: 18,
    marginBottom: 14,
  },
  modeRow: {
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
    fontWeight: "700",
  },
  actionRow: {
    flexDirection: "row",
    gap: 12,
    marginBottom: 16,
  },
  primaryButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 10,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: "700",
  },
  secondaryButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: "600",
  },
  syncMessageBanner: {
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
  },
  syncMessageText: {
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
  },
  sectionHeader: {
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
  },
  emptyCard: {
    borderRadius: 12,
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "600",
    marginTop: 12,
    marginBottom: 4,
  },
  emptySubtitle: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 18,
  },
  sourceCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,
  },
  sourceHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 10,
  },
  sourceName: {
    fontSize: 15,
    fontWeight: "600",
    marginBottom: 2,
  },
  sourceMeta: {
    fontSize: 14,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    marginLeft: 8,
  },
  statusBadgeText: {
    fontSize: 14,
    fontWeight: "700",
  },
  quarantineAlert: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(231, 76, 60, 0.1)",
    padding: 8,
    borderRadius: 6,
    marginBottom: 10,
    gap: 6,
  },
  quarantineAlertText: {
    color: "#E74C3C",
    fontSize: 14,
    flex: 1,
  },
  sourceStatsRow: {
    flexDirection: "row",
    gap: 16,
    marginBottom: 12,
  },
  statItem: {
    fontSize: 14,
  },
  sourceActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sourceActionButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "transparent",
  },
  sourceIconActionButton: {
    width: 32,
    height: 32,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.7)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalCard: {
    width: "100%",
    maxWidth: 480,
    borderRadius: 14,
    padding: 20,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
    marginBottom: 6,
  },
  modalSubtitle: {
    fontSize: 14,
    lineHeight: 18,
    marginBottom: 16,
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    marginBottom: 10,
  },
  modalErrorText: {
    color: "#E74C3C",
    fontSize: 14,
    marginBottom: 12,
  },
  modalButtonsRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
    marginTop: 6,
  },
  modalButton: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 90,
  },
  modalButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
});
