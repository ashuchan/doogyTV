import { requireOptionalNativeModule, requireNativeView } from "expo";
import type { ComponentType } from "react";
import type {
  JioCatalogItem,
  JioDeviceCapabilities,
  JioDiagnosticsSnapshot,
  JioEpgResponse,
  JioSearchResponse,
  JioStatus,
  JioTVNativeBinding,
  JioTVPlayerViewProps,
} from "./types";

export * from "./types";

const DEFAULT_UNAVAILABLE_STATUS: JioStatus = {
  authState: "LOGGED_OUT",
  maskedMobile: "",
  quarantined: false,
  forceWidevineL3: false,
};

const DEFAULT_CAPABILITIES: JioDeviceCapabilities = {
  isLowRamDevice: false,
  isOnline: true,
};

export interface JioTVAdapter {
  readonly isAvailable: boolean;
  getStatus(): JioStatus;
  getDeviceCapabilities(): JioDeviceCapabilities;
  getOtpCooldownSec(): number;
  acquireClaimDigits(ownerId: string): boolean;
  releaseClaimDigits(ownerId: string): boolean;
  setPlayWhenReady(play: boolean): boolean;
  setMuted(muted: boolean): boolean;
  selectAudioTrack(language: string | null): boolean;
  selectVideoQuality(maxHeightPx: number): boolean;
  setKeepScreenOn(enabled: boolean): boolean;
  setSecureScreen(enabled: boolean): boolean;
  sendOtp(mobile: string): Promise<{ cooldownSec: number }>;
  verifyOtp(mobile: string, otp: string): Promise<JioStatus>;
  syncCatalog(): Promise<{ count: number }>;
  listChannels(
    category: string | null,
    language: string | null,
    limit: number,
    offset: number
  ): Promise<JioCatalogItem[]>;
  searchChannels(
    query: string,
    limit: number,
    offset: number,
    requestId: number
  ): Promise<JioSearchResponse>;
  getEpg(channelId: string): Promise<JioEpgResponse>;
  getEpgWindowBatch(
    channelIds: string[],
    windowStartMs: number,
    windowEndMs: number
  ): Promise<Record<string, JioEpgResponse>>;
  refreshEpg(channelId: string): Promise<JioEpgResponse>;
  tuneChannel(channelId: string): Promise<boolean>;
  tunePreview(channelId: string): Promise<boolean>;
  stopPreview(channelId: string): Promise<boolean>;
  stopPlayback(): Promise<boolean>;
  getDiagnostics(): Promise<JioDiagnosticsSnapshot>;
  resetQuarantine(): Promise<boolean>;
  resetDrmPreference(): Promise<boolean>;
  logout(): Promise<boolean>;
  addListener(
    eventName: "onJioTVStatus" | "onJioTVError",
    listener: (payload: Record<string, unknown>) => void
  ): { remove(): void };
}

function getOptionalNativeBinding(): JioTVNativeBinding | null {
  try {
    return requireOptionalNativeModule<JioTVNativeBinding>("JioTVPlayer") ?? null;
  } catch {
    return null;
  }
}

export function createJioTVAdapter(
  nativeBinding: JioTVNativeBinding | null = getOptionalNativeBinding()
): JioTVAdapter {
  if (!nativeBinding) {
    return {
      isAvailable: false,
      getStatus: () => ({ ...DEFAULT_UNAVAILABLE_STATUS }),
      getDeviceCapabilities: () => ({ ...DEFAULT_CAPABILITIES }),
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
      verifyOtp: async () => ({ ...DEFAULT_UNAVAILABLE_STATUS }),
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
  }

  return {
    isAvailable: true,
    getStatus: () => nativeBinding.getStatus(),
    getDeviceCapabilities: () => nativeBinding.getDeviceCapabilities(),
    getOtpCooldownSec: () => nativeBinding.getOtpCooldownSec(),
    acquireClaimDigits: (ownerId) => nativeBinding.acquireClaimDigits(ownerId),
    releaseClaimDigits: (ownerId) => nativeBinding.releaseClaimDigits(ownerId),
    setPlayWhenReady: (play) => nativeBinding.setPlayWhenReady(play),
    setMuted: (muted) => nativeBinding.setMuted(muted),
    selectAudioTrack: (language) => nativeBinding.selectAudioTrack(language),
    selectVideoQuality: (maxHeightPx) => nativeBinding.selectVideoQuality(maxHeightPx),
    setKeepScreenOn: (enabled) => nativeBinding.setKeepScreenOn(enabled),
    setSecureScreen: (enabled) => nativeBinding.setSecureScreen(enabled),
    sendOtp: (mobile) => nativeBinding.sendOtp(mobile),
    verifyOtp: (mobile, otp) => nativeBinding.verifyOtp(mobile, otp),
    syncCatalog: () => nativeBinding.syncCatalog(),
    listChannels: (category, language, limit, offset) =>
      nativeBinding.listChannels(category, language, limit, offset),
    searchChannels: (query, limit, offset, requestId) =>
      nativeBinding.searchChannels(query, limit, offset, requestId),
    getEpg: (channelId) => nativeBinding.getEpg(channelId),
    getEpgWindowBatch: (channelIds, windowStartMs, windowEndMs) =>
      nativeBinding.getEpgWindowBatch(channelIds, windowStartMs, windowEndMs),
    refreshEpg: (channelId) => nativeBinding.refreshEpg(channelId),
    tuneChannel: (channelId) => nativeBinding.tuneChannel(channelId),
    tunePreview: (channelId) => nativeBinding.tunePreview(channelId),
    stopPreview: (channelId) => nativeBinding.stopPreview(channelId),
    stopPlayback: () => nativeBinding.stopPlayback(),
    getDiagnostics: () => nativeBinding.getDiagnostics(),
    resetQuarantine: () => nativeBinding.resetQuarantine(),
    resetDrmPreference: () => nativeBinding.resetDrmPreference(),
    logout: () => nativeBinding.logout(),
    addListener: (eventName, listener) => nativeBinding.addListener(eventName, listener),
  };
}

let cachedNativeView: ComponentType<JioTVPlayerViewProps> | null | undefined;

export function getJioTVPlayerView(): ComponentType<JioTVPlayerViewProps> | null {
  if (cachedNativeView !== undefined) return cachedNativeView;
  try {
    cachedNativeView = requireNativeView<JioTVPlayerViewProps>("JioTVPlayer");
  } catch {
    cachedNativeView = null;
  }
  return cachedNativeView;
}
