import type { JioEpgResponse } from "@/modules/jiotv-player/src/types";

export const MAX_CONCURRENT_JIO_EPG_REFRESH = 2;

const inFlightById = new Map<string, Promise<JioEpgResponse | null>>();
let runningCount = 0;
const slotListeners = new Set<() => void>();

export function getRunningJioEpgCount(): number {
  return runningCount;
}

export function canAcquireJioEpgSlot(): boolean {
  return runningCount < MAX_CONCURRENT_JIO_EPG_REFRESH;
}

/**
 * Reserves one global JioTV EPG HTTP concurrency slot (`<= 2` app-wide).
 * Returns an idempotent `release()` closure that always decrements `runningCount`
 * once, even across logout/blur generation bumps, and notifies waiters.
 */
export function acquireJioEpgSlot(): (() => void) | null {
  if (runningCount >= MAX_CONCURRENT_JIO_EPG_REFRESH) {
    return null;
  }
  runningCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    runningCount = Math.max(0, runningCount - 1);
    if (runningCount < MAX_CONCURRENT_JIO_EPG_REFRESH && slotListeners.size > 0) {
      const snapshot = Array.from(slotListeners);
      for (const listener of snapshot) {
        try {
          listener();
        } catch {
          // Keep notifying remaining listeners
        }
      }
    }
  };
}

export function subscribeJioEpgSlotAvailable(cb: () => void): () => void {
  slotListeners.add(cb);
  return () => {
    slotListeners.delete(cb);
  };
}

export function getInFlightJioEpg(
  rawId: string
): Promise<JioEpgResponse | null> | undefined {
  return inFlightById.get(rawId);
}

export function setInFlightJioEpg(
  rawId: string,
  task: Promise<JioEpgResponse | null>
): void {
  inFlightById.set(rawId, task);
}

export function deleteInFlightJioEpg(
  rawId: string,
  task: Promise<JioEpgResponse | null>
): void {
  if (inFlightById.get(rawId) === task) {
    inFlightById.delete(rawId);
  }
}

/**
 * Clears in-flight deduplication references on logout only.
 * Never resets `runningCount` while unsettled promises remain active.
 */
export function clearInFlightJioEpg(): void {
  inFlightById.clear();
}

export function resetJioEpgLimiterForTest(): void {
  inFlightById.clear();
  runningCount = 0;
  slotListeners.clear();
}
