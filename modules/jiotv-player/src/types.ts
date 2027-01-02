export type JioAuthState =
  | "LOGGED_OUT"
  | "LOGGED_IN"
  | "REAUTH_REQUIRED"
  | "VAULT_UNAVAILABLE";

export type JioErrorCode =
  | "JIO_NETWORK_ERROR"
  | "JIO_AUTH_INVALID_OTP"
  | "JIO_AUTH_OTP_COOLDOWN"
  | "JIO_AUTH_ATTEMPTS_EXCEEDED"
  | "JIO_AUTH_INVALID_PHONE"
  | "JIO_AUTH_NON_JIO_NUMBER"
  | "JIO_REAUTH_REQUIRED"
  | "JIO_PLAN_3012"
  | "JIO_GEO_BLOCKED"
  | "JIO_RATE_LIMITED_429"
  | "JIO_INSECURE_TRANSPORT"
  | "JIO_DRM_UNSUPPORTED"
  | "JIO_DRM_LICENSE_DENIED"
  | "JIO_CIRCUIT_OPEN"
  | "JIO_QUARANTINED"
  | "JIO_VAULT_UNAVAILABLE"
  | "JIO_CATALOG_ERROR"
  | "JIO_EPG_ERROR"
  | "JIO_PLAYBACK_ERROR";

export interface JioStatus {
  authState: JioAuthState;
  maskedMobile: string;
  quarantined: boolean;
  forceWidevineL3: boolean;
}

export interface JioDeviceCapabilities {
  isLowRamDevice: boolean;
  isOnline: boolean;
}

export interface JioSearchChannel {
  id: string;
  channelId: string;
  name: string;
  logo: string;
  category: string;
}

export interface JioCatalogItem extends JioSearchChannel {
  language: string;
  isHd: boolean;
  drmType: string;
}

export interface JioSearchResponse {
  requestId: number;
  channels: JioSearchChannel[];
}

export interface JioEpgProgram {
  title: string;
  description: string;
  category: string;
  startEpochMs: number;
  endEpochMs: number;
}

export interface JioEpgResponse {
  isStale: boolean;
  programs: JioEpgProgram[];
}

export interface JioDiagnosticsEvent {
  timestampMs: number;
  eventCode: string;
  httpStatus?: number | null;
  channelId?: string | null;
  durationMs?: number | null;
  errorEnum?: JioErrorCode | null;
}

export interface JioDiagnosticsSnapshot {
  events: JioDiagnosticsEvent[];
  counters: Record<string, number>;
}

export interface JioTVPlayerViewProps {
  channelId?: string | null;
  isMuted?: boolean;
  resizeMode?: "contain" | "cover";
  isActive?: boolean;
  onPlaybackState?: (evt: { nativeEvent: { state: string; isPlaying: boolean } }) => void;
  onTrackInfo?: (evt: {
    nativeEvent: {
      audioTracks: Array<Record<string, string>>;
      videoQualities: Array<Record<string, number | string>>;
    };
  }) => void;
  onError?: (evt: { nativeEvent: { code: JioErrorCode; message: string } }) => void;
  onFirstFrame?: (evt: { nativeEvent: { ready: boolean } }) => void;
}

export interface JioTVNativeBinding {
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
