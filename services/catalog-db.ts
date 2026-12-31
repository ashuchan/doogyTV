import { tvMemory } from "@/modules/tv-memory";
import type {
  CatalogChannelSummary,
  CatalogCustomGroup,
  CatalogFavoriteItem,
  CatalogPage,
  CatalogPagedOptions,
  CatalogPlaylist,
  CatalogRecentlyWatchedItem,
  CatalogSyncResult,
} from "@/modules/tv-memory";
import type { Channel } from "@/types/channel";
import type { ICatalogDbService } from "./catalog-db.types";
import { summaryToChannel } from "./catalog-db.types";
import { runAsyncStorageMigration } from "./async-storage-migration";

export class CatalogDbService implements ICatalogDbService {
  private _isHydrated = false;
  private _hydratedListeners = new Set<() => void>();
  private _initPromise: Promise<void> | null = null;

  get isHydrated(): boolean {
    return this._isHydrated;
  }

  async init(): Promise<void> {
    if (this._isHydrated) return;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      try {
        // 1. Run idempotent legacy AsyncStorage migration
        await runAsyncStorageMigration();

        // 2. Check if SQLite catalog has existing data
        const playlists = await tvMemory.catalogGetPlaylists();
        const totalChannels = playlists.reduce((acc, p) => acc + (p.channelCount || 0), 0);

        this._isHydrated = true;
        this._hydratedListeners.forEach((cb) => {
          try {
            cb();
          } catch (e) {
            console.error("[CatalogDb] Listener error:", e);
          }
        });
      } catch (err) {
        console.error("[CatalogDb] Failed to initialize catalog DB:", err);
        // Fail-safe: mark hydrated so app does not freeze
        this._isHydrated = true;
      }
    })();

    return this._initPromise;
  }

  onHydrated(callback: () => void): () => void {
    if (this._isHydrated) {
      callback();
      return () => {};
    }
    this._hydratedListeners.add(callback);
    return () => {
      this._hydratedListeners.delete(callback);
    };
  }

  // --- Playlists ---

  async getPlaylists(): Promise<CatalogPlaylist[]> {
    return tvMemory.catalogGetPlaylists();
  }

  async getPlaylist(id: string): Promise<CatalogPlaylist | null> {
    return tvMemory.catalogGetPlaylist(id);
  }

  async syncPlaylist(
    playlistId: string,
    url: string,
    name?: string,
    forceRefresh?: boolean
  ): Promise<CatalogSyncResult> {
    return tvMemory.catalogSyncPlaylist(playlistId, url, name, forceRefresh);
  }

  async ingestM3uContent(
    playlistId: string,
    name: string,
    url: string,
    content: string
  ): Promise<CatalogSyncResult> {
    return tvMemory.catalogIngestM3uContent(playlistId, name, url, content);
  }

  async deletePlaylist(playlistId: string): Promise<boolean> {
    return tvMemory.catalogDeletePlaylist(playlistId);
  }

  // --- Paged Channels (Limit strictly clamped to <= 120, default 60) ---

  async getCachedChannelsPaged(options?: CatalogPagedOptions): Promise<CatalogPage<Channel>> {
    const rawPage = await tvMemory.catalogGetChannelsPaged(options);
    return {
      channels: rawPage.channels.map((s) => summaryToChannel(s)),
      nextCursor: rawPage.nextCursor,
      hasMore: rawPage.hasMore,
      totalCount: rawPage.totalCount,
    };
  }

  async getChannel(channelId: string): Promise<Channel | null> {
    const summary = await tvMemory.catalogGetChannel(channelId);
    return summary ? summaryToChannel(summary) : null;
  }

  async getChannelsByIds(channelIds: string[]): Promise<Channel[]> {
    const summaries = await tvMemory.catalogGetChannelsByIds(channelIds);
    return summaries.map((s) => summaryToChannel(s));
  }

  async getCategories(playlistId?: string): Promise<string[]> {
    return tvMemory.catalogGetCategories(playlistId);
  }

  async searchChannels(query: string, limit?: number, offset?: number): Promise<Channel[]> {
    const summaries = await tvMemory.catalogSearchChannels(query, limit, offset);
    return summaries.map((s) => summaryToChannel(s));
  }

  async getDecryptedStreamUrl(channelId: string): Promise<string | null> {
    return tvMemory.catalogGetDecryptedStreamUrl(channelId);
  }

  // --- Favorites ---

  async getFavorites(): Promise<CatalogFavoriteItem[]> {
    return tvMemory.catalogGetFavorites();
  }

  async setFavorite(channelId: string, isFavorite: boolean, source?: "iptv" | "jiotv"): Promise<boolean> {
    return tvMemory.catalogSetFavorite(channelId, isFavorite, source);
  }

  // --- Recently Watched ---

  async getRecentlyWatched(limit?: number): Promise<CatalogRecentlyWatchedItem[]> {
    return tvMemory.catalogGetRecentlyWatched(limit);
  }

  async recordRecentlyWatched(
    channelId: string,
    source?: "iptv" | "jiotv",
    name?: string,
    logo?: string | null
  ): Promise<boolean> {
    return tvMemory.catalogRecordRecentlyWatched(channelId, source, name, logo);
  }

  async clearRecentlyWatched(): Promise<boolean> {
    return tvMemory.catalogClearRecentlyWatched();
  }

  // --- Custom Groups ---

  async getCustomGroups(): Promise<CatalogCustomGroup[]> {
    return tvMemory.catalogGetCustomGroups();
  }

  async createCustomGroup(id: string, name: string): Promise<CatalogCustomGroup> {
    return tvMemory.catalogCreateCustomGroup(id, name);
  }

  async renameCustomGroup(id: string, name: string): Promise<boolean> {
    return tvMemory.catalogRenameCustomGroup(id, name);
  }

  async deleteCustomGroup(id: string): Promise<boolean> {
    return tvMemory.catalogDeleteCustomGroup(id);
  }

  async addChannelToCustomGroup(groupId: string, channelId: string): Promise<boolean> {
    return tvMemory.catalogAddChannelToCustomGroup(groupId, channelId);
  }

  async removeChannelFromCustomGroup(groupId: string, channelId: string): Promise<boolean> {
    return tvMemory.catalogRemoveChannelFromCustomGroup(groupId, channelId);
  }
}

export const catalogDb = new CatalogDbService();
export default catalogDb;
