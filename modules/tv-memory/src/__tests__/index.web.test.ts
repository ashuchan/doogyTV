import { createTvMemoryAdapter } from "../index.web";

describe("modules/tv-memory web adapter", () => {
  it("provides full type compatibility and exposes the shared budget contract on web", () => {
    const adapter = createTvMemoryAdapter();
    expect(adapter.isAvailable).toBe(true);

    const budget = adapter.getBudget();
    expect(budget.glideRam.memoryCacheMb).toBe(32);
    expect(budget.flatList.windowSize).toBe(7);
    expect(budget.flatList.removeClippedSubviews).toBe(false);
  });

  it("handles navigator.deviceMemory probe correctly", () => {
    const origNav = global.navigator;
    try {
      Object.defineProperty(global, "navigator", {
        value: { deviceMemory: 1, onLine: true },
        configurable: true,
      });
      const adapter = createTvMemoryAdapter();
      expect(adapter.getCapabilities().isLowRamDevice).toBe(true);
      expect(adapter.getStatus().ramTier).toBe("lowRam");
      const lowBudget = adapter.getBudget();
      expect(lowBudget.glideRam.memoryCacheMb).toBe(16);
      expect(lowBudget.flatList.windowSize).toBe(5);
    } finally {
      Object.defineProperty(global, "navigator", { value: origNav, configurable: true });
    }
  });

  it("supports web trim listeners and unsubscription", async () => {
    const adapter = createTvMemoryAdapter();
    const calls: number[] = [];
    const sub = adapter.addTrimListener((lvl) => calls.push(lvl));

    await adapter.trimMemory(15);
    expect(calls).toEqual([15]);

    sub.remove();
    await adapter.trimMemory(20);
    expect(calls).toEqual([15]);
  });
});
