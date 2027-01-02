import { tvMemory } from "@/modules/tv-memory";
import type {
  EpgChannelOverrideItem,
  EpgNowNextItem,
  EpgProgramItem,
  EpgProgramSearchItem,
  EpgSourceChannelItem,
  EpgSyncStatusResult,
} from "@/modules/tv-memory/src/types";
import type { JioEpgResponse } from "@/modules/jiotv-player/src/types";
import {
  extractJioTVChannelId,
  getJioTVAdapter,
  isJioTVChannelId,
} from "@/services/jiotv-adapter";
import {
  acquireJioEpgSlot,
  deleteInFlightJioEpg,
  getInFlightJioEpg,
  setInFlightJioEpg,
  subscribeJioEpgSlotAvailable,
} from "@/services/jio-epg-limiter";
import {
  EPG_TIME_SHIFT_STEP_MIN,
  JIO_EPG_BATCH_CHUNK_SIZE,
  MAX_EPG_PROGRAM_SEARCH_LIMIT,
  MAX_EPG_SOURCE_CHANNEL_SEARCH_LIMIT,
  MAX_EPG_TIME_SHIFT_MIN,
  MIN_EPG_PROGRAM_SEARCH_LEN,
  computeNowNext,
  computeProgramProgress,
  formatEpgTime,
  formatTimeOffset,
  isIptvEpgBuildEnabled,
  type EpgNowNext,
  type EpgSourceType,
  type IEpgService,
  type JioDwellEligibility,
  type NowNextResult,
} from "./epg-service.shared";

export {
  EPG_TIME_SHIFT_STEP_MIN,
  JIO_EPG_BATCH_CHUNK_SIZE,
  MAX_EPG_PROGRAM_SEARCH_LIMIT,
  MAX_EPG_SOURCE_CHANNEL_SEARCH_LIMIT,
  MAX_EPG_TIME_SHIFT_MIN,
  MIN_EPG_PROGRAM_SEARCH_LEN,
  computeNowNext,
  computeProgramProgress,
  formatEpgTime,
  formatTimeOffset,
  isIptvEpgBuildEnabled,
  type EpgNowNext,
  type EpgSourceType,
  type IEpgService,
  type JioDwellEligibility,
  type NowNextResult,
};

export const JIO_EPG_DWELL_MS = 300;
export const MAX_DWELL_QUEUE_SIZE = 16;
export const JIO_EPG_REFRESH_COOLDOWN_MS = 60_000;
export const MAX_STALE_JIO_IDS = 240;
export const MAX_COOLDOWN_ENTRIES = 240;

interface QueuedJioRefresh {
  readonly rawId: string;
  readonly callerId: string;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly gen: number;
  readonly onUpdated: (programs: EpgProgramItem[]) => void;
  readonly isEligible: JioDwellEligibility;
  canceled: boolean;
}

function addBoundedSetEntry(set: Set<string>, key: string, maxEntries: number): void {
  if (set.has(key)) {
    set.delete(key);
  }
  set.add(key);
  while (set.size > maxEntries) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function setBoundedMapEntry<V>(map: Map<string, V>, key: string, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function mapJioProgramsToWindow(
  callerId: string,
  programs: readonly JioEpgResponse["programs"][number][],
  windowStartMs: number,
  windowEndMs: number
): EpgProgramItem[] {
  return programs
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

/**
 * Lazy bounded FIFO dwell queue for focused stale JioTV rows in `/guide`.
 * Shares the app-wide `<= 2` HTTP concurrency limiter in `jio-epg-limiter.ts`.
 * Zero timers or listeners are created at module load time.
 */
export class JioEpgRefreshQueue {
  private readonly staleIds = new Set<string>();
  private readonly cooldownUntil = new Map<string, number>();
  private readonly queue: QueuedJioRefresh[] = [];
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeSlot: (() => void) | null = null;
  private queueGeneration = 0;

  markStaleness(rawId: string, isStale: boolean): void {
    const key = rawId.trim();
    if (!key) return;
    if (isStale) {
      addBoundedSetEntry(this.staleIds, key, MAX_STALE_JIO_IDS);
    } else {
      this.staleIds.delete(key);
    }
  }

  isStale(rawId: string): boolean {
    return this.staleIds.has(rawId.trim());
  }

  clearStaleIds(): void {
    this.staleIds.clear();
  }

  private isOnCooldown(rawId: string, nowMs: number = Date.now()): boolean {
    const until = this.cooldownUntil.get(rawId);
    if (until === undefined) return false;
    if (nowMs >= until) {
      this.cooldownUntil.delete(rawId);
      return false;
    }
    return true;
  }

  private ensureSlotSubscription(): void {
    if (this.queue.length > 0 && !this.unsubscribeSlot) {
      this.unsubscribeSlot = subscribeJioEpgSlotAvailable(() => {
        this.pumpQueue();
      });
    } else if (this.queue.length === 0 && this.unsubscribeSlot) {
      this.unsubscribeSlot();
      this.unsubscribeSlot = null;
    }
  }

  request(
    channelId: string,
    windowStartMs: number,
    windowEndMs: number,
    onUpdated: (programs: EpgProgramItem[]) => void,
    isEligible: JioDwellEligibility
  ): () => void {
    const rawId = (extractJioTVChannelId(channelId) ?? "").trim();
    if (!rawId || !this.staleIds.has(rawId) || this.isOnCooldown(rawId) || !isEligible()) {
      return () => {};
    }

    if (this.dwellTimer) {
      clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
    }

    const gen = this.queueGeneration;
    const entry: QueuedJioRefresh = {
      rawId,
      callerId: channelId,
      windowStartMs,
      windowEndMs,
      gen,
      onUpdated,
      isEligible,
      canceled: false,
    };

    const timer = setTimeout(() => {
      if (this.dwellTimer === timer) {
        this.dwellTimer = null;
      }
      if (entry.canceled || entry.gen !== this.queueGeneration) return;
      if (!this.staleIds.has(rawId) || this.isOnCooldown(rawId) || !entry.isEligible()) return;

      const existing = getInFlightJioEpg(rawId);
      if (existing) {
        existing
          .then((res) => {
            if (!res || entry.canceled || entry.gen !== this.queueGeneration) return;
            entry.onUpdated(
              mapJioProgramsToWindow(entry.callerId, res.programs, entry.windowStartMs, entry.windowEndMs)
            );
          })
          .catch(() => {});
        return;
      }

      const dupIdx = this.queue.findIndex((q) => q.rawId === rawId);
      if (dupIdx !== -1) {
        this.queue.splice(dupIdx, 1);
      }
      while (this.queue.length >= MAX_DWELL_QUEUE_SIZE) {
        const evicted = this.queue.shift();
        if (evicted) evicted.canceled = true;
      }
      this.queue.push(entry);
      this.ensureSlotSubscription();
      this.pumpQueue();
    }, JIO_EPG_DWELL_MS);

    this.dwellTimer = timer;

    return () => {
      entry.canceled = true;
      if (this.dwellTimer === timer) {
        clearTimeout(timer);
        this.dwellTimer = null;
      }
      const idx = this.queue.indexOf(entry);
      if (idx !== -1) {
        this.queue.splice(idx, 1);
        this.ensureSlotSubscription();
      }
    };
  }

  private pumpQueue(): void {
    while (this.queue.length > 0) {
      const next = this.queue[0];
      if (next.canceled || next.gen !== this.queueGeneration || !next.isEligible() || !this.staleIds.has(next.rawId) || this.isOnCooldown(next.rawId)) {
        this.queue.shift();
        continue;
      }

      const existing = getInFlightJioEpg(next.rawId);
      if (existing) {
        this.queue.shift();
        existing
          .then((res) => {
            if (!res || next.canceled || next.gen !== this.queueGeneration) return;
            next.onUpdated(
              mapJioProgramsToWindow(next.callerId, res.programs, next.windowStartMs, next.windowEndMs)
            );
          })
          .catch(() => {});
        continue;
      }

      const release = acquireJioEpgSlot();
      if (!release) {
        break;
      }

      this.queue.shift();
      let settled = false;
      let task!: Promise<JioEpgResponse | null>;
      task = (async () => {
        try {
          const adapter = getJioTVAdapter();
          const refreshed = await adapter.refreshEpg(next.rawId);
          if (refreshed.isStale) {
            addBoundedSetEntry(this.staleIds, next.rawId, MAX_STALE_JIO_IDS);
            setBoundedMapEntry(
              this.cooldownUntil,
              next.rawId,
              Date.now() + JIO_EPG_REFRESH_COOLDOWN_MS,
              MAX_COOLDOWN_ENTRIES
            );
          } else {
            this.staleIds.delete(next.rawId);
            this.cooldownUntil.delete(next.rawId);
          }
          if (!next.canceled && next.gen === this.queueGeneration) {
            next.onUpdated(
              mapJioProgramsToWindow(next.callerId, refreshed.programs, next.windowStartMs, next.windowEndMs)
            );
          }
          return refreshed;
        } catch {
          setBoundedMapEntry(
            this.cooldownUntil,
            next.rawId,
            Date.now() + JIO_EPG_REFRESH_COOLDOWN_MS,
            MAX_COOLDOWN_ENTRIES
          );
          return null;
        } finally {
          settled = true;
          deleteInFlightJioEpg(next.rawId, task);
          release();
        }
      })();

      if (!settled) {
        setInFlightJioEpg(next.rawId, task);
      }
    }
    this.ensureSlotSubscription();
  }

  /**
   * Cancels pending dwell timer and drains queued (unstarted) items.
   * Never clears shared `inFlightById` so `/player` can still dedupe active fetches.
   */
  cancelAndDrain(clearStale = false): void {
    this.queueGeneration += 1;
    if (this.dwellTimer) {
      clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
    }
    while (this.queue.length > 0) {
      const item = this.queue.shift();
      if (item) item.canceled = true;
    }
    this.ensureSlotSubscription();
    if (clearStale) {
      this.staleIds.clear();
    }
  }
}

export class EpgService implements IEpgService {
  readonly jioRefreshQueue = new JioEpgRefreshQueue();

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
        ? tvMemory.epgGetGuideWindow(iptvIds, windowStartMs, windowEndMs).catch(() => ({}))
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
    if (typeof adapter.getEpgWindowBatch !== "function") {
      return {};
    }

    const rawToCallerIds = new Map<string, string[]>();
    for (const chId of channelIds) {
      const cleanId = (extractJioTVChannelId(chId) || chId).trim();
      if (!cleanId) continue;
      const existing = rawToCallerIds.get(cleanId);
      if (existing) {
        if (!existing.includes(chId)) existing.push(chId);
      } else {
        rawToCallerIds.set(cleanId, [chId]);
      }
    }

    const rawIds = Array.from(rawToCallerIds.keys());
    const result: Record<string, EpgProgramItem[]> = {};

    for (let i = 0; i < rawIds.length; i += JIO_EPG_BATCH_CHUNK_SIZE) {
      const chunk = rawIds.slice(i, i + JIO_EPG_BATCH_CHUNK_SIZE);
      let batch: Record<string, JioEpgResponse> = {};
      try {
        batch = (await adapter.getEpgWindowBatch(chunk, windowStartMs, windowEndMs)) ?? {};
      } catch {
        // Failed chunks return {} and do NOT falsely mark channels stale
        continue;
      }

      for (const rawId of chunk) {
        const entry = batch[rawId];
        if (!entry) continue;
        this.jioRefreshQueue.markStaleness(rawId, Boolean(entry.isStale));
        const callers = rawToCallerIds.get(rawId) ?? [];
        const rawPrograms = Array.isArray(entry.programs) ? entry.programs : [];
        for (const callerId of callers) {
          result[callerId] = mapJioProgramsToWindow(callerId, rawPrograms, windowStartMs, windowEndMs);
        }
      }
    }

    return result;
  }

  requestFocusedJioRefresh(
    channelId: string,
    windowStartMs: number,
    windowEndMs: number,
    onUpdated: (programs: EpgProgramItem[]) => void,
    isEligible: JioDwellEligibility
  ): () => void {
    return this.jioRefreshQueue.request(channelId, windowStartMs, windowEndMs, onUpdated, isEligible);
  }

  cancelAndDrainRefreshQueue(clearStale = false): void {
    this.jioRefreshQueue.cancelAndDrain(clearStale);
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
    if (!isIptvEpgBuildEnabled() || !channelId.trim() || isJioTVChannelId(channelId)) {
      return false;
    }
    return tvMemory.epgSetChannelOverride(channelId, sourceId, xmltvId, timeShiftMin);
  }

  async getChannelOverride(channelId: string): Promise<EpgChannelOverrideItem | null> {
    if (!isIptvEpgBuildEnabled() || !channelId.trim() || isJioTVChannelId(channelId)) {
      return null;
    }
    return tvMemory.epgGetChannelOverride(channelId);
  }

  async clearChannelOverride(channelId: string): Promise<boolean> {
    if (!isIptvEpgBuildEnabled() || !channelId.trim() || isJioTVChannelId(channelId)) {
      return false;
    }
    return tvMemory.epgClearChannelOverride(channelId);
  }

  async searchSourceChannels(
    sourceId: string,
    query: string,
    limit: number = 30
  ): Promise<EpgSourceChannelItem[]> {
    if (!isIptvEpgBuildEnabled() || !sourceId.trim()) {
      return [];
    }
    const safeLimit = Number.isFinite(limit) ? Math.round(limit) : 30;
    const clampedLimit = Math.max(1, Math.min(MAX_EPG_SOURCE_CHANNEL_SEARCH_LIMIT, safeLimit));
    return tvMemory.epgSearchSourceChannels(sourceId, query, clampedLimit);
  }

  async searchPrograms(
    query: string,
    nowMs: number = Date.now(),
    limit: number = MAX_EPG_PROGRAM_SEARCH_LIMIT
  ): Promise<EpgProgramSearchItem[]> {
    if (!isIptvEpgBuildEnabled()) {
      return [];
    }
    const trimmed = query.trim();
    if (trimmed.replace(/\s+/g, "").length < MIN_EPG_PROGRAM_SEARCH_LEN) {
      return [];
    }
    const safeLimit = Number.isFinite(limit) ? Math.round(limit) : MAX_EPG_PROGRAM_SEARCH_LIMIT;
    const clampedLimit = Math.max(1, Math.min(MAX_EPG_PROGRAM_SEARCH_LIMIT, safeLimit));
    return tvMemory.epgSearchPrograms(trimmed, nowMs, clampedLimit);
  }
}

export const epgService: IEpgService = new EpgService();
export default epgService;
