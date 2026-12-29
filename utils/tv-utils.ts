import { Platform, Dimensions } from "react-native";

export function isTVDevice(): boolean {
  // Check if running on a TV device
  if (Platform.isTV) {
    return true;
  }
  
  // Detection for Android TV, Fire TV, Google TV
  if (Platform.OS === "android") {
    const constants = (Platform.constants as any) || {};
    const brand = (constants.Brand || "").toLowerCase();
    const model = (constants.Model || "").toLowerCase();
    const manufacturer = (constants.Manufacturer || "").toLowerCase();
    const uiMode = (constants.uiMode || "").toLowerCase();
    
    // Explicit Fire TV detection (AFT* models, Amazon brand/manufacturer)
    if (
      brand.includes("amazon") || 
      manufacturer.includes("amazon") || 
      model.startsWith("aft") || 
      uiMode === "tv"
    ) {
      return true;
    }

    const { width: windowWidth, height: windowHeight } = Dimensions.get("window");
    const { width: screenWidth, height: screenHeight } = Dimensions.get("screen");
    const w = Math.max(windowWidth, screenWidth);
    const h = Math.min(windowHeight, screenHeight);
    
    // Landscape Android with wide aspect ratio (typical 16:9 TV/set-top box)
    if (w >= 800 && h >= 400 && (w / h) >= 1.4) {
      return true;
    }
  }

  // Support TV simulation on Web for local desktop testing
  if (Platform.OS === "web") {
    if (typeof window !== "undefined") {
      const isTVQuery = window.location?.search?.includes("tv=1");
      const isDesktopWidth = window.innerWidth >= 960;
      return isTVQuery || isDesktopWidth;
    }
  }
  
  return false;
}

export function isLargeScreen(): boolean {
  const { width, height } = Dimensions.get("window");
  // Consider large screens to be tablets, TVs, or desktop browsers
  return width >= 768;
}

export function isLandscapeMode(): boolean {
  const { width, height } = Dimensions.get("window");
  return width > height;
}

export function isGoogleTV(): boolean {
  // More aggressive detection for Google TV
  if (Platform.OS === "android" && Platform.isTV) {
    return true;
  }
  
  // Additional heuristics for Google TV / Fire TV (960x540 dp at xhdpi)
  if (Platform.OS === "android") {
    const { width, height } = Dimensions.get("window");
    const w = Math.max(width, height);
    const h = Math.min(width, height);
    const aspectRatio = h > 0 ? w / h : 0;
    return width >= 900 && aspectRatio >= 1.5;
  }
  
  return false;
}

export function isLeanbackSupported(): boolean {
  return Platform.OS === "android" && (isTVDevice() || isGoogleTV());
}

export function getTVFocusProperties(isDefault: boolean = false) {
  if (isTVDevice() || isGoogleTV()) {
    return {
      hasTVPreferredFocus: isDefault,
      tvParallaxProperties: { enabled: false },
      accessible: true,
      accessibilityRole: "button",
    };
  }
  return {};
}

export const TV_OVERSCAN_X = 48;
export const TV_OVERSCAN_Y = 27;
/** @deprecated Use TV_OVERSCAN_X */
export const TV_SAFE_MARGIN_X = 40;
/** @deprecated Use TV_OVERSCAN_Y */
export const TV_SAFE_MARGIN_Y = 24;
export const TV_SIDEBAR_COLLAPSED_WIDTH = 96;
export const TV_SIDEBAR_EXPANDED_WIDTH = 240;

export const TV_COLORS = {
  canvas: "#101116",
  panel: "#1A1C24",
  chip: "#242733",
  text: "#F3EFEA",
  textSecondary: "#A8A29E",
  focusRing: "#F2B94B",
  jioBadge: "#6AA6E8",
  error: "#F07178",
  success: "#52C07A",
  accent: "#E85D75",
} as const;

export const TV_TYPOGRAPHY = {
  header: 28,
  sectionTitle: 22,
  body: 18,
  row: 17,
  epg: 15,
  minFloor: 14,
  dialpadDigit: 24,
} as const;

// Zero-blur single-pass focus stroke definition
export const tvFocusStroke = {
  borderWidth: 2.5,
  borderColor: "#F2B94B",
};

// TV-specific styles
export const tvStyles = {
  // Larger focus ring for TV navigation
  focusRing: {
    borderWidth: 2.5,
    borderColor: "#F2B94B", // Burnished Champagne Gold (Warm Studio Dark, HDR-safe)
    borderRadius: 12,
  },
  
  // Balanced TV text sizes for 960x540dp canvas
  text: {
    fontSize: 15,
  },
  
  title: {
    fontSize: 22,
    fontWeight: "bold",
  },
  
  // Remote-friendly target sizes for TV navigation
  touchable: {
    minHeight: 44,
    minWidth: 44,
    padding: 10,
    margin: 4,
  },
  
  // Card styles optimized for TV
  card: {
    padding: 10,
    margin: 6,
    borderRadius: 12,
  },
};

// Helper to get appropriate styles based on platform
export function getPlatformStyles(tvStyle: any, mobileStyle: any) {
  return isTVDevice() || isGoogleTV() ? tvStyle : mobileStyle;
}

// Calculate appropriate font size using monotonic 1.0x TV scale on 960x540dp with 14dp floor
export function getFontSize(baseFontSize: number): number {
  if (isTVDevice() || isGoogleTV()) {
    if (baseFontSize >= 24) return Math.min(baseFontSize, 26);
    if (baseFontSize >= 20) return Math.min(baseFontSize, 22);
    return Math.max(baseFontSize, 14);
  }
  return isLargeScreen() ? Math.round(baseFontSize * 1.15) : baseFontSize;
}

// Calculate appropriate spacing without double-scaling on 960x540dp TV canvas
export function getSpacing(baseSpacing: number): number {
  if (isTVDevice() || isGoogleTV()) return baseSpacing;
  return isLargeScreen() ? Math.round(baseSpacing * 1.25) : baseSpacing;
}

// Get grid column count based on screen size
export function getGridColumns(): number {
  const { width } = Dimensions.get("window");
  
  if (width >= 1600) return 6; // Very large TV or desktop
  if (width >= 1200) return 5; // Large TV or desktop
  if (width >= 900) return 4;  // Medium TV or desktop
  if (width >= 600) return 3;  // Small TV or tablet
  return 2;                    // Mobile
}

// Get content max width for centered layouts on large screens
export function getContentMaxWidth(): number {
  const { width } = Dimensions.get("window");
  
  if (width >= 1600) return 1400;
  if (width >= 1200) return 1100;
  if (width >= 900) return 800;
  
  // On smaller screens, use full width
  return width;
}

// Get appropriate layout direction based on screen size
export function getLayoutDirection(): "row" | "column" {
  return isLargeScreen() || isTVDevice() || isGoogleTV() ? "row" : "column";
}