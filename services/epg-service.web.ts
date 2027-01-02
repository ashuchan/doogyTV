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
import { canUseCorsProxy } from "@/utils/m3u-parser";
import {
  computeNowNext,
  computeProgramProgress,
  isIptvEpgBuildEnabled,
  type EpgNowNext,
  type EpgSourceType,
  type IEpgService,
  type NowNextResult,
} from "./epg-service";

export {
  computeNowNext,
  computeProgramProgress,
  isIptvEpgBuildEnabled,
  type EpgNowNext,
  type EpgSourceType,
  type IEpgService,
  type NowNextResult,
};

export const MAX_WEB_EPG_CHANNELS = 300;

export class WebEpgService implements IEpgService {
  async getNowNext(
    channelOrId: { id: string; source?: string } | string,
    nowMs: number = Date.now()
  ): Promise<EpgNowNext | null> {
    const channelId = typeof channelOrId === "string" ? channelOrId : channelOrId.id;
    const source = typeof channelOrId === "string" ? undefined : channelOrId.source;

    if (source === "jiotv" || isJioTVChannelId(channelId)) {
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

    return null;
  }

  async getGuideWindow(
    channels: Array<{ id: string; source?: string } | string>,
    windowStartMs: number,
    windowEndMs: number
  ): Promise<Record<string, EpgProgramItem[]>> {
    const jioIds: string[] = [];
    for (const ch of channels.slice(0, MAX_WEB_EPG_CHANNELS)) {
      const channelId = typeof ch === "string" ? ch : ch.id;
      const source = typeof ch === "string" ? undefined : ch.source;
      if (source === "jiotv" || isJioTVChannelId(channelId)) {
        jioIds.push(channelId);
      }
    }

    if (jioIds.length === 0) return {};

    const adapter = getJioTVAdapter();
    const result: Record<string, EpgProgramItem[]> = {};

    await Promise.all(
      jioIds.map(async (chId) => {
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

  async syncAll(): Promise<EpgSyncStatusResult[]> {
    return [];
  }

  async syncSource(sourceId: string): Promise<EpgSyncStatusResult> {
    return { sourceId, status: "disabled", matchedChannels: 0, programCount: 0 };
  }

  acquirePlaybackPreemption(): boolean {
    return true;
  }

  releasePlaybackPreemption(): boolean {
    return true;
  }

  isPlaybackPreempted(): boolean {
    return false;
  }

  async setChannelOverride(): Promise<boolean> {
    return true;
  }

  async clearChannelOverride(): Promise<boolean> {
    return true;
  }

  validateUrl(url: string): boolean {
    return canUseCorsProxy(url);
  }
}

export const epgService: IEpgService = new WebEpgService();
export default epgService;
