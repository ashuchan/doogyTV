import { requireOptionalNativeModule } from "expo";
import budgetConfig from "../../../config/memory-budget.json";
import type {
  MemoryBudget,
  MemoryTrimLevel,
  TvMemoryAdapter,
  TvMemoryCapabilities,
  TvMemoryStatus,
} from "./types";

export * from "./types";

export interface TvMemoryNativeBinding {
  getCapabilities(): TvMemoryCapabilities;
  getStatus(): TvMemoryStatus;
  getBudget(): MemoryBudget;
  clearGlideCaches(): Promise<{ cleared: boolean; bytesFreed: number }>;
  trimMemory(level: number): Promise<boolean>;
  addListener(
    eventName: "onMemoryTrim",
    listener: (payload: { level: number }) => void
  ): { remove(): void };
}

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
  };
}

export const tvMemory: TvMemoryAdapter = createTvMemoryAdapter();
export default tvMemory;
