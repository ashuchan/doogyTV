import { Platform, Dimensions } from "react-native";
import { 
  isTVDevice, 
  isLargeScreen, 
  isLandscapeMode, 
  isGoogleTV, 
  isLeanbackSupported,
  getTVFocusProperties,
  getPlatformStyles,
  getFontSize, 
  getSpacing,
  getGridColumns,
  getContentMaxWidth,
  getLayoutDirection,
  TV_OVERSCAN_X,
  TV_OVERSCAN_Y,
  TV_COLORS,
  TV_TYPOGRAPHY,
  TV_SIDEBAR_COLLAPSED_WIDTH,
  TV_SIDEBAR_EXPANDED_WIDTH
} from "../tv-utils";

jest.mock("react-native", () => {
  const Platform = {
    OS: "android",
    isTV: false,
  };
  const Dimensions = {
    get: jest.fn().mockReturnValue({ width: 360, height: 640 }),
  };
  return { Platform, Dimensions };
});

describe("tv-utils", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = "android";
    Platform.isTV = false;
    (Dimensions.get as jest.Mock).mockReturnValue({ width: 360, height: 640 });
  });

  describe("isTVDevice", () => {
    it("should return true if Platform.isTV is true", () => {
      Platform.isTV = true;
      expect(isTVDevice()).toBe(true);
    });

    it("should return true if OS is android and dimensions are large", () => {
      Platform.isTV = false;
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 1920, height: 1080 });
      expect(isTVDevice()).toBe(true);
    });

    it("should return false on standard mobile device", () => {
      Platform.isTV = false;
      expect(isTVDevice()).toBe(false);
    });
  });

  describe("isLargeScreen", () => {
    it("should return true for large width", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 800, height: 600 });
      expect(isLargeScreen()).toBe(true);
    });

    it("should return false for mobile width", () => {
      expect(isLargeScreen()).toBe(false);
    });
  });

  describe("isLandscapeMode", () => {
    it("should return true when width > height", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 640, height: 360 });
      expect(isLandscapeMode()).toBe(true);
    });

    it("should return false when height > width", () => {
      expect(isLandscapeMode()).toBe(false);
    });
  });

  describe("isGoogleTV", () => {
    it("should return true for TV devices on Android", () => {
      Platform.OS = "android";
      Platform.isTV = true;
      expect(isGoogleTV()).toBe(true);
    });

    it("should return true if android and aspect ratio matches Google TV spec", () => {
      Platform.OS = "android";
      Platform.isTV = false;
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 1280, height: 720 });
      expect(isGoogleTV()).toBe(true);
    });
  });

  describe("getFontSize", () => {
    it("should use monotonic 1.0x TV scale capped at 26dp for headers and 22dp for sections", () => {
      Platform.isTV = true;
      expect(getFontSize(24)).toBe(24);
      expect(getFontSize(32)).toBe(26);
      expect(getFontSize(20)).toBe(20);
      expect(getFontSize(22)).toBe(22);
    });

    it("should enforce a minimum of 14dp on TV", () => {
      Platform.isTV = true;
      expect(getFontSize(10)).toBe(14);
      expect(getFontSize(15)).toBe(15);
    });

    it("should behave normally on mobile", () => {
      Platform.isTV = false;
      expect(getFontSize(16)).toBe(16);
    });
  });

  describe("getSpacing", () => {
    it("should keep 1.0x spacing on TV without double-scaling", () => {
      Platform.isTV = true;
      expect(getSpacing(8)).toBe(8);
    });

    it("should return standard spacing on mobile", () => {
      Platform.isTV = false;
      expect(getSpacing(8)).toBe(8);
    });
  });

  describe("TV sidebar dimensions", () => {
    it("uses 5% overscan-aligned rail widths and explicit TV tokens", () => {
      expect(TV_OVERSCAN_X).toBe(48);
      expect(TV_OVERSCAN_Y).toBe(27);
      expect(TV_SIDEBAR_COLLAPSED_WIDTH).toBe(96);
      expect(TV_SIDEBAR_EXPANDED_WIDTH).toBe(240);
      expect(TV_TYPOGRAPHY.minFloor).toBe(14);
      expect(TV_TYPOGRAPHY.header).toBe(28);
      expect(TV_TYPOGRAPHY.dialpadDigit).toBe(24);
      expect(TV_COLORS.focusRing).toBe("#F2B94B");
      expect(TV_COLORS.jioBadge).toBe("#6AA6E8");
    });
  });

  describe("getGridColumns", () => {
    it("should return 6 columns on very large screens", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 1700 });
      expect(getGridColumns()).toBe(6);
    });

    it("should return 2 columns on mobile screens", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 360 });
      expect(getGridColumns()).toBe(2);
    });
  });

  describe("getContentMaxWidth", () => {
    it("should center layout content max-width on large screens", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 1300 });
      expect(getContentMaxWidth()).toBe(1100);
    });

    it("should use full width on small screens", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 500 });
      expect(getContentMaxWidth()).toBe(500);
    });
  });

  describe("getLayoutDirection", () => {
    it("should return row for large screens", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 1000 });
      expect(getLayoutDirection()).toBe("row");
    });

    it("should return column for mobile", () => {
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 360 });
      expect(getLayoutDirection()).toBe("column");
    });
  });

  describe("Fire TV constants, leanback, focus props, and platform styles", () => {
    it("detects Amazon Fire TV via Platform.constants", () => {
      Platform.isTV = false;
      (Platform as any).constants = { Brand: "Amazon", Model: "AFTMM" };
      expect(isTVDevice()).toBe(true);
      expect(isLeanbackSupported()).toBe(true);
      expect(getTVFocusProperties(true)).toMatchObject({ hasTVPreferredFocus: true, accessible: true });
      expect(getPlatformStyles("tv", "mob")).toBe("tv");
      delete (Platform as any).constants;
    });

    it("returns empty focus props and mobile styles on phone", () => {
      Platform.isTV = false;
      expect(getTVFocusProperties(false)).toEqual({});
      expect(getPlatformStyles("tv", "mob")).toBe("mob");
    });

    it("detects Fire TV 960x540dp in isGoogleTV", () => {
      Platform.OS = "android";
      Platform.isTV = false;
      (Dimensions.get as jest.Mock).mockReturnValue({ width: 960, height: 540 });
      expect(isGoogleTV()).toBe(true);
    });
  });
});
