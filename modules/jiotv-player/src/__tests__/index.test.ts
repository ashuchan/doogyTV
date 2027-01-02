import { createJioTVAdapter, getJioTVPlayerView } from "../index";
import type { JioTVNativeBinding } from "../types";

jest.mock("expo", () => ({
  requireOptionalNativeModule: jest.fn(() => null),
  requireNativeView: jest.fn(() => {
    throw new Error("unavailable");
  }),
}));

describe("jiotv-player adapter", () => {
  it("returns safe unavailable fallbacks when native module is absent (Web/iOS)", async () => {
    const adapter = createJioTVAdapter(null);
    expect(adapter.isAvailable).toBe(false);
    expect(adapter.getStatus()).toEqual({
      authState: "LOGGED_OUT",
      maskedMobile: "",
      quarantined: false,
      forceWidevineL3: false,
    });
    expect(adapter.getDeviceCapabilities()).toEqual({
      isLowRamDevice: false,
      isOnline: true,
    });
    expect(adapter.getOtpCooldownSec()).toBe(0);
    expect(adapter.acquireClaimDigits("dialpad")).toBe(false);
    expect(adapter.releaseClaimDigits("dialpad")).toBe(false);
    expect(adapter.setPlayWhenReady(true)).toBe(false);
    expect(adapter.setMuted(true)).toBe(false);
    expect(adapter.selectAudioTrack("hin")).toBe(false);
    expect(adapter.selectVideoQuality(720)).toBe(false);
    expect(adapter.setKeepScreenOn(true)).toBe(false);
    expect(adapter.setSecureScreen(true)).toBe(false);
    await expect(adapter.sendOtp("9876543210")).rejects.toThrow("JIO_NETWORK_ERROR");
    expect((await adapter.verifyOtp("9876543210", "123456")).authState).toBe("LOGGED_OUT");
    expect(await adapter.syncCatalog()).toEqual({ count: 0 });
    expect(await adapter.listChannels(null, null, 100, 0)).toEqual([]);
    expect(await adapter.searchChannels("news", 50, 0, 7)).toEqual({
      requestId: 7,
      channels: [],
    });
    expect(await adapter.getEpg("173")).toEqual({ isStale: true, programs: [] });
    expect(await adapter.getEpgWindowBatch(["173"], 1000, 2000)).toEqual({});
    expect(await adapter.refreshEpg("173")).toEqual({ isStale: true, programs: [] });
    expect(await adapter.tuneChannel("173")).toBe(false);
    expect(await adapter.tunePreview("173")).toBe(false);
    expect(await adapter.stopPreview("173")).toBe(false);
    expect(await adapter.stopPlayback()).toBe(false);
    expect(await adapter.getDiagnostics()).toEqual({ events: [], counters: {} });
    expect(await adapter.resetQuarantine()).toBe(false);
    expect(await adapter.resetDrmPreference()).toBe(false);
    expect(await adapter.logout()).toBe(false);
    const sub = adapter.addListener("onJioTVStatus", jest.fn());
    expect(() => sub.remove()).not.toThrow();
    expect(getJioTVPlayerView()).toBeNull();
  });

  it("delegates every method cleanly when native binding is present", async () => {
    const remove = jest.fn();
    const binding: JioTVNativeBinding = {
      getStatus: jest.fn(() => ({
        authState: "LOGGED_IN",
        maskedMobile: "+91 ••••••4321",
        quarantined: false,
        forceWidevineL3: true,
      })),
      getDeviceCapabilities: jest.fn(() => ({ isLowRamDevice: true, isOnline: true })),
      getOtpCooldownSec: jest.fn(() => 45),
      acquireClaimDigits: jest.fn(() => true),
      releaseClaimDigits: jest.fn(() => true),
      setPlayWhenReady: jest.fn(() => true),
      setMuted: jest.fn(() => true),
      selectAudioTrack: jest.fn(() => true),
      selectVideoQuality: jest.fn(() => true),
      setKeepScreenOn: jest.fn(() => true),
      setSecureScreen: jest.fn(() => true),
      sendOtp: jest.fn(async () => ({ cooldownSec: 60 })),
      verifyOtp: jest.fn(async () => ({
        authState: "LOGGED_IN" as const,
        maskedMobile: "+91 ••••••4321",
        quarantined: false,
        forceWidevineL3: false,
      })),
      syncCatalog: jest.fn(async () => ({ count: 800 })),
      listChannels: jest.fn(async () => [
        {
          id: "jiotv:173",
          channelId: "173",
          name: "Aaj Tak",
          logo: "https://jiotvimages.cdn.jio.com/aaj.png",
          category: "News",
          language: "Hindi",
          isHd: true,
          drmType: "NONE",
        },
      ]),
      searchChannels: jest.fn(async (_q, _l, _o, requestId) => ({
        requestId,
        channels: [
          {
            id: "jiotv:173",
            channelId: "173",
            name: "Aaj Tak",
            logo: "https://jiotvimages.cdn.jio.com/aaj.png",
            category: "News",
          },
        ],
      })),
      getEpg: jest.fn(async () => ({ isStale: false, programs: [] })),
      getEpgWindowBatch: jest.fn(async () => ({
        "173": { isStale: false, programs: [] },
      })),
      refreshEpg: jest.fn(async () => ({ isStale: false, programs: [] })),
      tuneChannel: jest.fn(async () => true),
      tunePreview: jest.fn(async () => true),
      stopPreview: jest.fn(async () => true),
      stopPlayback: jest.fn(async () => true),
      getDiagnostics: jest.fn(async () => ({ events: [], counters: { ZAP_START: 1 } })),
      resetQuarantine: jest.fn(async () => true),
      resetDrmPreference: jest.fn(async () => true),
      logout: jest.fn(async () => true),
      addListener: jest.fn(() => ({ remove })),
    };

    const adapter = createJioTVAdapter(binding);
    expect(adapter.isAvailable).toBe(true);
    expect(adapter.getStatus().authState).toBe("LOGGED_IN");
    expect(adapter.getDeviceCapabilities().isLowRamDevice).toBe(true);
    expect(adapter.getOtpCooldownSec()).toBe(45);
    expect(adapter.acquireClaimDigits("otp")).toBe(true);
    expect(adapter.releaseClaimDigits("otp")).toBe(true);
    expect(adapter.setPlayWhenReady(false)).toBe(true);
    expect(adapter.setMuted(true)).toBe(true);
    expect(adapter.selectAudioTrack("hin")).toBe(true);
    expect(adapter.selectVideoQuality(480)).toBe(true);
    expect(adapter.setKeepScreenOn(true)).toBe(true);
    expect(adapter.setSecureScreen(true)).toBe(true);
    expect(await adapter.sendOtp("9876543210")).toEqual({ cooldownSec: 60 });
    expect((await adapter.verifyOtp("9876543210", "123456")).authState).toBe("LOGGED_IN");
    expect(await adapter.syncCatalog()).toEqual({ count: 800 });
    expect((await adapter.listChannels(null, null, 100, 0))[0].language).toBe("Hindi");
    expect((await adapter.searchChannels("aaj", 50, 0, 3)).channels[0].id).toBe("jiotv:173");
    expect((await adapter.getEpg("173")).isStale).toBe(false);
    expect((await adapter.getEpgWindowBatch(["173"], 1000, 2000))["173"].isStale).toBe(false);
    expect(binding.getEpgWindowBatch).toHaveBeenCalledWith(["173"], 1000, 2000);
    expect((await adapter.refreshEpg("173")).isStale).toBe(false);
    expect(await adapter.tuneChannel("173")).toBe(true);
    expect(await adapter.tunePreview("173")).toBe(true);
    expect(await adapter.stopPreview("173")).toBe(true);
    expect(await adapter.stopPlayback()).toBe(true);
    expect((await adapter.getDiagnostics()).counters.ZAP_START).toBe(1);
    expect(await adapter.resetQuarantine()).toBe(true);
    expect(await adapter.resetDrmPreference()).toBe(true);
    expect(await adapter.logout()).toBe(true);
    const sub = adapter.addListener("onJioTVError", jest.fn());
    sub.remove();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
