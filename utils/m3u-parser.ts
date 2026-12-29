import { Channel } from "@/types/channel";
import { Playlist } from "@/types/playlist";

const FETCH_TIMEOUT_MS = 30000;
export const DEFAULT_MAX_CHANNELS = 25000;

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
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

export async function fetchM3uPlaylist(url: string, name?: string, id?: string): Promise<Playlist> {
  const trimmedUrl = url.trim();
  if (!isSafeHttpUrl(trimmedUrl)) {
    throw new Error("Invalid playlist URL: only http:// and https:// URLs are supported");
  }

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
    const channels = parseM3u(content);

    return {
      id: id || generateId(),
      name: name || extractPlaylistName(trimmedUrl) || "My Playlist",
      url: trimmedUrl,
      channels,
      lastUpdated: Date.now(),
    };
  } catch (error) {
    console.error("Error fetching M3U playlist:", error);
    throw error;
  }
}

export function parseM3u(content: string, maxChannels: number = DEFAULT_MAX_CHANNELS): Channel[] {
  const lines = content.split(/\r?\n/);
  const channels: Channel[] = [];
  const seenKeyCounts = new Map<string, number>();

  if (lines.length === 0 || !lines[0].includes("#EXTM3U")) {
    throw new Error("Invalid M3U format");
  }

  let currentChannel: Partial<Channel> | null = null;

  for (let i = 1; i < lines.length; i++) {
    if (channels.length >= maxChannels) {
      break;
    }
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      currentChannel = parseExtInf(line);
    } else if (line.startsWith("#EXTGRP:") && currentChannel) {
      currentChannel.category = line.substring(8).trim() || "Uncategorized";
    } else if (!line.startsWith("#") && currentChannel) {
      const streamUrl = line.replace(/[\r\n]/g, "").trim();
      if (!isSafeHttpUrl(streamUrl)) {
        currentChannel = null;
        continue;
      }
      currentChannel.url = streamUrl;
      if (!currentChannel.category) {
        currentChannel.category = "General";
      }
      if (!currentChannel.name) {
        currentChannel.name = "Live Stream " + (channels.length + 1);
      }
      const baseKey = `${currentChannel.url}|${currentChannel.name}`;
      const dupIndex = seenKeyCounts.get(baseKey) ?? 0;
      seenKeyCounts.set(baseKey, dupIndex + 1);
      currentChannel.id = hashChannelId(currentChannel.url, currentChannel.name, dupIndex);
      channels.push(currentChannel as Channel);
      currentChannel = null;
    }
  }

  return channels;
}

function hashChannelId(url: string, name: string, duplicateIndex: number): string {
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

function parseExtInf(line: string): Partial<Channel> {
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
    }
  }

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
