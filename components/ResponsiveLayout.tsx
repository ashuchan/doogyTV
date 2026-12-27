import React, { useEffect, useState } from "react";
import { View, StyleSheet, ViewStyle, Dimensions } from "react-native";
import {
  isLargeScreen,
  getContentMaxWidth,
  isTVDevice,
  isGoogleTV,
  TV_SAFE_MARGIN_X,
  TV_SAFE_MARGIN_Y,
  TV_SIDEBAR_COLLAPSED_WIDTH,
} from "@/utils/tv-utils";

interface ResponsiveLayoutProps {
  children: React.ReactNode;
  style?: ViewStyle;
  includeSidebarOffset?: boolean;
}

export function ResponsiveLayout({
  children,
  style,
  includeSidebarOffset = true,
}: ResponsiveLayoutProps) {
  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const isLarge = isLargeScreen();
  const isTV = isTVDevice() || isGoogleTV();

  // Listen for dimension changes
  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", ({ window }) => {
      setDimensions(window);
    });

    return () => subscription.remove();
  }, []);

  // For TV devices: offset left past the collapsed overscan-safe sidebar when inside tabs,
  // or apply symmetric TV overscan-safe padding on standalone stack screens.
  const tvStyle: ViewStyle = {
    flex: 1,
    width: "100%",
    maxWidth: "100%",
    paddingLeft: includeSidebarOffset ? TV_SIDEBAR_COLLAPSED_WIDTH + 8 : TV_SAFE_MARGIN_X,
    paddingRight: TV_SAFE_MARGIN_X,
    paddingTop: TV_SAFE_MARGIN_Y,
    paddingBottom: TV_SAFE_MARGIN_Y,
  };

  // Prevent unused-var lint warnings while reacting to window resizes
  void dimensions;

  return (
    <View
      style={[
        styles.container,
        isLarge && !isTV && styles.largeContainer,
        isTV && tvStyle,
        style,
      ]}
    >
      <View
        style={[
          styles.content,
          isLarge && !isTV && { maxWidth: getContentMaxWidth() },
          isTV && { width: "100%" },
        ]}
      >
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: "100%",
  },
  largeContainer: {
    alignItems: "center",
  },
  content: {
    flex: 1,
    width: "100%",
  },
});

interface ResponsiveGridProps {
  children: React.ReactNode;
  style?: ViewStyle;
  itemStyle?: ViewStyle;
}

export function ResponsiveGrid({ children, style, itemStyle }: ResponsiveGridProps) {
  const isLarge = isLargeScreen();
  const isTV = isTVDevice() || isGoogleTV();

  const childrenArray = React.Children.toArray(children);

  return (
    <View
      style={[
        gridStyles.grid,
        isLarge && gridStyles.largeGrid,
        isTV && gridStyles.tvGrid,
        style,
      ]}
    >
      {childrenArray.map((child, index) => (
        <View
          key={index}
          style={[
            gridStyles.gridItem,
            isTV && gridStyles.tvGridItem,
            itemStyle,
          ]}
        >
          {child}
        </View>
      ))}
    </View>
  );
}

const gridStyles = StyleSheet.create({
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  largeGrid: {
    justifyContent: "flex-start",
  },
  tvGrid: {
    justifyContent: "space-between",
  },
  gridItem: {
    padding: 8,
  },
  tvGridItem: {
    padding: 12,
  },
});
