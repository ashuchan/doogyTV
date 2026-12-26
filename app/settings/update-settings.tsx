import React, { useState, useEffect } from "react";
import { StyleSheet, View, Text, Pressable, ActivityIndicator, ScrollView } from "react-native";
import { useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { useTheme } from "@/context/theme-context";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import {
  getUpdateInterval,
  setUpdateInterval,
  UPDATE_INTERVALS,
  performUpdate,
  getLastUpdateTime,
} from "@/utils/background-fetch";
import { RefreshCw, Check } from "lucide-react-native";
import { Footer } from "@/components/Footer";
import { isTVDevice, isGoogleTV, isLargeScreen, getFontSize, getSpacing } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { ResponsiveLayout } from "@/components/ResponsiveLayout";

export default function UpdateSettingsScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const [selectedInterval, setSelectedInterval] = useState<number | null>(null);
  const [lastUpdateTime, setLastUpdateTime] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateSuccess, setUpdateSuccess] = useState<boolean | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const inverted = colors.textInverted || "#12131C";
  const updateButtonIdx = UPDATE_INTERVALS.length;

  useEffect(() => {
    const loadSettings = async () => {
      setLoading(true);
      const interval = await getUpdateInterval();
      const lastUpdate = await getLastUpdateTime();
      setSelectedInterval(interval);
      setLastUpdateTime(lastUpdate);
      setLoading(false);
    };

    loadSettings();
  }, []);

  const handleIntervalSelect = async (value: number) => {
    setSelectedInterval(value);
    await setUpdateInterval(value);
  };

  const handleManualUpdate = async () => {
    setUpdating(true);
    setUpdateSuccess(null);

    try {
      const success = await performUpdate();
      setUpdateSuccess(success);

      if (success) {
        const lastUpdate = await getLastUpdateTime();
        setLastUpdateTime(lastUpdate);
      }
    } catch (error) {
      console.error("Manual update failed:", error);
      setUpdateSuccess(false);
    } finally {
      setUpdating(false);
    }
  };

  useTVRemoteControl({
    active: isTV && isScreenFocused && !loading && focusScopeStackLength === 0,
    onUp: () => setFocusIdx((i) => Math.max(0, i - 1)),
    onDown: () => setFocusIdx((i) => Math.min(updateButtonIdx, i + 1)),
    onSelect: () => {
      if (focusIdx < UPDATE_INTERVALS.length) {
        handleIntervalSelect(UPDATE_INTERVALS[focusIdx].value);
      } else if (!updating) {
        handleManualUpdate();
      }
    },
    onBack: () => router.back(),
  });

  const formatLastUpdateTime = () => {
    if (!lastUpdateTime) return "Never";
    return new Date(lastUpdateTime).toLocaleString();
  };

  const renderIntervalOption = (interval: { label: string; value: number }, index: number) => {
    const isSelected = selectedInterval === interval.value;

    if (isTV) {
      return (
        <TVFocusable
          key={interval.value}
          isSpatialFocused={focusIdx === index}
          style={[
            styles.intervalOption,
            {
              backgroundColor: colors.card,
              padding: getSpacing(14),
            },
            isSelected && { borderColor: colors.primary },
          ]}
          focusedStyle={{ borderColor: colors.primary }}
          onPress={() => handleIntervalSelect(interval.value)}
        >
          <Text
            style={[
              styles.intervalLabel,
              {
                color: colors.text,
                fontSize: getFontSize(16),
              },
            ]}
          >
            {interval.label}
          </Text>
          {isSelected && <Check size={22} color={colors.primary} />}
        </TVFocusable>
      );
    }

    return (
      <Pressable
        key={interval.value}
        style={[
          styles.intervalOption,
          {
            backgroundColor: colors.card,
            padding: isLarge ? 16 : 12,
          },
          isSelected && { borderColor: colors.primary, borderWidth: 2 },
        ]}
        onPress={() => handleIntervalSelect(interval.value)}
      >
        <Text
          style={[
            styles.intervalLabel,
            {
              color: colors.text,
              fontSize: isLarge ? 18 : 16,
            },
          ]}
        >
          {interval.label}
        </Text>
        {isSelected && <Check size={isLarge ? 24 : 20} color={colors.primary} />}
      </Pressable>
    );
  };

  const renderUpdateButton = () => {
    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={focusIdx === updateButtonIdx}
          style={[
            styles.updateButton,
            {
              backgroundColor: colors.primary,
              padding: getSpacing(14),
            },
          ]}
          focusedStyle={{ borderColor: colors.text }}
          onPress={handleManualUpdate}
          disabled={updating}
        >
          {updating ? (
            <ActivityIndicator size="small" color={inverted} />
          ) : (
            <>
              <RefreshCw size={22} color={inverted} style={styles.buttonIcon} />
              <Text
                style={[
                  styles.updateButtonText,
                  {
                    color: inverted,
                    fontSize: getFontSize(16),
                  },
                ]}
              >
                Update Now
              </Text>
            </>
          )}
        </TVFocusable>
      );
    }

    return (
      <Pressable
        style={[
          styles.updateButton,
          {
            backgroundColor: colors.primary,
            padding: isLarge ? 16 : 12,
          },
        ]}
        onPress={handleManualUpdate}
        disabled={updating}
      >
        {updating ? (
          <ActivityIndicator size="small" color={inverted} />
        ) : (
          <>
            <RefreshCw size={isLarge ? 24 : 20} color={inverted} style={styles.buttonIcon} />
            <Text
              style={[
                styles.updateButtonText,
                {
                  color: inverted,
                  fontSize: isLarge ? 18 : 16,
                },
              ]}
            >
              Update Now
            </Text>
          </>
        )}
      </Pressable>
    );
  };

  if (loading) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <ScrollView
      style={[
        styles.container,
        {
          backgroundColor: colors.background,
        },
      ]}
      contentContainerStyle={{ padding: isTV || isLarge ? getSpacing(18) : 16 }}
    >
      <ResponsiveLayout includeSidebarOffset={false}>
        <View style={[styles.section, (isTV || isLarge) && { marginBottom: getSpacing(20) }]}>
          <Text
            style={[
              styles.sectionTitle,
              {
                color: colors.text,
                fontSize: isTV || isLarge ? getFontSize(20) : 18,
                marginBottom: 8,
              },
            ]}
          >
            Update Frequency
          </Text>
          <Text
            style={[
              styles.sectionDescription,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(14) : 14,
                marginBottom: 12,
              },
            ]}
          >
            Choose how often the app should check for playlist updates
          </Text>

          {UPDATE_INTERVALS.map((interval, index) => renderIntervalOption(interval, index))}
        </View>

        <View style={styles.section}>
          <Text
            style={[
              styles.sectionTitle,
              {
                color: colors.text,
                fontSize: isTV || isLarge ? getFontSize(20) : 18,
                marginBottom: 8,
              },
            ]}
          >
            Manual Update
          </Text>
          <Text
            style={[
              styles.sectionDescription,
              {
                color: colors.textSecondary,
                fontSize: isTV || isLarge ? getFontSize(14) : 14,
                marginBottom: 12,
              },
            ]}
          >
            Last checked: {formatLastUpdateTime()}
          </Text>

          {renderUpdateButton()}

          {updateSuccess !== null && (
            <Text
              style={[
                styles.updateStatus,
                {
                  color: updateSuccess ? colors.success : colors.error,
                  fontSize: isTV || isLarge ? getFontSize(15) : 14,
                  marginTop: 14,
                },
              ]}
            >
              {updateSuccess
                ? "Playlists updated successfully!"
                : "Failed to update playlists. Please try again."}
            </Text>
          )}
        </View>

        <Footer />
      </ResponsiveLayout>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 8,
  },
  sectionDescription: {
    fontSize: 14,
    marginBottom: 16,
  },
  intervalOption: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 16,
    borderRadius: 12,
    marginBottom: 8,
  },
  intervalLabel: {
    fontSize: 16,
  },
  updateButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
    borderRadius: 12,
    marginTop: 8,
  },
  buttonIcon: {
    marginRight: 8,
  },
  updateButtonText: {
    fontSize: 16,
    fontWeight: "700",
  },
  updateStatus: {
    marginTop: 16,
    fontSize: 14,
    textAlign: "center",
  },
});
