import budgetConfig from "../../../config/memory-budget.json";
import type {
  MemoryBudget,
  MemoryTrimLevel,
  TvMemoryAdapter,
  TvMemoryCapabilities,
  TvMemoryStatus,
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

export function createTvMemoryAdapter(): TvMemoryAdapter {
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
  };
}

export const tvMemory: TvMemoryAdapter = createTvMemoryAdapter();
export default tvMemory;
