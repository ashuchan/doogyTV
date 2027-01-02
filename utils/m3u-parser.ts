import { Channel } from "@/types/channel";
import { Playlist } from "@/types/playlist";

const FETCH_TIMEOUT_MS = 30000;
export const DEFAULT_MAX_CHANNELS = 25000;

export function isSafeHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string") return false;
  const len = rawUrl.length;
  if (len < 10 || len > 4096) return false;

  const isHttp = rawUrl.startsWith("http://");
  const isHttps = !isHttp && rawUrl.startsWith("https://");
  if (!isHttp && !isHttps) return false;

  const colonIdx = isHttps ? 5 : 4;
  if (
    rawUrl.charCodeAt(colonIdx) !== 58 ||
    rawUrl.charCodeAt(colonIdx + 1) !== 47 ||
    rawUrl.charCodeAt(colonIdx + 2) !== 47
  ) {
    return false;
  }

  // Reject control chars, whitespace, quotes, angle brackets
  for (let i = 0; i < len; i++) {
    const code = rawUrl.charCodeAt(i);
    if (code <= 32 || code === 127 || code === 34 || code === 60 || code === 62) {
      return false;
    }
  }

  const hostStart = colonIdx + 3;
  if (hostStart >= len) return false;
  const firstHostChar = rawUrl.charCodeAt(hostStart);
  if (firstHostChar === 47 || firstHostChar === 58 || firstHostChar === 63 || firstHostChar === 35) {
    return false;
  }

  return true;
}

const SENSITIVE_QUERY_PARAM_RE =
  /^(token|access_token|jwt|bearer|key|api_key|apikey|pass|password|auth|sig|signature|secret|session|sid|username|user|__hdnea__|hdnea|hdnts|exp|hmac|acl|jct|pxe|st|et|b)$/i;

function isPrivateOrLoopbackIpv4(a: number, b: number): boolean {
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a >= 224 && a <= 239) return true;
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host.includes("%")) return true;
  if (host === "localhost" || host.endsWith(".local") || host === "0.0.0.0" || host === "::1") {
    return true;
  }
  if (host.includes(":")) {
    if (
      host.startsWith("fe80:") ||
      host.startsWith("fec0:") ||
      /^fe[c-f]/i.test(host) ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("ff")
    ) {
      return true;
    }
    const mappedDotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (mappedDotted) {
      return isPrivateOrLoopbackIpv4(Number(mappedDotted[1]), Number(mappedDotted[2]));
    }
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      return isPrivateOrLoopbackIpv4((hi >> 8) & 0xff, hi & 0xff);
    }
    return false;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    return isPrivateOrLoopbackIpv4(Number(ipv4Match[1]), Number(ipv4Match[2]));
  }
  return false;
}

export function canUseCorsProxy(rawUrl: string): boolean {
  if (!isSafeHttpUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (parsed.username || parsed.password) return false;
    if (host === "corsproxy.io" || host.endsWith(".corsproxy.io")) return false;
    if (isPrivateOrLoopbackHost(host)) return false;
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_PARAM_RE.test(key)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url: string, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface ParseM3uChunkedOptions {
  maxChannels?: number;
  batchSize?: number;
  initialBatchSize?: number;
  commitInterval?: number;
  onBatch?: (channels: Channel[], meta: { done: boolean; loaded: number }) => void;
  signal?: AbortSignal;
}

export interface FetchM3uOptions {
  onBatch?: (partialPlaylist: Playlist, done: boolean) => void;
  batchSize?: number;
  initialBatchSize?: number;
  commitInterval?: number;
  signal?: AbortSignal;
}

export async function fetchM3uPlaylist(
  url: string,
  name?: string,
  id?: string,
  options?: FetchM3uOptions
): Promise<Playlist> {
  const trimmedUrl = url.trim();
  if (!isSafeHttpUrl(trimmedUrl)) {
    throw new Error("Invalid playlist URL: only http:// and https:// URLs are supported");
  }

  const playlistId = id || generateId();
  const playlistName = name || extractPlaylistName(trimmedUrl) || "My Playlist";

  try {
    let response: Response;
    try {
      response = await fetchWithTimeout(trimmedUrl);
    } catch (netErr) {
      if (typeof window !== "undefined" && canUseCorsProxy(trimmedUrl)) {
        response = await fetchWithTimeout(
          `https://corsproxy.io/?url=${encodeURIComponent(trimmedUrl)}`
        );
      } else {
        throw netErr;
      }
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch playlist: ${response.status} ${response.statusText}`);
    }

    const content = await response.text();
    const channels = await parseM3uChunked(content, {
      batchSize: options?.batchSize,
      initialBatchSize: options?.initialBatchSize,
      commitInterval: options?.commitInterval,
      signal: options?.signal,
      onBatch: options?.onBatch
        ? (batchChannels, meta) => {
            options.onBatch!(
              {
                id: playlistId,
                name: playlistName,
                url: trimmedUrl,
                channels: batchChannels,
                lastUpdated: Date.now(),
              },
              meta.done
            );
          }
        : undefined,
    });

    return {
      id: playlistId,
      name: playlistName,
      url: trimmedUrl,
      channels,
      lastUpdated: Date.now(),
    };
  } catch (error) {
    console.error("Error fetching M3U playlist:", error);
    throw error;
  }
}

export interface M3uHeaderMeta {
  epgUrls: string[];
  headerShiftMin: number;
}

export function parseShiftToMinutes(rawShift: string | null | undefined): number | null {
  if (!rawShift) return null;
  const hours = parseFloat(rawShift);
  if (Number.isNaN(hours)) return null;
  return Math.max(-720, Math.min(720, Math.round(hours * 60)));
}

export function extractM3uHeaderMeta(content: string): M3uHeaderMeta {
  const firstNl = content.indexOf("\n", 0);
  const firstLine = firstNl === -1 ? content : content.slice(0, firstNl);
  if (!firstLine.includes("#EXTM3U")) {
    return { epgUrls: [], headerShiftMin: 0 };
  }
  const epgUrls: string[] = [];
  let headerShiftMin = 0;
  const attrRegex = /([a-zA-Z0-9-]+)="([^"]*)"/g;
  let match;
  while ((match = attrRegex.exec(firstLine)) !== null) {
    const key = match[1].toLowerCase();
    const value = match[2];
    if (key === "x-tvg-url" || key === "url-tvg") {
      const urls = value
        .split(/[,;\s]+/)
        .map((u) => u.trim())
        .filter((u) => {
          if (!isSafeHttpUrl(u)) return false;
          try {
            const parsed = new URL(u);
            return !isPrivateOrLoopbackHost(parsed.hostname);
          } catch {
            return false;
          }
        });
      for (const u of urls) {
        if (epgUrls.length < 3 && !epgUrls.includes(u)) {
          epgUrls.push(u);
        }
      }
    } else if (key === "tvg-shift") {
      const shift = parseShiftToMinutes(value);
      if (shift !== null) {
        headerShiftMin = shift;
      }
    }
  }
  return { epgUrls, headerShiftMin };
}

interface M3uCursorState {
  pos: number;
  len: number;
  channels: Channel[];
  seenKeyCounts: Map<string, number>;
  currentChannel: Partial<Channel> | null;
  headerShiftMin: number;
}

function createM3uCursor(content: string): M3uCursorState {
  const len = content.length;
  const firstNl = content.indexOf("\n", 0);
  const firstLine = firstNl === -1 ? content : content.slice(0, firstNl);
  if (len === 0 || !firstLine.includes("#EXTM3U")) {
    throw new Error("Invalid M3U format");
  }
  const headerMeta = extractM3uHeaderMeta(content);
  return {
    pos: firstNl === -1 ? len : firstNl + 1,
    len,
    channels: [],
    seenKeyCounts: new Map<string, number>(),
    currentChannel: null,
    headerShiftMin: headerMeta.headerShiftMin,
  };
}

function computeKeyHash(url: string, name: string): string {
  const len = url.length + 1 + name.length;
  let h1 = 0xdeadbeef ^ len;
  let h2 = 0x41c6ce57 ^ len;
  for (let i = 0; i < url.length; i++) {
    const ch = url.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const sep = 124; // '|'
  h1 = Math.imul(h1 ^ sep, 2654435761);
  h2 = Math.imul(h2 ^ sep, 1597334677);
  for (let i = 0; i < name.length; i++) {
    const ch = name.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(36)}:${(h1 >>> 0).toString(36)}`;
}

function consumeM3uLine(content: string, state: M3uCursorState): boolean {
  if (state.pos >= state.len) return false;
  const nl = content.indexOf("\n", state.pos);
  const end = nl === -1 ? state.len : nl;
  const rawEnd = end > state.pos && content.charCodeAt(end - 1) === 13 ? end - 1 : end;
  const line = content.slice(state.pos, rawEnd).trim();
  state.pos = nl === -1 ? state.len : nl + 1;

  if (!line) return false;

  if (line.startsWith("#EXTINF:")) {
    state.currentChannel = parseExtInf(line, state.headerShiftMin);
    return false;
  }
  if (line.startsWith("#EXTGRP:") && state.currentChannel) {
    state.currentChannel.category = line.substring(8).trim() || "Uncategorized";
    return false;
  }
  if (!line.startsWith("#") && state.currentChannel) {
    const streamUrl = line.replace(/[\r\n]/g, "").trim();
    if (!isSafeHttpUrl(streamUrl)) {
      state.currentChannel = null;
      return false;
    }
    const ch = state.currentChannel;
    ch.url = streamUrl;
    if (!ch.category) {
      ch.category = "General";
    }
    if (!ch.name) {
      ch.name = "Live Stream " + (state.channels.length + 1);
    }
    const baseKey = computeKeyHash(ch.url, ch.name);
    const dupIndex = state.seenKeyCounts.get(baseKey) ?? 0;
    state.seenKeyCounts.set(baseKey, dupIndex + 1);
    ch.id = hashChannelId(ch.url, ch.name, dupIndex);
    state.channels.push(ch as Channel);
    state.currentChannel = null;
    return true;
  }
  return false;
}

export function parseM3u(content: string, maxChannels: number = DEFAULT_MAX_CHANNELS): Channel[] {
  const state = createM3uCursor(content);
  while (state.pos < state.len && state.channels.length < maxChannels) {
    consumeM3uLine(content, state);
  }
  return state.channels;
}

export async function parseM3uChunked(
  content: string,
  options: ParseM3uChunkedOptions = {}
): Promise<Channel[]> {
  const {
    maxChannels = DEFAULT_MAX_CHANNELS,
    batchSize = 300,
    initialBatchSize = 200,
    commitInterval = Infinity,
    onBatch,
    signal,
  } = options;

  const state = createM3uCursor(content);
  let channelsSinceYield = 0;
  let linesSinceYield = 0;
  let initialSent = false;
  let lastCommitCount = 0;
  const MAX_LINES_PER_SLICE = 1000;

  while (state.pos < state.len && state.channels.length < maxChannels) {
    if (signal?.aborted) {
      throw Object.assign(new Error("Playlist parsing aborted"), { name: "AbortError" });
    }

    const added = consumeM3uLine(content, state);
    linesSinceYield += 1;

    if (!added) {
      if (linesSinceYield >= MAX_LINES_PER_SLICE && state.pos < state.len) {
        linesSinceYield = 0;
        channelsSinceYield = 0;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      continue;
    }

    channelsSinceYield += 1;
    const count = state.channels.length;

    if (onBatch) {
      if (!initialSent && count >= initialBatchSize) {
        initialSent = true;
        lastCommitCount = count;
        onBatch(state.channels.slice(), { done: false, loaded: count });
      } else if (initialSent && Number.isFinite(commitInterval) && commitInterval > 0) {
        if (count - lastCommitCount >= commitInterval) {
          lastCommitCount = count;
          onBatch(state.channels.slice(), { done: false, loaded: count });
        }
      }
    }

    if (
      (channelsSinceYield >= batchSize || linesSinceYield >= MAX_LINES_PER_SLICE) &&
      state.pos < state.len &&
      count < maxChannels
    ) {
      channelsSinceYield = 0;
      linesSinceYield = 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  if (signal?.aborted) {
    throw Object.assign(new Error("Playlist parsing aborted"), { name: "AbortError" });
  }

  if (onBatch) {
    onBatch(state.channels, { done: true, loaded: state.channels.length });
  }

  return state.channels;
}

export function hashChannelId(url: string, name: string, duplicateIndex: number): string {
  const input = `${url}|${name}|${duplicateIndex}`;
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `ch-${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}

function parseExtInf(line: string, headerShiftMin: number = 0): Partial<Channel> {
  const channel: Partial<Channel> = {
    name: "",
    category: "General",
  };

  const commaIndex = line.lastIndexOf(",");
  if (commaIndex !== -1) {
    channel.name = line.substring(commaIndex + 1).trim();
  }

  const attrRegex = /([a-zA-Z0-9-]+)="([^"]*)"/g;
  let match;
  let channelShift: number | undefined;

  while ((match = attrRegex.exec(line)) !== null) {
    const [, key, value] = match;
    switch (key.toLowerCase()) {
      case "tvg-logo":
      case "logo":
        if (isSafeHttpUrl(value)) {
          channel.logo = value;
        }
        break;
      case "group-title":
        channel.category = value.trim() || "General";
        break;
      case "tvg-id":
        channel.tvgId = value;
        break;
      case "tvg-name":
        channel.tvgName = value;
        break;
      case "tvg-shift": {
        const shift = parseShiftToMinutes(value);
        if (shift !== null) {
          channelShift = shift;
        }
        break;
      }
    }
  }

  channel.tvgShiftMin = channelShift !== undefined ? channelShift : headerShiftMin;
  return channel;
}

function extractPlaylistName(url: string): string | null {
  try {
    const urlObj = new URL(url);
    const pathParts = urlObj.pathname.split("/");
    const filename = pathParts[pathParts.length - 1];

    if (filename) {
      return filename
        .replace(/\.(m3u|m3u8)$/i, "")
        .replace(/[_-]/g, " ")
        .trim();
    }

    return urlObj.hostname;
  } catch {
    return null;
  }
}

function generateId(): string {
  return (
    Math.random().toString(36).substring(2, 15) +
    Math.random().toString(36).substring(2, 15)
  );
}
