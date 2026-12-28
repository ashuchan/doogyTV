import type { Channel } from "@/types/channel";
import { extractJioTVChannelId, toJioTVSentinelUrl } from "@/services/jiotv-adapter";

/**
 * Resolves Favorites, Recently Watched, or Custom Group channel IDs across both M3U and JioTV
 * without ever deleting orphaned `jiotv:*` references on logout or quarantine.
 */
export function resolveUnifiedChannelsByIds(
  ids: string[],
  m3uById: Map<string, Channel>,
  jioById: Record<string, Channel>
): Channel[] {
  const resolved: Channel[] = [];
  for (const id of ids) {
    const jioRawId = extractJioTVChannelId(id);
    if (jioRawId !== null) {
      const found = jioById[id];
      if (found) {
        resolved.push(found);
      } else {
        resolved.push({
          id,
          name: `JioTV Channel #${jioRawId}`,
          url: toJioTVSentinelUrl(jioRawId),
          category: "JioTV",
          source: "jiotv",
          isLive: true,
          isOrphanedJioTV: true,
        });
      }
      continue;
    }
    const m3u = m3uById.get(id);
    if (m3u) {
      resolved.push(m3u);
    }
  }
  return resolved;
}

/**
 * Single-pass category (or custom group) intersected with language filter for JioTV browsing.
 */
export function filterJioTVChannels(
  catalog: Channel[],
  category: string | null,
  language: string | null,
  customGroupChannelIds?: string[] | null
): Channel[] {
  const groupSet =
    customGroupChannelIds && customGroupChannelIds.length >= 0
      ? new Set(customGroupChannelIds)
      : null;
  const catNorm = category ? category.trim().toLowerCase() : null;
  const langNorm = language ? language.trim().toLowerCase() : null;

  const out: Channel[] = [];
  for (const ch of catalog) {
    if (groupSet) {
      if (!groupSet.has(ch.id)) continue;
    } else if (catNorm && (ch.category ?? "").trim().toLowerCase() !== catNorm) {
      continue;
    }
    if (langNorm && (ch.language ?? "").trim().toLowerCase() !== langNorm) {
      continue;
    }
    out.push(ch);
  }
  return out;
}

/**
 * Merges M3U and JioTV search results with ID deduplication and a hard display cap.
 */
export function mergeSearchResults(
  m3uMatches: Channel[],
  jioMatches: Channel[],
  maxResults: number
): Channel[] {
  const seen = new Set<string>();
  const out: Channel[] = [];
  for (const list of [jioMatches, m3uMatches]) {
    for (const ch of list) {
      if (out.length >= maxResults) return out;
      if (seen.has(ch.id)) continue;
      seen.add(ch.id);
      out.push(ch);
    }
  }
  return out;
}
