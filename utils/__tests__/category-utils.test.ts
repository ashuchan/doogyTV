import { parseChannelCategories, formatChannelCategories } from "../category-utils";

describe("category-utils", () => {
  describe("parseChannelCategories", () => {
    it("returns an empty array for null, undefined, or empty strings", () => {
      expect(parseChannelCategories(undefined)).toEqual([]);
      expect(parseChannelCategories(null)).toEqual([]);
      expect(parseChannelCategories("")).toEqual([]);
      expect(parseChannelCategories("   ;  ; ")).toEqual([]);
    });

    it("passes through a single trimmed category", () => {
      expect(parseChannelCategories("  News  ")).toEqual(["News"]);
    });

    it("splits semicolon-delimited categories, trims whitespace, and ignores empty segments", () => {
      expect(parseChannelCategories("Animation; Classic ; ; Kids;")).toEqual([
        "Animation",
        "Classic",
        "Kids",
      ]);
    });

    it("deduplicates case-insensitively while preserving first-seen casing and order", () => {
      expect(parseChannelCategories("Animation;animation;CLASSIC;classic;Kids")).toEqual([
        "Animation",
        "CLASSIC",
        "Kids",
      ]);
    });
  });

  describe("formatChannelCategories", () => {
    it("joins multiple categories with bullet separators", () => {
      expect(formatChannelCategories("News;Public; World")).toBe("News • Public • World");
    });

    it("returns fallback when no valid categories exist", () => {
      expect(formatChannelCategories("")).toBe("");
      expect(formatChannelCategories(null, "General")).toBe("General");
      expect(formatChannelCategories(" ; ", "Live Broadcast")).toBe("Live Broadcast");
    });
  });
});
