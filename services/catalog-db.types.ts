import type { Channel } from "@/types/channel";
import type { Playlist } from "@/types/playlist";
import type { CustomGroup } from "@/types/group";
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

export interface MigrationSummary {
  playlistsMigrated: number;
  favoritesMigrated: number;
  recentlyWatchedMigrated: number;
  customGroupsMigrated: number;
  alreadyMigrated: boolean;
  durationMs: number;
  error?: string;
}

export interface ICatalogDbService {
  readonly isHydrated: boolean;
  init(): Promise<void>;
  onHydrated(callback: () => void): () => void;

  // Playlists
  getPlaylists(): Promise<CatalogPlaylist[]>;
  getPlaylist(id: string): Promise<CatalogPlaylist | null>;
  syncPlaylist(
    playlistId: string,
    url: string,
    name?: string,
    forceRefresh?: boolean
  ): Promise<CatalogSyncResult>;
  ingestM3uContent(
    playlistId: string,
    name: string,
    url: string,
    content: string
  ): Promise<CatalogSyncResult>;
  deletePlaylist(playlistId: string): Promise<boolean>;

  // Paged Channels (strictly <= 120 rows)
  getCachedChannelsPaged(options?: CatalogPagedOptions): Promise<CatalogPage<Channel>>;
  getChannel(channelId: string): Promise<Channel | null>;
  getChannelsByIds(channelIds: string[]): Promise<Channel[]>;
  getCategories(playlistId?: string): Promise<string[]>;
  searchChannels(query: string, limit?: number, offset?: number): Promise<Channel[]>;
  getDecryptedStreamUrl(channelId: string): Promise<string | null>;

  // Favorites (Relational SQLite JOIN)
  getFavorites(): Promise<CatalogFavoriteItem[]>;
  setFavorite(channelId: string, isFavorite: boolean, source?: "iptv" | "jiotv"): Promise<boolean>;

  // Recently Watched (Capped to 10 in SQLite)
  getRecentlyWatched(limit?: number): Promise<CatalogRecentlyWatchedItem[]>;
  recordRecentlyWatched(
    channelId: string,
    source?: "iptv" | "jiotv",
    name?: string,
    logo?: string | null
  ): Promise<boolean>;
  clearRecentlyWatched(): Promise<boolean>;

  // Custom Groups
  getCustomGroups(): Promise<CatalogCustomGroup[]>;
  createCustomGroup(id: string, name: string): Promise<CatalogCustomGroup>;
  renameCustomGroup(id: string, name: string): Promise<boolean>;
  deleteCustomGroup(id: string): Promise<boolean>;
  addChannelToCustomGroup(groupId: string, channelId: string): Promise<boolean>;
  removeChannelFromCustomGroup(groupId: string, channelId: string): Promise<boolean>;
}

export function summaryToChannel(summary: CatalogChannelSummary, streamUrl?: string): Channel {
  return {
    id: summary.id,
    name: summary.name,
    url: streamUrl ?? "", // Decrypted stream URL loaded on demand via getDecryptedStreamUrl
    logo: summary.logoUrl ?? undefined,
    category: summary.categories?.[0] ?? summary.groupTitle ?? "General",
    group: summary.groupTitle || undefined,
    tvgId: summary.tvgId ?? undefined,
    channelNumber: summary.channelNumber ?? undefined,
    source: "iptv",
    isLive: true,
  };
}

export function catalogPlaylistToPlaylist(cp: CatalogPlaylist): Playlist {
  return {
    id: cp.id,
    name: cp.name,
    url: "", // Encrypted in SQLite, not leaked into JS
    lastUpdated: cp.lastSyncedMs,
    channels: [], // Kept empty in JS memory; paged via viewport!
  };
}
