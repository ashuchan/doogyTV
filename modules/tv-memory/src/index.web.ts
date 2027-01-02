import budgetConfig from "../../../config/memory-budget.json";
import type {
  CatalogChannelSummary,
  CatalogCustomGroup,
  CatalogFavoriteItem,
  CatalogPage,
  CatalogPagedOptions,
  CatalogPlaylist,
  CatalogRecentlyWatchedItem,
  CatalogSyncResult,
  GovernorMode,
  MemoryBudget,
  MemoryTrimLevel,
  PressureTier,
  ProcessMemoryStats,
  PurgeResult,
  TvMemoryAdapter,
  TvMemoryCapabilities,
  TvMemoryDiagnostics,
  TvMemoryEventLog,
  TvMemoryStatus,
  EpgChannelOverrideItem,
  EpgNowNextItem,
  EpgProgramItem,
  EpgProgramSearchItem,
  EpgSourceChannelItem,
  EpgSyncStatusResult,
  EpgSourceItem,
  EpgUrlValidationResult,
} from "./types";

export * from "./types";

function resolveWebDeviceCapabilities(): TvMemoryCapabilities {
  const navMemory =
    typeof navigator !== "undefined" && "deviceMemory" in navigator
      ? (navigator as unknown as { deviceMemory?: number }).deviceMemory
      : undefined;

  const isLowRam = navMemory !== undefined ? navMemory <= 1.5 : false;
  return {
    isLowRamDevice: isLowRam,
    isOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
    totalMemBytes: navMemory ? Math.round(navMemory * 1024 * 1024 * 1024) : 4 * 1024 * 1024 * 1024,
    ramTier: isLowRam ? "lowRam" : "standard",
  };
}

interface WebStoredChannel {
  id: string;
  playlistId: string;
  name: string;
  nameNorm: string;
  groupTitle: string;
  categories: string[];
  categoriesNorm: string;
  logoUrl?: string | null;
  streamUrl: string;
  tvgId?: string | null;
  tvgName?: string | null;
  tvgShiftMin?: number;
  channelNumber?: number | null;
  sortOrder: number;
}

export class WebCatalogState {
  playlists = new Map<string, CatalogPlaylist>();
  channels = new Map<string, WebStoredChannel[]>(); // playlistId -> channels
  favorites = new Map<string, CatalogFavoriteItem>();
  recentlyWatched: CatalogRecentlyWatchedItem[] = []; // capped to 10
  customGroups = new Map<string, CatalogCustomGroup>();
  epgSources = new Map<string, EpgSourceItem>();
  epgOverrides = new Map<string, EpgChannelOverrideItem>();
  epgMode: string = "auto";
  governorMode: GovernorMode = "enforce";
  events: TvMemoryEventLog[] = [];
}

export function createTvMemoryAdapter(state = new WebCatalogState()): TvMemoryAdapter {
  const capabilities = resolveWebDeviceCapabilities();
  const listeners = new Set<(level: MemoryTrimLevel) => void>();

  return {
    isAvailable: true,
    getCapabilities: () => ({ ...capabilities }),
    getStatus: (): TvMemoryStatus => ({
      isLowRamDevice: capabilities.isLowRamDevice,
      totalMemBytes: capabilities.totalMemBytes,
      availableMemBytes: Math.round(capabilities.totalMemBytes * 0.5),
      thresholdBytes: Math.round(capabilities.totalMemBytes * 0.15),
      lowMemory: false,
      ramTier: capabilities.ramTier,
    }),
    getBudget: (): MemoryBudget => {
      const tier = capabilities.ramTier;
      return {
        processPss: budgetConfig.subsystems.processPss[tier],
        anonSwap: budgetConfig.subsystems.anonSwap[tier],
        graphicsMemory: budgetConfig.subsystems.graphicsMemory[tier],
        glideRam: budgetConfig.subsystems.glideRam[tier],
        glideDiskCache: budgetConfig.subsystems.glideDiskCache[tier],
        iptvSqliteCatalog: budgetConfig.subsystems.iptvSqliteCatalog[tier],
        jiotvSqliteCatalog: budgetConfig.subsystems.jiotvSqliteCatalog[tier],
        iptvEpgSqlite: budgetConfig.subsystems.iptvEpgSqlite[tier],
        asyncStorage: budgetConfig.subsystems.asyncStorage[tier],
        tokenCoordinator: budgetConfig.subsystems.tokenCoordinator[tier],
        jioTvMedia3Buffer: budgetConfig.subsystems.jioTvMedia3Buffer[tier],
        flatList: budgetConfig.subsystems.flatList[tier] as any,
        imagePolicy: budgetConfig.subsystems.imagePolicy as any,
        performanceTargets: budgetConfig.subsystems.performanceTargets[tier],
      };
    },
    clearGlideCaches: async () => ({ cleared: true, bytesFreed: 0 }),
    trimMemory: async (level: MemoryTrimLevel) => {
      listeners.forEach((listener) => {
        try {
          listener(level);
        } catch {
          // ignore
        }
      });
      return true;
    },
    addTrimListener: (listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },

    // --- Stage 2A Web Catalog API ---

    catalogSyncPlaylist: async (playlistId, url, name, forceRefresh): Promise<CatalogSyncResult> => {
      const now = Date.now();
      const existing = state.playlists.get(playlistId);
      const playlistName = name || existing?.name || "Web Playlist";

      if (!forceRefresh && existing && existing.channelCount > 0 && existing.etag) {
        existing.lastAccessedMs = now;
        return {
          status: "not_modified",
          channelCount: existing.channelCount,
          etag: existing.etag,
        };
      }

      state.playlists.set(playlistId, {
        id: playlistId,
        name: playlistName,
        etag: "web-etag-" + now,
        channelCount: existing?.channelCount ?? 0,
        lastSyncedMs: now,
        lastAccessedMs: now,
      });

      return {
        status: "synced",
        channelCount: existing?.channelCount ?? 0,
        etag: "web-etag-" + now,
      };
    },

    catalogIngestM3uContent: async (playlistId, name, url, content): Promise<CatalogSyncResult> => {
      const lines = content.split("\n");
      const parsedChannels: WebStoredChannel[] = [];
      let currentName: string | null = null;
      let currentGroup = "General";
      let currentLogo: string | null = null;
      let currentTvgId: string | null = null;
      let currentTvgName: string | null = null;
      let currentTvgShift: number | null = null;
      let headerShiftMin = 0;
      let sortOrder = 0;

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (trimmed.startsWith("#EXTM3U")) {
          const headerShiftMatch = /tvg-shift="?([+-]?\d+(?:\.\d+)?)"?/i.exec(trimmed);
          if (headerShiftMatch) {
            const hours = parseFloat(headerShiftMatch[1]);
            if (!Number.isNaN(hours)) {
              headerShiftMin = Math.max(-720, Math.min(720, Math.round(hours * 60)));
            }
          }
          break;
        }
      }

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.startsWith("#EXTINF:")) {
          const commaIdx = line.lastIndexOf(",");
          if (commaIdx !== -1) {
            currentName = line.substring(commaIdx + 1).trim();
          }
          const logoMatch = /tvg-logo="([^"]*)"/i.exec(line);
          if (logoMatch) currentLogo = logoMatch[1];
          const grpMatch = /group-title="([^"]*)"/i.exec(line);
          if (grpMatch) currentGroup = grpMatch[1].trim() || "General";
          const tvgIdMatch = /tvg-id="([^"]*)"/i.exec(line);
          if (tvgIdMatch) currentTvgId = tvgIdMatch[1].trim() || null;
          const tvgNameMatch = /tvg-name="([^"]*)"/i.exec(line);
          if (tvgNameMatch) currentTvgName = tvgNameMatch[1].trim() || null;
          const tvgShiftMatch = /tvg-shift="?([+-]?\d+(?:\.\d+)?)"?/i.exec(line);
          if (tvgShiftMatch) {
            const h = parseFloat(tvgShiftMatch[1]);
            if (!Number.isNaN(h)) {
              currentTvgShift = Math.max(-720, Math.min(720, Math.round(h * 60)));
            }
          }
        } else if (line.startsWith("#EXTGRP:")) {
          currentGroup = line.substring(8).trim() || "General";
        } else if (!line.startsWith("#") && line.length > 0 && currentName) {
          const streamUrl = line;
          const id = `web-ch-${playlistId}-${sortOrder}`;
          const cats = currentGroup.split(";").map((c) => c.trim().toLowerCase()).filter(Boolean);
          parsedChannels.push({
            id,
            playlistId,
            name: currentName,
            nameNorm: currentName.toLowerCase(),
            groupTitle: currentGroup,
            categories: cats.length > 0 ? cats : ["general"],
            categoriesNorm: cats.join(";"),
            logoUrl: currentLogo,
            streamUrl,
            tvgId: currentTvgId,
            tvgName: currentTvgName,
            tvgShiftMin: currentTvgShift ?? headerShiftMin,
            channelNumber: null,
            sortOrder,
          });
          sortOrder++;
          currentName = null;
          currentGroup = "General";
          currentLogo = null;
          currentTvgId = null;
          currentTvgName = null;
          currentTvgShift = null;
        }
      }

      state.channels.set(playlistId, parsedChannels);
      const now = Date.now();
      state.playlists.set(playlistId, {
        id: playlistId,
        name: name || "Web Playlist",
        etag: "web-content-" + now,
        channelCount: parsedChannels.length,
        lastSyncedMs: now,
        lastAccessedMs: now,
      });

      return {
        status: "synced",
        channelCount: parsedChannels.length,
        etag: "web-content-" + now,
      };
    },

    catalogGetPlaylists: async (): Promise<CatalogPlaylist[]> => {
      return Array.from(state.playlists.values()).sort(
        (a, b) => b.lastAccessedMs - a.lastAccessedMs
      );
    },

    catalogGetPlaylist: async (playlistId: string): Promise<CatalogPlaylist | null> => {
      return state.playlists.get(playlistId) ?? null;
    },

    catalogDeletePlaylist: async (playlistId: string): Promise<boolean> => {
      state.playlists.delete(playlistId);
      state.channels.delete(playlistId);
      return true;
    },

    catalogGetChannelsPaged: async (options?: CatalogPagedOptions): Promise<CatalogPage<CatalogChannelSummary>> => {
      let list: WebStoredChannel[] = [];
      if (options?.playlistId) {
        list = state.channels.get(options.playlistId) ?? [];
      } else {
        for (const chList of state.channels.values()) {
          list.push(...chList);
        }
      }

      if (options?.category) {
        const catNorm = options.category.trim().toLowerCase();
        list = list.filter((c) => c.categories.includes(catNorm));
      }

      // Sort by sortOrder ASC, id ASC
      list.sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.id.localeCompare(b.id);
      });

      let cursorSortOrder = options?.cursorSortOrder;
      let cursorId = options?.cursorId;

      if (options?.cursor && (cursorSortOrder == null || cursorId == null)) {
        const parts = options.cursor.split(":");
        if (parts.length >= 2) {
          const parsedOrder = parseInt(parts[0], 10);
          if (!isNaN(parsedOrder)) {
            cursorSortOrder = parsedOrder;
            cursorId = parts.slice(1).join(":");
          }
        }
      }

      let startIndex = 0;
      if (cursorSortOrder != null && cursorId != null) {
        startIndex = list.findIndex(
          (c) => c.sortOrder > cursorSortOrder! || (c.sortOrder === cursorSortOrder && c.id > cursorId!)
        );
        if (startIndex === -1) startIndex = list.length;
      }

      const safeLimit = Math.min(Math.max(1, options?.limit ?? 60), 120);
      const slice = list.slice(startIndex, startIndex + safeLimit);
      const hasMore = startIndex + safeLimit < list.length;
      const lastItem = slice[slice.length - 1];
      const nextCursor = hasMore && lastItem ? `${lastItem.sortOrder}:${lastItem.id}` : null;

      const channels: CatalogChannelSummary[] = slice.map((c) => ({
        id: c.id,
        playlistId: c.playlistId,
        name: c.name,
        groupTitle: c.groupTitle,
        categories: c.categories,
        logoUrl: c.logoUrl,
        tvgId: c.tvgId,
        tvgName: c.tvgName ?? null,
        tvgShiftMin: c.tvgShiftMin ?? 0,
        channelNumber: c.channelNumber,
        sortOrder: c.sortOrder,
      }));

      return {
        channels,
        nextCursor,
        hasMore,
        totalCount: list.length,
      };
    },

    catalogGetChannel: async (channelId: string): Promise<CatalogChannelSummary | null> => {
      for (const chList of state.channels.values()) {
        const found = chList.find((c) => c.id === channelId);
        if (found) {
          return {
            id: found.id,
            playlistId: found.playlistId,
            name: found.name,
            groupTitle: found.groupTitle,
            categories: found.categories,
            logoUrl: found.logoUrl,
            tvgId: found.tvgId,
            tvgName: found.tvgName ?? null,
            tvgShiftMin: found.tvgShiftMin ?? 0,
            channelNumber: found.channelNumber,
            sortOrder: found.sortOrder,
          };
        }
      }
      return null;
    },

    catalogGetChannelsByIds: async (channelIds: string[]): Promise<CatalogChannelSummary[]> => {
      const idSet = new Set(channelIds);
      const out: CatalogChannelSummary[] = [];
      for (const chList of state.channels.values()) {
        for (const c of chList) {
          if (idSet.has(c.id)) {
            out.push({
              id: c.id,
              playlistId: c.playlistId,
              name: c.name,
              groupTitle: c.groupTitle,
              categories: c.categories,
              logoUrl: c.logoUrl,
              tvgId: c.tvgId,
              tvgName: c.tvgName ?? null,
              tvgShiftMin: c.tvgShiftMin ?? 0,
              channelNumber: c.channelNumber,
              sortOrder: c.sortOrder,
            });
            if (out.length >= 120) break;
          }
        }
        if (out.length >= 120) break;
      }
      return out;
    },

    catalogGetCategories: async (playlistId?: string): Promise<string[]> => {
      const cats = new Set<string>();
      let list: WebStoredChannel[] = [];
      if (playlistId) {
        list = state.channels.get(playlistId) ?? [];
      } else {
        for (const chList of state.channels.values()) {
          list.push(...chList);
        }
      }
      for (const c of list) {
        if (c.groupTitle) cats.add(c.groupTitle);
        for (const cat of c.categories) {
          if (cat) cats.add(cat);
        }
      }
      return Array.from(cats).sort();
    },

    catalogSearchChannels: async (query: string, limit?: number, offset?: number): Promise<CatalogChannelSummary[]> => {
      const q = query.trim().toLowerCase();
      if (!q) return [];

      const all: WebStoredChannel[] = [];
      for (const chList of state.channels.values()) {
        all.push(...chList);
      }

      const tokens = q.split(/\s+/).filter(Boolean);
      const matches = all.map((c) => {
        let score = 0;
        for (const token of tokens) {
          if (c.nameNorm.includes(token)) score += 10;
          if (c.tvgName && c.tvgName.toLowerCase().includes(token)) score += 8;
          if (c.tvgId && c.tvgId.toLowerCase().includes(token)) score += 5;
          if (c.groupTitle.toLowerCase().includes(token)) score += 2;
          if (c.categoriesNorm.includes(token)) score += 1;
        }
        return { channel: c, score };
      }).filter((m) => m.score > 0);

      matches.sort((a, b) => b.score - a.score);

      const safeLimit = Math.min(Math.max(1, limit ?? 50), 120);
      const safeOffset = Math.max(0, offset ?? 0);
      const paged = matches.slice(safeOffset, safeOffset + safeLimit);

      return paged.map((m) => ({
        id: m.channel.id,
        playlistId: m.channel.playlistId,
        name: m.channel.name,
        groupTitle: m.channel.groupTitle,
        categories: m.channel.categories,
        logoUrl: m.channel.logoUrl,
        tvgId: m.channel.tvgId,
        tvgName: m.channel.tvgName ?? null,
        tvgShiftMin: m.channel.tvgShiftMin ?? 0,
        channelNumber: m.channel.channelNumber,
        sortOrder: m.channel.sortOrder,
      }));
    },

    catalogGetDecryptedStreamUrl: async (channelId: string): Promise<string | null> => {
      for (const chList of state.channels.values()) {
        const found = chList.find((c) => c.id === channelId);
        if (found) return found.streamUrl;
      }
      return null;
    },

    catalogGetFavorites: async (): Promise<CatalogFavoriteItem[]> => {
      const favs = Array.from(state.favorites.values()).sort((a, b) => b.addedAtMs - a.addedAtMs);
      return favs.map((f) => {
        let channelSummary: WebStoredChannel | undefined;
        for (const chList of state.channels.values()) {
          const ch = chList.find((c) => c.id === f.channelId);
          if (ch) {
            channelSummary = ch;
            break;
          }
        }
        return {
          ...f,
          name: f.name ?? channelSummary?.name,
          logoUrl: f.logoUrl ?? channelSummary?.logoUrl ?? null,
          groupTitle: f.groupTitle ?? channelSummary?.groupTitle,
          tvgId: f.tvgId ?? channelSummary?.tvgId ?? null,
          tvgName: f.tvgName ?? channelSummary?.tvgName ?? null,
          tvgShiftMin: f.tvgShiftMin ?? channelSummary?.tvgShiftMin ?? 0,
        };
      });
    },

    catalogSetFavorite: async (channelId: string, isFavorite: boolean, source?: "iptv" | "jiotv"): Promise<boolean> => {
      if (isFavorite) {
        let channelSummary: WebStoredChannel | undefined;
        for (const chList of state.channels.values()) {
          const ch = chList.find((c) => c.id === channelId);
          if (ch) {
            channelSummary = ch;
            break;
          }
        }
        state.favorites.set(channelId, {
          channelId,
          source: source ?? "iptv",
          addedAtMs: Date.now(),
          name: channelSummary?.name,
          logoUrl: channelSummary?.logoUrl ?? null,
          groupTitle: channelSummary?.groupTitle,
          tvgId: channelSummary?.tvgId ?? null,
          tvgName: channelSummary?.tvgName ?? null,
          tvgShiftMin: channelSummary?.tvgShiftMin ?? 0,
        });
      } else {
        state.favorites.delete(channelId);
      }
      return true;
    },

    catalogGetRecentlyWatched: async (limit?: number): Promise<CatalogRecentlyWatchedItem[]> => {
      const safeLimit = Math.min(Math.max(1, limit ?? 10), 10);
      return state.recentlyWatched.slice(0, safeLimit);
    },

    catalogRecordRecentlyWatched: async (
      channelId: string,
      source?: "iptv" | "jiotv",
      name?: string,
      logo?: string | null
    ): Promise<boolean> => {
      state.recentlyWatched = state.recentlyWatched.filter((r) => r.channelId !== channelId);
      state.recentlyWatched.unshift({
        channelId,
        source: source ?? "iptv",
        lastWatchedMs: Date.now(),
        name: name ?? channelId,
        logoUrl: logo ?? null,
      });
      if (state.recentlyWatched.length > 10) {
        state.recentlyWatched = state.recentlyWatched.slice(0, 10);
      }
      return true;
    },

    catalogClearRecentlyWatched: async (): Promise<boolean> => {
      state.recentlyWatched = [];
      return true;
    },

    catalogGetCustomGroups: async (): Promise<CatalogCustomGroup[]> => {
      return Array.from(state.customGroups.values()).sort((a, b) => a.sortOrder - b.sortOrder);
    },

    catalogCreateCustomGroup: async (id: string, name: string): Promise<CatalogCustomGroup> => {
      const group: CatalogCustomGroup = {
        id,
        name,
        sortOrder: state.customGroups.size + 1,
        createdAtMs: Date.now(),
        channelIds: [],
      };
      state.customGroups.set(id, group);
      return group;
    },

    catalogRenameCustomGroup: async (id: string, name: string): Promise<boolean> => {
      const existing = state.customGroups.get(id);
      if (!existing) return false;
      existing.name = name;
      return true;
    },

    catalogDeleteCustomGroup: async (id: string): Promise<boolean> => {
      return state.customGroups.delete(id);
    },

    catalogAddChannelToCustomGroup: async (groupId: string, channelId: string): Promise<boolean> => {
      const existing = state.customGroups.get(groupId);
      if (!existing) return false;
      if (!existing.channelIds.includes(channelId)) {
        existing.channelIds.push(channelId);
      }
      return true;
    },

    catalogRemoveChannelFromCustomGroup: async (groupId: string, channelId: string): Promise<boolean> => {
      const existing = state.customGroups.get(groupId);
      if (!existing) return false;
      existing.channelIds = existing.channelIds.filter((id) => id !== channelId);
      return true;
    },

    catalogPrune: async (): Promise<number> => 0,
    catalogGetDatabaseSize: async (): Promise<number> => 0,

    getGovernorMode: async (): Promise<GovernorMode> => state.governorMode,
    setGovernorMode: async (mode: GovernorMode): Promise<boolean> => {
      state.governorMode = mode;
      state.events.unshift({
        timestampMs: Date.now(),
        eventType: "MODE_CHANGE",
        source: "USER",
        level: 0,
        governorMode: mode,
        pressureTier: "normal",
        availableMemBytes: Math.round(capabilities.totalMemBytes * 0.5),
        totalMemBytes: capabilities.totalMemBytes,
        lowMemory: false,
        actionSummary: `Governor mode changed to ${mode} (web)`,
      });
      if (state.events.length > 200) state.events.pop();
      return true;
    },
    getPressureTier: async (): Promise<PressureTier> => "normal",
    getDiagnostics: async (): Promise<TvMemoryDiagnostics> => ({
      events: [...state.events],
      governorMode: state.governorMode,
      activePressureTier: "normal",
      registeredTrimmers: ["WebCatalog", "WebGlide"],
    }),
    clearDiagnostics: async (): Promise<boolean> => {
      state.events = [];
      return true;
    },
    getProcessMemoryStats: async (): Promise<ProcessMemoryStats> => {
      let jsHeapBytes = 120 * 1024 * 1024;
      if (typeof window !== "undefined" && (window.performance as any)?.memory) {
        jsHeapBytes = (window.performance as any).memory.usedJSHeapSize || jsHeapBytes;
      }
      return {
        processPssBytes: jsHeapBytes,
        anonSwapBytes: Math.round(jsHeapBytes * 0.6),
        graphicsBytes: 20 * 1024 * 1024,
        catalogDbBytes: state.channels.size * 1024 * 20,
        jioDbBytes: 0,
        epgDbBytes: 0,
        glideDiskBytes: 15 * 1024 * 1024,
        asyncStorageBytes: 8 * 1024,
        activePressureTier: "normal",
        governorMode: state.governorMode,
      };
    },
    purgeAllCaches: async (): Promise<PurgeResult> => {
      state.events.unshift({
        timestampMs: Date.now(),
        eventType: "PURGE_ALL",
        source: "USER",
        level: 0,
        governorMode: state.governorMode,
        pressureTier: "normal",
        availableMemBytes: Math.round(capabilities.totalMemBytes * 0.5),
        totalMemBytes: capabilities.totalMemBytes,
        lowMemory: false,
        actionSummary: "Purged web caches (freed 0 bytes, reset to NORMAL)",
      });
      if (state.events.length > 200) state.events.pop();
      return {
        cleared: true,
        bytesFreed: 0,
      };
    },

    // Stage 1B EPG Web Fallbacks
    epgAcquirePlaybackPreemption: () => true,
    epgReleasePlaybackPreemption: () => true,
    epgIsPlaybackPreempted: () => false,
    epgSyncSource: async (sourceId: string): Promise<EpgSyncStatusResult> => ({
      sourceId,
      status: "disabled",
      matchedChannels: 0,
      programCount: 0,
    }),
    epgSyncAll: async (): Promise<EpgSyncStatusResult[]> => [],
    epgGetNowNext: async (): Promise<EpgNowNextItem | null> => null,
    epgGetGuideWindow: async (): Promise<Record<string, EpgProgramItem[]>> => ({}),
    epgGetMode: async (): Promise<string> => state.epgMode,
    epgSetMode: async (mode: string): Promise<boolean> => {
      state.epgMode = mode;
      return true;
    },
    epgSetChannelOverride: async (
      channelId: string,
      sourceId: string,
      xmltvId: string,
      timeShiftMin?: number
    ): Promise<boolean> => {
      const ch = channelId.trim();
      const src = sourceId.trim();
      const xmltv = xmltvId.trim();
      if (!ch || !src || !xmltv || !state.epgSources.has(src)) return false;
      const clampedShift = Number.isFinite(timeShiftMin)
        ? Math.max(-720, Math.min(720, Math.round(timeShiftMin!)))
        : 0;
      state.epgOverrides.set(ch, {
        channelId: ch,
        sourceId: src,
        xmltvId: xmltv,
        timeShiftMin: clampedShift,
        updatedAtMs: Date.now(),
      });
      return true;
    },
    epgGetChannelOverride: async (channelId: string): Promise<EpgChannelOverrideItem | null> => {
      return state.epgOverrides.get(channelId.trim()) ?? null;
    },
    epgClearChannelOverride: async (channelId: string): Promise<boolean> => {
      return state.epgOverrides.delete(channelId.trim());
    },
    epgSearchSourceChannels: async (): Promise<EpgSourceChannelItem[]> => [],
    epgSearchPrograms: async (): Promise<EpgProgramSearchItem[]> => [],
    epgCancelAndPurge: async (): Promise<boolean> => true,
    epgGetDatabaseSize: async (): Promise<number> => 0,

    // Stage 2A EPG Source Management APIs
    epgGetSources: async (): Promise<EpgSourceItem[]> => {
      return Array.from(state.epgSources.values());
    },
    epgAddSource: async (name: string, url: string, allowLan?: boolean, priority?: number): Promise<EpgSourceItem | null> => {
      const id = "web_src_" + Math.random().toString(36).slice(2, 10);
      const masked = url.replace(/\/\/([^:]+):[^@]+@/, "//$1:***@").split("?")[0].slice(0, 64);
      const src: EpgSourceItem = {
        id,
        name: name || "EPG Source",
        urlDisplay: masked,
        origin: "user",
        playlistId: null,
        allowLan: allowLan === true,
        priority: priority ?? 100,
        enabled: true,
        etag: null,
        lastModified: null,
        lastSyncedMs: 0,
        consecutiveFailures: 0,
        nextRetryAfterMs: 0,
        status: "idle",
        lastErrorCode: null,
        matchedChannels: 0,
        programCount: 0,
      };
      state.epgSources.set(id, src);
      return src;
    },
    epgDeleteSource: async (sourceId: string): Promise<boolean> => {
      const deleted = state.epgSources.delete(sourceId);
      if (deleted) {
        for (const [chId, ov] of state.epgOverrides.entries()) {
          if (ov.sourceId === sourceId) {
            state.epgOverrides.delete(chId);
          }
        }
      }
      return deleted;
    },
    epgSetSourceEnabled: async (sourceId: string, enabled: boolean): Promise<boolean> => {
      const s = state.epgSources.get(sourceId);
      if (!s) return false;
      s.enabled = enabled;
      return true;
    },
    epgSetSourcePriority: async (sourceId: string, priority: number): Promise<boolean> => {
      const s = state.epgSources.get(sourceId);
      if (!s) return false;
      s.priority = priority;
      return true;
    },
    epgResetSourceQuarantine: async (sourceId: string): Promise<boolean> => {
      const s = state.epgSources.get(sourceId);
      if (!s) return false;
      s.consecutiveFailures = 0;
      s.nextRetryAfterMs = 0;
      s.status = "idle";
      s.lastErrorCode = null;
      return true;
    },
    epgValidateSourceUrl: async (url: string, allowLan?: boolean): Promise<EpgUrlValidationResult> => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { valid: false, isLan: false, errorCode: "INVALID_SCHEME", errorMessage: "Must be http or https" };
        }
        if (parsed.port === "5555") {
          return { valid: false, isLan: false, errorCode: "PORT_BLOCKED", errorMessage: "Port 5555 is blocked" };
        }
        const host = parsed.hostname.toLowerCase();
        const isLan = host === "localhost" || host.startsWith("192.168.") || host.startsWith("10.") || host.endsWith(".local");
        const masked = url.split("?")[0].slice(0, 64);
        return { valid: true, isLan, maskedUrl: masked };
      } catch {
        return { valid: false, isLan: false, errorCode: "INVALID_URL", errorMessage: "Invalid URL" };
      }
    },
  };
}

export const tvMemory: TvMemoryAdapter = createTvMemoryAdapter();
export default tvMemory;
