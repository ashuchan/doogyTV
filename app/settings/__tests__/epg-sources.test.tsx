import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, fireEvent, act, waitFor } from "@testing-library/react-native";
import EpgSourcesScreen, {
  isEpgSourceQuarantined,
  isEpgSourceSynced,
} from "../epg-sources";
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

  it("evaluates quarantine threshold (>= 5) and synced badge helpers accurately", () => {
    expect(isEpgSourceQuarantined(undefined)).toBe(false);
    expect(isEpgSourceQuarantined({ status: "idle", consecutiveFailures: 3 })).toBe(false);
    expect(isEpgSourceQuarantined({ status: "idle", consecutiveFailures: 4 })).toBe(false);
    expect(isEpgSourceQuarantined({ status: "idle", consecutiveFailures: 5 })).toBe(true);
    expect(isEpgSourceQuarantined({ status: "quarantined", consecutiveFailures: 0 })).toBe(true);

    expect(isEpgSourceSynced({ status: "synced", lastSyncedMs: 0, consecutiveFailures: 1 })).toBe(true);
    expect(isEpgSourceSynced({ status: "idle", lastSyncedMs: 12345, consecutiveFailures: 0 })).toBe(true);
    expect(isEpgSourceSynced({ status: "idle", lastSyncedMs: 0, consecutiveFailures: 0 })).toBe(false);
    expect(isEpgSourceSynced({ status: "idle", lastSyncedMs: 12345, consecutiveFailures: 2 })).toBe(false);
  });

  it("does not mark 3 or 4 failures as quarantined and quarantines at 5 failures", async () => {
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([
      {
        ...mockSources[0],
        id: "src-f3",
        name: "Three Fails Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 3,
      },
      {
        ...mockSources[0],
        id: "src-f4",
        name: "Four Fails Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 4,
      },
      {
        ...mockSources[0],
        id: "src-f5",
        name: "Five Fails Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 5,
      },
    ]);

    const { getAllByText, queryByTestId, getByTestId } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByTestId("source-row-src-f3")).toBeTruthy();
    });

    expect(queryByTestId("reset-quarantine-src-f3")).toBeNull();
    expect(queryByTestId("reset-quarantine-src-f4")).toBeNull();
    expect(getByTestId("reset-quarantine-src-f5")).toBeTruthy();
    expect(getAllByText("QUARANTINED")).toHaveLength(1);
    expect(getAllByText("IDLE")).toHaveLength(2);
  });

  it("renders green SYNCED badge for idle synced sources and amber IDLE otherwise", async () => {
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([
      {
        ...mockSources[0],
        id: "src-idle-synced",
        name: "Idle Synced Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 0,
      },
      {
        ...mockSources[0],
        id: "src-idle-never",
        name: "Idle Never Synced",
        status: "idle" as const,
        lastSyncedMs: 0,
        consecutiveFailures: 0,
      },
      {
        ...mockSources[0],
        id: "src-idle-failing",
        name: "Idle Failing Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 2,
      },
    ]);

    const { getByText, getAllByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByText("SYNCED")).toBeTruthy();
    });

    const syncedText = getByText("SYNCED");
    expect(syncedText.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: "#2ECC71" })])
    );

    const idleBadges = getAllByText("IDLE");
    expect(idleBadges).toHaveLength(2);
    for (const badge of idleBadges) {
      expect(badge.props.style).toEqual(
        expect.arrayContaining([expect.objectContaining({ color: "#F2B94B" })])
      );
    }
  });

  it("navigates D-pad source actions using the 5-failure quarantine threshold", async () => {
    jest.spyOn(tvMemory, "epgGetSources").mockResolvedValue([
      {
        ...mockSources[0],
        id: "src-dpad-4",
        name: "Four Fails Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 4,
      },
      {
        ...mockSources[0],
        id: "src-dpad-5",
        name: "Five Fails Feed",
        status: "idle" as const,
        lastSyncedMs: 1700000000000,
        consecutiveFailures: 5,
      },
    ]);

    const { getByTestId, getByText } = render(<EpgSourcesScreen />);

    await waitFor(() => {
      expect(getByTestId("source-row-src-dpad-4")).toBeTruthy();
    });

    // Move from Section 1 (Actions) -> Section 2 (4 failures, NOT quarantined) -> Right x4 clamped at index 3 (Delete)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    for (let i = 0; i < 4; i++) {
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      });
    }
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(tvMemory.epgResetSourceQuarantine).not.toHaveBeenCalled();
    expect(getByText("Delete Guide Source")).toBeTruthy();
    act(() => {
      fireEvent.press(getByText("Keep"));
    });

    // Move to Section 3 (5 failures, quarantined) -> Right x3 -> index 3 (Reset Quarantine)
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "down", keyCode: 20 });
    });
    for (let i = 0; i < 3; i++) {
      act(() => {
        DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      });
    }
    await act(async () => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });

    expect(tvMemory.epgResetSourceQuarantine).toHaveBeenCalledWith("src-dpad-5");
  });
});
