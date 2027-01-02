import type {
  EpgChannelOverrideItem,
  EpgProgramItem,
  EpgProgramSearchItem,
  EpgSourceChannelItem,
  EpgSyncStatusResult,
} from "@/modules/tv-memory/src/types";

export type EpgSourceType = "iptv" | "jiotv";

export interface EpgNowNext {
  readonly channelId: string;
  readonly source: EpgSourceType;
  readonly now: EpgProgramItem | null;
  readonly next: EpgProgramItem | null;
  readonly matchTier: number;
  readonly effectiveShiftMin: number;
  readonly updatedAtMs: number;
}

export interface NowNextResult {
  now: EpgProgramItem | null;
  next: EpgProgramItem | null;
}

export type JioDwellEligibility = () => boolean;

/** Bounded batch chunk size guaranteeing chunk * 48 <= 2400 native row cap. */
export const JIO_EPG_BATCH_CHUNK_SIZE = 48;

export const MAX_EPG_TIME_SHIFT_MIN = 720; // ±12h
export const EPG_TIME_SHIFT_STEP_MIN = 30;
export const MAX_EPG_SOURCE_CHANNEL_SEARCH_LIMIT = 50;
export const MAX_EPG_PROGRAM_SEARCH_LIMIT = 30;
export const MIN_EPG_PROGRAM_SEARCH_LEN = 3;

export const isIptvEpgBuildEnabled = (): boolean => {
  const env = process.env as Record<string, string | undefined>;
  return env["EXPO_PUBLIC_IPTV_EPG_ENABLED"] !== "false";
};

/**
 * Formats a minute offset clamped to [-720, +720] as `0:00`, `+0:30`, `-1:00`, etc.
 * Prevents `-0:00` for small negative inputs.
 */
export function formatTimeOffset(offsetMin: number): string {
  if (!Number.isFinite(offsetMin)) return "0:00";
  const rounded = Math.round(
    Math.max(-MAX_EPG_TIME_SHIFT_MIN, Math.min(MAX_EPG_TIME_SHIFT_MIN, offsetMin))
  );
  if (rounded === 0) return "0:00";
  const sign = rounded > 0 ? "+" : "-";
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 60);
  const mins = (abs % 60).toString().padStart(2, "0");
  return `${sign}${hours}:${mins}`;
}

/**
 * Formats an epoch millisecond timestamp as local `h:mm AM/PM`.
 * Returns `""` for non-finite or invalid dates.
 */
export function formatEpgTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return "";
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "";
  const hours = d.getHours();
  const minutes = d.getMinutes().toString().padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 || 12;
  return `${h12}:${minutes} ${ampm}`;
}

/**
 * Computes Now and Next programs according to exact timestamp overlap and boundary rules:
 * - now: startEpochMs <= nowMs && nowMs < endEpochMs (at nowMs === startEpochMs, actively running)
 * - next: now ? startEpochMs >= now.endEpochMs : startEpochMs > nowMs
 */
export function computeNowNext(
  programs: readonly EpgProgramItem[],
  nowMs: number = Date.now()
): NowNextResult {
  if (!programs || programs.length === 0) {
    return { now: null, next: null };
  }

  let now: EpgProgramItem | null = null;
  for (let i = 0; i < programs.length; i++) {
    const p = programs[i];
    if (p.startEpochMs <= nowMs && nowMs < p.endEpochMs) {
      now = p;
      break;
    }
  }

  let next: EpgProgramItem | null = null;
  for (let i = 0; i < programs.length; i++) {
    const p = programs[i];
    if (now !== null) {
      if (p.startEpochMs >= now.endEpochMs) {
        if (!next || p.startEpochMs < next.startEpochMs) {
          next = p;
        }
      }
    } else {
      if (p.startEpochMs > nowMs) {
        if (!next || p.startEpochMs < next.startEpochMs) {
          next = p;
        }
      }
    }
  }

  return { now, next };
}

export function computeProgramProgress(
  program: EpgProgramItem | null,
  nowMs: number = Date.now()
): number {
  if (!program || program.endEpochMs <= program.startEpochMs) {
    return 0;
  }
  const ratio = (nowMs - program.startEpochMs) / (program.endEpochMs - program.startEpochMs);
  return Math.min(1, Math.max(0, ratio));
}

export interface IEpgService {
  getNowNext(
    channel: { id: string; source?: string } | string,
    nowMs?: number
  ): Promise<EpgNowNext | null>;
  getGuideWindow(
    channels: Array<{ id: string; source?: string } | string>,
    windowStartMs: number,
    windowEndMs: number
  ): Promise<Record<string, EpgProgramItem[]>>;
  requestFocusedJioRefresh?(
    channelId: string,
    windowStartMs: number,
    windowEndMs: number,
    onUpdated: (programs: EpgProgramItem[]) => void,
    isEligible: JioDwellEligibility
  ): () => void;
  cancelAndDrainRefreshQueue?(clearStale?: boolean): void;
  syncAll(forceRefresh?: boolean): Promise<EpgSyncStatusResult[]>;
  syncSource(sourceId: string, forceRefresh?: boolean): Promise<EpgSyncStatusResult>;
  acquirePlaybackPreemption(ownerId: string): boolean;
  releasePlaybackPreemption(ownerId: string): boolean;
  isPlaybackPreempted(): boolean;
  setChannelOverride(
    channelId: string,
    sourceId: string,
    xmltvId: string,
    timeShiftMin?: number
  ): Promise<boolean>;
  getChannelOverride(channelId: string): Promise<EpgChannelOverrideItem | null>;
  clearChannelOverride(channelId: string): Promise<boolean>;
  searchSourceChannels(
    sourceId: string,
    query: string,
    limit?: number
  ): Promise<EpgSourceChannelItem[]>;
  searchPrograms(
    query: string,
    nowMs?: number,
    limit?: number
  ): Promise<EpgProgramSearchItem[]>;
  validateUrl?(url: string): boolean;
}
