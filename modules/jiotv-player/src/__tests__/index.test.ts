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
    expect(adapter.acquireClaimDigits("dialpad")).toBe(false);
    expect(adapter.releaseClaimDigits("dialpad")).toBe(false);
    expect(await adapter.searchChannels("news", 50, 0, 7)).toEqual({
      requestId: 7,
      channels: [],
    });
    expect(await adapter.getEpg("173")).toEqual({ isStale: true, programs: [] });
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
      acquireClaimDigits: jest.fn(() => true),
      releaseClaimDigits: jest.fn(() => true),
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
    expect(adapter.acquireClaimDigits("otp")).toBe(true);
    expect(adapter.releaseClaimDigits("otp")).toBe(true);
    expect((await adapter.searchChannels("aaj", 50, 0, 3)).channels[0].id).toBe("jiotv:173");
    expect((await adapter.getEpg("173")).isStale).toBe(false);
    expect((await adapter.getDiagnostics()).counters.ZAP_START).toBe(1);
    expect(await adapter.resetQuarantine()).toBe(true);
    expect(await adapter.resetDrmPreference()).toBe(true);
    expect(await adapter.logout()).toBe(true);
    const sub = adapter.addListener("onJioTVError", jest.fn());
    sub.remove();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
