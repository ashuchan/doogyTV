import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { ChevronLeft, ChevronRight, Minus, Plus, Search, X } from "lucide-react-native";
import { useTheme } from "@/context/theme-context";
import { Channel } from "@/types/channel";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useEpgStore } from "@/store/epg-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { TVFocusable } from "@/components/TVFocusable";
import { TVModalContainer } from "@/components/TVModalContainer";
import { pickContrastText } from "@/components/TVConfirmModal";
import { tvMemory } from "@/modules/tv-memory";
import type {
  EpgChannelOverrideItem,
  EpgSourceChannelItem,
  EpgSourceItem,
} from "@/modules/tv-memory/src/types";
import {
  EPG_TIME_SHIFT_STEP_MIN,
  MAX_EPG_TIME_SHIFT_MIN,
  epgService,
  formatTimeOffset,
} from "@/services/epg-service";
import { getFontSize, isGoogleTV, isTVDevice } from "@/utils/tv-utils";

export const EPG_MAPPING_SCOPE_ID = "epg-mapping";
const PICKER_ROW_HEIGHT = 38;
const PICKER_LIMIT = 30;
const SEARCH_DEBOUNCE_MS = 250;

type MappingFocus =
  | "source-prev"
  | "source-next"
  | "search-input"
  | { kind: "channel"; index: number }
  | "shift-minus"
  | "shift-plus"
  | "save"
  | "clear-override"
  | "cancel";

export interface EpgMappingModalProps {
  visible: boolean;
  channel: Channel | null;
  onClose: () => void;
  onSaved?: (channel: Channel) => void;
}

export function EpgMappingModal({
  visible,
  channel,
  onClose,
  onSaved,
}: EpgMappingModalProps) {
  const { colors } = useTheme();
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const isTV = isTVDevice() || isGoogleTV();
  const isOpen = visible && Boolean(channel);

  const [sources, setSources] = useState<EpgSourceItem[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>("");
  const [existingOverride, setExistingOverride] = useState<EpgChannelOverrideItem | null>(null);
  const [selectedXmltvId, setSelectedXmltvId] = useState<string>("");
  const [query, setQuery] = useState<string>("");
  const [pickerChannels, setPickerChannels] = useState<EpgSourceChannelItem[]>([]);
  const [timeShiftMin, setTimeShiftMin] = useState<number>(0);
  const [loadingInit, setLoadingInit] = useState<boolean>(false);
  const [loadingChannels, setLoadingChannels] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [focusSlot, setFocusSlot] = useState<MappingFocus>("search-input");

  const inputRef = useRef<TextInput>(null);
  const pickerListRef = useRef<FlatList<EpgSourceChannelItem>>(null);
  const initReqIdRef = useRef(0);
  const searchReqIdRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSearchTimer = useCallback(() => {
    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isTV) return undefined;
    const sub = Keyboard.addListener("keyboardDidHide", () => {
      inputRef.current?.blur();
    });
    return () => {
      sub.remove();
    };
  }, [isTV]);

  useEffect(() => {
    return () => {
      clearSearchTimer();
      initReqIdRef.current += 1;
      searchReqIdRef.current += 1;
    };
  }, [clearSearchTimer]);

  useEffect(() => {
    if (!isOpen || !channel) return undefined;

    pushFocusScope(EPG_MAPPING_SCOPE_ID);
    const reqId = ++initReqIdRef.current;
    searchReqIdRef.current += 1;
    clearSearchTimer();

    setSources([]);
    setSelectedSourceId("");
    setExistingOverride(null);
    setSelectedXmltvId("");
    setQuery("");
    setPickerChannels([]);
    setTimeShiftMin(0);
    setErrorMessage(null);
    setSaving(false);
    setFocusSlot("search-input");
    setLoadingInit(true);

    Promise.all([
      tvMemory.epgGetSources().catch(() => [] as EpgSourceItem[]),
      epgService.getChannelOverride(channel.id).catch(() => null),
    ])
      .then(([loadedSources, override]) => {
        if (reqId !== initReqIdRef.current) return;
        const safeSources = Array.isArray(loadedSources) ? loadedSources : [];
        setSources(safeSources);
        setExistingOverride(override);

        const overrideMatches = Boolean(
          override && safeSources.some((s) => s.id === override.sourceId)
        );
        if (override) {
          setTimeShiftMin(
            Math.max(-MAX_EPG_TIME_SHIFT_MIN, Math.min(MAX_EPG_TIME_SHIFT_MIN, override.timeShiftMin))
          );
          if (overrideMatches) {
            setSelectedXmltvId(override.xmltvId);
          }
        }

        const firstEnabled = safeSources.find((s) => s.enabled);
        const defaultSourceId = overrideMatches
          ? override!.sourceId
          : firstEnabled?.id ?? safeSources[0]?.id ?? "";

        setSelectedSourceId(defaultSourceId);
        if (safeSources.length === 0) {
          setFocusSlot("cancel");
        }
      })
      .finally(() => {
        if (reqId === initReqIdRef.current) {
          setLoadingInit(false);
        }
      });

    return () => {
      initReqIdRef.current += 1;
      searchReqIdRef.current += 1;
      clearSearchTimer();
      popFocusScope(EPG_MAPPING_SCOPE_ID);
    };
  }, [isOpen, channel?.id, pushFocusScope, popFocusScope, clearSearchTimer]);

  useEffect(() => {
    if (!isOpen || !selectedSourceId) {
      setPickerChannels([]);
      setLoadingChannels(false);
      return undefined;
    }

    const reqId = ++searchReqIdRef.current;
    clearSearchTimer();
    setLoadingChannels(true);

    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      epgService
        .searchSourceChannels(selectedSourceId, query, PICKER_LIMIT)
        .then((items) => {
          if (reqId !== searchReqIdRef.current) return;
          setPickerChannels(Array.isArray(items) ? items : []);
        })
        .catch(() => {
          if (reqId !== searchReqIdRef.current) return;
          setPickerChannels([]);
        })
        .finally(() => {
          if (reqId === searchReqIdRef.current) {
            setLoadingChannels(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearSearchTimer();
    };
  }, [isOpen, selectedSourceId, query, clearSearchTimer]);

  useEffect(() => {
    if (typeof focusSlot === "object" && focusSlot.kind === "channel") {
      if (focusSlot.index >= pickerChannels.length) {
        setFocusSlot(
          pickerChannels.length > 0
            ? { kind: "channel", index: pickerChannels.length - 1 }
            : "search-input"
        );
      }
    }
  }, [pickerChannels.length, focusSlot]);

  const activeSourceIndex = useMemo(
    () => sources.findIndex((s) => s.id === selectedSourceId),
    [sources, selectedSourceId]
  );
  const activeSource = activeSourceIndex >= 0 ? sources[activeSourceIndex] : null;
  const canCycleSources = sources.length > 1;
  const canSave =
    !saving &&
    sources.length > 0 &&
    Boolean(selectedSourceId) &&
    Boolean(selectedXmltvId.trim());

  const footerSlots = useMemo<Array<"save" | "clear-override" | "cancel">>(
    () => [
      ...(sources.length > 0 && canSave ? (["save"] as const) : []),
      ...(existingOverride ? (["clear-override"] as const) : []),
      "cancel",
    ],
    [sources.length, canSave, existingOverride]
  );

  const cycleSource = useCallback(
    (delta: number) => {
      if (sources.length <= 1) return;
      const base = activeSourceIndex >= 0 ? activeSourceIndex : 0;
      const nextIdx = (base + delta + sources.length) % sources.length;
      const next = sources[nextIdx];
      if (!next || next.id === selectedSourceId) return;
      searchReqIdRef.current += 1;
      clearSearchTimer();
      setSelectedSourceId(next.id);
      setPickerChannels([]);
      setQuery("");
      setErrorMessage(null);
      if (existingOverride && existingOverride.sourceId === next.id) {
        setSelectedXmltvId(existingOverride.xmltvId);
      } else {
        setSelectedXmltvId("");
      }
    },
    [sources, activeSourceIndex, selectedSourceId, existingOverride, clearSearchTimer]
  );

  const adjustShift = useCallback((delta: number) => {
    setTimeShiftMin((prev) =>
      Math.max(-MAX_EPG_TIME_SHIFT_MIN, Math.min(MAX_EPG_TIME_SHIFT_MIN, prev + delta))
    );
  }, []);

  const handleSave = useCallback(async () => {
    if (!channel || !canSave) return;
    setSaving(true);
    setErrorMessage(null);
    try {
      const ok = await epgService.setChannelOverride(
        channel.id,
        selectedSourceId,
        selectedXmltvId.trim(),
        timeShiftMin
      );
      if (!ok) {
        setErrorMessage("Could not save TV guide match. Verify the EPG source is still available.");
        return;
      }
      useEpgStore.getState().invalidateChannel(channel.id);
      onSaved?.(channel);
      onClose();
    } catch {
      setErrorMessage("Could not save TV guide match.");
    } finally {
      setSaving(false);
    }
  }, [channel, canSave, selectedSourceId, selectedXmltvId, timeShiftMin, onSaved, onClose]);

  const handleClearOverride = useCallback(async () => {
    if (!channel || saving || !existingOverride) return;
    setSaving(true);
    setErrorMessage(null);
    try {
      const ok = await epgService.clearChannelOverride(channel.id);
      if (!ok) {
        setErrorMessage("Could not clear existing override.");
        return;
      }
      useEpgStore.getState().invalidateChannel(channel.id);
      onSaved?.(channel);
      onClose();
    } catch {
      setErrorMessage("Could not clear existing override.");
    } finally {
      setSaving(false);
    }
  }, [channel, saving, existingOverride, onSaved, onClose]);

  const scrollPickerTo = useCallback((index: number) => {
    if (!pickerListRef.current) return;
    try {
      pickerListRef.current.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
    } catch {
      // Ignore unmeasured scroll race
    }
  }, []);

  const isRemoteActive = isOpen && topScope === EPG_MAPPING_SCOPE_ID;

  useTVRemoteControl({
    active: isRemoteActive,
    onUp: () => {
      if (focusSlot === "search-input") {
        if (canCycleSources) setFocusSlot("source-next");
      } else if (typeof focusSlot === "object" && focusSlot.kind === "channel") {
        if (focusSlot.index > 0) {
          const next = focusSlot.index - 1;
          setFocusSlot({ kind: "channel", index: next });
          scrollPickerTo(next);
        } else {
          setFocusSlot("search-input");
        }
      } else if (focusSlot === "shift-minus" || focusSlot === "shift-plus") {
        if (pickerChannels.length > 0) {
          const last = pickerChannels.length - 1;
          setFocusSlot({ kind: "channel", index: last });
          scrollPickerTo(last);
        } else {
          setFocusSlot("search-input");
        }
      } else if (focusSlot === "save" || focusSlot === "clear-override" || focusSlot === "cancel") {
        if (sources.length > 0) {
          setFocusSlot("shift-plus");
        }
      }
    },
    onDown: () => {
      if (focusSlot === "source-prev" || focusSlot === "source-next") {
        setFocusSlot("search-input");
      } else if (focusSlot === "search-input") {
        inputRef.current?.blur();
        Keyboard.dismiss();
        if (pickerChannels.length > 0) {
          setFocusSlot({ kind: "channel", index: 0 });
          scrollPickerTo(0);
        } else {
          setFocusSlot("shift-plus");
        }
      } else if (typeof focusSlot === "object" && focusSlot.kind === "channel") {
        if (focusSlot.index + 1 < pickerChannels.length) {
          const next = focusSlot.index + 1;
          setFocusSlot({ kind: "channel", index: next });
          scrollPickerTo(next);
        } else {
          setFocusSlot("shift-plus");
        }
      } else if (focusSlot === "shift-minus" || focusSlot === "shift-plus") {
        setFocusSlot(footerSlots[0]);
      }
    },
    onLeft: () => {
      if (focusSlot === "source-next") {
        setFocusSlot("source-prev");
      } else if (focusSlot === "shift-plus") {
        setFocusSlot("shift-minus");
      } else if (focusSlot === "save" || focusSlot === "clear-override" || focusSlot === "cancel") {
        const idx = footerSlots.indexOf(focusSlot);
        if (idx > 0) setFocusSlot(footerSlots[idx - 1]);
      }
    },
    onRight: () => {
      if (focusSlot === "source-prev") {
        setFocusSlot("source-next");
      } else if (focusSlot === "shift-minus") {
        setFocusSlot("shift-plus");
      } else if (focusSlot === "save" || focusSlot === "clear-override" || focusSlot === "cancel") {
        const idx = footerSlots.indexOf(focusSlot);
        if (idx >= 0 && idx + 1 < footerSlots.length) setFocusSlot(footerSlots[idx + 1]);
      }
    },
    onSelect: () => {
      if (focusSlot === "source-prev") {
        cycleSource(-1);
      } else if (focusSlot === "source-next") {
        cycleSource(1);
      } else if (focusSlot === "search-input") {
        inputRef.current?.focus();
      } else if (typeof focusSlot === "object" && focusSlot.kind === "channel") {
        const picked = pickerChannels[focusSlot.index];
        if (picked) {
          setSelectedXmltvId(picked.xmltvId);
          setErrorMessage(null);
        }
      } else if (focusSlot === "shift-minus") {
        adjustShift(-EPG_TIME_SHIFT_STEP_MIN);
      } else if (focusSlot === "shift-plus") {
        adjustShift(EPG_TIME_SHIFT_STEP_MIN);
      } else if (focusSlot === "save") {
        void handleSave();
      } else if (focusSlot === "clear-override") {
        void handleClearOverride();
      } else if (focusSlot === "cancel") {
        onClose();
      }
    },
    onBack: onClose,
  });

  const renderChannelItem = useCallback(
    ({ item, index }: { item: EpgSourceChannelItem; index: number }) => {
      const isSelected = item.xmltvId === selectedXmltvId;
      const isFocused =
        isRemoteActive &&
        typeof focusSlot === "object" &&
        focusSlot.kind === "channel" &&
        focusSlot.index === index;

      return (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: isSelected }}
          testID={`epg-picker-row-${index}`}
          onPress={() => {
            setSelectedXmltvId(item.xmltvId);
            setFocusSlot({ kind: "channel", index });
            setErrorMessage(null);
          }}
          style={[
            styles.pickerRow,
            {
              backgroundColor: isSelected
                ? colors.surfaceElevated || "#2C3040"
                : colors.surface || colors.card,
              borderColor: isFocused
                ? colors.primary
                : isSelected
                  ? colors.accent || colors.primary
                  : "transparent",
            },
          ]}
        >
          <Text
            style={[styles.pickerRowTitle, { color: colors.text }]}
            numberOfLines={1}
          >
            {item.displayName}
          </Text>
          <Text
            style={[styles.pickerRowId, { color: colors.textSecondary }]}
            numberOfLines={1}
          >
            {item.xmltvId}
          </Text>
        </Pressable>
      );
    },
    [colors, selectedXmltvId, isRemoteActive, focusSlot]
  );

  const getItemLayout = useCallback(
    (_: ArrayLike<EpgSourceChannelItem> | null | undefined, index: number) => ({
      length: PICKER_ROW_HEIGHT,
      offset: PICKER_ROW_HEIGHT * index,
      index,
    }),
    []
  );

  if (!isOpen || !channel) return null;

  const primaryBg = colors.primary || "#F2B94B";
  const primaryFg = pickContrastText(primaryBg, colors.textInverted || "#101116");
  const dangerBg = colors.error || "#F07178";
  const dangerFg = pickContrastText(dangerBg, "#12131C");
  const surfaceBg = colors.surface || colors.card || "#1A1C24";
  const pickerMaxHeight = isTV ? 140 : 220;

  const renderFooterButton = (
    slot: "save" | "clear-override" | "cancel",
    label: string,
    onPress: () => void,
    bg: string,
    fg: string,
    disabled: boolean,
    testID: string
  ) => {
    const focused = isRemoteActive && focusSlot === slot;
    if (isTV) {
      return (
        <TVFocusable
          key={slot}
          testID={testID}
          isSpatialFocused={focused}
          disabled={disabled}
          style={[
            styles.actionBtn,
            { backgroundColor: bg, opacity: disabled ? 0.5 : 1 },
          ]}
          focusedStyle={{ borderColor: colors.text }}
          onPress={onPress}
        >
          <Text style={[styles.actionBtnText, { color: fg }]} numberOfLines={1}>
            {label}
          </Text>
        </TVFocusable>
      );
    }

    return (
      <Pressable
        key={slot}
        testID={testID}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={[
          styles.actionBtn,
          { backgroundColor: bg, opacity: disabled ? 0.5 : 1 },
        ]}
      >
        <Text style={[styles.actionBtnText, { color: fg }]} numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <TVModalContainer visible={visible}>
      <View style={styles.overlay}>
        <Pressable
          accessible={false}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View
          accessibilityViewIsModal={true}
          testID="epg-mapping-modal"
          style={[
            styles.dialog,
            {
              backgroundColor: colors.background || "#101116",
              borderColor: colors.border,
            },
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerTextWrap}>
              <Text
                style={[
                  styles.title,
                  { color: colors.text, fontSize: isTV ? getFontSize(17) : 17 },
                ]}
                numberOfLines={1}
              >
                Fix TV Guide Match / Time Offset
              </Text>
              <Text
                style={[styles.subtitle, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {channel.name}
                {selectedXmltvId ? ` • Matched: ${selectedXmltvId}` : ""}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close TV Guide Match"
              onPress={onClose}
              style={styles.closeIconBtn}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>

          {loadingInit ? (
            <View style={styles.centeredBox}>
              <ActivityIndicator size="small" color={colors.primary} />
            </View>
          ) : sources.length === 0 ? (
            <View style={styles.emptyBox} testID="epg-mapping-no-sources">
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                No EPG sources configured
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                Add an XMLTV source in Settings &gt; EPG Sources before setting a manual guide match.
              </Text>
            </View>
          ) : (
            <>
              <View style={styles.sourceRow}>
                {canCycleSources && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Previous EPG source"
                    testID="epg-source-prev"
                    onPress={() => cycleSource(-1)}
                    style={[
                      styles.iconStepBtn,
                      {
                        backgroundColor: surfaceBg,
                        borderColor:
                          isRemoteActive && focusSlot === "source-prev"
                            ? colors.primary
                            : colors.border,
                      },
                    ]}
                  >
                    <ChevronLeft size={18} color={colors.text} />
                  </Pressable>
                )}
                <View style={[styles.sourceInfo, { backgroundColor: surfaceBg }]}>
                  <View style={styles.sourceNameRow}>
                    <Text
                      style={[styles.sourceName, { color: colors.text }]}
                      numberOfLines={1}
                    >
                      {activeSource?.name || "EPG Source"}
                    </Text>
                    {activeSource && !activeSource.enabled && (
                      <View
                        style={[
                          styles.disabledBadge,
                          { backgroundColor: dangerBg },
                        ]}
                      >
                        <Text style={[styles.disabledBadgeText, { color: dangerFg }]}>
                          Disabled
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text
                    style={[styles.sourceUrl, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {activeSource?.urlDisplay || ""}
                  </Text>
                </View>
                {canCycleSources && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Next EPG source"
                    testID="epg-source-next"
                    onPress={() => cycleSource(1)}
                    style={[
                      styles.iconStepBtn,
                      {
                        backgroundColor: surfaceBg,
                        borderColor:
                          isRemoteActive && focusSlot === "source-next"
                            ? colors.primary
                            : colors.border,
                      },
                    ]}
                  >
                    <ChevronRight size={18} color={colors.text} />
                  </Pressable>
                )}
              </View>

              <View
                style={[
                  styles.searchRow,
                  {
                    backgroundColor: surfaceBg,
                    borderColor:
                      isRemoteActive && focusSlot === "search-input"
                        ? colors.primary
                        : colors.border,
                  },
                ]}
              >
                <Search size={16} color={colors.textSecondary} />
                <TextInput
                  ref={inputRef}
                  testID="epg-mapping-search-input"
                  style={[styles.searchInput, { color: colors.text }]}
                  placeholder="Filter XMLTV channels by name or ID..."
                  placeholderTextColor={colors.textSecondary}
                  value={query}
                  onChangeText={setQuery}
                  autoCapitalize="none"
                  keyboardType="default"
                  returnKeyType="search"
                  enterKeyHint="search"
                  disableFullscreenUI={true}
                  blurOnSubmit={true}
                  submitBehavior="blurAndSubmit"
                  onFocus={() => setFocusSlot("search-input")}
                />
                {loadingChannels && (
                  <ActivityIndicator size="small" color={colors.primary} />
                )}
              </View>

              <View style={[styles.pickerContainer, { maxHeight: pickerMaxHeight }]}>
                <FlatList
                  ref={pickerListRef}
                  data={pickerChannels}
                  keyExtractor={(item) => `${item.sourceId}:${item.epgChannelPk}`}
                  renderItem={renderChannelItem}
                  getItemLayout={getItemLayout}
                  initialNumToRender={8}
                  maxToRenderPerBatch={8}
                  windowSize={3}
                  removeClippedSubviews={false}
                  onScrollToIndexFailed={() => {}}
                  ListEmptyComponent={
                    !loadingChannels ? (
                      <Text
                        style={[styles.pickerEmpty, { color: colors.textSecondary }]}
                        testID="epg-picker-empty"
                      >
                        No XMLTV channels match this filter.
                      </Text>
                    ) : null
                  }
                />
              </View>

              <View style={styles.shiftRow}>
                <Text style={[styles.shiftLabel, { color: colors.text }]}>
                  Time Offset
                </Text>
                <View style={styles.shiftControls}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Decrease offset by 30 minutes"
                    testID="epg-shift-minus"
                    onPress={() => adjustShift(-EPG_TIME_SHIFT_STEP_MIN)}
                    style={[
                      styles.shiftBtn,
                      {
                        backgroundColor: surfaceBg,
                        borderColor:
                          isRemoteActive && focusSlot === "shift-minus"
                            ? colors.primary
                            : colors.border,
                      },
                    ]}
                  >
                    <Minus size={16} color={colors.text} />
                    <Text style={[styles.shiftBtnText, { color: colors.text }]}>30m</Text>
                  </Pressable>
                  <Text
                    testID="epg-shift-value"
                    style={[styles.shiftValue, { color: colors.primary }]}
                  >
                    {formatTimeOffset(timeShiftMin)}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Increase offset by 30 minutes"
                    testID="epg-shift-plus"
                    onPress={() => adjustShift(EPG_TIME_SHIFT_STEP_MIN)}
                    style={[
                      styles.shiftBtn,
                      {
                        backgroundColor: surfaceBg,
                        borderColor:
                          isRemoteActive && focusSlot === "shift-plus"
                            ? colors.primary
                            : colors.border,
                      },
                    ]}
                  >
                    <Plus size={16} color={colors.text} />
                    <Text style={[styles.shiftBtnText, { color: colors.text }]}>30m</Text>
                  </Pressable>
                </View>
              </View>
            </>
          )}

          {errorMessage && (
            <Text
              testID="epg-mapping-error"
              style={[styles.errorText, { color: dangerBg }]}
              numberOfLines={2}
            >
              {errorMessage}
            </Text>
          )}

          <View style={styles.footer}>
            {sources.length > 0 &&
              renderFooterButton(
                "save",
                saving ? "Saving..." : "Save",
                () => {
                  void handleSave();
                },
                primaryBg,
                primaryFg,
                !canSave,
                "epg-mapping-save"
              )}
            {existingOverride &&
              renderFooterButton(
                "clear-override",
                "Clear Override",
                () => {
                  void handleClearOverride();
                },
                dangerBg,
                dangerFg,
                saving,
                "epg-mapping-clear"
              )}
            {renderFooterButton(
              "cancel",
              "Cancel",
              onClose,
              surfaceBg,
              colors.text,
              false,
              "epg-mapping-cancel"
            )}
          </View>
        </View>
      </View>
    </TVModalContainer>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(10, 11, 16, 0.78)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  dialog: {
    width: "100%",
    maxWidth: 560,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  headerTextWrap: {
    flex: 1,
  },
  title: {
    fontWeight: "700",
    fontSize: 17,
  },
  subtitle: {
    fontSize: 14,
    marginTop: 2,
  },
  closeIconBtn: {
    padding: 4,
  },
  centeredBox: {
    height: 120,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyBox: {
    paddingVertical: 18,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  emptyDesc: {
    fontSize: 14,
    lineHeight: 20,
  },
  sourceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  iconStepBtn: {
    width: 36,
    height: 44,
    borderRadius: 8,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  sourceInfo: {
    flex: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  sourceNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sourceName: {
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  disabledBadge: {
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  disabledBadgeText: {
    fontSize: 14,
    fontWeight: "700",
  },
  sourceUrl: {
    fontSize: 14,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 2,
    paddingHorizontal: 10,
    height: 40,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    height: 36,
  },
  pickerContainer: {
    width: "100%",
  },
  pickerRow: {
    height: PICKER_ROW_HEIGHT,
    borderRadius: 6,
    borderWidth: 2,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  pickerRowTitle: {
    fontSize: 14,
    fontWeight: "600",
    flex: 1,
  },
  pickerRowId: {
    fontSize: 14,
    maxWidth: "42%",
  },
  pickerEmpty: {
    fontSize: 14,
    paddingVertical: 12,
    textAlign: "center",
  },
  shiftRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  shiftLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
  shiftControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  shiftBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 2,
  },
  shiftBtnText: {
    fontSize: 14,
    fontWeight: "600",
  },
  shiftValue: {
    fontSize: 15,
    fontWeight: "700",
    minWidth: 56,
    textAlign: "center",
  },
  errorText: {
    fontSize: 14,
    fontWeight: "600",
  },
  footer: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 2,
  },
  actionBtn: {
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  actionBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
});

export default EpgMappingModal;
