import {
  validateDeepLinkChannelId,
  validatePlayerDeepLinkUrl,
  sanitizePlayerRouteId,
} from "../deep-link-validator";

describe("deep-link-validator", () => {
  describe("validateDeepLinkChannelId", () => {
    it("accepts allowlisted channel IDs including single-encoded jiotv IDs", () => {
      expect(validateDeepLinkChannelId("ch-1a2b3c")).toBe("ch-1a2b3c");
      expect(validateDeepLinkChannelId("demo-1")).toBe("demo-1");
      expect(validateDeepLinkChannelId("jiotv:173")).toBe("jiotv:173");
      expect(validateDeepLinkChannelId("jiotv%3A173")).toBe("jiotv:173");
      expect(validateDeepLinkChannelId("jiotv:star_sports-1")).toBe("jiotv:star_sports-1");
    });

    it("rejects empty, array, whitespace, double-encoded, malformed, and oversized IDs", () => {
      expect(validateDeepLinkChannelId(undefined)).toBeNull();
      expect(validateDeepLinkChannelId("")).toBeNull();
      expect(validateDeepLinkChannelId(["ch-1"])).toBeNull();
      expect(validateDeepLinkChannelId("ch-1 ")).toBeNull();
      expect(validateDeepLinkChannelId("jiotv%253A173")).toBeNull();
      expect(validateDeepLinkChannelId("%E0%A4%A")).toBeNull();
      expect(validateDeepLinkChannelId("https://evil.com/stream.m3u8")).toBeNull();
      expect(validateDeepLinkChannelId("jiotv:" + "a".repeat(33))).toBeNull();
      expect(validateDeepLinkChannelId("random-id")).toBeNull();
      expect(validateDeepLinkChannelId("jiotv:173?__hdnea__=secret")).toBeNull();
    });
  });

  describe("validatePlayerDeepLinkUrl", () => {
    it("accepts valid doggytv and package-scheme player URLs", () => {
      expect(validatePlayerDeepLinkUrl("doggytv://player?id=jiotv%3A173")).toEqual({
        channelId: "jiotv:173",
      });
      expect(validatePlayerDeepLinkUrl("icu.jehadurre.doggytvapp://player?id=ch-abc123")).toEqual({
        channelId: "ch-abc123",
      });
      expect(validatePlayerDeepLinkUrl("doggytv:///player?id=demo-2")).toEqual({
        channelId: "demo-2",
      });
    });

    it("rejects non-allowlisted schemes, extra params, wrong routes, and malformed URLs", () => {
      expect(validatePlayerDeepLinkUrl("")).toBeNull();
      expect(validatePlayerDeepLinkUrl("not a url")).toBeNull();
      expect(validatePlayerDeepLinkUrl("jiotv://channel/173")).toBeNull();
      expect(validatePlayerDeepLinkUrl("https://evil.com/player?id=ch-1")).toBeNull();
      expect(validatePlayerDeepLinkUrl("doggytv://settings?id=ch-1")).toBeNull();
      expect(validatePlayerDeepLinkUrl("doggytv://player?id=ch-1&token=abc")).toBeNull();
      expect(validatePlayerDeepLinkUrl("doggytv://player")).toBeNull();
      expect(validatePlayerDeepLinkUrl("doggytv://player?id")).toBeNull();
      expect(validatePlayerDeepLinkUrl("doggytv://player?url=https://evil.com")).toBeNull();
      expect(validatePlayerDeepLinkUrl("doggytv://player?id=jiotv%253A173")).toBeNull();
    });
  });

  describe("sanitizePlayerRouteId", () => {
    it("preserves internal IDs and single-encoded allowlisted deep-link IDs", () => {
      expect(sanitizePlayerRouteId("c1")).toBe("c1");
      expect(sanitizePlayerRouteId("ch-xyz9")).toBe("ch-xyz9");
      expect(sanitizePlayerRouteId("jiotv:173")).toBe("jiotv:173");
      expect(sanitizePlayerRouteId("jiotv%3A173")).toBe("jiotv:173");
    });

    it("rejects URLs, query injections, whitespace, arrays, and double-encoding", () => {
      expect(sanitizePlayerRouteId(undefined)).toBeUndefined();
      expect(sanitizePlayerRouteId("")).toBeUndefined();
      expect(sanitizePlayerRouteId(["c1"])).toBeUndefined();
      expect(sanitizePlayerRouteId("https://evil.com/x.m3u8")).toBeUndefined();
      expect(sanitizePlayerRouteId("jiotv://channel/173")).toBeUndefined();
      expect(sanitizePlayerRouteId("c1?__hdnea__=x")).toBeUndefined();
      expect(sanitizePlayerRouteId("c1&foo=bar")).toBeUndefined();
      expect(sanitizePlayerRouteId("c1 extra")).toBeUndefined();
      expect(sanitizePlayerRouteId("jiotv%253A173")).toBeUndefined();
    });
  });
});
