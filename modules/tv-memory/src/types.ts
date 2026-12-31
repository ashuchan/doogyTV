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

export interface TvMemoryAdapter {
  readonly isAvailable: boolean;
  getCapabilities(): TvMemoryCapabilities;
  getStatus(): TvMemoryStatus;
  getBudget(): MemoryBudget;
  clearGlideCaches(): Promise<{ cleared: boolean; bytesFreed: number }>;
  trimMemory(level: MemoryTrimLevel): Promise<boolean>;
  addTrimListener(listener: (level: MemoryTrimLevel) => void): { remove: () => void };
}
