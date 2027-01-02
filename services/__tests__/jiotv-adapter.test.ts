import {
  JIOTV_ID_PREFIX,
  JIOTV_URL_PREFIX,
  isJioTVChannelId,
  extractJioTVChannelId,
  toJioTVChannelId,
  toJioTVSentinelUrl,
  getJioTVAdapter,
  getJioTVNativePlayerView,
  resetJioTVAdapterForTest,
} from "../jiotv-adapter";
import * as webAdapter from "../jiotv-adapter.web";

jest.mock("expo", () => ({
  requireOptionalNativeModule: jest.fn(() => null),
  requireNativeView: jest.fn(() => {
    throw new Error("unavailable");
  }),
}));

describe("services/jiotv-adapter (.ts and .web.ts)", () => {
  it("handles sentinel IDs and URLs consistently on both native and web", () => {
    expect(JIOTV_ID_PREFIX).toBe("jiotv:");
    expect(JIOTV_URL_PREFIX).toBe("jiotv://channel/");
    expect(toJioTVChannelId(" 173 ")).toBe("jiotv:173");
    expect(toJioTVSentinelUrl(" 173 ")).toBe("jiotv://channel/173");
    expect(isJioTVChannelId("jiotv:173")).toBe(true);
    expect(isJioTVChannelId("jiotv:")).toBe(false);
    expect(isJioTVChannelId("ch-1")).toBe(false);
    expect(isJioTVChannelId(null)).toBe(false);
    expect(extractJioTVChannelId("jiotv:173")).toBe("173");
    expect(extractJioTVChannelId("ch-1")).toBeNull();

    expect(webAdapter.isJioTVChannelId("jiotv:42")).toBe(true);
    expect(webAdapter.extractJioTVChannelId("jiotv:42")).toBe("42");
    expect(webAdapter.toJioTVChannelId("42")).toBe("jiotv:42");
    expect(webAdapter.toJioTVSentinelUrl("42")).toBe("jiotv://channel/42");
  });

  it("memoizes native adapter safely and returns web stub with zero native imports", async () => {
    resetJioTVAdapterForTest();
    const a1 = getJioTVAdapter();
    const a2 = getJioTVAdapter();
    expect(a1).toBe(a2);
    expect(a1.isAvailable).toBe(false);
    expect(getJioTVNativePlayerView()).toBeNull();

    const w = webAdapter.getJioTVAdapter();
    expect(w.isAvailable).toBe(false);
    expect(w.getStatus().authState).toBe("LOGGED_OUT");
    expect(w.getDeviceCapabilities()).toEqual({ isLowRamDevice: false, isOnline: true });
    expect(w.getOtpCooldownSec()).toBe(0);
    expect(w.acquireClaimDigits("a")).toBe(false);
    expect(w.releaseClaimDigits("a")).toBe(false);
    expect(w.setPlayWhenReady(true)).toBe(false);
    expect(w.setMuted(true)).toBe(false);
    expect(w.selectAudioTrack("hin")).toBe(false);
    expect(w.selectVideoQuality(720)).toBe(false);
    expect(w.setKeepScreenOn(true)).toBe(false);
    expect(w.setSecureScreen(true)).toBe(false);
    await expect(w.sendOtp("9876543210")).rejects.toThrow("JIO_NETWORK_ERROR");
    expect((await w.verifyOtp("9876543210", "123456")).authState).toBe("LOGGED_OUT");
    expect(await w.syncCatalog()).toEqual({ count: 0 });
    expect(await w.listChannels(null, null, 10, 0)).toEqual([]);
    expect(await w.searchChannels("a", 10, 0, 5)).toEqual({ requestId: 5, channels: [] });
    expect(await w.getEpg("173")).toEqual({ isStale: true, programs: [] });
    expect(await w.getEpgWindowBatch(["173"], 1000, 2000)).toEqual({});
    expect(await w.refreshEpg("173")).toEqual({ isStale: true, programs: [] });
    expect(await w.tuneChannel("173")).toBe(false);
    expect(await w.tunePreview("173")).toBe(false);
    expect(await w.stopPreview("173")).toBe(false);
    expect(await w.stopPlayback()).toBe(false);
    expect(await w.getDiagnostics()).toEqual({ events: [], counters: {} });
    expect(await w.resetQuarantine()).toBe(false);
    expect(await w.resetDrmPreference()).toBe(false);
    expect(await w.logout()).toBe(false);
    expect(() => w.addListener("onJioTVStatus", jest.fn()).remove()).not.toThrow();
    expect(webAdapter.getJioTVNativePlayerView()).toBeNull();
    expect(() => webAdapter.resetJioTVAdapterForTest()).not.toThrow();
  });
});
