import type { ComponentType } from "react";
import type {
  JioTVNativeBinding,
  JioTVPlayerViewProps,
} from "../modules/jiotv-player/src/types";

export interface JioTVWebAdapter extends JioTVNativeBinding {
  readonly isAvailable: boolean;
}

export const JIOTV_ID_PREFIX = "jiotv:";
export const JIOTV_URL_PREFIX = "jiotv://channel/";

export function isJioTVChannelId(id: string | undefined | null): boolean {
  return typeof id === "string" && id.startsWith(JIOTV_ID_PREFIX) && id.length > JIOTV_ID_PREFIX.length;
}

export function extractJioTVChannelId(id: string | undefined | null): string | null {
  if (!isJioTVChannelId(id)) return null;
  return (id as string).slice(JIOTV_ID_PREFIX.length);
}

export function toJioTVChannelId(rawId: string): string {
  return `${JIOTV_ID_PREFIX}${rawId.trim()}`;
}

export function toJioTVSentinelUrl(rawId: string): string {
  return `${JIOTV_URL_PREFIX}${rawId.trim()}`;
}

const WEB_STUB_ADAPTER: JioTVWebAdapter = {
  isAvailable: false,
  getStatus: () => ({
    authState: "LOGGED_OUT",
    maskedMobile: "",
    quarantined: false,
    forceWidevineL3: false,
  }),
  getDeviceCapabilities: () => ({ isLowRamDevice: false, isOnline: true }),
  getOtpCooldownSec: () => 0,
  acquireClaimDigits: () => false,
  releaseClaimDigits: () => false,
  setPlayWhenReady: () => false,
  setMuted: () => false,
  selectAudioTrack: () => false,
  selectVideoQuality: () => false,
  setKeepScreenOn: () => false,
  setSecureScreen: () => false,
  sendOtp: async () => {
    throw new Error("JIO_NETWORK_ERROR");
  },
  verifyOtp: async () => ({
    authState: "LOGGED_OUT",
    maskedMobile: "",
    quarantined: false,
    forceWidevineL3: false,
  }),
  syncCatalog: async () => ({ count: 0 }),
  listChannels: async () => [],
  searchChannels: async (_q, _limit, _offset, requestId) => ({
    requestId,
    channels: [],
  }),
  getEpg: async () => ({ isStale: true, programs: [] }),
  getEpgWindowBatch: async () => ({}),
  refreshEpg: async () => ({ isStale: true, programs: [] }),
  tuneChannel: async () => false,
  tunePreview: async () => false,
  stopPreview: async () => false,
  stopPlayback: async () => false,
  getDiagnostics: async () => ({ events: [], counters: {} }),
  resetQuarantine: async () => false,
  resetDrmPreference: async () => false,
  logout: async () => false,
  addListener: () => ({ remove: () => {} }),
};

export function getJioTVAdapter(): JioTVWebAdapter {
  return WEB_STUB_ADAPTER;
}

export function resetJioTVAdapterForTest(): void {
  // No-op on web stub.
}

export function getJioTVNativePlayerView(): ComponentType<JioTVPlayerViewProps> | null {
  return null;
}
