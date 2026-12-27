import React, { useRef, useEffect, useState } from "react";
import { View, Text, StyleSheet, Animated, Platform } from "react-native";
import { useTheme } from "@/context/theme-context";
import { TVFocusable } from "@/components/TVFocusable";
import { Home, Tv2, Heart, Settings, Search } from "lucide-react-native";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import {
  TV_SAFE_MARGIN_Y,
  TV_SIDEBAR_COLLAPSED_WIDTH,
  TV_SIDEBAR_EXPANDED_WIDTH,
} from "@/utils/tv-utils";

interface TVTabSidebarProps {
  state: any;
  descriptors: any;
  navigation: any;
}

const COLLAPSED_WIDTH = TV_SIDEBAR_COLLAPSED_WIDTH;
const EXPANDED_WIDTH = TV_SIDEBAR_EXPANDED_WIDTH;
const SLIDE_OFFSET = EXPANDED_WIDTH - COLLAPSED_WIDTH;

export function TVTabSidebar({ state, descriptors, navigation }: TVTabSidebarProps) {
  const { colors } = useTheme();
  const activeZone = useTVNavigationStore((s) => s.activeZone);
  const sidebarIndex = useTVNavigationStore((s) => s.sidebarIndex);
  const setSidebarIndex = useTVNavigationStore((s) => s.setSidebarIndex);
  const setActiveZone = useTVNavigationStore((s) => s.setActiveZone);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);

  const [localExpanded, setLocalExpanded] = useState(false);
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

  // Keep DOM focus synced on web only (on Android TV JS owns focus)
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
    setActiveZone("content");
  };

  // TV Remote controls when sidebar is active and no modal scope is open
  useTVRemoteControl({
    active: isExpanded && focusScopeStackLength === 0,
    onUp: () => {
      if (sidebarIndex > 0) {
        setSidebarIndex(sidebarIndex - 1);
      }
    },
    onDown: () => {
      if (sidebarIndex < state.routes.length - 1) {
        setSidebarIndex(sidebarIndex + 1);
      }
    },
    onRight: collapseSidebar,
    onBack: collapseSidebar,
    onSelect: () => {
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

  const bgColor = colors.surface || "#1E1F2E";

  return (
    <>
      {/* Dimming Backdrop Scrim (GPU opacity animation) */}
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

      {/* Sliding expanded background panel (GPU transform animation) */}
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

      {/* Static hit-target & icon rail overlay */}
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
            style={[styles.logoText, { color: colors.primary }]}
            numberOfLines={1}
          >
            {isExpanded ? "doggyTV" : "dTV"}
          </Text>
        </View>

        <View style={styles.navItemsContainer}>
          {state.routes.map((route: any, index: number) => {
            const { options } = descriptors[route.key];
            const label = options.title !== undefined ? options.title : route.name;
            const isTabActive = state.index === index;
            const isItemSpatialFocused = isExpanded && sidebarIndex === index;

            const Icon = icons[route.name as keyof typeof icons] || Tv2;

            const onPress = () => {
              clearBlurTimer();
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
              ? colors.primary
              : isTabActive
              ? colors.primary
              : colors.text;

            return (
              <TVFocusable
                ref={(el) => {
                  navItemRefs.current[index] = el;
                }}
                key={route.key}
                testID={`sidebar-nav-${route.name}`}
                onPress={onPress}
                onFocus={() => handleSidebarFocus(index)}
                onBlur={handleSidebarBlur}
                isSpatialFocused={isItemSpatialFocused}
                style={[
                  styles.navItem,
                  !isExpanded && styles.navItemCollapsed,
                  isTabActive && { backgroundColor: "rgba(255, 179, 56, 0.12)" },
                ]}
                focusedStyle={{
                  borderColor: colors.primary,
                  backgroundColor: "rgba(255, 179, 56, 0.16)",
                }}
              >
                <View style={[styles.navItemContent, !isExpanded && styles.navItemContentCollapsed]}>
                  <Icon size={24} color={itemHighlightColor} />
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
    paddingVertical: TV_SAFE_MARGIN_Y,
    paddingLeft: 14,
    alignItems: "stretch",
    overflow: "visible",
  },
  logoContainer: {
    height: 52,
    width: "100%",
    justifyContent: "center",
    alignItems: "flex-start",
    paddingHorizontal: 10,
    marginBottom: 24,
  },
  logoText: {
    fontSize: 18,
    fontWeight: "bold",
    letterSpacing: 0.5,
  },
  navItemsContainer: {
    flex: 1,
    width: "100%",
    paddingHorizontal: 6,
    gap: 12,
    overflow: "visible",
  },
  navItem: {
    width: "100%",
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 12,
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
    fontSize: 16,
    fontWeight: "600",
    marginLeft: 14,
    flexShrink: 1,
  },
});
