# DoggyTV Memory & SQLite Architecture ADR (Option 3B Hybrid)

- **Status:** Accepted (2026-12-30)
- **Integration Branch:** `feat/memory-sqlite-architecture`
- **Target Hardware:** 1 GB low-RAM Android TV / Fire TV sticks (Fire OS 7 / API 28+) and > 1.6 GB standard TVs; Web parity via `expo export -p web`
- **Supersedes:** Ad-hoc memory tuning introduced in commit `9908cdc`

## 1. Executive Summary & Decision

Commit `9908cdc` traded CPU, flash I/O, and UI-thread responsiveness for theoretical RAM savings, introducing startup freezes and sluggish remote navigation. We adopt **Option 3B (Hybrid)** across six sequenced, reversible PRs on `feat/memory-sqlite-architecture`:

1. **Stage 1A — Single Budget Contract & Native Glide Bounds:** Introduce `config/memory-budget.json`, an acyclic `:tv-memory` Expo module with `plugins/with-tv-memory.js`, official `excludeAppGlideModule = true` + lazy `DoggyTvAppGlideModule`, Fresco GIF/WebP removal, and Hermes `mmap` (`noCompress += ["bundle"]` on RN `0.76.9`).
2. **Stage 1B — Eliminate `9908cdc` Regressions:** Restore `"memory-disk"` across all 15 `<Image>` nodes, disable `removeClippedSubviews` across all 6 Fabric `FlatList` files, throttle M3U parsing/batch commits with 64-bit dedup keys and deduplicating `StateStorage`, isolate D-pad focus to `<= 2` re-rendered cells across Home and Channels (IPTV + JioTV), and bypass `intro.mp4` on low-RAM TVs (`3500 ms` static splash).
3. **Stage 2A — Unified Native SQLite WAL + FTS5 Engine:** Reuse Android's built-in `SQLiteOpenHelper` (`noBackupFilesDir`, `auto_vacuum = INCREMENTAL`, zero `expo-sqlite` dependency) to store IPTV playlists, channels, FTS5 search index, favorites, recently watched, and custom groups—with field-level AES-256-GCM encryption on `playlist_url` and `stream_url`.
4. **Stage 2B — Paged Viewport Architecture (`< 1 MB` JS Catalog RAM):** Replace the 25,000-channel Hermes array with 60–120 cursor-paged rows across stores and screens, run one-time automatic `AsyncStorage` migration, gate startup requests behind `diskCacheHydrated` + conditional `If-None-Match` (`304 Not Modified`), and ship a thin `.web.ts` fallback.
5. **Stage 2C — Event-First `TvMemoryGovernor` & Live Inspector:** Drive memory trimming strictly from Android `onTrimMemory()` / `onLowMemory()` and lifecycle callbacks (`0 Hz` polling, `observe`/`enforce`/`off`), cap `SingleFlightTokenCoordinator` maps to 64 expiry-first entries, and expose a live Budget vs Live Settings Memory & Cache Inspector.
6. **Stage 3 — Hard Fire TV E2E CI Gates & Isolated R8:** Upgrade [e2e_firetv.py](../scripts/e2e_firetv.py) with tier-aware `dumpsys meminfo`, reset `gfxinfo` jank/p95 hard fails, and `am send-trim-memory RUNNING_CRITICAL` verification; validate R8 shrinking (`enableProguardInReleaseBuilds=true`) cleanly. Phase-2 Media3 IPTV unification remains tracked separately (`#25` / `#35`).

---

## 2. Root-Cause Forensics of Commit `9908cdc`

1. **Uncached M3U cold-boot batch storm:** [playlist-store.ts](../store/playlist-store.ts) drops remote channels in `partialize`, forcing a full re-download on every cold start. [m3u-parser.ts](../utils/m3u-parser.ts) runs up to 50k `new URL()` allocations, yields via `setTimeout(resolve, 0)`, and commits every 1,500 channels (8–17 waves). Each wave clones the array, triggers an unconditional Zustand v5 `AsyncStorage` write, invalidates the `WeakMap` index cache (`O(N^2 / 1500)` rebuilds), and re-renders mounted tabs.
2. **Image RAM cache disabled on TV:** 11 `<Image>` nodes pass `"disk"` (directly or via `isTV ? "disk" : "memory-disk"`) and 3 omit `cachePolicy` (hitting `ExpoImageViewWrapper.kt`'s `CachePolicy.DISK` default), triggering Glide `skipMemoryCache(true)`. Only mobile `ChannelListItem` kept `"memory-disk"`.
3. **Fabric `removeClippedSubviews` + `windowSize={3}` churn:** Active across 6 `FlatList` files ([index.tsx](../app/(tabs)/index.tsx), [CategoryList.tsx](../components/CategoryList.tsx), [channels.tsx](../app/(tabs)/channels.tsx), [search.tsx](../app/(tabs)/search.tsx), [favorites.tsx](../app/(tabs)/favorites.tsx), [player.tsx](../app/player.tsx)) under RN `0.76.9` New Architecture (`newArchEnabled=true`), clipping focus zoom rings and forcing image re-decodes.
4. **Per-keypress full-screen re-renders:** Top-level focus `useState`, double `setSpotlightChannel`, reactive focus memory writes, fresh `extraData` objects, un-memoized [theme-context.tsx](../context/theme-context.tsx), and style cloning in [TVFocusable.tsx](../components/TVFocusable.tsx) re-render whole screens on every D-pad click.
5. **Adjacent hazards:** Untuned `expo-av` ExoPlayer2 50 s buffer + 2.6 MB cold-boot `intro.mp4` ([_layout.tsx](../app/_layout.tsx)); Fresco GIF/WebP decoders enabled alongside Glide in [gradle.properties](../android/gradle.properties); missing `onTrimMemory()` in [MainApplication.kt](../android/app/src/main/java/com/ashuchan/doggytv/MainApplication.kt); uncapped maps in [SingleFlightTokenCoordinator.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/SingleFlightTokenCoordinator.kt); compressed JS bundle in [build.gradle](../android/app/build.gradle) blocking Hermes `mmap`; R8 disabled.

---

## 3. Current vs. Target Memory, Cache & Disk Map (`config/memory-budget.json`)

| Subsystem | Today (Post-`9908cdc`) | 1 GB Low-RAM TV Target (`isLowRamDevice` or `<= 1.6 GB`) | `> 1.6 GB` Standard TV Target | Enforcement / Eviction |
| :--- | :--- | :--- | :--- | :--- |
| **Total Process PSS** | Unbounded | `<= 210 MB` target / `260 MB` CI fail (Android TV ceiling: `280 MB`) | `<= 300 MB` target / `360 MB` CI fail | `TvMemoryGovernor` + `e2e_firetv.py` |
| **Anon+Swap** | Unbounded | `< 160 MB` | `< 220 MB` | API 28 `App Summary` check |
| **Graphics Memory** | Unbounded | `<= 35 MB` target / `40 MB` CI fail | `<= 64 MB` | Bounded Glide + Fabric hygiene |
| **IPTV JS Catalog RAM** | ~15–25 MB steady; **55–95 MB** parse spikes (25k objects) | **`< 1 MB` after Stage 2B** (60–120 cursor-paged rows) | **`< 1 MB` after Stage 2B** (60–120 cursor-paged rows) | SQLite WAL + FTS5 viewport paging |
| **Glide RAM (`LruResourceCache` + `LruBitmapPool`)** | `0 MB` effective L1 on TV (`skipMemoryCache(true)`) | `16 MB + 8 MB` | `32 MB + 16 MB` | `DoggyTvAppGlideModule` (`excludeAppGlideModule = true`) |
| **Glide Disk Cache** | `250 MB` default | `40 MB` | `80 MB` | Glide DiskLRU + Settings purge (`Dispatchers.IO`) |
| **IPTV SQLite Catalog (`CatalogCacheDb`)** | `0 MB` (not cached) | `15 MB` hard cap (field-encrypted URLs) | `25 MB` hard cap (field-encrypted URLs) | `auto_vacuum = INCREMENTAL` + LRU prune |
| **JioTV SQLite (`JioTVCacheDb`)** | `25 MB` cap (24 h / 48 h EPG) | `25 MB` hard cap (24 h EPG) | `25 MB` hard cap (48 h EPG) | Existing [JioTVCacheDb.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVCacheDb.kt) |
| **AsyncStorage (`RKStorage`)** | `6 MB` cap (~50–200 KB metadata + user blobs) | `<= 512 KB` (tiny prefs `< 10 KB` post-Stage 2B) | `<= 1 MB` | Deduplicating `StateStorage` + Stage 2B SQLite migration |
| **Auth Vault & Throttle** | `< 8 KB` AES-256-GCM | `< 8 KB` (keep in [AndroidKeyStoreVault.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/AndroidKeyStoreVault.kt)) | `< 8 KB` | Never stored in plaintext SQLite |
| **Media3 LoadControl (JioTV)** | `12 s / 12 MB` low-RAM; `20 s` std | `4–12 s / 12 MB` (no live previews) | `5–20 s` (dwell-gated preview) | [JioTVPlaybackController.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlaybackController.kt) |
| **Legacy `expo-av` (IPTV + intro)** | ~30–60 MB active + 2.6 MB boot `intro.mp4` | `0 MB` at cold boot (skip `intro.mp4`) | Tracked until Phase 2 Media3 merge | `#25` / `#35` retires `expo-av` |
| **Token & Diag Caches** | Diag `200` events; token maps uncapped | Token maps `<= 64` expiry-first; Diag `200` | Same | Off-main-thread trim on `CRITICAL` |
| **FlatList & Image Policy** | `windowSize: 3`, `removeClippedSubviews: true`, `"disk"` | `windowSize: 5`, `removeClippedSubviews: false`, `"memory-disk"` | `windowSize: 5–7`, `removeClippedSubviews: false`, `"memory-disk"` | `tv_static_audit.py --strict` (`0/0/0`) |
| **Steady-State E2E Jank** | Soft warning only (>25%) | `<= 15%` jank, `<= 24 ms` p95 (`gfxinfo reset` + 50-key burst) | `<= 10%` jank, `<= 16.6 ms` p95 | Hard CI fail in [e2e_firetv.py](../scripts/e2e_firetv.py) |

---

## 4. Acyclic Native Module Architecture

```mermaid
flowchart TD
  App[":app (MainApplication + DoggyTvAppGlideModule)"] --> Expo[":expo (autolinking)"]
  Expo --> TvMem[":tv-memory (MemoryBudgetContract, TvMemoryGovernor, TvMemoryRegistry, CatalogCacheDb, CatalogUrlVault)"]
  Expo --> Jio[":jiotv-player (JioTVModule, JioTVPlaybackController, JioTVCacheDb)"]
  Jio --> TvMem
  App -. "Registers lazy-guarded Glide trim (MainLooper) + disk clear (IO)" .-> TvMem
  Jio -. "Registers non-lazy cacheDb/token trim (IO) + preview stop (MainLooper)" .-> TvMem
```

- **Prebuild persistence (`plugins/with-tv-memory.js`):** Injects `ext.excludeAppGlideModule = true` (keeps all 6 `expo-image` `LibraryGlideModule`s), `kotlin-kapt` + Glide `4.16.0` compiler, `DoggyTvAppGlideModule.kt`, `MainApplication.onTrimMemory` / `onLowMemory`, `withGradleProperties` (`expo.gif.enabled=false`, `expo.webp.enabled=false`), `androidResources { noCompress += ["bundle"] }` for RN `0.76.9` Hermes `mmap`, and `# BEGIN TV_MEMORY_KEEP` in `proguard-rules.pro`.
- **Single-source contract:** `config/memory-budget.json` is imported by TypeScript, validated by Kotlin parity unit tests in `:tv-memory`, and read by `scripts/e2e_firetv.py`.
- **Zero `expo-sqlite` bloat:** [package.json](../package.json) stays free of `expo-sqlite`; `:tv-memory` reuses Android's OS `android.database.sqlite.SQLiteOpenHelper` with WAL + `PRAGMA auto_vacuum = INCREMENTAL` inside `noBackupFilesDir`.

---

## 5. Unified SQLite Schema & Security Design (Stage 2A–2B)

- **Database file:** `noBackupFilesDir/doggytv_catalog.db` (`PRAGMA foreign_keys = ON`, `auto_vacuum = INCREMENTAL`, WAL mode, out-of-transaction migration from legacy `auto_vacuum != 2` matching [JioTVCacheDb.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVCacheDb.kt)).
- **Tables:**
  - `playlists(id PRIMARY KEY, name, url_enc, etag, channel_count, last_synced_ms, last_accessed_ms)` — `url_enc` encrypted via AES-256-GCM.
  - `channels(id PRIMARY KEY, playlist_id REFERENCES playlists ON DELETE CASCADE, name, name_norm, group_title, categories_norm, logo_url, stream_url_enc, tvg_id, channel_number, sort_order)` — indexed on `(playlist_id, sort_order)` and `(playlist_id, categories_norm)`.
  - `channels_fts` — FTS5 external-content virtual table over `name`, `group_title`, `categories_norm` for `< 5 ms` search.
  - `favorites(channel_id PRIMARY KEY, source, added_at_ms)` — joins directly against IPTV + JioTV channels without loading 25k objects into JS.
  - `recently_watched(channel_id PRIMARY KEY, source, last_watched_ms, name_snapshot, logo_snapshot)` — bounded to `10` rows via trigger/prune.
  - `custom_groups(id PRIMARY KEY, name, sort_order, created_at_ms)` & `custom_group_items(group_id REFERENCES custom_groups ON DELETE CASCADE, channel_id, sort_order, PRIMARY KEY(group_id, channel_id))`.
- **Encryption & Fail-Closed Privacy:**
  - `CatalogUrlVault` uses an isolated Android Keystore alias `doggytv_catalog_url_v1` (AES-256-GCM, 12-byte random IV per row, 128-bit tag, AAD bound to `table|row_id|column`, zero reuse with JioTV auth alias).
  - Playlist URLs and stream URLs are never persisted in plaintext. If Keystore init fails, persistence fails closed to memory-only mode with an explicit diagnostic event.
  - `If-None-Match` sends a CR/LF-stripped `etag` **only** when `channel_count > 0`.
  - Startup remote refresh waits for `diskCacheHydrated` so Home/background-fetch do not race disk load.
- **Persistent stores kept outside SQLite:**
  - Tiny app prefs (`< 10 KB`: theme, background-fetch timestamp, JioTV `< 4 KB` flags) remain in `AsyncStorage`.
  - JioTV auth tokens stay in hardware-backed [AndroidKeyStoreVault.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/AndroidKeyStoreVault.kt).
  - Channel logos stay on Glide DiskLRU (`40 / 80 MB`).
- **Web parity:** Thin `.web.ts` repository adapter implements the same paged cursor contract (`limit <= 120`) using memory-capped fallback / IndexedDB so `expo export -p web` remains clean.

---

## 6. Key Non-Negotiable Implementation Details

- **64-bit dedup keys:** Use `:` delimiter (`h2:h1`) inside `seenKeyCounts` in [m3u-parser.ts](../utils/m3u-parser.ts), leaving `hashChannelId()` unchanged for backward-compatible saved favorites/groups.
- **Deduplicating `StateStorage`:** Skip redundant `AsyncStorage.setItem` payloads and roll back cached hash/value if `setItem` rejects.
- **All 15 `<Image>` sites explicit:** [ChannelCard.tsx](../components/ChannelCard.tsx) (`:109, :235`), [ChannelListItem.tsx](../components/ChannelListItem.tsx) (`:48, :128`), [HomeHeroBanner.tsx](../components/HomeHeroBanner.tsx) (`:179`), [channels.tsx](../app/(tabs)/channels.tsx) (`:866, :1127, :1315, :1448, :1709, :1733`), [player.tsx](../app/player.tsx) (`:1061, :1322`), [about.tsx](../app/settings/about.tsx) (`:120, :146`) must explicitly specify `"memory-disk"`.
- **Low-RAM cold-boot splash:** Static dark splash bypasses `intro.mp4` on low-RAM TVs with a `3500 ms` ceiling + `e2e_firetv.py` Phase 1 `dump_texts()` splash check (never `1500 ms`, which raced Phase 1).
- **Event-first `TvMemoryGovernor`:** Zero polling timers (`0 Hz`), persisted kill-switch (`observe` / `enforce` / `off`), `Dispatchers.IO` SQLite pruning on **already-initialized** DB instances only, and `MainLooper` Glide/preview trim.
- **Preserve existing contracts:** Keep `plugins/__tests__/with-jiotv.test.js` byte-identical and keep `e2e_firetv.py`'s `"manifest-no-jiotv-scheme"` check intact.
