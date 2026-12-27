import React from "react";
import { render, fireEvent } from "@testing-library/react-native";
import { ChannelListItem } from "../ChannelListItem";
import * as tvUtils from "@/utils/tv-utils";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      card: "#1E1F2E",
      border: "rgba(255,255,255,0.1)",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#12131C",
      primary: "#FFB338",
      accent: "#FF7582",
      white: "#FFFFFF",
    },
  }),
}));

describe("ChannelListItem", () => {
  const channel = {
    id: "ch-1",
    name: "Doggy Sports HD",
    url: "https://example.com/sports.m3u8",
    category: "Sports",
  };

  beforeEach(() => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(false);
  });

  it("renders mobile layout with placeholder logo and handles press", () => {
    const onPress = jest.fn();
    const { getByText } = render(
      <ChannelListItem channel={channel} onPress={onPress} isFavorite={true} />
    );

    expect(getByText("DO")).toBeTruthy();
    expect(getByText("Doggy Sports HD")).toBeTruthy();
    fireEvent.press(getByText("Doggy Sports HD"));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onPress).toHaveBeenCalledWith("ch-1");
  });

  it("renders TV layout with logo and spatial focus styling", () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    const onPress = jest.fn();
    const { getByText } = render(
      <ChannelListItem
        channel={{ ...channel, logo: "https://example.com/logo.png" }}
        onPress={onPress}
        isFavorite={true}
        isSpatialFocused={true}
      />
    );

    expect(getByText("Doggy Sports HD")).toBeTruthy();
    fireEvent.press(getByText("Doggy Sports HD"));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onPress).toHaveBeenCalledWith("ch-1");
  });
});
