import React, { useRef, useEffect, useState } from "react";
import { View, Text, StyleSheet, Animated, Platform } from "react-native";
import { useTheme } from "@/context/theme-context";
import { TVFocusable } from "@/components/TVFocusable";
import { Home, Tv2, Heart, Settings, Search } from "lucide-react-native";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { JioTVLoginModal } from "@/components/JioTVLoginModal";
import {
  TV_COLORS,
  TV_OVERSCAN_X,
  TV_OVERSCAN_Y,
  TV_SIDEBAR_COLLAPSED_WIDTH,
  TV_SIDEBAR_EXPANDED_WIDTH,
  TV_TYPOGRAPHY,
} from "@/utils/tv-utils";

interface TVTabSidebarProps {
  state: any;
  descriptors: any;
  navigation: any;
}

const COLLAPSED_WIDTH = TV_SIDEBAR_COLLAPSED_WIDTH ?? 96;
const EXPANDED_WIDTH = TV_SIDEBAR_EXPANDED_WIDTH ?? 240;
const OVERSCAN_X = TV_OVERSCAN_X ?? 48;
const OVERSCAN_Y = TV_OVERSCAN_Y ?? 27;
const SLIDE_OFFSET = EXPANDED_WIDTH - COLLAPSED_WIDTH;

export function TVTabSidebar({ state, descriptors, navigation }: TVTabSidebarProps) {
  const { colors } = useTheme();
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const activeSource = useTVNavigationStore((s) => s.activeSource);
  const setActiveSource = useTVNavigationStore((s) => s.setActiveSource);
  const sidebarFocusSlot = useTVNavigationStore((s) => s.sidebarFocusSlot);
  const setSidebarFocusSlot = useTVNavigationStore((s) => s.setSidebarFocusSlot);
  const sidebarIndex = useTVNavigationStore((s) => s.sidebarIndex);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );

  const jioEnabled = useJioTVStore((s) => s.enabled);
  const jioAuthState = useJioTVStore((s) => s.authState);

  const [localExpanded, setLocalExpanded] = useState(false);
  const [loginModalVisible, setLoginModalVisible] = useState(false);
  const drawerTranslateX = useRef(new Animated.Value(-SLIDE_OFFSET)).current;
  const scrimAnim = useRef(new Animated.Value(0)).current;
  const labelOpacityAnim = useRef(new Animated.Value(0)).current;
  const navItemRefs = useRef<any[]>([]);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isExpanded = localExpanded || activeZone === "sidebar";

  useEffect(() => {
    Animated.parallel([
      Animated.timing(drawerTranslateX, {
        toValue: isExpanded ? 0 : -SLIDE_OFFSET,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.timing(scrimAnim, {
        toValue: isExpanded ? 1 : 0,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.timing(labelOpacityAnim, {
        toValue: isExpanded ? 1 : 0,
        duration: isExpanded ? 180 : 100,
        useNativeDriver: true,
      }),
    ]).start();
  }, [isExpanded, drawerTranslateX, scrimAnim, labelOpacityAnim]);

  useEffect(() => {
    if (Platform.OS === "web" && activeZone === "sidebar" && navItemRefs.current[sidebarIndex]) {
      try {
        navItemRefs.current[sidebarIndex]?.focus?.();
      } catch {
        // Ignore focus errors
      }
    }
  }, [activeZone, sidebarIndex]);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };
  }, []);

  const clearBlurTimer = () => {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  };

  const handleSidebarFocus = (index: number) => {
    clearBlurTimer();
    setLocalExpanded(true);
    setActiveZone("sidebar");
    setSidebarFocusSlot("tabs");
    setSidebarIndex(index);
  };

  const handleSidebarBlur = () => {
    clearBlurTimer();
    blurTimerRef.current = setTimeout(() => {
      setLocalExpanded(false);
      setActiveZone("content");
      blurTimerRef.current = null;
    }, 50);
  };

  const collapseSidebar = () => {
    clearBlurTimer();
    setLocalExpanded(false);
    setSidebarFocusSlot("tabs");
    setActiveZone("content");
  };

  const toggleSource = () => {
    if (activeSource === "iptv") {
      if (Platform.OS === "web" || jioAuthState !== "LOGGED_IN") {
        setLoginModalVisible(true);
        return;
      }
      setActiveSource("jiotv");
    } else {
      setActiveSource("iptv");
    }
  };

  useTVRemoteControl({
    active: isExpanded && topScope === undefined,
    onUp: () => {
      if (sidebarFocusSlot === "tabs") {
        if (sidebarIndex > 0) {
          setSidebarIndex(sidebarIndex - 1);
        } else if (jioEnabled) {
          setSidebarFocusSlot("source");
        }
      }
    },
    onDown: () => {
      if (sidebarFocusSlot === "source") {
        setSidebarFocusSlot("tabs");
        setSidebarIndex(0);
      } else if (sidebarIndex < state.routes.length - 1) {
        setSidebarIndex(sidebarIndex + 1);
      }
    },
    onRight: collapseSidebar,
    onBack: collapseSidebar,
    onSelect: () => {
      if (sidebarFocusSlot === "source" && jioEnabled) {
        toggleSource();
        return;
      }
      const route = state.routes[sidebarIndex];
      if (route) {
        navigation.navigate({ name: route.name, merge: true });
        collapseSidebar();
      }
    },
  });

  const icons = {
    index: Home,
    channels: Tv2,
    search: Search,
    favorites: Heart,
    settings: Settings,
  };

  const bgColor = colors.surface || TV_COLORS?.panel || "#1B1C2A";
  const focusRing = colors.primary || TV_COLORS?.focusRing || "#E0A138";
  const jioBadge = colors.info || colors.primary || TV_COLORS?.jioBadge || "#6AA6E8";
  const inactiveSourceColor = colors.textSecondary || TV_COLORS?.textSecondary || "#9D9791";
  const sourcePillBg = colors.card || colors.surface || "#222436";

  return (
    <>
      <Animated.View
        pointerEvents={isExpanded ? "auto" : "none"}
        style={[
          styles.scrim,
          {
            opacity: scrimAnim,
            backgroundColor: "rgba(18, 19, 28, 0.65)",
          },
        ]}
      />

      <Animated.View
        pointerEvents="none"
        style={[
          styles.slidingPanelBg,
          {
            backgroundColor: bgColor,
            borderRightColor: colors.border,
            transform: [{ translateX: drawerTranslateX }],
          },
        ]}
      />

      <View
        style={[
          styles.sidebarOverlay,
          {
            width: isExpanded ? EXPANDED_WIDTH : COLLAPSED_WIDTH,
          },
        ]}
      >
        <View style={styles.logoContainer}>
          <Text
            style={[styles.logoText, { color: focusRing }]}
            numberOfLines={1}
          >
            {isExpanded ? "doggyTV" : "dTV"}
          </Text>
        </View>

        {jioEnabled && (
          <TVFocusable
            testID="sidebar-source-toggle"
            accessibilityLabel={`Source mode ${activeSource === "jiotv" ? "JioTV" : "IPTV"}. Press OK to switch.`}
            isSpatialFocused={isExpanded && sidebarFocusSlot === "source"}
            onPress={toggleSource}
            onFocus={() => {
              clearBlurTimer();
              setLocalExpanded(true);
              setActiveZone("sidebar");
              setSidebarFocusSlot("source");
            }}
            style={[
              styles.sourcePill,
              { backgroundColor: sourcePillBg, borderColor: colors.border || "transparent" },
              !isExpanded && styles.sourcePillCollapsed,
              activeSource === "jiotv" && { borderColor: jioBadge },
            ]}
            focusedStyle={{
              borderColor: focusRing,
              backgroundColor: colors.card || sourcePillBg,
            }}
          >
            {isExpanded ? (
              <View style={styles.sourcePillRow}>
                <Text
                  style={[
                    styles.sourceLabel,
                    { color: activeSource === "iptv" ? colors.text : inactiveSourceColor },
                  ]}
                >
                  IPTV
                </Text>
                <Text style={[styles.sourceDivider, { color: inactiveSourceColor }]}>|</Text>
                <Text
                  style={[
                    styles.sourceLabel,
                    { color: activeSource === "jiotv" ? jioBadge : inactiveSourceColor },
                  ]}
                >
                  JioTV
                </Text>
              </View>
            ) : (
              <Text
                style={[
                  styles.sourceBadgeText,
                  { color: activeSource === "jiotv" ? jioBadge : colors.text },
                ]}
              >
                {activeSource === "jiotv" ? "JTV" : "M3U"}
              </Text>
            )}
          </TVFocusable>
        )}

        <View style={styles.navItemsContainer}>
          {state.routes.map((route: any, index: number) => {
            const { options } = descriptors[route.key];
            const label = options.title !== undefined ? options.title : route.name;
            const isTabActive = state.index === index;
            const isItemSpatialFocused =
              isExpanded && sidebarFocusSlot === "tabs" && sidebarIndex === index;

            const Icon = icons[route.name as keyof typeof icons] || Tv2;

            const onPress = () => {
              clearBlurTimer();
              setSidebarFocusSlot("tabs");
              setSidebarIndex(index);
              const event = navigation.emit({
                type: "tabPress",
                target: route.key,
                canPreventDefault: true,
              });

              if (!isTabActive && !event.defaultPrevented) {
                navigation.navigate({ name: route.name, merge: true });
              }
              collapseSidebar();
            };

            const itemHighlightColor = isItemSpatialFocused
              ? focusRing
              : isTabActive
              ? focusRing
              : colors.text;

            return (
              <TVFocusable
                ref={(el) => {
                  navItemRefs.current[index] = el;
                }}
                key={route.key}
                testID={`sidebar-nav-${route.name}`}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: isTabActive || isItemSpatialFocused }}
                onPress={onPress}
                onFocus={() => handleSidebarFocus(index)}
                onBlur={handleSidebarBlur}
                isSpatialFocused={isItemSpatialFocused}
                style={[
                  styles.navItem,
                  !isExpanded && styles.navItemCollapsed,
                  isTabActive && { backgroundColor: "rgba(224, 161, 56, 0.12)" },
                ]}
                focusedStyle={{
                  borderColor: focusRing,
                  backgroundColor: "rgba(224, 161, 56, 0.16)",
                }}
              >
                <View style={[styles.navItemContent, !isExpanded && styles.navItemContentCollapsed]}>
                  <Icon size={20} color={itemHighlightColor} />
                  {isExpanded && (
                    <Animated.Text
                      style={[
                        styles.navLabel,
                        { color: itemHighlightColor, opacity: labelOpacityAnim },
                      ]}
                      numberOfLines={1}
                    >
                      {label}
                    </Animated.Text>
                  )}
                </View>
              </TVFocusable>
            );
          })}
        </View>
      </View>

      <JioTVLoginModal
        visible={loginModalVisible}
        onSuccess={() => {
          setLoginModalVisible(false);
          setActiveSource("jiotv");
          collapseSidebar();
        }}
        onCancel={() => {
          setLoginModalVisible(false);
          setActiveSource("iptv");
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  scrim: {
    position: "absolute",
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: 90,
  },
  slidingPanelBg: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: EXPANDED_WIDTH,
    zIndex: 95,
    borderRightWidth: 1,
  },
  sidebarOverlay: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    zIndex: 100,
    paddingVertical: OVERSCAN_Y,
    paddingLeft: OVERSCAN_X,
    alignItems: "stretch",
    overflow: "visible",
  },
  logoContainer: {
    height: 36,
    width: "100%",
    justifyContent: "center",
    alignItems: "flex-start",
    paddingHorizontal: 6,
    marginBottom: 8,
  },
  logoText: {
    fontSize: 16,
    fontWeight: "bold",
    letterSpacing: 0.5,
  },
  sourcePill: {
    height: 40,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 10,
    paddingHorizontal: 8,
    borderWidth: 2.5,
    borderColor: "transparent",
  },
  sourcePillCollapsed: {
    paddingHorizontal: 2,
  },
  sourcePillRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sourceLabel: {
    fontSize: TV_TYPOGRAPHY?.minFloor ?? 14,
    fontWeight: "700",
  },
  sourceDivider: {
    fontSize: TV_TYPOGRAPHY?.minFloor ?? 14,
  },
  sourceBadgeText: {
    fontSize: TV_TYPOGRAPHY?.minFloor ?? 14,
    fontWeight: "700",
  },
  navItemsContainer: {
    flex: 1,
    width: "100%",
    paddingHorizontal: 2,
    gap: 8,
    overflow: "visible",
  },
  navItem: {
    width: "100%",
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 10,
    justifyContent: "center",
  },
  navItemCollapsed: {
    paddingHorizontal: 0,
    alignItems: "center",
  },
  navItemContent: {
    flexDirection: "row",
    alignItems: "center",
  },
  navItemContentCollapsed: {
    justifyContent: "center",
  },
  navLabel: {
    fontSize: 15,
    fontWeight: "600",
    marginLeft: 12,
    flexShrink: 1,
  },
});
