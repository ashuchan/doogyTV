import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, fireEvent, act, waitFor } from "@testing-library/react-native";
import EpgSourcesScreen from "../epg-sources";
import { tvMemory } from "@/modules/tv-memory";
import { epgService } from "@/services/epg-service";
import * as tvUtils from "@/utils/tv-utils";

const mockBack = jest.fn();
const mockPush = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, push: mockPush }),
}));

jest.mock("@/context/theme-context", () => ({
  useTheme: () => ({
    theme: "dark",
    colors: {
      background: "#12131C",
      card: "#1E1F2E",
      border: "rgba(255,255,255,0.1)",
      primary: "#FFB338",
      success: "#4CAF50",
      error: "#FF5C5C",
      text: "#FFF8F0",
      textSecondary: "#A59E98",
      textInverted: "#12131C",
      white: "#FFFFFF",
    },
  }),
}));

describe("EpgSourcesScreen", () => {
  const mockSources = [
    {
      id: "src-1",
      name: "Tata Play EPG",
      urlDisplay: "https://example.com/epg.xml.gz",
      origin: "user" as const,
      playlistId: null,
      allowLan: false,
      priority: 100,
      enabled: true,
      etag: null,
      lastModified: null,
      lastSyncedMs: Date.now() - 3600000,
      consecutiveFailures: 0,
      nextRetryAfterMs: 0,
      status: "synced" as const,
      lastErrorCode: null,
      matchedChannels: 120,
      programCount: 4500,
    },
    {
      id: "src-2",
      name: "Local Homelab",
      urlDisplay: "http://192.168.1.100:8088/epg.xml",
      origin: "user" as const,
      playlistId: null,
      allowLan: true,
      priority: 80,
      enabled: false,
      etag: null,
      lastModified: null,
      lastSyncedMs: 0,
      consecutiveFailures: 4,
      nextRetryAfterMs: Date.now() + 86400000,
      status: "quarantined" as const,
      lastErrorCode: "HTTP_500",
      matchedChannels: 0,
      programCount: 0,
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
    jest.spyOn(tvUtils, "isLargeScreen").mockReturnValue(true);

    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue(mockSources);
    jest.spyOn(tvMemory, "epgGetMode").mockResolvedValue("auto");
    jest.spyOn(tvMemory, "epgSetMode").mockResolvedValue(true);
    jest.spyOn(tvMemory, "epgSetSourceEnabled").mockResolvedValue(true);
    jest.spyOn(tvMemory, "epgSetSourcePriority").mockResolvedValue(true);
    jest.spyOn(tvMemory, "epgResetSourceQuarantine").mockResolvedValue(true);
    jest.spyOn(tvMemory, "epgDeleteSource").mockResolvedValue(true);
    jest.spyOn(tvMemory, "epgValidateSourceUrl").mockResolvedValue({
      valid: true,
      isLan: false,
    });
    jest.spyOn(tvMemory, "epgAddSource").mockResolvedValue(mockSources[0]);
    jest.spyOn(epgService, "syncAll").mockResolvedValue([
      { sourceId: "src-1", status: "synced", matchedChannels: 120, programCount: 4500 },
    ]);
  });

  it("renders screen title, mode selectors, buttons, and configured sources", async () => {
    const { getByText, getAllByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByText("EPG Sources")).toBeTruthy();
      expect(getByText("AUTO")).toBeTruthy();
      expect(getByText("MANUAL")).toBeTruthy();
      expect(getByText("OFF")).toBeTruthy();
      expect(getByText("Refresh All Guides")).toBeTruthy();
      expect(getByText("Add XMLTV Guide")).toBeTruthy();
      expect(getByText("Tata Play EPG")).toBeTruthy();
      expect(getByText("Local Homelab")).toBeTruthy();
      expect(getByText("QUARANTINED")).toBeTruthy();
    });
  });

  it("supports changing EPG sync mode via TV remote", async () => {
    const { getByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByText("EPG Sources")).toBeTruthy();
    });

    // Move to Section 0 (Mode row) -> Col 1 (MANUAL) -> Select
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "up", keyCode: 19 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(tvMemory.epgSetMode).toHaveBeenCalledWith("manual");
  });

  it("triggers Refresh All Guides via D-pad Select", async () => {
    const { getByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByText("Refresh All Guides")).toBeTruthy();
    });

    // Section 1 Col 0 is Refresh All Guides
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(epgService.syncAll).toHaveBeenCalledWith(true);
    await waitFor(() => {
      expect(getByText("Sync complete: 4500 programs indexed")).toBeTruthy();
    });
  });

  it("opens Add XMLTV Guide modal, validates public URL, and adds source", async () => {
    const { getByTestId, getByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByTestId("add-guide-button")).toBeTruthy();
    });

    // Press Add XMLTV Guide button
    fireEvent.press(getByTestId("add-guide-button"));
    expect(getByText("Add XMLTV Guide Feed")).toBeTruthy();

    // Type valid URL
    fireEvent.changeText(getByTestId("add-source-input-url"), "https://example.com/epg.xml.gz");

    // Click Add Guide
    await act(async () => {
      fireEvent.press(getByTestId("modal-submit-button"));
    });

    expect(tvMemory.epgValidateSourceUrl).toHaveBeenCalledWith("https://example.com/epg.xml.gz", false);
    expect(tvMemory.epgAddSource).toHaveBeenCalledWith("XMLTV Guide", "https://example.com/epg.xml.gz", false);
  });

  it("triggers LAN confirmation modal when private IP is entered and allows opt-in", async () => {
    jest.spyOn(tvMemory, "epgValidateSourceUrl").mockResolvedValue({
      valid: false,
      isLan: true,
      errorMessage: "Private LAN URL requires explicit user confirmation",
    });

    const { getByTestId, getByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByTestId("add-guide-button")).toBeTruthy();
    });

    fireEvent.press(getByTestId("add-guide-button"));
    fireEvent.changeText(getByTestId("add-source-input-url"), "http://192.168.1.50/epg.xml");

    await act(async () => {
      fireEvent.press(getByTestId("modal-submit-button"));
    });

    // LAN Confirm modal is shown
    await waitFor(() => {
      expect(getByText("Private Network Access")).toBeTruthy();
      expect(getByText("Allow LAN Source")).toBeTruthy();
    });

    // Confirm LAN access
    await act(async () => {
      fireEvent.press(getByText("Allow LAN Source"));
    });

    expect(tvMemory.epgAddSource).toHaveBeenCalledWith("LAN XMLTV Guide", "http://192.168.1.50/epg.xml", true);
  });

  it("supports toggle, priority change, quarantine reset, and delete on sources", async () => {
    const { getByTestId, getByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByTestId("toggle-source-src-1")).toBeTruthy();
    });

    // Toggle enabled
    await act(async () => {
      fireEvent.press(getByTestId("toggle-source-src-1"));
    });
    expect(tvMemory.epgSetSourceEnabled).toHaveBeenCalledWith("src-1", false);

    // Increase priority
    await act(async () => {
      fireEvent.press(getByTestId("priority-up-src-1"));
    });
    expect(tvMemory.epgSetSourcePriority).toHaveBeenCalledWith("src-1", 110);

    // Reset quarantine on src-2
    await act(async () => {
      fireEvent.press(getByTestId("reset-quarantine-src-2"));
    });
    expect(tvMemory.epgResetSourceQuarantine).toHaveBeenCalledWith("src-2");

    // Delete source
    await act(async () => {
      fireEvent.press(getByTestId("delete-source-src-1"));
    });
    expect(getByText("Delete Guide Source")).toBeTruthy();

    await act(async () => {
      fireEvent.press(getByText("Delete"));
    });
    expect(tvMemory.epgDeleteSource).toHaveBeenCalledWith("src-1");
  });
});
