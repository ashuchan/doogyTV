import { createDeduplicatingStorage } from "../deduplicating-storage";
import type { StateStorage } from "zustand/middleware";

describe("createDeduplicatingStorage", () => {
  let mockUnderlying: {
    getItem: jest.Mock<Promise<string | null>, [string]>;
    setItem: jest.Mock<Promise<void>, [string, string]>;
    removeItem: jest.Mock<Promise<void>, [string]>;
  };
  let storage: StateStorage;

  beforeEach(() => {
    mockUnderlying = {
      getItem: jest.fn().mockResolvedValue(null),
      setItem: jest.fn().mockResolvedValue(undefined),
      removeItem: jest.fn().mockResolvedValue(undefined),
    };
    storage = createDeduplicatingStorage(mockUnderlying);
  });

  it("delegates getItem to underlying storage and populates cache", async () => {
    mockUnderlying.getItem.mockResolvedValueOnce('{"foo":"bar"}');
    const result = await storage.getItem("key1");
    expect(result).toBe('{"foo":"bar"}');
    expect(mockUnderlying.getItem).toHaveBeenCalledWith("key1");

    // Setting the same value should now be deduplicated because getItem cached it
    await storage.setItem("key1", '{"foo":"bar"}');
    expect(mockUnderlying.setItem).not.toHaveBeenCalled();
  });

  it("deletes from cache if getItem returns non-string (null)", async () => {
    mockUnderlying.getItem.mockResolvedValueOnce(null);
    const result = await storage.getItem("key1");
    expect(result).toBeNull();

    // Setting a value should write through
    await storage.setItem("key1", '{"val":1}');
    expect(mockUnderlying.setItem).toHaveBeenCalledWith("key1", '{"val":1}');
  });

  it("writes through to underlying setItem and skips identical subsequent writes", async () => {
    await storage.setItem("key1", '{"channels":[1,2,3]}');
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(1);
    expect(mockUnderlying.setItem).toHaveBeenCalledWith("key1", '{"channels":[1,2,3]}');

    // Duplicate write with exact same serialized string
    await storage.setItem("key1", '{"channels":[1,2,3]}');
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(1); // Not called again

    // Write with different content
    await storage.setItem("key1", '{"channels":[1,2,3,4]}');
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(2);
    expect(mockUnderlying.setItem).toHaveBeenLastCalledWith("key1", '{"channels":[1,2,3,4]}');
  });

  it("rolls back cache on setItem rejection when no previous value existed", async () => {
    mockUnderlying.setItem.mockRejectedValueOnce(new Error("Disk full"));

    await expect(storage.setItem("key1", "payload")).rejects.toThrow("Disk full");

    // Because it rolled back, a retry with the same payload must NOT be skipped
    mockUnderlying.setItem.mockResolvedValueOnce(undefined);
    await storage.setItem("key1", "payload");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(2);
  });

  it("rolls back cache to previous value on setItem rejection when previous value existed", async () => {
    await storage.setItem("key1", "initial");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(1);

    mockUnderlying.setItem.mockRejectedValueOnce(new Error("IO error"));
    await expect(storage.setItem("key1", "updated")).rejects.toThrow("IO error");

    // Because it rolled back to "initial", writing "initial" again should be deduplicated
    await storage.setItem("key1", "initial");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(2);

    // And retrying "updated" should write through
    mockUnderlying.setItem.mockResolvedValueOnce(undefined);
    await storage.setItem("key1", "updated");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(3);
  });

  it("does not roll back cache if a newer concurrent write updated the value", async () => {
    let rejectFirstWrite!: (err: Error) => void;
    const firstWritePromise = new Promise<void>((_, reject) => {
      rejectFirstWrite = reject;
    });

    mockUnderlying.setItem.mockImplementationOnce(() => firstWritePromise);
    mockUnderlying.setItem.mockImplementationOnce(() => Promise.resolve());

    // Launch first write (will stall)
    const p1 = storage.setItem("key1", "first");

    // Launch second write with newer value (succeeds)
    await storage.setItem("key1", "second");
    expect(mockUnderlying.setItem).toHaveBeenCalledWith("key1", "second");

    // Now reject the first write
    rejectFirstWrite(new Error("First write aborted"));
    await expect(p1).rejects.toThrow("First write aborted");

    // Cache should still hold "second" (concurrency guard: cache.get(name) !== "first")
    // So writing "second" again should be deduplicated
    await storage.setItem("key1", "second");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(2);
  });

  it("clears cache on removeItem and calls underlying removeItem", async () => {
    await storage.setItem("key1", "value1");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(1);

    await storage.removeItem("key1");
    expect(mockUnderlying.removeItem).toHaveBeenCalledWith("key1");

    // Writing the same value again should write through because cache was cleared
    await storage.setItem("key1", "value1");
    expect(mockUnderlying.setItem).toHaveBeenCalledTimes(2);
  });
});
