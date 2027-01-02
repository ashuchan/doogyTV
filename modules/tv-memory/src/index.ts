import { requireOptionalNativeModule } from "expo-modules-core";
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
  MemoryBudget,
  MemoryTrimLevel,
  TvMemoryAdapter,
  TvMemoryCapabilities,
  TvMemoryNativeBinding,
  TvMemoryStatus,
  GovernorMode,
  PressureTier,
  TvMemoryDiagnostics,
  ProcessMemoryStats,
  PurgeResult,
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

function getOptionalNativeBinding(): TvMemoryNativeBinding | null {
  try {
    return requireOptionalNativeModule<TvMemoryNativeBinding>("TvMemory") ?? null;
  } catch {
    return null;
  }
}

export function createTvMemoryAdapter(
  nativeBinding: TvMemoryNativeBinding | null = getOptionalNativeBinding()
): TvMemoryAdapter {
  if (!nativeBinding) {
    const fallbackTier = "standard";
    return {
      isAvailable: false,
      getCapabilities: () => ({
        isLowRamDevice: false,
        isOnline: true,
        totalMemBytes: 2 * 1024 * 1024 * 1024,
        ramTier: fallbackTier,
      }),
      getStatus: () => ({
        isLowRamDevice: false,
        totalMemBytes: 2 * 1024 * 1024 * 1024,
        availableMemBytes: 1024 * 1024 * 1024,
        thresholdBytes: 256 * 1024 * 1024,
        lowMemory: false,
        ramTier: fallbackTier,
      }),
      getBudget: (): MemoryBudget => ({
        processPss: budgetConfig.subsystems.processPss[fallbackTier],
        anonSwap: budgetConfig.subsystems.anonSwap[fallbackTier],
        graphicsMemory: budgetConfig.subsystems.graphicsMemory[fallbackTier],
        glideRam: budgetConfig.subsystems.glideRam[fallbackTier],
        glideDiskCache: budgetConfig.subsystems.glideDiskCache[fallbackTier],
        iptvSqliteCatalog: budgetConfig.subsystems.iptvSqliteCatalog[fallbackTier],
        jiotvSqliteCatalog: budgetConfig.subsystems.jiotvSqliteCatalog[fallbackTier],
        iptvEpgSqlite: budgetConfig.subsystems.iptvEpgSqlite[fallbackTier],
        asyncStorage: budgetConfig.subsystems.asyncStorage[fallbackTier],
        tokenCoordinator: budgetConfig.subsystems.tokenCoordinator[fallbackTier],
        jioTvMedia3Buffer: budgetConfig.subsystems.jioTvMedia3Buffer[fallbackTier],
        flatList: budgetConfig.subsystems.flatList[fallbackTier] as any,
        imagePolicy: budgetConfig.subsystems.imagePolicy as any,
        performanceTargets: budgetConfig.subsystems.performanceTargets[fallbackTier],
      }),
      clearGlideCaches: async () => ({ cleared: false, bytesFreed: 0 }),
      trimMemory: async () => false,
      addTrimListener: () => ({ remove: () => {} }),

      getGovernorMode: async (): Promise<GovernorMode> => "enforce",
      setGovernorMode: async (): Promise<boolean> => false,
      getPressureTier: async (): Promise<PressureTier> => "normal",
      getDiagnostics: async (): Promise<TvMemoryDiagnostics> => ({
        events: [],
        governorMode: "enforce",
        activePressureTier: "normal",
        registeredTrimmers: [],
      }),
      clearDiagnostics: async (): Promise<boolean> => false,
      getProcessMemoryStats: async (): Promise<ProcessMemoryStats> => ({
        processPssBytes: 150 * 1024 * 1024,
        anonSwapBytes: 80 * 1024 * 1024,
        graphicsBytes: 25 * 1024 * 1024,
        catalogDbBytes: 4 * 1024 * 1024,
        jioDbBytes: 12 * 1024 * 1024,
        epgDbBytes: 2 * 1024 * 1024,
        glideDiskBytes: 20 * 1024 * 1024,
        asyncStorageBytes: 10 * 1024,
        activePressureTier: "normal",
        governorMode: "enforce",
      }),
      purgeAllCaches: async (): Promise<PurgeResult> => ({
        cleared: true,
        bytesFreed: 0,
      }),

      catalogSyncPlaylist: async () => ({
        status: "error",
        channelCount: 0,
        error: "Native module not available",
      }),
      catalogIngestM3uContent: async () => ({
        status: "error",
        channelCount: 0,
        error: "Native module not available",
      }),
      catalogGetPlaylists: async () => [],
      catalogGetPlaylist: async () => null,
      catalogDeletePlaylist: async () => false,

      catalogGetChannelsPaged: async () => ({
        channels: [],
        nextCursor: null,
        hasMore: false,
        totalCount: 0,
      }),
      catalogGetChannel: async () => null,
      catalogGetChannelsByIds: async () => [],
      catalogGetCategories: async () => [],
      catalogSearchChannels: async () => [],
      catalogGetDecryptedStreamUrl: async () => null,

      catalogGetFavorites: async () => [],
      catalogSetFavorite: async () => false,

      catalogGetRecentlyWatched: async () => [],
      catalogRecordRecentlyWatched: async () => false,
      catalogClearRecentlyWatched: async () => false,

      catalogGetCustomGroups: async () => [],
      catalogCreateCustomGroup: async (id, name) => ({
        id,
        name,
        sortOrder: 0,
        createdAtMs: 0,
        channelIds: [],
      }),
      catalogRenameCustomGroup: async () => false,
      catalogDeleteCustomGroup: async () => false,
      catalogAddChannelToCustomGroup: async () => false,
      catalogRemoveChannelFromCustomGroup: async () => false,

      catalogPrune: async () => 0,
      catalogGetDatabaseSize: async () => 0,

      // Stage 1B EPG Fallbacks
      epgAcquirePlaybackPreemption: () => true,
      epgReleasePlaybackPreemption: () => true,
      epgIsPlaybackPreempted: () => false,
      epgSyncSource: async () => ({ sourceId: "", status: "disabled", matchedChannels: 0, programCount: 0 }),
      epgSyncAll: async () => [],
      epgGetNowNext: async () => null,
      epgGetGuideWindow: async () => ({}),
      epgGetMode: async () => "manual",
      epgSetMode: async () => true,
      epgSetChannelOverride: async () => true,
      epgGetChannelOverride: async () => null,
      epgClearChannelOverride: async () => true,
      epgSearchSourceChannels: async () => [],
      epgSearchPrograms: async () => [],
      epgCancelAndPurge: async () => true,
      epgGetDatabaseSize: async () => 0,

      // Stage 2A EPG Source Management Fallbacks
      epgGetSources: async () => [],
      epgAddSource: async () => null,
      epgDeleteSource: async () => false,
      epgSetSourceEnabled: async () => false,
      epgSetSourcePriority: async () => false,
      epgResetSourceQuarantine: async () => false,
      epgValidateSourceUrl: async () => ({ valid: false, isLan: false, errorCode: "UNAVAILABLE" }),
    };
  }

  return {
    isAvailable: true,
    getCapabilities: () => nativeBinding.getCapabilities(),
    getStatus: () => nativeBinding.getStatus(),
    getBudget: () => nativeBinding.getBudget(),
    clearGlideCaches: () => nativeBinding.clearGlideCaches(),
    trimMemory: (level) => nativeBinding.trimMemory(level),
    addTrimListener: (listener) =>
      nativeBinding.addListener("onMemoryTrim", (payload) => listener(payload.level)),

    // Stage 2A Catalog methods
    catalogSyncPlaylist: async (playlistId, url, name, forceRefresh) => {
      if (!nativeBinding.catalogSyncPlaylist) {
        return { status: "error", channelCount: 0, error: "Method not implemented" };
      }
      return nativeBinding.catalogSyncPlaylist(playlistId, url, name ?? null, forceRefresh ?? null);
    },

    catalogIngestM3uContent: async (playlistId, name, url, content) => {
      if (!nativeBinding.catalogIngestM3uContent) {
        return { status: "error", channelCount: 0, error: "Method not implemented" };
      }
      return nativeBinding.catalogIngestM3uContent(playlistId, name, url, content);
    },

    catalogGetPlaylists: async (): Promise<CatalogPlaylist[]> => {
      if (!nativeBinding.catalogGetPlaylists) return [];
      return nativeBinding.catalogGetPlaylists();
    },

    catalogGetPlaylist: async (playlistId: string): Promise<CatalogPlaylist | null> => {
      if (!nativeBinding.catalogGetPlaylist) return null;
      return nativeBinding.catalogGetPlaylist(playlistId);
    },

    catalogDeletePlaylist: async (playlistId: string): Promise<boolean> => {
      if (!nativeBinding.catalogDeletePlaylist) return false;
      return nativeBinding.catalogDeletePlaylist(playlistId);
    },

    catalogGetChannelsPaged: async (options?: CatalogPagedOptions): Promise<CatalogPage<CatalogChannelSummary>> => {
      if (!nativeBinding.catalogGetChannelsPaged) {
        return { channels: [], nextCursor: null, hasMore: false, totalCount: 0 };
      }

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

      const safeLimit = Math.min(Math.max(1, options?.limit ?? 60), 120);
      return nativeBinding.catalogGetChannelsPaged(
        options?.playlistId ?? null,
        options?.category ?? null,
        cursorSortOrder ?? null,
        cursorId ?? null,
        safeLimit
      );
    },

    catalogGetChannel: async (channelId: string): Promise<CatalogChannelSummary | null> => {
      if (!nativeBinding.catalogGetChannel) return null;
      return nativeBinding.catalogGetChannel(channelId);
    },

    catalogGetChannelsByIds: async (channelIds: string[]): Promise<CatalogChannelSummary[]> => {
      if (!nativeBinding.catalogGetChannelsByIds) return [];
      return nativeBinding.catalogGetChannelsByIds(channelIds);
    },

    catalogGetCategories: async (playlistId?: string): Promise<string[]> => {
      if (!nativeBinding.catalogGetCategories) return [];
      return nativeBinding.catalogGetCategories(playlistId ?? null);
    },

    catalogSearchChannels: async (query: string, limit?: number, offset?: number): Promise<CatalogChannelSummary[]> => {
      if (!nativeBinding.catalogSearchChannels) return [];
      const safeLimit = Math.min(Math.max(1, limit ?? 50), 120);
      return nativeBinding.catalogSearchChannels(query, safeLimit, Math.max(0, offset ?? 0));
    },

    catalogGetDecryptedStreamUrl: async (channelId: string): Promise<string | null> => {
      if (!nativeBinding.catalogGetDecryptedStreamUrl) return null;
      return nativeBinding.catalogGetDecryptedStreamUrl(channelId);
    },

    catalogGetFavorites: async (): Promise<CatalogFavoriteItem[]> => {
      if (!nativeBinding.catalogGetFavorites) return [];
      return nativeBinding.catalogGetFavorites();
    },

    catalogSetFavorite: async (channelId: string, isFavorite: boolean, source?: "iptv" | "jiotv"): Promise<boolean> => {
      if (!nativeBinding.catalogSetFavorite) return false;
      return nativeBinding.catalogSetFavorite(channelId, isFavorite, source ?? "iptv");
    },

    catalogGetRecentlyWatched: async (limit?: number): Promise<CatalogRecentlyWatchedItem[]> => {
      if (!nativeBinding.catalogGetRecentlyWatched) return [];
      const safeLimit = Math.min(Math.max(1, limit ?? 10), 10);
      return nativeBinding.catalogGetRecentlyWatched(safeLimit);
    },

    catalogRecordRecentlyWatched: async (
      channelId: string,
      source?: "iptv" | "jiotv",
      name?: string,
      logo?: string | null
    ): Promise<boolean> => {
      if (!nativeBinding.catalogRecordRecentlyWatched) return false;
      return nativeBinding.catalogRecordRecentlyWatched(
        channelId,
        source ?? "iptv",
        name ?? channelId,
        logo ?? null
      );
    },

    catalogClearRecentlyWatched: async (): Promise<boolean> => {
      if (!nativeBinding.catalogClearRecentlyWatched) return false;
      return nativeBinding.catalogClearRecentlyWatched();
    },

    catalogGetCustomGroups: async (): Promise<CatalogCustomGroup[]> => {
      if (!nativeBinding.catalogGetCustomGroups) return [];
      return nativeBinding.catalogGetCustomGroups();
    },

    catalogCreateCustomGroup: async (id: string, name: string): Promise<CatalogCustomGroup> => {
      if (!nativeBinding.catalogCreateCustomGroup) {
        return { id, name, sortOrder: 0, createdAtMs: Date.now(), channelIds: [] };
      }
      return nativeBinding.catalogCreateCustomGroup(id, name);
    },

    catalogRenameCustomGroup: async (id: string, name: string): Promise<boolean> => {
      if (!nativeBinding.catalogRenameCustomGroup) return false;
      return nativeBinding.catalogRenameCustomGroup(id, name);
    },

    catalogDeleteCustomGroup: async (id: string): Promise<boolean> => {
      if (!nativeBinding.catalogDeleteCustomGroup) return false;
      return nativeBinding.catalogDeleteCustomGroup(id);
    },

    catalogAddChannelToCustomGroup: async (groupId: string, channelId: string): Promise<boolean> => {
      if (!nativeBinding.catalogAddChannelToCustomGroup) return false;
      return nativeBinding.catalogAddChannelToCustomGroup(groupId, channelId);
    },

    catalogRemoveChannelFromCustomGroup: async (groupId: string, channelId: string): Promise<boolean> => {
      if (!nativeBinding.catalogRemoveChannelFromCustomGroup) return false;
      return nativeBinding.catalogRemoveChannelFromCustomGroup(groupId, channelId);
    },

    catalogPrune: async (maxBytes?: number): Promise<number> => {
      if (!nativeBinding.catalogPrune) return 0;
      return nativeBinding.catalogPrune(maxBytes ?? null);
    },

    catalogGetDatabaseSize: async (): Promise<number> => {
      if (!nativeBinding.catalogGetDatabaseSize) return 0;
      return nativeBinding.catalogGetDatabaseSize();
    },

    getGovernorMode: async (): Promise<GovernorMode> => {
      const mode = nativeBinding.getGovernorMode ? nativeBinding.getGovernorMode() : "enforce";
      return (mode as GovernorMode) || "enforce";
    },

    setGovernorMode: async (mode: GovernorMode): Promise<boolean> => {
      if (!nativeBinding.setGovernorMode) return false;
      return nativeBinding.setGovernorMode(mode);
    },

    getPressureTier: async (): Promise<PressureTier> => {
      const tier = nativeBinding.getPressureTier ? nativeBinding.getPressureTier() : "normal";
      return (tier as PressureTier) || "normal";
    },

    getDiagnostics: async (): Promise<TvMemoryDiagnostics> => {
      if (!nativeBinding.getDiagnostics) {
        return {
          events: [],
          governorMode: "enforce",
          activePressureTier: "normal",
          registeredTrimmers: [],
        };
      }
      const raw = nativeBinding.getDiagnostics();
      return {
        events: raw.events || [],
        governorMode: (raw.governorMode as GovernorMode) || "enforce",
        activePressureTier: (raw.activePressureTier as PressureTier) || "normal",
        registeredTrimmers: raw.registeredTrimmers || [],
      };
    },

    clearDiagnostics: async (): Promise<boolean> => {
      if (!nativeBinding.clearDiagnostics) return false;
      return nativeBinding.clearDiagnostics();
    },

    getProcessMemoryStats: async (): Promise<ProcessMemoryStats> => {
      if (!nativeBinding.getProcessMemoryStats) {
        return {
          processPssBytes: 0,
          anonSwapBytes: 0,
          graphicsBytes: 0,
          catalogDbBytes: 0,
          jioDbBytes: 0,
          epgDbBytes: 0,
          glideDiskBytes: 0,
          asyncStorageBytes: 0,
          activePressureTier: "normal",
          governorMode: "enforce",
        };
      }
      return nativeBinding.getProcessMemoryStats();
    },

    purgeAllCaches: async (): Promise<PurgeResult> => {
      if (!nativeBinding.purgeAllCaches) {
        return { cleared: false, bytesFreed: 0 };
      }
      return nativeBinding.purgeAllCaches();
    },

    // Stage 1B EPG APIs
    epgAcquirePlaybackPreemption: (ownerId: string): boolean => {
      if (!nativeBinding.epgAcquirePlaybackPreemption) return true;
      return nativeBinding.epgAcquirePlaybackPreemption(ownerId);
    },
    epgReleasePlaybackPreemption: (ownerId: string): boolean => {
      if (!nativeBinding.epgReleasePlaybackPreemption) return true;
      return nativeBinding.epgReleasePlaybackPreemption(ownerId);
    },
    epgIsPlaybackPreempted: (): boolean => {
      if (!nativeBinding.epgIsPlaybackPreempted) return false;
      return nativeBinding.epgIsPlaybackPreempted();
    },
    epgSyncSource: async (sourceId: string, forceRefresh?: boolean): Promise<EpgSyncStatusResult> => {
      if (!nativeBinding.epgSyncSource) return { sourceId, status: "disabled", matchedChannels: 0, programCount: 0 };
      return nativeBinding.epgSyncSource(sourceId, forceRefresh ?? null);
    },
    epgSyncAll: async (forceRefresh?: boolean): Promise<EpgSyncStatusResult[]> => {
      if (!nativeBinding.epgSyncAll) return [];
      return nativeBinding.epgSyncAll(forceRefresh ?? null);
    },
    epgGetNowNext: async (channelId: string, nowMs?: number): Promise<EpgNowNextItem | null> => {
      if (!nativeBinding.epgGetNowNext) return null;
      return nativeBinding.epgGetNowNext(channelId, nowMs ?? null);
    },
    epgGetGuideWindow: async (channelIds: string[], windowStartMs: number, windowEndMs: number): Promise<Record<string, EpgProgramItem[]>> => {
      if (!nativeBinding.epgGetGuideWindow) return {};
      return nativeBinding.epgGetGuideWindow(channelIds, windowStartMs, windowEndMs);
    },
    epgGetMode: async (): Promise<string> => {
      if (!nativeBinding.epgGetMode) return "manual";
      return nativeBinding.epgGetMode();
    },
    epgSetMode: async (mode: string): Promise<boolean> => {
      if (!nativeBinding.epgSetMode) return false;
      return nativeBinding.epgSetMode(mode);
    },
    epgSetChannelOverride: async (channelId: string, sourceId: string, xmltvId: string, timeShiftMin?: number): Promise<boolean> => {
      if (!nativeBinding.epgSetChannelOverride) return false;
      return nativeBinding.epgSetChannelOverride(channelId, sourceId, xmltvId, timeShiftMin ?? null);
    },
    epgGetChannelOverride: async (channelId: string): Promise<EpgChannelOverrideItem | null> => {
      if (!nativeBinding.epgGetChannelOverride) return null;
      return nativeBinding.epgGetChannelOverride(channelId);
    },
    epgClearChannelOverride: async (channelId: string): Promise<boolean> => {
      if (!nativeBinding.epgClearChannelOverride) return false;
      return nativeBinding.epgClearChannelOverride(channelId);
    },
    epgSearchSourceChannels: async (sourceId: string, query: string, limit?: number): Promise<EpgSourceChannelItem[]> => {
      if (!nativeBinding.epgSearchSourceChannels) return [];
      return nativeBinding.epgSearchSourceChannels(sourceId, query, limit ?? null);
    },
    epgSearchPrograms: async (query: string, nowMs?: number, limit?: number): Promise<EpgProgramSearchItem[]> => {
      if (!nativeBinding.epgSearchPrograms) return [];
      return nativeBinding.epgSearchPrograms(query, nowMs ?? null, limit ?? null);
    },
    epgCancelAndPurge: async (): Promise<boolean> => {
      if (!nativeBinding.epgCancelAndPurge) return false;
      return nativeBinding.epgCancelAndPurge();
    },
    epgGetDatabaseSize: async (): Promise<number> => {
      if (!nativeBinding.epgGetDatabaseSize) return 0;
      return nativeBinding.epgGetDatabaseSize();
    },

    // Stage 2A EPG Source Management APIs
    epgGetSources: async (): Promise<EpgSourceItem[]> => {
      if (!nativeBinding.epgGetSources) return [];
      return nativeBinding.epgGetSources();
    },
    epgAddSource: async (name: string, url: string, allowLan?: boolean, priority?: number): Promise<EpgSourceItem | null> => {
      if (!nativeBinding.epgAddSource) return null;
      return nativeBinding.epgAddSource(name, url, allowLan ?? null, priority ?? null);
    },
    epgDeleteSource: async (sourceId: string): Promise<boolean> => {
      if (!nativeBinding.epgDeleteSource) return false;
      return nativeBinding.epgDeleteSource(sourceId);
    },
    epgSetSourceEnabled: async (sourceId: string, enabled: boolean): Promise<boolean> => {
      if (!nativeBinding.epgSetSourceEnabled) return false;
      return nativeBinding.epgSetSourceEnabled(sourceId, enabled);
    },
    epgSetSourcePriority: async (sourceId: string, priority: number): Promise<boolean> => {
      if (!nativeBinding.epgSetSourcePriority) return false;
      return nativeBinding.epgSetSourcePriority(sourceId, priority);
    },
    epgResetSourceQuarantine: async (sourceId: string): Promise<boolean> => {
      if (!nativeBinding.epgResetSourceQuarantine) return false;
      return nativeBinding.epgResetSourceQuarantine(sourceId);
    },
    epgValidateSourceUrl: async (url: string, allowLan?: boolean): Promise<EpgUrlValidationResult> => {
      if (!nativeBinding.epgValidateSourceUrl) return { valid: false, isLan: false };
      return nativeBinding.epgValidateSourceUrl(url, allowLan ?? null);
    },
  };
}

export const tvMemory: TvMemoryAdapter = createTvMemoryAdapter();
export default tvMemory;
