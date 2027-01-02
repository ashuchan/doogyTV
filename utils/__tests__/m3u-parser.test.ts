import {
  parseM3u,
  parseM3uChunked,
  fetchM3uPlaylist,
  hashChannelId,
  isSafeHttpUrl,
  isPrivateOrLoopbackHost,
  canUseCorsProxy,
  extractM3uHeaderMeta,
  parseShiftToMinutes,
  DEFAULT_MAX_CHANNELS,
} from "../m3u-parser";

describe("m3u-parser", () => {
  const sampleM3u = `#EXTM3U
#EXTINF:-1 tvg-logo="https://example.com/a.png" tvg-id="a1" tvg-name="Alpha" group-title="News",Alpha News
https://example.com/alpha.m3u8
#EXTINF:-1 group-title="",Beta Sports
#EXTGRP:Sports
https://example.com/beta.m3u8
#EXTINF:-1,
https://example.com/unnamed.m3u8
#EXTINF:-1 group-title="News",Alpha News
https://example.com/alpha.m3u8`;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("generates deterministic channel IDs across repeated parses", () => {
    const first = parseM3u(sampleM3u);
    const second = parseM3u(sampleM3u);

    expect(first).toHaveLength(4);
    expect(first.map((c) => c.id)).toEqual(second.map((c) => c.id));
    expect(first[0].id.startsWith("ch-")).toBe(true);
    expect(first[1].category).toBe("Sports");
    expect(first[2].name).toBe("Live Stream 3");
  });

  it("assigns distinct IDs for duplicate entries with the same URL and name", () => {
    const parsed = parseM3u(sampleM3u);
    expect(parsed[0].id).not.toBe(parsed[3].id);
  });

  it("throws on invalid M3U format and respects maxChannels", () => {
    expect(() => parseM3u("not a playlist")).toThrow("Invalid M3U format");
    expect(parseM3u(sampleM3u, 2)).toHaveLength(2);
  });

  it("parses more than 500 channels by default up to DEFAULT_MAX_CHANNELS", () => {
    const entries = Array.from(
      { length: 600 },
      (_, idx) => `#EXTINF:-1 group-title="General",Channel ${idx + 1}\nhttps://example.com/ch-${idx + 1}.m3u8`
    ).join("\n");
    const parsed = parseM3u(`#EXTM3U\n${entries}`);
    expect(DEFAULT_MAX_CHANNELS).toBe(25000);
    expect(parsed).toHaveLength(600);
  });

  it("validates URL schemes strictly", () => {
    expect(isSafeHttpUrl("https://example.com/p.m3u")).toBe(true);
    expect(isSafeHttpUrl("http://example.com/p.m3u")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeHttpUrl("not-a-url")).toBe(false);
  });

  it("drops non-http(s) stream URLs and unsafe tvg-logo values during parseM3u", () => {
    const mixed = `#EXTM3U
#EXTINF:-1 tvg-logo="javascript:alert(1)" group-title="News",Unsafe Logo
https://example.com/safe.m3u8
#EXTINF:-1,JS Stream
javascript:alert(1)
#EXTINF:-1,File Stream
file:///etc/passwd
#EXTINF:-1,Data Stream
data:text/plain,evil
#EXTINF:-1 tvg-logo="https://example.com/ok.png",Safe Both
http://example.com/ok.m3u8`;

    const parsed = parseM3u(mixed);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].name).toBe("Unsafe Logo");
    expect(parsed[0].logo).toBeUndefined();
    expect(parsed[1].name).toBe("Safe Both");
    expect(parsed[1].logo).toBe("https://example.com/ok.png");
  });

  it("blocks corsproxy fallback for credentialed, tokenized, private, loopback, or unsafe URLs", () => {
    expect(canUseCorsProxy("https://iptv-org.github.io/iptv/index.m3u")).toBe(true);
    expect(canUseCorsProxy("https://user:pass@example.com/list.m3u")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?token=secret")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?access_token=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?jwt=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?sig=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?secret=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?session=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?sid=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?__hdnea__=st=1~exp=2")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?hdnea=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?hdnts=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?exp=12345")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?hmac=deadbeef")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?acl=/*")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?jct=abc")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?pxe=123")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?st=123")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?et=123")).toBe(false);
    expect(canUseCorsProxy("https://example.com/list.m3u?b=123")).toBe(false);
    expect(canUseCorsProxy("jiotv://channel/173")).toBe(false);
    expect(canUseCorsProxy("https://corsproxy.io/?url=https://a.com")).toBe(false);
    expect(canUseCorsProxy("https://sub.corsproxy.io/x.m3u")).toBe(false);
    expect(canUseCorsProxy("file:///etc/passwd")).toBe(false);
    expect(canUseCorsProxy("http://localhost:8080/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://127.0.0.1/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://100.64.0.1/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://224.0.0.1/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://192.168.1.5/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://10.0.0.1/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://172.16.0.1/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://[::1]/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://[::ffff:127.0.0.1]/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://[::ffff:192.168.1.5]/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://[::ffff:10.0.0.1]/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://[::ffff:172.16.0.1]/list.m3u")).toBe(false);
    expect(canUseCorsProxy("http://[::ffff:169.254.169.254]/list.m3u")).toBe(false);
    expect(canUseCorsProxy("https://fc2.com/list.m3u")).toBe(true);
    expect(canUseCorsProxy("https://fcdn.example.com/list.m3u")).toBe(true);
    expect(canUseCorsProxy("invalid")).toBe(false);
    expect(isPrivateOrLoopbackHost("")).toBe(true);
    expect(isPrivateOrLoopbackHost("printer.local")).toBe(true);
    expect(isPrivateOrLoopbackHost("100.64.10.2")).toBe(true);
    expect(isPrivateOrLoopbackHost("239.255.255.250")).toBe(true);
    expect(isPrivateOrLoopbackHost("fe80::1")).toBe(true);
    expect(isPrivateOrLoopbackHost("fe80::1%eth0")).toBe(true);
    expect(isPrivateOrLoopbackHost("fec0::1")).toBe(true);
    expect(isPrivateOrLoopbackHost("ff02::1")).toBe(true);
    expect(isPrivateOrLoopbackHost("fc00::1")).toBe(true);
    expect(isPrivateOrLoopbackHost("fd12::1")).toBe(true);
    expect(isPrivateOrLoopbackHost("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackHost("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrLoopbackHost("fcdn.example.com")).toBe(false);
    expect(isPrivateOrLoopbackHost("fc2.com")).toBe(false);
    expect(isPrivateOrLoopbackHost("example.com")).toBe(false);
  });

  it("fetchM3uPlaylist rejects invalid schemes before fetching", async () => {
    await expect(fetchM3uPlaylist("file:///secret.m3u")).rejects.toThrow(
      "Invalid playlist URL"
    );
  });

  it("fetchM3uPlaylist fetches and parses a valid playlist", async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => sampleM3u,
    });
    (global as any).fetch = mockFetch;

    const playlist = await fetchM3uPlaylist("https://example.com/my_list.m3u", undefined, "p1");
    expect(playlist.id).toBe("p1");
    expect(playlist.name).toBe("my list");
    expect(playlist.channels).toHaveLength(4);
  });

  it("fetchM3uPlaylist throws on non-ok HTTP status", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: "Not Found",
    });

    await expect(fetchM3uPlaylist("https://example.com/missing.m3u")).rejects.toThrow("404");
  });

  it("fetchM3uPlaylist does not proxy credentialed URL on network error", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    const mockFetch = jest.fn().mockRejectedValue(new Error("CORS"));
    (global as any).fetch = mockFetch;

    await expect(
      fetchM3uPlaylist("https://alice:secret@example.com/private.m3u")
    ).rejects.toThrow("CORS");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("fetchM3uPlaylist falls back to corsproxy for public URL on web network error", async () => {
    (global as any).window = (global as any).window || {};
    const mockFetch = jest
      .fn()
      .mockRejectedValueOnce(new Error("CORS"))
      .mockResolvedValueOnce({ ok: true, text: async () => sampleM3u });
    (global as any).fetch = mockFetch;

    const playlist = await fetchM3uPlaylist("https://iptv-org.github.io/iptv/index.m3u");
    expect(playlist.channels).toHaveLength(4);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toContain("corsproxy.io");
  });

  it("parseM3uChunked matches parseM3u, yields on large playlists, emits batches, and honors AbortSignal", async () => {
    const entries = Array.from(
      { length: 650 },
      (_, idx) => `#EXTINF:-1 group-title="General",Channel ${idx + 1}\nhttps://example.com/ch-${idx + 1}.m3u8`
    ).join("\n");
    const bigM3u = `#EXTM3U\n${entries}`;
    const syncParsed = parseM3u(bigM3u);

    const batches: Array<{ loaded: number; done: boolean }> = [];
    const chunkedParsed = await parseM3uChunked(bigM3u, {
      batchSize: 300,
      initialBatchSize: 200,
      commitInterval: 300,
      onBatch: (_chs, meta) => batches.push(meta),
    });

    expect(chunkedParsed).toHaveLength(650);
    expect(chunkedParsed.map((c) => c.id)).toEqual(syncParsed.map((c) => c.id));
    expect(batches[0]).toEqual({ done: false, loaded: 200 });
    expect(batches[batches.length - 1]).toEqual({ done: true, loaded: 650 });

    const controller = new AbortController();
    controller.abort();
    await expect(parseM3uChunked(bigM3u, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("parseM3uChunked with default options throttles batch emissions to <= 2 on a 5000-channel playlist", async () => {
    const lines = ["#EXTM3U"];
    for (let i = 1; i <= 5000; i++) {
      lines.push(`#EXTINF:-1 tvg-id="id${i}" group-title="Category ${(i % 10) + 1}",Channel ${i}`);
      lines.push(`https://example.com/live/${i}.m3u8`);
    }
    const largePlaylist = lines.join("\n");

    const emittedBatches: Array<{ loaded: number; done: boolean; channelCount: number }> = [];
    const channels = await parseM3uChunked(largePlaylist, {
      initialBatchSize: 200,
      onBatch: (chs, meta) => {
        emittedBatches.push({ ...meta, channelCount: chs.length });
      },
    });

    expect(channels).toHaveLength(5000);
    // Must emit at most 2 commits (preview batch + final EOF) to prevent UI thrashing and AsyncStorage storm
    expect(emittedBatches.length).toBeLessThanOrEqual(2);
    expect(emittedBatches[0]).toEqual({ loaded: 200, done: false, channelCount: 200 });
    expect(emittedBatches[emittedBatches.length - 1]).toEqual({ loaded: 5000, done: true, channelCount: 5000 });
  });

  it("handles duplicate channels correctly using 64-bit dual key hash without altering hashChannelId format", () => {
    const duplicateM3u = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="News",BBC News',
      "https://example.com/bbc.m3u8",
      '#EXTINF:-1 group-title="News",BBC News',
      "https://example.com/bbc.m3u8",
      '#EXTINF:-1 group-title="News",BBC News',
      "https://example.com/bbc.m3u8",
    ].join("\n");

    const channels = parseM3u(duplicateM3u);
    expect(channels).toHaveLength(3);
    expect(channels[0].id).toBe(hashChannelId("https://example.com/bbc.m3u8", "BBC News", 0));
    expect(channels[1].id).toBe(hashChannelId("https://example.com/bbc.m3u8", "BBC News", 1));
    expect(channels[2].id).toBe(hashChannelId("https://example.com/bbc.m3u8", "BBC News", 2));
    expect(channels[0].id).not.toBe(channels[1].id);
    expect(channels[1].id).not.toBe(channels[2].id);
    // Ensure all 3 IDs are unique
    const uniqueIds = new Set(channels.map((c) => c.id));
    expect(uniqueIds.size).toBe(3);
  });

  it("extracts EPG URLs and header shift from #EXTM3U header", () => {
    const content = `#EXTM3U x-tvg-url="https://epg1.example.com/guide.xml, https://epg2.example.com/guide.xml.gz" tvg-shift="2.5"
#EXTINF:-1,Channel 1
https://example.com/ch1.m3u8`;

    const meta = extractM3uHeaderMeta(content);
    expect(meta.epgUrls).toEqual([
      "https://epg1.example.com/guide.xml",
      "https://epg2.example.com/guide.xml.gz",
    ]);
    expect(meta.headerShiftMin).toBe(150); // 2.5 hours = 150 min
  });

  it("caps header EPG URLs at 3 and filters unsafe URLs", () => {
    const content = `#EXTM3U url-tvg="https://epg1.com/g.xml, http://127.0.0.1/bad.xml, https://epg2.com/g.xml, https://epg3.com/g.xml, https://epg4.com/g.xml"
#EXTINF:-1,Channel 1
https://example.com/ch1.m3u8`;

    const meta = extractM3uHeaderMeta(content);
    expect(meta.epgUrls).toEqual([
      "https://epg1.com/g.xml",
      "https://epg2.com/g.xml",
      "https://epg3.com/g.xml",
    ]);
  });

  it("propagates header tvg-shift and respects channel tvg-shift override", () => {
    const content = `#EXTM3U tvg-shift="1"
#EXTINF:-1 tvg-shift="-2",Channel One
https://example.com/ch1.m3u8
#EXTINF:-1,Channel Two
https://example.com/ch2.m3u8`;

    const channels = parseM3u(content);
    expect(channels).toHaveLength(2);
    expect(channels[0].tvgShiftMin).toBe(-120);
    expect(channels[1].tvgShiftMin).toBe(60);
  });

  it("parses shift to minutes with clamping", () => {
    expect(parseShiftToMinutes(null)).toBeNull();
    expect(parseShiftToMinutes("")).toBeNull();
    expect(parseShiftToMinutes("xyz")).toBeNull();
    expect(parseShiftToMinutes("2")).toBe(120);
    expect(parseShiftToMinutes("-1.5")).toBe(-90);
    expect(parseShiftToMinutes("24")).toBe(720); // Clamped to 12h (720 min)
    expect(parseShiftToMinutes("-24")).toBe(-720);
  });
});
