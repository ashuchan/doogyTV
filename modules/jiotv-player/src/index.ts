import { requireOptionalNativeModule, requireNativeView } from "expo";
import type { ComponentType } from "react";
import type {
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
  acquireClaimDigits(ownerId: string): boolean;
  releaseClaimDigits(ownerId: string): boolean;
  searchChannels(
    query: string,
    limit: number,
    offset: number,
    requestId: number
  ): Promise<JioSearchResponse>;
  getEpg(channelId: string): Promise<JioEpgResponse>;
  getDiagnostics(): Promise<JioDiagnosticsSnapshot>;
  resetQuarantine(): Promise<boolean>;
  resetDrmPreference(): Promise<boolean>;
  logout(): Promise<boolean>;
  addListener(
    eventName: "onJioTVStatus" | "onJioTVError",
    listener: (payload: Record<string, unknown>) => void
  ): { remove(): void };
}

export function createJioTVAdapter(
  nativeBinding: JioTVNativeBinding | null = requireOptionalNativeModule<JioTVNativeBinding>(
    "JioTVPlayer"
  )
): JioTVAdapter {
  if (!nativeBinding) {
    return {
      isAvailable: false,
      getStatus: () => ({ ...DEFAULT_UNAVAILABLE_STATUS }),
      getDeviceCapabilities: () => ({ ...DEFAULT_CAPABILITIES }),
      acquireClaimDigits: () => false,
      releaseClaimDigits: () => false,
      searchChannels: async (_q, _limit, _offset, requestId) => ({
        requestId,
        channels: [],
      }),
      getEpg: async () => ({ isStale: true, programs: [] }),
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
    acquireClaimDigits: (ownerId) => nativeBinding.acquireClaimDigits(ownerId),
    releaseClaimDigits: (ownerId) => nativeBinding.releaseClaimDigits(ownerId),
    searchChannels: (query, limit, offset, requestId) =>
      nativeBinding.searchChannels(query, limit, offset, requestId),
    getEpg: (channelId) => nativeBinding.getEpg(channelId),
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
