export const DEEP_LINK_CHANNEL_ID_RE =
  /^(ch-[a-z0-9]+|jiotv:[a-zA-Z0-9_-]{1,32}|demo-\d+)$/;

export const ALLOWED_DEEP_LINK_SCHEMES = new Set([
  "doggytv:",
  "icu.jehadurre.doggytvapp:",
]);

/**
 * Validates a channel ID arriving via an external deep link.
 * Decodes exactly once, rejects double-encoding (`%`), whitespace, or non-allowlisted IDs.
 */
export function validateDeepLinkChannelId(
  rawId: string | string[] | undefined
): string | null {
  if (typeof rawId !== "string" || !rawId) {
    return null;
  }
  if (/\s/.test(rawId)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("%") || /\s/.test(decoded)) {
    return null;
  }
  return DEEP_LINK_CHANNEL_ID_RE.test(decoded) ? decoded : null;
}

/**
 * Validates a full external player deep-link URL (`doggytv://player?id=...`).
 * Rejects non-allowlisted schemes, unexpected hosts/paths, extra query parameters,
 * raw URLs, tokens, and double-encoded IDs.
 */
export function validatePlayerDeepLinkUrl(
  rawUrl: string
): { channelId: string } | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!ALLOWED_DEEP_LINK_SCHEMES.has(parsed.protocol.toLowerCase())) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  const isPlayerRoute =
    (host === "player" && path === "") ||
    (host === "" && path === "player");
  if (!isPlayerRoute) {
    return null;
  }
  const rawQuery = parsed.search.startsWith("?") ? parsed.search.slice(1) : "";
  if (!rawQuery || rawQuery.includes("&")) {
    return null;
  }
  const eqIdx = rawQuery.indexOf("=");
  if (eqIdx <= 0) {
    return null;
  }
  const rawKey = rawQuery.slice(0, eqIdx);
  const rawId = rawQuery.slice(eqIdx + 1);
  if (rawKey !== "id") {
    return null;
  }
  const channelId = validateDeepLinkChannelId(rawId);
  return channelId ? { channelId } : null;
}

/**
 * Guards route `id` params on `PlayerScreen` so injected URLs, tokens, or
 * double-encoded strings are rejected while keeping internal channel IDs valid.
 */
export function sanitizePlayerRouteId(
  rawId: string | string[] | undefined
): string | undefined {
  if (typeof rawId !== "string" || !rawId) {
    return undefined;
  }
  if (
    rawId.includes("://") ||
    rawId.includes("?") ||
    rawId.includes("&") ||
    /\s/.test(rawId)
  ) {
    return undefined;
  }
  if (rawId.includes("%")) {
    return validateDeepLinkChannelId(rawId) ?? undefined;
  }
  return rawId;
}
