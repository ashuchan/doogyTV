import {
  computeNowNext,
  computeProgramProgress,
  isIptvEpgBuildEnabled,
  epgService,
} from "../epg-service";
import type { EpgProgramItem } from "@/modules/tv-memory/src/types";

describe("epgService core logic", () => {
  const p1: EpgProgramItem = {
    channelId: "c1",
    title: "Morning News",
    subTitle: null,
    description: "Daily morning briefing",
    category: "News",
    startEpochMs: 1000,
    endEpochMs: 2000,
    iconUrl: null,
  };

  const p2: EpgProgramItem = {
    channelId: "c1",
    title: "Afternoon Show",
    subTitle: null,
    description: "Entertainment",
    category: "Entertainment",
    startEpochMs: 2000,
    endEpochMs: 3000,
    iconUrl: null,
  };

  const p3: EpgProgramItem = {
    channelId: "c1",
    title: "Evening News",
    subTitle: null,
    description: "Evening briefing",
    category: "News",
    startEpochMs: 3000,
    endEpochMs: 4000,
    iconUrl: null,
  };

  it("computes Now and Next programs with exact boundary conditions", () => {
    // 1. Exactly at start of p1 (nowMs === 1000)
    let res = computeNowNext([p1, p2, p3], 1000);
    expect(res.now?.title).toBe("Morning News");
    expect(res.next?.title).toBe("Afternoon Show");

    // 2. In the middle of p1 (nowMs === 1500)
    res = computeNowNext([p1, p2, p3], 1500);
    expect(res.now?.title).toBe("Morning News");
    expect(res.next?.title).toBe("Afternoon Show");

    // 3. Exactly at boundary between p1 and p2 (nowMs === 2000) -> p1 expired, p2 running
    res = computeNowNext([p1, p2, p3], 2000);
    expect(res.now?.title).toBe("Afternoon Show");
    expect(res.next?.title).toBe("Evening News");

    // 4. Before all programs (nowMs === 500)
    res = computeNowNext([p1, p2, p3], 500);
    expect(res.now).toBeNull();
    expect(res.next?.title).toBe("Morning News");

    // 5. After all programs (nowMs === 5000)
    res = computeNowNext([p1, p2, p3], 5000);
    expect(res.now).toBeNull();
    expect(res.next).toBeNull();
  });

  it("handles empty or null program lists safely", () => {
    expect(computeNowNext([])).toEqual({ now: null, next: null });
    expect(computeNowNext(null as any)).toEqual({ now: null, next: null });
  });

  it("computes program progress ratio within [0.0, 1.0]", () => {
    // Exactly at start
    expect(computeProgramProgress(p1, 1000)).toBe(0);
    // At 50%
    expect(computeProgramProgress(p1, 1500)).toBe(0.5);
    // Exactly at end
    expect(computeProgramProgress(p1, 2000)).toBe(1);
    // Beyond end (clamped to 1)
    expect(computeProgramProgress(p1, 2500)).toBe(1);
    // Before start (clamped to 0)
    expect(computeProgramProgress(p1, 500)).toBe(0);
    // Null program
    expect(computeProgramProgress(null)).toBe(0);
    // Corrupt timestamps (end <= start)
    const corrupt: EpgProgramItem = { ...p1, startEpochMs: 3000, endEpochMs: 2000 };
    expect(computeProgramProgress(corrupt, 2500)).toBe(0);
  });

  it("evaluates isIptvEpgBuildEnabled according to environment variable", () => {
    const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
    try {
      delete process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
      expect(isIptvEpgBuildEnabled()).toBe(true);

      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "true";
      expect(isIptvEpgBuildEnabled()).toBe(true);

      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
      expect(isIptvEpgBuildEnabled()).toBe(false);
    } finally {
      process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
    }
  });

  it("acquires and releases playback preemption through epgService", () => {
    expect(epgService.acquirePlaybackPreemption("test-owner")).toBe(true);
    expect(epgService.releasePlaybackPreemption("test-owner")).toBe(true);
  });
});
