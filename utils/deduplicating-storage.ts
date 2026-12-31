import type { StateStorage } from "zustand/middleware";

/**
 * Decorates a Zustand StateStorage (e.g. AsyncStorage) with an in-memory cache to skip
 * redundant setItem operations and eliminate flash write amplification.
 *
 * If the underlying setItem operation rejects/throws, the cached state is rolled back
 * so subsequent retry attempts will not be silently swallowed.
 */
export function createDeduplicatingStorage(underlying: StateStorage): StateStorage {
  const cache = new Map<string, string>();

  return {
    getItem: async (name: string): Promise<string | null> => {
      const val = await underlying.getItem(name);
      if (typeof val === "string") {
        cache.set(name, val);
      } else {
        cache.delete(name);
      }
      return val;
    },

    setItem: async (name: string, value: string): Promise<void> => {
      const prev = cache.get(name);
      if (prev === value) {
        // Deduplicated: In-memory cache matches incoming serialized payload
        return;
      }

      cache.set(name, value);
      try {
        await underlying.setItem(name, value);
      } catch (err) {
        // Rollback on rejection only if cache has not been updated by a subsequent write
        if (cache.get(name) === value) {
          if (prev !== undefined) {
            cache.set(name, prev);
          } else {
            cache.delete(name);
          }
        }
        throw err;
      }
    },

    removeItem: async (name: string): Promise<void> => {
      cache.delete(name);
      await underlying.removeItem(name);
    },
  };
}
