import { create } from "zustand";
import { tvMemory } from "@/modules/tv-memory";
import { epgService } from "@/services/epg-service";
import type { EpgNowNext } from "@/services/epg-service";
import type { Channel } from "@/types/channel";

export const MAX_EPG_LRU_ENTRIES = 60;
export const TRIM_EVICT_LEVELS = new Set([5, 10, 15, 60, 80]);

export class EpgLruCache {
  private readonly map = new Map<string, EpgNowNext>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = MAX_EPG_LRU_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  get(channelId: string): EpgNowNext | null {
    const val = this.map.get(channelId);
    if (!val) return null;
    // Refresh MRU position in O(1)
    this.map.delete(channelId);
    this.map.set(channelId, val);
    return val;
  }

  set(channelId: string, item: EpgNowNext): void {
    if (this.map.has(channelId)) {
      this.map.delete(channelId);
    } else if (this.map.size >= this.maxEntries) {
      // Evict least recently used (first key in map iteration) in O(1)
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(channelId, item);
  }

  delete(channelId: string): boolean {
    return this.map.delete(channelId);
  }

  trimTo(targetCount: number): void {
    while (this.map.size > targetCount) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }

  clear(): void {
    this.map.clear();
  }

  toRecord(): Record<string, EpgNowNext> {
    const out: Record<string, EpgNowNext> = Object.create(null);
    for (const [k, v] of this.map.entries()) {
      out[k] = v;
    }
    return out;
  }

  get size(): number {
    return this.map.size;
  }
}

export interface EpgState {
  nowNextByChannel: Record<string, EpgNowNext>;
  loadingByChannel: Record<string, boolean>;
  isSyncing: boolean;
  lastSyncMs: number | null;

  fetchNowNext: (
    channel: Channel | { id: string; source?: string } | string,
    forceRefresh?: boolean
  ) => Promise<EpgNowNext | null>;
  prefetchNowNextBatch: (channels: Array<Channel | { id: string; source?: string }>) => Promise<void>;
  syncSources: (forceRefresh?: boolean) => Promise<void>;
  invalidateChannel: (channelId: string) => void;
  clearCache: () => void;
  evictOnTrim: (level: number) => void;
}

const lruCache = new EpgLruCache(MAX_EPG_LRU_ENTRIES);
const inflightRequests = new Map<string, Promise<EpgNowNext | null>>();
const channelEpochs = new Map<string, number>();
let clearEpoch = 0;

function getChannelEpoch(channelId: string): number {
  return channelEpochs.get(channelId) ?? 0;
}

export const useEpgStore = create<EpgState>((set, get) => ({
  nowNextByChannel: Object.create(null),
  loadingByChannel: Object.create(null),
  isSyncing: false,
  lastSyncMs: null,

  fetchNowNext: async (channel, forceRefresh = false): Promise<EpgNowNext | null> => {
    const channelId = typeof channel === "string" ? channel : channel.id;
    const nowMs = Date.now();

    if (!forceRefresh) {
      const cached = lruCache.get(channelId);
      if (cached) {
        // Valid if current program is still active
        if (cached.now && cached.now.endEpochMs > nowMs && cached.now.startEpochMs <= nowMs) {
          return cached;
        }
        // Valid if fetched recently (< 3 minutes)
        if (nowMs - cached.updatedAtMs < 180_000) {
          return cached;
        }
      }
    }

    // Coalesce in-flight requests
    const inflight = inflightRequests.get(channelId);
    if (inflight) return inflight;

    const reqClearEpoch = clearEpoch;
    const reqChannelEpoch = getChannelEpoch(channelId);

    set((state) => ({
      loadingByChannel: { ...state.loadingByChannel, [channelId]: true },
    }));

    let task!: Promise<EpgNowNext | null>;
    task = (async () => {
      try {
        const result = await epgService.getNowNext(channel, nowMs);
        if (reqClearEpoch !== clearEpoch || reqChannelEpoch !== getChannelEpoch(channelId)) {
          return null;
        }
        if (result) {
          lruCache.set(channelId, result);
          set({
            nowNextByChannel: lruCache.toRecord(),
          });
        }
        return result;
      } catch (err) {
        console.warn(`[EpgStore] Failed to fetch EPG for ${channelId}:`, err);
        return null;
      } finally {
        if (inflightRequests.get(channelId) === task) {
          inflightRequests.delete(channelId);
          set((state) => {
            const nextLoading = { ...state.loadingByChannel };
            delete nextLoading[channelId];
            return { loadingByChannel: nextLoading };
          });
        }
      }
    })();

    inflightRequests.set(channelId, task);
    return task;
  },

  prefetchNowNextBatch: async (channels): Promise<void> => {
    const bounded = channels.slice(0, 30);
    await Promise.all(bounded.map((ch) => get().fetchNowNext(ch)));
  },

  syncSources: async (forceRefresh = false): Promise<void> => {
    if (get().isSyncing) return;
    set({ isSyncing: true });
    try {
      await epgService.syncAll(forceRefresh);
      set({ lastSyncMs: Date.now() });
    } finally {
      set({ isSyncing: false });
    }
  },

  invalidateChannel: (channelId: string): void => {
    channelEpochs.set(channelId, getChannelEpoch(channelId) + 1);
    inflightRequests.delete(channelId);
    lruCache.delete(channelId);
    set((state) => {
      const nextLoading = { ...state.loadingByChannel };
      delete nextLoading[channelId];
      return {
        nowNextByChannel: lruCache.toRecord(),
        loadingByChannel: nextLoading,
      };
    });
  },

  clearCache: (): void => {
    clearEpoch += 1;
    inflightRequests.clear();
    lruCache.clear();
    set({
      nowNextByChannel: Object.create(null),
      loadingByChannel: Object.create(null),
    });
  },

  evictOnTrim: (level: number): void => {
    if (!TRIM_EVICT_LEVELS.has(level)) return;

    if (level === 15 || level === 60 || level === 80) {
      // Critical pressure: purge entire LRU cache
      lruCache.clear();
    } else {
      // Moderate pressure (5, 10): trim down to 15 entries
      lruCache.trimTo(15);
    }
    set({ nowNextByChannel: lruCache.toRecord() });
  },
}));

// Subscribe to native memory trim events
tvMemory.addTrimListener((level) => {
  useEpgStore.getState().evictOnTrim(level);
});

export default useEpgStore;
