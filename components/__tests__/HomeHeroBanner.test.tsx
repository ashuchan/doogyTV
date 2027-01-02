import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { HomeHeroBanner } from "../HomeHeroBanner";
import type { Channel } from "@/types/channel";

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    colors: {
      background: "#101116",
      backgroundEnd: "#101116",
      surface: "#1A1C24",
      surfaceElevated: "#2C3040",
      card: "#1A1C24",
      logoPlate: "#1E212C",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#101116",
      primary: "#F2B94B",
      accent: "#FF7582",
      border: "rgba(255, 255, 255, 0.12)",
    },
  }),
}));

const sampleChannel: Channel = {
  id: "ch-1",
  name: "Doggy News HD",
  url: "https://example.com/live.m3u8",
  category: "News",
  logo: "https://example.com/logo.png",
};

describe("HomeHeroBanner", () => {
  const baseCallbacks = {
    onWatch: jest.fn(),
    onToggleFavorite: jest.fn(),
    onOpenGroups: jest.fn(),
    onAddPlaylist: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders empty state on TV and mobile and triggers onAddPlaylist", () => {
    const { getByTestId, getByText } = render(
      <HomeHeroBanner
        channel={null}
        isFavorite={false}
        groupCount={0}
        isTV={false}
        isLarge={false}
        {...baseCallbacks}
      />
    );
    expect(getByTestId("home-header-empty")).toBeTruthy();
    fireEvent.press(getByText("Add Playlist"));
    expect(baseCallbacks.onAddPlaylist).toHaveBeenCalledTimes(1);
  });

  it("falls back to TV and mobile hint subtitles when epgNowTitle is absent", () => {
    const tvUnfocused = render(
      <HomeHeroBanner
        channel={sampleChannel}
        isFavorite={false}
        groupCount={0}
        isTV={true}
        isLarge={true}
        {...baseCallbacks}
      />
    );
    expect(tvUnfocused.getByText("OK Watch • Menu Options • ◀ Sidebar")).toBeTruthy();
    expect(tvUnfocused.queryByTestId("home-hero-epg-now")).toBeNull();

    const tvFocused = render(
      <HomeHeroBanner
        channel={sampleChannel}
        isFavorite={true}
        groupCount={2}
        isTV={true}
        isLarge={true}
        focusedActionCol={0}
        {...baseCallbacks}
      />
    );
    expect(tvFocused.getByText("OK Select • ◀ Sidebar • ▼ Browse Channels")).toBeTruthy();

    const mobile = render(
      <HomeHeroBanner
        channel={sampleChannel}
        isFavorite={false}
        groupCount={0}
        isTV={false}
        isLarge={false}
        {...baseCallbacks}
      />
    );
    expect(mobile.getByText("Live broadcast ready to stream")).toBeTruthy();
  });

  it("renders live NOW subtitle with optional time window and triggers actions", () => {
    const withWindow = render(
      <HomeHeroBanner
        channel={sampleChannel}
        isFavorite={false}
        groupCount={1}
        isTV={true}
        isLarge={true}
        epgNowTitle="Prime Time News"
        epgNowWindow="8:00 PM – 9:00 PM"
        {...baseCallbacks}
      />
    );
    expect(withWindow.getByTestId("home-hero-epg-now").props.children).toBe(
      "NOW: Prime Time News • 8:00 PM – 9:00 PM"
    );

    const titleOnly = render(
      <HomeHeroBanner
        channel={sampleChannel}
        isFavorite={false}
        groupCount={0}
        isTV={false}
        isLarge={false}
        epgNowTitle="Late Show"
        {...baseCallbacks}
      />
    );
    expect(titleOnly.getByTestId("home-hero-epg-now").props.children).toBe("NOW: Late Show");

    fireEvent.press(titleOnly.getByTestId("hero-watch-btn"));
    fireEvent.press(titleOnly.getByTestId("hero-favorite-btn"));
    expect(baseCallbacks.onWatch).toHaveBeenCalledTimes(1);
    expect(baseCallbacks.onToggleFavorite).toHaveBeenCalledTimes(1);
  });
});
