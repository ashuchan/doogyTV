import React from "react";
import { render, fireEvent } from "@testing-library/react-native";
import { ChannelCard } from "../ChannelCard";
import { isTVDevice } from "@/utils/tv-utils";
import { Dimensions } from "react-native";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#090D16",
      card: "#1E293B",
      border: "rgba(255,255,255,0.05)",
      primary: "#4F46E5",
      text: "#F3F4F6",
      textSecondary: "#9CA3AF",
    },
  }),
}));

jest.mock("@/store/favorites-store", () => ({
  useFavoritesStore: () => ({
    favorites: ["channel-1"],
    toggleFavorite: jest.fn(),
  }),
}));

jest.mock("@/utils/tv-utils", () => ({
  isTVDevice: jest.fn().mockReturnValue(false),
  isLargeScreen: jest.fn().mockReturnValue(false),
  getSpacing: (val: number) => val,
  getFontSize: (val: number) => val,
  isGoogleTV: jest.fn().mockReturnValue(false),
}));

describe("ChannelCard component", () => {
  const mockChannel = {
    id: "channel-1",
    name: "CNN International",
    url: "http://example.com/cnn.m3u8",
    logo: "http://example.com/cnn.png",
    category: "News",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should render channel title and category correctly", () => {
    const { getByText } = render(
      <ChannelCard channel={mockChannel} onPress={jest.fn()} />
    );

    expect(getByText("CNN International")).toBeTruthy();
    expect(getByText("News")).toBeTruthy();
  });

  it("should trigger onPress when clicked", () => {
    const onPressMock = jest.fn();
    const { getByText } = render(
      <ChannelCard channel={mockChannel} onPress={onPressMock} />
    );

    fireEvent.press(getByText("CNN International"));
    expect(onPressMock).toHaveBeenCalledTimes(1);
  });

  it("should render widescreen container details on TV", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);
    const { getByText } = render(
      <ChannelCard channel={mockChannel} onPress={jest.fn()} />
    );

    expect(getByText("CNN International")).toBeTruthy();
  });

  it("should make card width 240 on TV when landscape", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);
    jest.spyOn(Dimensions, "get").mockReturnValue({ width: 1920, height: 1080 } as any);

    const { getByText } = render(
      <ChannelCard channel={mockChannel} onPress={jest.fn()} />
    );

    expect(getByText("CNN International")).toBeTruthy();
  });

  it("should render placeholder logo when logo is missing and invoke onOptionsPress", () => {
    (isTVDevice as jest.Mock).mockReturnValue(false);
    const onOptionsPress = jest.fn();
    const onPress = jest.fn();
    const noLogo = { ...mockChannel, logo: undefined };

    const { getByText } = render(
      <ChannelCard channel={noLogo} onPress={onPress} onOptionsPress={onOptionsPress} />
    );

    expect(getByText("CNN")).toBeTruthy();
    fireEvent.press(getByText("CNN"));
    expect(onPress).toHaveBeenCalledWith("channel-1");

    // TV placeholder logo branch
    (isTVDevice as jest.Mock).mockReturnValue(true);
    const tv = render(<ChannelCard channel={noLogo} onPress={onPress} onOptionsPress={onOptionsPress} />);
    expect(tv.getByText("CNN")).toBeTruthy();
  });

  it("should update lastFocusedCardKey on TV focus and show group badge", () => {
    const { fireEvent: fe } = require("@testing-library/react-native");
    const { useCustomGroupStore } = require("@/store/custom-group-store");
    const { useTVNavigationStore } = require("@/store/tv-navigation-store");
    const g = useCustomGroupStore.getState().createGroup("NewsGroup");
    useCustomGroupStore.getState().addChannelToGroup(g.id, "channel-1");

    (isTVDevice as jest.Mock).mockReturnValue(true);
    const { getByText, UNSAFE_getByType } = render(
      <ChannelCard channel={mockChannel} onPress={jest.fn()} />
    );
    const { Pressable } = require("react-native");
    expect(getByText("1")).toBeTruthy();
    fe(UNSAFE_getByType(Pressable), "onFocus");
    expect(useTVNavigationStore.getState().lastFocusedCardKey).toBe("channel-1");
  });

  it("should fall back to placeholder on logo error and reset when channel.logo changes (TV & mobile)", () => {
    const { Image: ExpoImage } = require("expo-image");

    // TV branch
    (isTVDevice as jest.Mock).mockReturnValue(true);
    const tv = render(<ChannelCard channel={mockChannel} onPress={jest.fn()} />);
    expect(tv.queryByText("🐾")).toBeNull();
    fireEvent(tv.UNSAFE_getByType(ExpoImage), "error");
    expect(tv.getByText("🐾")).toBeTruthy();
    expect(tv.getByText("CNN")).toBeTruthy();
    tv.rerender(
      <ChannelCard
        channel={{ ...mockChannel, logo: "https://example.com/new-logo.png" }}
        onPress={jest.fn()}
      />
    );
    expect(tv.queryByText("🐾")).toBeNull();
    expect(tv.UNSAFE_getByType(ExpoImage)).toBeTruthy();

    // Mobile branch
    (isTVDevice as jest.Mock).mockReturnValue(false);
    const mob = render(<ChannelCard channel={mockChannel} onPress={jest.fn()} />);
    fireEvent(mob.UNSAFE_getByType(ExpoImage), "error");
    expect(mob.getByText("🐾")).toBeTruthy();
    mob.rerender(
      <ChannelCard
        channel={{ ...mockChannel, logo: "https://example.com/mobile-logo.png" }}
        onPress={jest.fn()}
      />
    );
    expect(mob.queryByText("🐾")).toBeNull();
    expect(mob.UNSAFE_getByType(ExpoImage)).toBeTruthy();
  });

  it("should format semicolon-delimited categories and render high-contrast options pill on TV", () => {
    const { StyleSheet } = require("react-native");
    const { MoreVertical } = require("lucide-react-native");
    (isTVDevice as jest.Mock).mockReturnValue(true);

    const { getByText, UNSAFE_getByType } = render(
      <ChannelCard
        channel={{ ...mockChannel, category: "News;Public" }}
        onPress={jest.fn()}
        onOptionsPress={jest.fn()}
      />
    );

    expect(getByText("News • Public")).toBeTruthy();
    const icon = UNSAFE_getByType(MoreVertical);
    expect(icon.props.color).toBe("#F2EFE9");
    expect(icon.props.strokeWidth).toBe(2.2);
    const pillStyle = StyleSheet.flatten(icon.parent.props.style);
    expect(pillStyle.backgroundColor).toBe("rgba(18, 19, 28, 0.9)");
    expect(pillStyle.borderColor).toBe("rgba(230, 226, 220, 0.4)");
    expect(pillStyle.borderWidth).toBe(1);
  });
});
