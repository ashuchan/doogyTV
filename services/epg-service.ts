import { tvMemory } from "@/modules/tv-memory";
import type {
  EpgNowNextItem,
  EpgProgramItem,
  EpgSyncStatusResult,
} from "@/modules/tv-memory/src/types";
import {
  extractJioTVChannelId,
  getJioTVAdapter,
  isJioTVChannelId,
} from "@/services/jiotv-adapter";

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

export const isIptvEpgBuildEnabled = (): boolean => {
  const env = process.env as Record<string, string | undefined>;
  return env["EXPO_PUBLIC_IPTV_EPG_ENABLED"] !== "false";
};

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
  clearChannelOverride(channelId: string): Promise<boolean>;
  validateUrl?(url: string): boolean;
}

export class EpgService implements IEpgService {
  async getNowNext(
    channelOrId: { id: string; source?: string } | string,
    nowMs: number = Date.now()
  ): Promise<EpgNowNext | null> {
    const channelId = typeof channelOrId === "string" ? channelOrId : channelOrId.id;
    const source = typeof channelOrId === "string" ? undefined : channelOrId.source;

    if (source === "jiotv" || isJioTVChannelId(channelId)) {
      return this.getJioTvNowNext(channelId, nowMs);
    }
    return this.getIptvNowNext(channelId, nowMs);
  }

  private async getJioTvNowNext(channelId: string, nowMs: number): Promise<EpgNowNext | null> {
    const cleanId = extractJioTVChannelId(channelId) || channelId;
    const adapter = getJioTVAdapter();
    const res = await adapter.getEpg(cleanId);
    if (!res || !res.programs || res.programs.length === 0) {
      return null;
    }

    const mapped: EpgProgramItem[] = res.programs.map((p) => ({
      channelId,
      startEpochMs: p.startEpochMs,
      endEpochMs: p.endEpochMs,
      title: p.title,
      description: p.description,
      category: p.category,
    }));

    const { now, next } = computeNowNext(mapped, nowMs);
    return {
      channelId,
      source: "jiotv",
      now,
      next,
      matchTier: -1,
      effectiveShiftMin: 0,
      updatedAtMs: Date.now(),
    };
  }

  private async getIptvNowNext(channelId: string, nowMs: number): Promise<EpgNowNext | null> {
    if (!isIptvEpgBuildEnabled()) {
      return null;
    }
    const res: EpgNowNextItem | null = await tvMemory.epgGetNowNext(channelId, nowMs);
    if (!res) {
      return null;
    }
    return {
      channelId: res.channelId,
      source: "iptv",
      now: res.now,
      next: res.next,
      matchTier: res.matchTier,
      effectiveShiftMin: res.effectiveShiftMin,
      updatedAtMs: Date.now(),
    };
  }

  async getGuideWindow(
    channels: Array<{ id: string; source?: string } | string>,
    windowStartMs: number,
    windowEndMs: number
  ): Promise<Record<string, EpgProgramItem[]>> {
    const iptvIds: string[] = [];
    const jioIds: string[] = [];

    for (const ch of channels) {
      const channelId = typeof ch === "string" ? ch : ch.id;
      const source = typeof ch === "string" ? undefined : ch.source;
      if (source === "jiotv" || isJioTVChannelId(channelId)) {
        jioIds.push(channelId);
      } else {
        iptvIds.push(channelId);
      }
    }

    const [iptvMap, jioMap] = await Promise.all([
      iptvIds.length > 0 && isIptvEpgBuildEnabled()
        ? tvMemory.epgGetGuideWindow(iptvIds, windowStartMs, windowEndMs)
        : Promise.resolve({}),
      jioIds.length > 0
        ? this.getJioTvGuideWindow(jioIds, windowStartMs, windowEndMs)
        : Promise.resolve({}),
    ]);

    return { ...iptvMap, ...jioMap };
  }

  private async getJioTvGuideWindow(
    channelIds: string[],
    windowStartMs: number,
    windowEndMs: number
  ): Promise<Record<string, EpgProgramItem[]>> {
    const adapter = getJioTVAdapter();
    const result: Record<string, EpgProgramItem[]> = {};

    await Promise.all(
      channelIds.map(async (chId) => {
        const cleanId = extractJioTVChannelId(chId) || chId;
        const res = await adapter.getEpg(cleanId);
        if (res && res.programs) {
          result[chId] = res.programs
            .filter((p) => p.endEpochMs > windowStartMs && p.startEpochMs < windowEndMs)
            .map((p) => ({
              channelId: chId,
              startEpochMs: p.startEpochMs,
              endEpochMs: p.endEpochMs,
              title: p.title,
              description: p.description,
              category: p.category,
            }));
        }
      })
    );

    return result;
  }

  async syncAll(forceRefresh?: boolean): Promise<EpgSyncStatusResult[]> {
    if (!isIptvEpgBuildEnabled()) {
      return [];
    }
    return tvMemory.epgSyncAll(forceRefresh);
  }

  async syncSource(sourceId: string, forceRefresh?: boolean): Promise<EpgSyncStatusResult> {
    if (!isIptvEpgBuildEnabled()) {
      return { sourceId, status: "disabled", matchedChannels: 0, programCount: 0 };
    }
    return tvMemory.epgSyncSource(sourceId, forceRefresh);
  }

  acquirePlaybackPreemption(ownerId: string): boolean {
    return tvMemory.epgAcquirePlaybackPreemption(ownerId);
  }

  releasePlaybackPreemption(ownerId: string): boolean {
    return tvMemory.epgReleasePlaybackPreemption(ownerId);
  }

  isPlaybackPreempted(): boolean {
    return tvMemory.epgIsPlaybackPreempted();
  }

  async setChannelOverride(
    channelId: string,
    sourceId: string,
    xmltvId: string,
    timeShiftMin?: number
  ): Promise<boolean> {
    return tvMemory.epgSetChannelOverride(channelId, sourceId, xmltvId, timeShiftMin);
  }

  async clearChannelOverride(channelId: string): Promise<boolean> {
    return tvMemory.epgClearChannelOverride(channelId);
  }
}

export const epgService: IEpgService = new EpgService();
export default epgService;
