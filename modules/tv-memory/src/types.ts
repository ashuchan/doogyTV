export type RamTier = "lowRam" | "standard";

export interface ProcessPssBudget {
  targetMb: number;
  maxCeilingMb: number;
  osCeilingMb: number;
}

export interface AnonSwapBudget {
  targetMb: number;
  maxCeilingMb: number;
}

export interface GraphicsMemoryBudget {
  targetMb: number;
  maxCeilingMb: number;
}

export interface GlideRamBudget {
  memoryCacheMb: number;
  bitmapPoolMb: number;
  totalMb: number;
}

export interface GlideDiskCacheBudget {
  maxMb: number;
  directory: string;
}

export interface IptvSqliteCatalogBudget {
  maxMb: number;
  autoVacuum: string;
  walMode: boolean;
}

export interface JioTvSqliteCatalogBudget {
  maxMb: number;
  epgRetentionHours: number;
}

export interface IptvEpgSqliteBudget {
  maxMb: number;
  retentionPastHours: number;
  retentionFutureHours: number;
  maxCompressedMb: number;
  maxDecompressedMb: number;
  maxProgramsPerSync: number;
}

export interface AsyncStorageBudget {
  maxKb: number;
  maxBytes: number;
}

export interface TokenCoordinatorBudget {
  maxEntries: number;
}

export interface JioTvMedia3BufferBudget {
  minBufferMs: number;
  maxBufferMs: number;
  bufferForPlaybackMs: number;
  bufferForPlaybackAfterRebufferMs: number;
  backBufferMs: number;
  targetBufferBytes: number;
  enableLivePreviews: boolean;
}

export interface FlatListBudget {
  windowSize: number;
  removeClippedSubviews: boolean;
  maxToRenderPerBatch: number;
  initialNumToRender: number;
  updateCellsBatchingPeriod: number;
  cachePolicy: "memory-disk" | "disk" | "none";
}

export interface ImagePolicyBudget {
  cachePolicy: "memory-disk" | "disk" | "none";
  format: "ARGB_8888" | "RGB_565";
}

export interface PerformanceTargetsBudget {
  maxJankPercent: number;
  p95FrameTimeMs: number;
  coldBootSplashCeilingMs: number;
  bypassIntroVideo: boolean;
}

export interface MemoryBudget {
  processPss: ProcessPssBudget;
  anonSwap: AnonSwapBudget;
  graphicsMemory: GraphicsMemoryBudget;
  glideRam: GlideRamBudget;
  glideDiskCache: GlideDiskCacheBudget;
  iptvSqliteCatalog: IptvSqliteCatalogBudget;
  jiotvSqliteCatalog: JioTvSqliteCatalogBudget;
  iptvEpgSqlite: IptvEpgSqliteBudget;
  asyncStorage: AsyncStorageBudget;
  tokenCoordinator: TokenCoordinatorBudget;
  jioTvMedia3Buffer: JioTvMedia3BufferBudget;
  flatList: FlatListBudget;
  imagePolicy: ImagePolicyBudget;
  performanceTargets: PerformanceTargetsBudget;
}

export interface TvMemoryCapabilities {
  isLowRamDevice: boolean;
  isOnline: boolean;
  totalMemBytes: number;
  ramTier: RamTier;
}

export interface TvMemoryStatus {
  isLowRamDevice: boolean;
  totalMemBytes: number;
  availableMemBytes: number;
  thresholdBytes: number;
  lowMemory: boolean;
  ramTier: RamTier;
}

export type MemoryTrimLevel = number;

export type GovernorMode = "enforce" | "observe" | "off";
export type PressureTier = "normal" | "tight" | "critical";

export interface TvMemoryEventLog {
  timestampMs: number;
  eventType: string;
  source: string;
  level: number;
  governorMode: GovernorMode;
  pressureTier: PressureTier;
  availableMemBytes: number;
  totalMemBytes: number;
  lowMemory: boolean;
  actionSummary: string;
}

export interface TvMemoryDiagnostics {
  events: TvMemoryEventLog[];
  governorMode: GovernorMode;
  activePressureTier: PressureTier;
  registeredTrimmers: string[];
}

export interface ProcessMemoryStats {
  processPssBytes: number;
  anonSwapBytes: number;
  graphicsBytes: number;
  catalogDbBytes: number;
  jioDbBytes: number;
  epgDbBytes: number;
  glideDiskBytes: number;
  asyncStorageBytes: number;
  activePressureTier: PressureTier;
  governorMode: GovernorMode;
}

export interface EpgProgramItem {
  channelId: string;
  startEpochMs: number;
  endEpochMs: number;
  title: string;
  subTitle?: string | null;
  description?: string | null;
  category?: string | null;
  episodeLabel?: string | null;
  iconUrl?: string | null;
}

export interface EpgNowNextItem {
  channelId: string;
  now: EpgProgramItem | null;
  next: EpgProgramItem | null;
  matchTier: number;
  effectiveShiftMin: number;
}

export interface EpgSyncStatusResult {
  sourceId: string;
  status: string;
  matchedChannels: number;
  programCount: number;
  durationMs?: number;
  errorCode?: string | null;
}

export interface EpgSourceItem {
  id: string;
  name: string;
  urlDisplay: string;
  origin: "user" | "playlist";
  playlistId?: string | null;
  allowLan: boolean;
  priority: number;
  enabled: boolean;
  etag?: string | null;
  lastModified?: string | null;
  lastSyncedMs: number;
  consecutiveFailures: number;
  nextRetryAfterMs: number;
  status: string;
  lastErrorCode?: string | null;
  matchedChannels: number;
  programCount: number;
}

export interface EpgUrlValidationResult {
  valid: boolean;
  isLan: boolean;
  maskedUrl?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface EpgChannelOverrideItem {
  channelId: string;
  sourceId: string;
  xmltvId: string;
  timeShiftMin: number;
  updatedAtMs: number;
}

export interface EpgSourceChannelItem {
  epgChannelPk: number;
  sourceId: string;
  xmltvId: string;
  displayName: string;
  iconUrl?: string | null;
}

export interface EpgProgramSearchItem {
  channelId: string;
  sourceId: string;
  startEpochMs: number;
  endEpochMs: number;
  title: string;
  subTitle?: string | null;
  category?: string | null;
  episodeLabel?: string | null;
  effectiveShiftMin: number;
  matchTier: number;
}

export interface PurgeResult {
  cleared: boolean;
  bytesFreed: number;
}

// --- Stage 2A Catalog Types ---

export interface CatalogPlaylist {
  id: string;
  name: string;
  etag?: string | null;
  channelCount: number;
  lastSyncedMs: number;
  lastAccessedMs: number;
}

export interface CatalogChannelSummary {
  id: string;
  playlistId: string;
  name: string;
  groupTitle: string;
  categories: string[];
  logoUrl?: string | null;
  tvgId?: string | null;
  channelNumber?: number | null;
  sortOrder: number;
  tvgName?: string | null;
  tvgShiftMin?: number | null;
}

export interface CatalogPage<T> {
  channels: T[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount: number;
}

export interface CatalogSyncResult {
  status: "synced" | "not_modified" | "error";
  channelCount: number;
  etag?: string | null;
  error?: string;
}

export interface CatalogFavoriteItem {
  channelId: string;
  source: "iptv" | "jiotv";
  addedAtMs: number;
  name?: string;
  logoUrl?: string | null;
  groupTitle?: string;
  categories?: string[];
  playlistId?: string;
  tvgId?: string | null;
  channelNumber?: number | null;
  sortOrder?: number;
  tvgName?: string | null;
  tvgShiftMin?: number | null;
}

export interface CatalogRecentlyWatchedItem {
  channelId: string;
  source: "iptv" | "jiotv";
  lastWatchedMs: number;
  name: string;
  logoUrl?: string | null;
  groupTitle?: string;
  categories?: string[];
  playlistId?: string;
  tvgId?: string | null;
  channelNumber?: number | null;
  sortOrder?: number;
}

export interface CatalogCustomGroup {
  id: string;
  name: string;
  sortOrder: number;
  createdAtMs: number;
  channelIds: string[];
}

export interface CatalogPagedOptions {
  playlistId?: string;
  category?: string;
  cursorSortOrder?: number;
  cursorId?: string;
  cursor?: string; // "<sortOrder>:<id>"
  limit?: number; // strictly clamped to <= 120
}

export interface TvMemoryAdapter {
  readonly isAvailable: boolean;
  getCapabilities(): TvMemoryCapabilities;
  getStatus(): TvMemoryStatus;
  getBudget(): MemoryBudget;
  clearGlideCaches(): Promise<{ cleared: boolean; bytesFreed: number }>;
  trimMemory(level: MemoryTrimLevel): Promise<boolean>;
  addTrimListener(listener: (level: MemoryTrimLevel) => void): { remove: () => void };

  // Stage 2A Catalog APIs
  catalogSyncPlaylist(playlistId: string, url: string, name?: string, forceRefresh?: boolean): Promise<CatalogSyncResult>;
  catalogIngestM3uContent(playlistId: string, name: string, url: string, content: string): Promise<CatalogSyncResult>;
  catalogGetPlaylists(): Promise<CatalogPlaylist[]>;
  catalogGetPlaylist(playlistId: string): Promise<CatalogPlaylist | null>;
  catalogDeletePlaylist(playlistId: string): Promise<boolean>;

  catalogGetChannelsPaged(options?: CatalogPagedOptions): Promise<CatalogPage<CatalogChannelSummary>>;
  catalogGetChannel(channelId: string): Promise<CatalogChannelSummary | null>;
  catalogGetChannelsByIds(channelIds: string[]): Promise<CatalogChannelSummary[]>;
  catalogGetCategories(playlistId?: string): Promise<string[]>;
  catalogSearchChannels(query: string, limit?: number, offset?: number): Promise<CatalogChannelSummary[]>;
  catalogGetDecryptedStreamUrl(channelId: string): Promise<string | null>;

  catalogGetFavorites(): Promise<CatalogFavoriteItem[]>;
  catalogSetFavorite(channelId: string, isFavorite: boolean, source?: "iptv" | "jiotv"): Promise<boolean>;

  catalogGetRecentlyWatched(limit?: number): Promise<CatalogRecentlyWatchedItem[]>;
  catalogRecordRecentlyWatched(channelId: string, source?: "iptv" | "jiotv", name?: string, logo?: string | null): Promise<boolean>;
  catalogClearRecentlyWatched(): Promise<boolean>;

  catalogGetCustomGroups(): Promise<CatalogCustomGroup[]>;
  catalogCreateCustomGroup(id: string, name: string): Promise<CatalogCustomGroup>;
  catalogRenameCustomGroup(id: string, name: string): Promise<boolean>;
  catalogDeleteCustomGroup(id: string): Promise<boolean>;
  catalogAddChannelToCustomGroup(groupId: string, channelId: string): Promise<boolean>;
  catalogRemoveChannelFromCustomGroup(groupId: string, channelId: string): Promise<boolean>;

  catalogPrune(maxBytes?: number): Promise<number>;
  catalogGetDatabaseSize(): Promise<number>;

  // Stage 2C Governor & Diagnostics APIs
  getGovernorMode(): Promise<GovernorMode>;
  setGovernorMode(mode: GovernorMode): Promise<boolean>;
  getPressureTier(): Promise<PressureTier>;
  getDiagnostics(): Promise<TvMemoryDiagnostics>;
  clearDiagnostics(): Promise<boolean>;
  getProcessMemoryStats(): Promise<ProcessMemoryStats>;
  purgeAllCaches(): Promise<PurgeResult>;

  // Stage 1B EPG APIs
  epgAcquirePlaybackPreemption(ownerId: string): boolean;
  epgReleasePlaybackPreemption(ownerId: string): boolean;
  epgIsPlaybackPreempted(): boolean;
  epgSyncSource(sourceId: string, forceRefresh?: boolean): Promise<EpgSyncStatusResult>;
  epgSyncAll(forceRefresh?: boolean): Promise<EpgSyncStatusResult[]>;
  epgGetNowNext(channelId: string, nowMs?: number): Promise<EpgNowNextItem | null>;
  epgGetGuideWindow(channelIds: string[], windowStartMs: number, windowEndMs: number): Promise<Record<string, EpgProgramItem[]>>;
  epgGetMode(): Promise<string>;
  epgSetMode(mode: string): Promise<boolean>;
  epgSetChannelOverride(channelId: string, sourceId: string, xmltvId: string, timeShiftMin?: number): Promise<boolean>;
  epgGetChannelOverride(channelId: string): Promise<EpgChannelOverrideItem | null>;
  epgClearChannelOverride(channelId: string): Promise<boolean>;
  epgSearchSourceChannels(sourceId: string, query: string, limit?: number): Promise<EpgSourceChannelItem[]>;
  epgSearchPrograms(query: string, nowMs?: number, limit?: number): Promise<EpgProgramSearchItem[]>;
  epgCancelAndPurge(): Promise<boolean>;
  epgGetDatabaseSize(): Promise<number>;

  // Stage 2A EPG Source Management APIs
  epgGetSources(): Promise<EpgSourceItem[]>;
  epgAddSource(name: string, url: string, allowLan?: boolean, priority?: number): Promise<EpgSourceItem | null>;
  epgDeleteSource(sourceId: string): Promise<boolean>;
  epgSetSourceEnabled(sourceId: string, enabled: boolean): Promise<boolean>;
  epgSetSourcePriority(sourceId: string, priority: number): Promise<boolean>;
  epgResetSourceQuarantine(sourceId: string): Promise<boolean>;
  epgValidateSourceUrl(url: string, allowLan?: boolean): Promise<EpgUrlValidationResult>;
}

export interface TvMemoryNativeBinding {
  getCapabilities(): TvMemoryCapabilities;
  getStatus(): TvMemoryStatus;
  getBudget(): MemoryBudget;
  clearGlideCaches(): Promise<{ cleared: boolean; bytesFreed: number }>;
  trimMemory(level: MemoryTrimLevel): Promise<boolean>;
  addListener(eventName: "onMemoryTrim", listener: (event: { level: MemoryTrimLevel }) => void): {
    remove: () => void;
  };

  catalogSyncPlaylist?(playlistId: string, url: string, name: string | null, forceRefresh: boolean | null): Promise<CatalogSyncResult>;
  catalogIngestM3uContent?(playlistId: string, name: string, url: string, content: string): Promise<CatalogSyncResult>;
  catalogGetPlaylists?(): CatalogPlaylist[];
  catalogGetPlaylist?(playlistId: string): CatalogPlaylist | null;
  catalogDeletePlaylist?(playlistId: string): boolean | Promise<boolean>;

  catalogGetChannelsPaged?(playlistId: string | null, category: string | null, cursorSortOrder: number | null, cursorId: string | null, limit: number | null): CatalogPage<CatalogChannelSummary>;
  catalogGetChannel?(channelId: string): CatalogChannelSummary | null;
  catalogGetChannelsByIds?(channelIds: string[]): CatalogChannelSummary[];
  catalogGetCategories?(playlistId: string | null): string[];
  catalogSearchChannels?(query: string, limit: number | null, offset: number | null): CatalogChannelSummary[];
  catalogGetDecryptedStreamUrl?(channelId: string): string | null;

  catalogGetFavorites?(): CatalogFavoriteItem[];
  catalogSetFavorite?(channelId: string, isFavorite: boolean, source: string | null): boolean;

  catalogGetRecentlyWatched?(limit: number | null): CatalogRecentlyWatchedItem[];
  catalogRecordRecentlyWatched?(channelId: string, source: string | null, name: string, logo: string | null): boolean;
  catalogClearRecentlyWatched?(): boolean;

  catalogGetCustomGroups?(): CatalogCustomGroup[];
  catalogCreateCustomGroup?(id: string, name: string): CatalogCustomGroup;
  catalogRenameCustomGroup?(id: string, name: string): boolean;
  catalogDeleteCustomGroup?(id: string): boolean;
  catalogAddChannelToCustomGroup?(groupId: string, channelId: string): boolean;
  catalogRemoveChannelFromCustomGroup?(groupId: string, channelId: string): boolean;

  catalogPrune?(maxBytes: number | null): number;
  catalogGetDatabaseSize?(): number;

  getGovernorMode?(): string;
  setGovernorMode?(mode: string): boolean;
  getPressureTier?(): string;
  getDiagnostics?(): {
    events: TvMemoryEventLog[];
    governorMode: string;
    activePressureTier: string;
    registeredTrimmers: string[];
  };
  clearDiagnostics?(): boolean;
  getProcessMemoryStats?(): Promise<ProcessMemoryStats>;
  purgeAllCaches?(): Promise<PurgeResult>;

  // Stage 1B EPG APIs
  epgAcquirePlaybackPreemption?(ownerId: string): boolean;
  epgReleasePlaybackPreemption?(ownerId: string): boolean;
  epgIsPlaybackPreempted?(): boolean;
  epgSyncSource?(sourceId: string, forceRefresh: boolean | null): Promise<EpgSyncStatusResult>;
  epgSyncAll?(forceRefresh: boolean | null): Promise<EpgSyncStatusResult[]>;
  epgGetNowNext?(channelId: string, nowMs: number | null): Promise<EpgNowNextItem | null>;
  epgGetGuideWindow?(channelIds: string[], windowStartMs: number, windowEndMs: number): Promise<Record<string, EpgProgramItem[]>>;
  epgGetMode?(): Promise<string>;
  epgSetMode?(mode: string): Promise<boolean>;
  epgSetChannelOverride?(channelId: string, sourceId: string, xmltvId: string, timeShiftMin: number | null): Promise<boolean>;
  epgGetChannelOverride?(channelId: string): Promise<EpgChannelOverrideItem | null>;
  epgClearChannelOverride?(channelId: string): Promise<boolean>;
  epgSearchSourceChannels?(sourceId: string, query: string, limit: number | null): Promise<EpgSourceChannelItem[]>;
  epgSearchPrograms?(query: string, nowMs: number | null, limit: number | null): Promise<EpgProgramSearchItem[]>;
  epgCancelAndPurge?(): Promise<boolean>;
  epgGetDatabaseSize?(): Promise<number>;

  // Stage 2A EPG Source Management APIs
  epgGetSources?(): Promise<EpgSourceItem[]>;
  epgAddSource?(name: string, url: string, allowLan: boolean | null, priority: number | null): Promise<EpgSourceItem | null>;
  epgDeleteSource?(sourceId: string): Promise<boolean>;
  epgSetSourceEnabled?(sourceId: string, enabled: boolean): Promise<boolean>;
  epgSetSourcePriority?(sourceId: string, priority: number): Promise<boolean>;
  epgResetSourceQuarantine?(sourceId: string): Promise<boolean>;
  epgValidateSourceUrl?(url: string, allowLan: boolean | null): Promise<EpgUrlValidationResult>;
}
