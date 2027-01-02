import type {
  EpgProgramItem,
  EpgSyncStatusResult,
} from "@/modules/tv-memory/src/types";
import type { JioEpgResponse } from "@/modules/jiotv-player/src/types";
import {
  extractJioTVChannelId,
  getJioTVAdapter,
  isJioTVChannelId,
} from "@/services/jiotv-adapter";
import { canUseCorsProxy } from "@/utils/m3u-parser";
import {
  JIO_EPG_BATCH_CHUNK_SIZE,
  computeNowNext,
  computeProgramProgress,
  formatEpgTime,
  isIptvEpgBuildEnabled,
  type EpgNowNext,
  type EpgSourceType,
  type IEpgService,
  type JioDwellEligibility,
  type NowNextResult,
} from "./epg-service.shared";

export {
  JIO_EPG_BATCH_CHUNK_SIZE,
  computeNowNext,
  computeProgramProgress,
  formatEpgTime,
  isIptvEpgBuildEnabled,
  type EpgNowNext,
  type EpgSourceType,
  type IEpgService,
  type JioDwellEligibility,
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
    const adapter = getJioTVAdapter();
    if (typeof adapter.getEpgWindowBatch !== "function") {
      return {};
    }

    const rawToCallerIds = new Map<string, string[]>();
    for (const ch of channels.slice(0, MAX_WEB_EPG_CHANNELS)) {
      const channelId = typeof ch === "string" ? ch : ch.id;
      const source = typeof ch === "string" ? undefined : ch.source;
      if (source === "jiotv" || isJioTVChannelId(channelId)) {
        const cleanId = (extractJioTVChannelId(channelId) || channelId).trim();
        if (!cleanId) continue;
        const existing = rawToCallerIds.get(cleanId);
        if (existing) {
          if (!existing.includes(channelId)) existing.push(channelId);
        } else {
          rawToCallerIds.set(cleanId, [channelId]);
        }
      }
    }

    const rawIds = Array.from(rawToCallerIds.keys());
    if (rawIds.length === 0) return {};

    const result: Record<string, EpgProgramItem[]> = {};
    for (let i = 0; i < rawIds.length; i += JIO_EPG_BATCH_CHUNK_SIZE) {
      const chunk = rawIds.slice(i, i + JIO_EPG_BATCH_CHUNK_SIZE);
      let batch: Record<string, JioEpgResponse> = {};
      try {
        batch = (await adapter.getEpgWindowBatch(chunk, windowStartMs, windowEndMs)) ?? {};
      } catch {
        continue;
      }

      for (const rawId of chunk) {
        const entry = batch[rawId];
        if (!entry || !Array.isArray(entry.programs)) continue;
        const callers = rawToCallerIds.get(rawId) ?? [];
        for (const callerId of callers) {
          result[callerId] = entry.programs
            .filter((p) => p.endEpochMs > windowStartMs && p.startEpochMs < windowEndMs)
            .map((p) => ({
              channelId: callerId,
              startEpochMs: p.startEpochMs,
              endEpochMs: p.endEpochMs,
              title: p.title,
              description: p.description,
              category: p.category,
            }));
        }
      }
    }

    return result;
  }

  requestFocusedJioRefresh(): () => void {
    return () => {};
  }

  cancelAndDrainRefreshQueue(): void {
    // No-op on web.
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
