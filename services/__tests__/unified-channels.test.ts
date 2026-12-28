import type { Channel } from "@/types/channel";
import {
  resolveUnifiedChannelsByIds,
  filterJioTVChannels,
  mergeSearchResults,
} from "../unified-channels";

describe("services/unified-channels", () => {
  const m3u1: Channel = {
    id: "m3u-1",
    name: "M3U News",
    url: "https://example.com/1.m3u8",
    category: "News",
  };
  const jio1: Channel = {
    id: "jiotv:173",
    name: "Aaj Tak",
    url: "jiotv://channel/173",
    category: "News",
    language: "Hindi",
    source: "jiotv",
  };
  const jio2: Channel = {
    id: "jiotv:200",
    name: "Sun TV",
    url: "jiotv://channel/200",
    category: "Entertainment",
    language: "Tamil",
    source: "jiotv",
  };

  it("preserves orphaned jiotv:* IDs as non-destructive placeholders without dropping order", () => {
    const m3uById = new Map([[m3u1.id, m3u1]]);
    const jioById = { [jio1.id]: jio1 };
    const result = resolveUnifiedChannelsByIds(
      ["m3u-1", "jiotv:173", "jiotv:999", "missing-m3u"],
      m3uById,
      jioById
    );
    expect(result).toHaveLength(3);
    expect(result[0].id).toBe("m3u-1");
    expect(result[1].id).toBe("jiotv:173");
    expect(result[1].isOrphanedJioTV).toBeUndefined();
    expect(result[2]).toMatchObject({
      id: "jiotv:999",
      url: "jiotv://channel/999",
      source: "jiotv",
      isOrphanedJioTV: true,
    });
  });

  it("filters JioTV catalog by category, custom group, and language intersection", () => {
    const catalog = [jio1, jio2];
    expect(filterJioTVChannels(catalog, "News", "Hindi").map((c) => c.id)).toEqual(["jiotv:173"]);
    expect(filterJioTVChannels(catalog, "News", "Tamil")).toEqual([]);
    expect(filterJioTVChannels(catalog, null, "Tamil").map((c) => c.id)).toEqual(["jiotv:200"]);
    expect(filterJioTVChannels(catalog, null, "Hindi", ["jiotv:173", "jiotv:200"]).map((c) => c.id)).toEqual([
      "jiotv:173",
    ]);
  });

  it("merges search results with deduplication and hard limit", () => {
    const merged = mergeSearchResults([m3u1, jio1], [jio1, jio2], 2);
    expect(merged.map((c) => c.id)).toEqual(["jiotv:173", "jiotv:200"]);
    expect(mergeSearchResults([m3u1], [jio1], 5).map((c) => c.id)).toEqual(["jiotv:173", "m3u-1"]);
  });
});
