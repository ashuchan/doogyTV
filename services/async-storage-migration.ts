import AsyncStorage from "@react-native-async-storage/async-storage";
import { tvMemory } from "@/modules/tv-memory";
import type { MigrationSummary } from "./catalog-db.types";
import type { Playlist } from "@/types/playlist";
import type { CustomGroup } from "@/types/group";

export const MIGRATION_SENTINEL_KEY = "@doggytv_migrated_to_sqlite_v1";

export async function runAsyncStorageMigration(): Promise<MigrationSummary> {
  const start = Date.now();
  const summary: MigrationSummary = {
    playlistsMigrated: 0,
    favoritesMigrated: 0,
    recentlyWatchedMigrated: 0,
    customGroupsMigrated: 0,
    alreadyMigrated: false,
    durationMs: 0,
  };

  try {
    if (typeof AsyncStorage?.getItem !== "function" || typeof AsyncStorage?.multiGet !== "function") {
      summary.alreadyMigrated = true;
      summary.durationMs = Date.now() - start;
      return summary;
    }

    const isMigrated = await AsyncStorage.getItem(MIGRATION_SENTINEL_KEY);
    if (isMigrated === "true") {
      summary.alreadyMigrated = true;
      summary.durationMs = Date.now() - start;
      return summary;
    }

    const legacyKeys = [
      "doggytv-playlists",
      "doggytv-favorites",
      "doggytv-recently-watched",
      "doggytv-custom-groups",
      "doogy-tv-playlist",
      "doggytv_favorites",
      "doggytv_recently_watched",
      "doggytv_custom_groups",
    ];

    const entries = await AsyncStorage.multiGet(legacyKeys);
    const dataMap = new Map<string, string | null>(entries);

    // 1. Custom Groups Migration
    const rawGroups = dataMap.get("doggytv-custom-groups") || dataMap.get("doggytv_custom_groups");
    if (rawGroups) {
      try {
        const parsed = JSON.parse(rawGroups);
        const groups: CustomGroup[] = parsed?.state?.groups ?? parsed?.groups ?? (Array.isArray(parsed) ? parsed : []);
        for (const g of groups) {
          if (g?.id && g?.name) {
            await tvMemory.catalogCreateCustomGroup(g.id, g.name);
            if (Array.isArray(g.channelIds)) {
              for (const chId of g.channelIds) {
                if (chId) {
                  await tvMemory.catalogAddChannelToCustomGroup(g.id, chId);
                }
              }
            }
            summary.customGroupsMigrated++;
          }
        }
      } catch (e) {
        console.warn("[Migration] Failed parsing custom groups:", e);
      }
    }

    // 2. Favorites Migration
    const rawFavorites = dataMap.get("doggytv-favorites") || dataMap.get("doggytv_favorites");
    if (rawFavorites) {
      try {
        const parsed = JSON.parse(rawFavorites);
        const favIds: string[] = parsed?.state?.favorites ?? parsed?.favorites ?? (Array.isArray(parsed) ? parsed : []);
        for (const id of favIds) {
          if (typeof id === "string" && id) {
            const source = id.startsWith("jiotv:") ? "jiotv" : "iptv";
            await tvMemory.catalogSetFavorite(id, true, source);
            summary.favoritesMigrated++;
          }
        }
      } catch (e) {
        console.warn("[Migration] Failed parsing favorites:", e);
      }
    }

    // 3. Recently Watched Migration
    const rawRecent = dataMap.get("doggytv-recently-watched") || dataMap.get("doggytv_recently_watched");
    if (rawRecent) {
      try {
        const parsed = JSON.parse(rawRecent);
        const recentIds: string[] = parsed?.state?.recentlyWatched ?? parsed?.recentlyWatched ?? (Array.isArray(parsed) ? parsed : []);
        // Iterate backwards so most recent remains at head
        for (let i = recentIds.length - 1; i >= 0; i--) {
          const id = recentIds[i];
          if (typeof id === "string" && id) {
            const source = id.startsWith("jiotv:") ? "jiotv" : "iptv";
            await tvMemory.catalogRecordRecentlyWatched(id, source, id, null);
            summary.recentlyWatchedMigrated++;
          }
        }
      } catch (e) {
        console.warn("[Migration] Failed parsing recently watched:", e);
      }
    }

    // 4. Playlists Migration
    const rawPlaylists = dataMap.get("doggytv-playlists") || dataMap.get("doogy-tv-playlist");
    if (rawPlaylists) {
      try {
        const parsed = JSON.parse(rawPlaylists);
        const playlists: Playlist[] = parsed?.state?.playlists ?? parsed?.playlists ?? (Array.isArray(parsed) ? parsed : []);
        for (const p of playlists) {
          if (p?.id && p?.url) {
            if (p.url.startsWith("local://")) {
              summary.playlistsMigrated++;
              continue;
            }
            await tvMemory.catalogSyncPlaylist(p.id, p.url, p.name, false);
            summary.playlistsMigrated++;
          }
        }

        // Compact AsyncStorage payload by pruning heavy channels array
        const compacted = {
          state: {
            playlists: playlists.map((p) => ({
              id: p.id,
              name: p.name,
              url: p.url,
              lastUpdated: p.lastUpdated,
              channels: [], // Strip heavy arrays
            })),
          },
          version: parsed?.version ?? 0,
        };
        await AsyncStorage.setItem("doggytv-playlists", JSON.stringify(compacted));
      } catch (e) {
        console.warn("[Migration] Failed migrating playlists:", e);
      }
    }

    // 5. Cleanup & Mark Complete
    // Remove legacy store keys to keep AsyncStorage < 10 KB
    await AsyncStorage.multiRemove([
      "doggytv-favorites",
      "doggytv-recently-watched",
      "doggytv-custom-groups",
      "doogy-tv-playlist",
      "doggytv_favorites",
      "doggytv_recently_watched",
      "doggytv_custom_groups",
    ]);

    await AsyncStorage.setItem(MIGRATION_SENTINEL_KEY, "true");
  } catch (err: any) {
    console.error("[Migration] Fatal migration error (fail-closed, will retry):", err);
    summary.error = err?.message || String(err);
  } finally {
    summary.durationMs = Date.now() - start;
  }

  return summary;
}
