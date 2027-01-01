# DoggyTV EPG & 10-Foot TV Guide Architecture ADR (Synthesized Hybrid)

- **Status:** Approved — Fresh-Context Reviewer Pass 4 (`0 Blockers`, `0 Majors`; 2027-01-01)
- **Integration Branch:** `feat/epg-xmltv-guide`
- **Base Commit Audited:** `f6d0e3e` (`main`)
- **Target Hardware:** 1 GB low-RAM Android TV / Fire TV sticks (Fire OS 7 / API 28+, AFTSS, `minSdkVersion = 24`) and `> 1.6 GB` standard TVs; Web parity via `expo export -p web`
- **Builds On:** [memory-sqlite-architecture-adr.md](./memory-sqlite-architecture-adr.md) (Option 3B Hybrid, merged via PR #53)

---

## 1. Executive Summary

DoggyTV will add IPTV Electronic Program Guide (EPG) support unified with existing JioTV EPG by extending `:tv-memory` (`com.ashuchan.tvmemory.epg.*`, already covered by `-keep class com.ashuchan.tvmemory.** { *; }` in [proguard-rules.pro](../android/app/proguard-rules.pro#L35)) with an isolated ephemeral SQLite program store (`noBackupFilesDir/doggytv_epg.db`, `12 MB` low-RAM / `24 MB` standard), a hardened streaming XMLTV engine, and a unified TypeScript facade with a `60`-entry JS LRU (`< 250 KB`).

**Key constraints satisfied:** zero hardcoded third-party EPG mirrors, zero embedded scrapers, zero `expo-sqlite`, zero OkHttp dependencies (preserving `#25` / `#35`), zero FTS virtual tables on Fire OS 7 (API 28 lacks FTS5), and byte-identical [with-jiotv.js](../plugins/with-jiotv.js) / [with-jiotv.test.js](../plugins/__tests__/with-jiotv.test.js).

---

## 2. What / Why / How

- **What is changing:** Stage 0 fixes three verified defects (`purgeAllCachesInternal()` playlist wipe, `upsertPlaylist()` cascade wipe, and redirect/gzip SSRF) and adds a shared IP-pinned, cancellable `SafeHttpFetcher` plus `iptvEpgSqlite` budget contracts. Stages 1A–1B add `CatalogCacheDb` v2, M3U `x-tvg-url`/`url-tvg`/`tvg-shift` extraction, hardened `XmltvStreamParser`, isolated `EpgCacheDb`, 4-tier matching, and `EpgSyncCoordinator`. Stage 2A ships unified Now/Next in Channels and Player HUD, `/settings/epg-sources`, Memory Inspector bar #8, and `docs/epg-self-host-guide.md`. Stage 2B adds automated E2E budget assertions and R8 release build verification; Stage 2C runs a mandatory physical AFTSS soak gate. Stage 3 delivers the windowed 2D `/guide` root-stack screen, and Stage 4 adds optional manual mapping, bounded program search, and Home Hero live EPG.
- **Why this design fits:** JioTV already displays live Now/Next schedules in [channels.tsx](../app/(tabs)/channels.tsx#L1711-L1745) and [player.tsx](../app/player.tsx#L290-L291), while IPTV shows static `"Live Program Broadcast"` placeholders ([channels.tsx](../app/(tabs)/channels.tsx#L2000-L2005)). Meanwhile, 1 GB Fire TV leaves only `20–60 MB` PSS headroom, `doggytv_catalog.db` already uses `~9.2 / 15 MB`, and upstream `iptv-org/epg` is a grabber CLI (no global hosted feed; only 4 sparse community mirrors in `GUIDES.md`, none for India).
- **How it works:**

```mermaid
flowchart TD
  subgraph Sources["EPG Inputs (Zero Hardcoded Mirrors)"]
    M3U["#EXTM3U x-tvg-url / url-tvg (PUBLIC_ONLY)"]
    UserUrl["User XMLTV URL (.xml / .xml.gz)"]
    LanUrl["LAN XMLTV URL (Opt-in RFC1918 only)"]
    JioNative["Existing JioTV EPG (JioTVCacheDb)"]
  end

  subgraph Native["Native :tv-memory (com.ashuchan.tvmemory.epg)"]
    Fetcher["SafeHttpFetcher + BoundedInputStream (<=5 hops, IP-pinned, 100:1 breaker)"]
    Parser["XmltvStreamParser (XmlPullParser nextToken, filter-at-ingest, per-channel stop map)"]
    Matcher["EpgChannelMatcher (Tiers 0-3 + Priority Waterfall)"]
    Coord["EpgSyncCoordinator (Single-flight Mutex, backoff/quarantine, playback preemption)"]
    CatDb[("doggytv_catalog.db v2 (Durable: playlists, channels, epg_sources enc, overrides)")]
    EpgDb[("doggytv_epg.db (Ephemeral 12/24 MB: epg_channels, epg_programs WITHOUT ROWID)")]
    Gov["TvMemoryGovernor & TvMemoryRegistry (0 Hz, cancel-before-lock trim)"]
  end

  subgraph JS["React Native & Web Layer"]
    Svc["services/epg-service.ts (.web.ts parity, IEpgProvider)"]
    Store["store/epg-store.ts (60-entry LRU, zero AsyncStorage EPG)"]
    UI["Channels Now/Next, Player HUD, /settings/epg-sources, Memory Inspector Bar #8"]
    Guide["/guide Root-Stack 2D Grid (Hardware-Gated Stage 3, 2.5h sliding window)"]
  end

  M3U --> Fetcher
  UserUrl --> Fetcher
  LanUrl --> Fetcher
  Fetcher --> Parser
  CatDb -->|"Active channel keys + shift bounds"| Parser
  Parser --> Matcher
  CatDb -->|"Tier 0 overrides"| Matcher
  Matcher --> EpgDb
  Coord --> Fetcher
  Coord --> EpgDb
  Gov -. "Cancel sync & trim cache" .-> Coord
  Gov -. "Clear JS LRU" .-> Store
  EpgDb --> Svc
  JioNative --> Svc
  Svc --> Store
  Store --> UI
  Store --> Guide
```

```mermaid
sequenceDiagram
  participant Trigger as "App / Manual / Background Fetch"
  participant Coord as "EpgSyncCoordinator (Dispatchers.IO)"
  participant Gov as "TvMemoryGovernor & Player"
  participant Net as "SafeHttpFetcher"
  participant Parse as "XmltvStreamParser"
  participant DB as "EpgCacheDb (doggytv_epg.db)"

  Trigger->>Coord: "requestSync(sourceId)"
  Coord->>Gov: "Check epgMode, playbackPreemptOwners, PressureTier, usableSpace >= 50 MB"
  alt "Blocked (OFF, Playback Active, TIGHT/CRITICAL, Backoff, or Low Disk)"
    Coord-->>Trigger: "Skip with closed EpgErrorCode"
  else "Eligible (Single-flight Mutex acquired)"
    Coord->>Net: "GET with If-None-Match / If-Modified-Since (<= 5 IP-pinned hops)"
    Net-->>Parse: "Validated stream (1-layer gzip sniff + byte/ratio caps)"
    loop "Streaming nextToken() events (ensureActive every 250 tokens)"
      Gov-->>Coord: "Playback opened OR onTrimMemory(TIGHT/CRITICAL)"
      Coord-->>Net: "Cancel Job -> invokeOnCompletion disconnects socket (< 50 ms)"
      Coord-->>Parse: "Abort -> rollback & clear staging (keep last good EPG)"
    end
    Parse->>DB: "Batch 500 rows to staging; re-verify source exists & enabled"
    DB->>DB: "Atomic swap -> drain incremental_vacuum(512) -> wal_checkpoint(TRUNCATE)"
    Coord-->>Trigger: "Emit EpgSyncResult (matchedCount, programCount, durationMs)"
  end
```

---

## 3. Best-of-3 Options Comparison & Tension Resolutions

| Dimension | Option 1: Pragmatic & Minimal | Option 2: Scalable & Extensible | Option 3: Risk & Operations-First | **Synthesized Hybrid (Approved)** |
| :--- | :--- | :--- | :--- | :--- |
| **Native Module** | Inside `:tv-memory` | New sibling `:epg-engine` + config plugin | Inside `:tv-memory` | **Inside `:tv-memory` (`com.ashuchan.tvmemory.epg`)** |
| **DB Isolation** | Separate `doggytv_epg.db` (`12/25 MB`) | Separate `doggytv_epg.db` (`16/32 MB`) | Separate `doggytv_epg.db` (`12/24 MB`) | **Durable config in `catalog.db` v2; ephemeral cache in `epg.db` (`12/24 MB`)** |
| **Program Keying & FTS** | `WITHOUT ROWID` raw TEXT keys, no FTS | Integer `epg_channel_pk` + rowid + FTS5/FTS4 | `WITHOUT ROWID`, no FTS | **Integer `epg_channel_pk` + `epg_programs WITHOUT ROWID`, no FTS in v1** |
| **LAN Opt-In SSRF** | Permits RFC1918 + `.local` + `localhost`/`127.0.0.1` | Permits RFC1918 + `.local`; blocks loopback | Permits RFC1918; blocks loopback | **Permits RFC1918 + ULA + `.local` on opt-in; ALWAYS blocks loopback, link-local, CGNAT, multicast, `2002::/16`, public→LAN** |
| **Parsers & Sources** | XMLTV + `#EXTM3U` + self-host docs | XMLTV + `iptv-org` JSON + GH Actions manifest | XMLTV + `#EXTM3U` + self-host docs | **XMLTV (`.xml`/`.xml.gz`) + `#EXTM3U` + user/LAN URLs + JioTV unified + self-host docs; JSON deferred behind `EpgStreamParser`** |
| **Operational Safety** | Basic caps + ETag | Multi-source waterfall + Jaccard | `epgMode` kill-switch, quarantine, preemption, Stage 0 fixes, AFTSS soak gate | **Full Option 3 ops controls + Stage 0 fixes + Option 2 deterministic waterfall + AFTSS soak gate** |
| **2D `/guide` Grid** | Root-stack `/guide` in Stage 2 | `/guide` + Search + Home immediately | Now/Next first; `/guide` hardware-gated | **Root-stack `/guide` gated on Stage 2C AFTSS soak; Search/Home/Manual UI in optional Stage 4** |

**Resolved Tensions:**
1. **`:tv-memory` vs `:epg-engine`:** Keep EPG inside `:tv-memory` under `com.ashuchan.tvmemory.epg.*` — already protected by [proguard-rules.pro](../android/app/proguard-rules.pro#L35), avoids a third Gradle module and config plugin, and keeps clean subpackage boundaries for future extraction.
2. **Schema keying & FTS on API 28:** Pair integer surrogate `epg_channel_pk` (~35–45% smaller program rows) with `WITHOUT ROWID` and zero FTS virtual table (Fire OS 7 lacks FTS5; FTS4 adds 40–65% bloat). Stage 4 search uses a narrow covering index (`idx_epg_programs_title_window`).
3. **LAN loopback boundary:** Permanently block `127.0.0.0/8`, `::1`, `localhost`, `*.localhost`, `169.254.0.0/16`, and `fe80::/10` in **all** modes to protect Fire TV ADB (`127.0.0.1:5555`) and local daemons.
4. **Sourcing & JSON parser:** Ship zero hardcoded community mirrors or APK scrapers. Auto-discover `#EXTM3U x-tvg-url`/`url-tvg` (`PUBLIC_ONLY`), allow custom/LAN XMLTV, unify native JioTV, and provide `docs/epg-self-host-guide.md` (Docker LAN + GitHub Actions `iptv-org/epg`). Defer JSON parser behind the `EpgStreamParser` interface.
5. **2D `/guide` & navigation:** Leave the 5-tab `TVTabSidebar` untouched (`e2e_firetv.py` Phases 0–10 intact). Ship inline Now/Next first (Stage 2A), automated E2E/R8 verification (Stage 2B), physical AFTSS soak (Stage 2C), then root-stack `/guide` (Stage 3) and optional enhancements (Stage 4).
6. **Pre-existing codebase hazards:** Fix `purgeAllCachesInternal()`, `upsertPlaylist()`, and `CatalogSyncCoordinator` redirect/gzip SSRF in Stage 0 before adding EPG.
7. **Issue decomposition:** 8 crisp, non-overlapping issues (`EPG-0`, `EPG-1A`, `EPG-1B`, `EPG-2A`, `EPG-2B` automated E2E/R8, `EPG-2C` manual AFTSS hardware gate, `EPG-3`, `EPG-4`) plus this ADR bootstrap PR.

---

## 4. Stage 0 Foundation Contracts

1. **Fix `CatalogCacheDb.upsertPlaylist()`:** Replace `SQLiteDatabase.CONFLICT_REPLACE` ([CatalogCacheDb.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogCacheDb.kt#L380)) — which runs `DELETE` + `INSERT` and fires `ON DELETE CASCADE` on every `syncPlaylist()`, including `304` and `500` — with an API 24/28-safe transactional `UPDATE playlists SET ... WHERE id = ?` followed by `INSERT` only if `updated == 0` (no SQLite 3.24+ `ON CONFLICT DO UPDATE`). Use the same pattern for `upsertEpgSource()` in EPG-1A.
2. **Fix `TvMemoryModule.purgeAllCachesInternal()` & Reclaim Order (`[Minor-1]`):**
   - Add `CatalogCacheDb.vacuumAndCheckpointCache()`: clear `channels_staging`, **first** drain the freelist via `execPragmaQuery` chunked `PRAGMA incremental_vacuum(512)` loop while `freelist_count > 0` (**breaking immediately if `nextFreelist >= prevFreelist` or after `64` chunks** so degraded `auto_vacuum = 0` DBs from [CatalogCacheDb.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogCacheDb.kt#L345-L346) cannot spin), and **second** execute `execPragmaQuery(db, "PRAGMA wal_checkpoint(TRUNCATE)")`. Preserves all `playlists`, `channels`, `favorites`, `recently_watched`, `custom_groups`, `epg_sources`, and `channel_epg_overrides`.
   - Update `CatalogCacheDb.getDatabaseSize()` ([CatalogCacheDb.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogCacheDb.kt#L1051)) and `EpgCacheDb.getDatabaseSize()` to sum `.db + -wal + -shm`.
   - Harden `pruneAndEnforceSizeCap(hardCapBytes)` to reject `hardCapBytes <= 0L` (returning `0` without deleting playlists), compare `getDatabaseSize() > hardCapBytes`, and call the vacuum-then-checkpoint helper after each deleted playlist so WAL growth never triggers extra deletions. Update [CatalogCacheDbTest.kt](../modules/tv-memory/android/src/test/java/com/ashuchan/tvmemory/CatalogCacheDbTest.kt#L311-L314).
3. **Mandatory Row-Returning PRAGMA Helper:** Execute `wal_checkpoint(TRUNCATE)`, `journal_size_limit = 2097152`, `cache_size = -1024/-2048`, `mmap_size = 0`, `busy_timeout = 3000`, `incremental_vacuum(...)`, and `freelist_count` strictly through `execPragmaQuery(db, sql)` (`db.rawQuery(sql, null).use { it.moveToFirst() }`) — never `db.execSQL(...)`, preventing API 24–28 `SQLiteException` crashes.
4. **Zero-2nd-DNS, Immediately Cancellable `SafeHttpFetcher.kt` & `BoundedInputStream.kt` (`[Minor-3]`):**
   - **Host normalization:** Strip IPv6 brackets (`removePrefix("[").removeSuffix("]")`) from `URI.host` before DNS resolution, IP-literal detection, and `HostnameVerifier.verify(...)`; reject trailing-dot hostnames (matching `JioUrlSecurity.normalizeAndValidateHost` in [JioHttpDataSource.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L153)), non-canonical IP literals (octal/hex/decimal), and URL userinfo (`user:pass@`).
   - **Single DNS resolution per hop:** Injectable `DnsResolver` invoked **once per hop**; fail closed if empty, if **any** returned `InetAddress` fails `IpAddressPolicy`, or if DNS returns mixed-tier answers (public + RFC1918 under `ALLOW_RFC1918_LAN`).
   - **IP-pinned socket + conditional SNI:** Connect to the validated IP literal via `URL(pinnedIpUrl).openConnection(Proxy.NO_PROXY)`, bracketing IPv6 only in `pinnedIpUrl` (`https://[$ip]:$port/...`) and `Host`. Attach `SNIHostName(originalHost)` via `SSLParameters.setServerNames` (API 24+) **only when `originalHost` is a DNS hostname** (strictly skipped for IPv4/IPv6 literals to avoid RFC 6066 `IllegalArgumentException` on self-hosted HTTPS IPs like `https://192.168.1.50:8443/epg.xml`), plus a `HostnameVerifier` delegating `HttpsURLConnection.getDefaultHostnameVerifier().verify(unbracketedOriginalHost, session)`.
   - **Immediate coroutine socket cancellation:** Hold the active `HttpURLConnection` in an `AtomicReference<HttpURLConnection?>`, register `coroutineContext[Job]?.invokeOnCompletion { activeConn.getAndSet(null)?.disconnect() }` (disposing the handle on completion), perform a **post-`activeConn.set(conn)` `if (!coroutineContext.isActive)` disconnect+throw check**, and **translate `IOException` raised by `disconnect()` to `CancellationException` when `!coroutineContext.isActive`** (`EPG_PREEMPTED`, zero `consecutive_failures` increment, abort `< 50 ms`).
   - **Manual redirects:** `instanceFollowRedirects = false`, `<= 5` hops, resolve relative `Location` headers against the **original logical URI**, strip sensitive headers (`Authorization`, `Proxy-Authorization`, `Cookie`, `Referer`, `Origin`) on cross-origin redirects, and block HTTPS→HTTP downgrades by default.
   - **Two-tier `IpAddressPolicy` (byte-level — never call `Inet4Address.isSiteLocalAddress()` in LAN mode):**
     - **HARD-BLOCKED in ALL modes:** `0.0.0.0/8`, `::/128`, loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`), link-local / metadata (`169.254.0.0/16`, `fe80::/10`), byte-checked `fec0::/10`, scoped IPv6 (`scopeId != 0`), CGNAT (`100.64.0.0/10`), multicast (`224.0.0.0/4`, `ff00::/8`), reserved (`240.0.0.0/4`), documentation (`2001:db8::/32`), NAT64 well-known (`64:ff9b::/96`) & local-use (`64:ff9b:1::/48`), IPv4-compatible (`::/96`), IPv4-translated (`::ffff:0:0:0/96`), **unconditional 6to4 (`2002::/16`)** (matching [JioHttpDataSource.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L104)), and unwrapped IPv4-mapped IPv6 (`::ffff:0:0/96`) matching any blocked IPv4 range.
     - **`PUBLIC_ONLY` (default, mandatory for `#EXTM3U` auto-discovered URLs and `<icon src>`):** Also blocks RFC1918 (`10/8`, `172.16/12`, `192.168/16`), IPv6 ULA (`fc00::/7`), and `.local`.
     - **`ALLOW_RFC1918_LAN` (explicit per-source toggle + `TVConfirmModal`):** Permits RFC1918, IPv6 ULA (`fc00::/7`), and `.local` only when initial URL resolves homogeneously to LAN; **hard-blocks public→LAN redirect downgrades**.
   - **Single-layer bounded gzip:** Send `Accept-Encoding: gzip` only (no `deflate`; disables `HttpURLConnection` transparent gunzip). Sniff `0x1F 0x8B` via `PushbackInputStream(2)` or `Content-Encoding: gzip`; allow **at most 1 gzip layer** (reject nested `0x1F 0x8B`). Enforce compressed cap (`12 MB` / `24 MB`), decompressed cap (`64 MB` / `128 MB`), ratio breaker (`> 100:1` after `2 MB` decompressed), and `noBackupFilesDir.usableSpace >= 50 MB` preflight.
   - Backport `SafeHttpFetcher` (`PUBLIC_ONLY`, `16 MB` compressed / `64 MB` decompressed) to [CatalogSyncCoordinator.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogSyncCoordinator.kt#L54-L59) and inject a deterministic public `DnsResolver` in [CatalogSyncCoordinatorTest.kt](../modules/tv-memory/android/src/test/java/com/ashuchan/tvmemory/CatalogSyncCoordinatorTest.kt#L118-L247) so CI remains hermetic offline.
5. **Single-Source Budget Contract & Native Serializers (all updated in EPG-0):**
   - Add `iptvEpgSqlite` (`lowRam`: `maxMb: 12`, `retentionPastHours: 2`, `retentionFutureHours: 24`, `maxCompressedMb: 12`, `maxDecompressedMb: 64`, `maxProgramsPerSync: 25000`; `standard`: `maxMb: 24`, `retentionPastHours: 4`, `retentionFutureHours: 48`, `maxCompressedMb: 24`, `maxDecompressedMb: 128`, `maxProgramsPerSync: 60000`) across [memory-budget.json](../config/memory-budget.json), [MemoryBudgetContract.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/MemoryBudgetContract.kt), `MemoryBudgetContractTest.kt`, `TvMemoryModule.getBudgetMap()` ([TvMemoryModule.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/TvMemoryModule.kt#L438-L508)), `TvMemoryModuleTest.kt`, [types.ts](../modules/tv-memory/src/types.ts), [index.ts](../modules/tv-memory/src/index.ts), [index.web.ts](../modules/tv-memory/src/index.web.ts), `modules/tv-memory/src/__tests__/index.test.ts`, and `app/__tests__/memory-inspector.test.tsx`.
   - Add `GovernorEventSource.IPTV_EPG` and expose `internal fun recordSubsystemEvent(context, eventType, source, level, summary)` in [TvMemoryGovernor.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/TvMemoryGovernor.kt).

---

## 5. Dual-Database Schema, Cross-DB Contracts & Security Hygiene

| Database (`noBackupFilesDir/`) | Durability | Tables | Purge / Corruption Behavior |
| :--- | :--- | :--- | :--- |
| `doggytv_catalog.db` (v1 → **v2**) | Durable user state (`15 / 25 MB`) | Existing tables (`channels` & `channels_staging` `+tvg_name`, `+tvg_shift_min`, `idx_channels_tvg_id`) + **`epg_sources`**, **`channel_epg_overrides`** | `Purge All Caches` runs `vacuumAndCheckpointCache()` only — **never deletes playlists, favorites, EPG sources, or overrides** |
| `doggytv_epg.db` (v1) | Ephemeral cache (`12 / 24 MB`) | `epg_channels`, `epg_programs WITHOUT ROWID`, `epg_channel_map WITHOUT ROWID`, `epg_sync_state`, staging tables | `cancelAndPurge()` or corruption unlink/recreate wipes cleanly to `~0` bytes |

- **`doggytv_catalog.db` v2 additions:**
  - `epg_sources(id PK, name, url_enc BLOB [CatalogUrlVault AAD "epg_sources|$id|url"], url_display, origin CHECK('user','playlist'), playlist_id REFERENCES playlists(id) ON DELETE CASCADE, allow_lan DEFAULT 0, priority DEFAULT 100, enabled DEFAULT 1, etag, last_modified, last_synced_ms DEFAULT 0, consecutive_failures DEFAULT 0, next_retry_after_ms DEFAULT 0, status DEFAULT 'idle', last_error_code, matched_channels DEFAULT 0, program_count DEFAULT 0)`.
  - `channel_epg_overrides(channel_id PK, source_id REFERENCES epg_sources(id) ON DELETE CASCADE, xmltv_id, time_shift_min DEFAULT 0, updated_at_ms)`.
  - **M3U auto-discovery caps & vault isolation:** Parse `#EXTM3U` `x-tvg-url`/`url-tvg` + header/channel `tvg-shift` (hours → `round(hours * 60)` clamped `[-720, +720]`, `#EXTINF` overrides `#EXTM3U`) and `tvg-name` in Kotlin, [m3u-parser.ts](../utils/m3u-parser.ts), and [index.web.ts](../modules/tv-memory/src/index.web.ts). Cap at `<= 3` per playlist / `<= 15` total, deterministic ID `sha256("pl:$playlistId|$normalizedUrl").take(24)` (preserving user `enabled` state and overrides across re-syncs), always `allow_lan = 0`. When `vault.isMemoryOnly == true` during M3U sync, skip **only** persisting the auto-discovered `epg_sources` row (emitting `TvMemoryGovernor.recordSubsystemEvent`) without failing channel ingest or breaking [CatalogSyncCoordinatorTest.kt](../modules/tv-memory/android/src/test/java/com/ashuchan/tvmemory/CatalogSyncCoordinatorTest.kt#L35).
- **`doggytv_epg.db` v1 schema & ordered reclaim (`[Minor-1]`):**
  - PRAGMAs: `foreign_keys = ON`, `auto_vacuum = INCREMENTAL` (out-of-tx migration), WAL, `synchronous = NORMAL`, and `execPragmaQuery` for `journal_size_limit = 2097152`, `cache_size = -1024/-2048`, `mmap_size = 0`, `busy_timeout = 3000`.
  - `epg_channels(epg_channel_pk INTEGER PRIMARY KEY, source_id, xmltv_id, xmltv_id_norm, display_name, display_names_norm, icon_url, UNIQUE(source_id, xmltv_id))` + `idx_epg_channels_source(source_id)`.
  - `epg_programs(epg_channel_pk REFERENCES epg_channels ON DELETE CASCADE, start_epoch_ms, end_epoch_ms, title, title_norm, sub_title, description, category, episode_label, PRIMARY KEY(epg_channel_pk, start_epoch_ms)) WITHOUT ROWID` + `idx_epg_programs_end(end_epoch_ms)` + `idx_epg_programs_title_window(title_norm, start_epoch_ms, end_epoch_ms)`.
  - `epg_channel_map(catalog_channel_id, source_id, epg_channel_pk REFERENCES epg_channels ON DELETE CASCADE, match_tier, source_priority, effective_shift_min DEFAULT 0, updated_at_ms, PRIMARY KEY(catalog_channel_id, source_id)) WITHOUT ROWID` + `idx_epg_channel_map_source(source_id)` + **`idx_epg_channel_map_pk(epg_channel_pk)`** (avoids `115×` O(N×M) FK cascade scans and accelerates Stage 4 search JOINs).
  - `epg_sync_state(source_id PK, window_start_ms, window_end_ms, last_commit_ms)`.
  - **Atomic staging swap & ordered reclaim:** Stage `500`-row batches into `epg_channels_staging` / `epg_programs_staging` (`WITHOUT ROWID`), re-verify inside `syncMutex` that `source_id` still exists and `enabled == 1` in `CatalogCacheDb`, atomically swap `source_id` rows into live tables + `epg_channel_map`, then **first** drain `incremental_vacuum(512)` while `freelist_count > 0` (monotonic guard: stop if `nextFreelist >= prevFreelist` or after `64` chunks, yielding with `coroutineContext.ensureActive()` between chunks) and **second** run `wal_checkpoint(TRUNCATE)`. Cancel/error rolls back and clears staging for `source_id`.
- **Cross-DB shift math, override precedence & lock-safe purge (`[Minor-2]`, `[Nit-1]`):**
  - **Winning precedence:** `ORDER BY CASE WHEN match_tier = 0 THEN 0 ELSE 1 END ASC, source_priority ASC, match_tier ASC, updated_at_ms DESC`.
  - **Tier-0 override upsert/clear:** `epgSetChannelOverride` persists to `channel_epg_overrides`, deletes stale `match_tier = 0` rows for `channelId` on other sources in `epg_channel_map`, and upserts `(channelId, sourceId, epg_channel_pk, match_tier = 0, source_priority, effective_shift_min = timeShiftMin, updated_at_ms)`. If `epg_programs` has `0` rows covering `nowMs - timeShiftMin * 60_000L` for that `epg_channel_pk`, clears `etag`/`last_modified` on `sourceId` and triggers force sync. `epgClearChannelOverride` removes the Tier-0 row and re-evaluates Tiers 1–3.
  - **Exact-boundary shifted queries:** `displayEpochMs = rawUtcEpochMs + effective_shift_min * 60_000L` (with `S = effective_shift_min * 60_000L`). Force `WITHOUT ROWID` PK scans via unary `+end_epoch_ms`:
    - **Now/Next:** `WHERE epg_channel_pk = ? AND start_epoch_ms >= ? AND start_epoch_ms <= ? AND +end_epoch_ms > ?` (`lower = nowMs - S - 86_400_000`, `upper = nowMs - S + 43_200_000`, `endLower = nowMs - S`). `now` matches `rawStart <= nowMs - S && nowMs - S < rawEnd`; `next` matches first `rawStart >= now.rawEnd` when `now != null` (fallback `rawStart > nowMs - S`), or strictly `rawStart > nowMs - S` when `now == null`. Return shifted timestamps.
    - **Guide Window:** `WHERE epg_channel_pk = ? AND start_epoch_ms >= ? AND start_epoch_ms < ? AND +end_epoch_ms > ?` (`lower = winStart - S - 86_400_000`, `upper = winEnd - S`, `endLower = winStart - S`).
  - **Symmetric shift-aware pruning:** Compute `maxPosShiftMs = max(0L, MAX(effective_shift_min)) * 60_000L` and `minNegShiftMs = min(0L, MIN(effective_shift_min)) * 60_000L`. Delete expired rows where `end_epoch_ms < now - retentionPastMs - maxPosShiftMs`; emergency over-cap pruning trims future rows beyond `now + 12h - minNegShiftMs`, followed by monotonic `incremental_vacuum(512)` drain before `wal_checkpoint(TRUNCATE)`.
  - **Ghost-row-free cross-DB cleanup (`[Minor-2]`):** Convert `catalogDeletePlaylist` ([TvMemoryModule.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/TvMemoryModule.kt#L240)) from synchronous `Function` to `AsyncFunction("catalogDeletePlaylist") Coroutine` on `Dispatchers.IO` (JS callers already `await` a `Promise<boolean>` at [types.ts](../modules/tv-memory/src/types.ts#L251), [index.ts](../modules/tv-memory/src/index.ts#L187), and [catalog-db.ts](../services/catalog-db.ts#L96)). Query `SELECT id FROM epg_sources WHERE playlist_id = ?` **before** `deletePlaylist(playlistId)` fires `ON DELETE CASCADE`, cancel any matching active sync job, then delete matching `doggytv_epg.db` rows under `syncMutex`. `epgRemoveSource` and `epgSetSourceEnabled(false)` follow the same cancel-then-delete pattern; priority changes immediately update `epg_channel_map.source_priority`.
  - **Lock-safe `cancelAndPurge()` & trimmer order:** `EpgCacheDb`'s `TvMemoryRegistry.MemoryTrimmer` (`classifyTier(level) != PressureTier.NORMAL` and `onLowMemory()`) **first calls `activeSyncJob?.cancel()`**, then acquires `syncMutex` (no-op if `epgDbInstance == null`). `cancelAndPurge()` cancels `activeSyncJob`, acquires `syncMutex`, closes & nulls `epgDbInstance` before unlinking `doggytv_epg.db*` (even pre-lazy-init if present on disk), and clears `etag = NULL, last_modified = NULL, matched_channels = 0, program_count = 0` on `epg_sources`. Also skip conditional headers whenever `!epgDb.hasProgramsForSource(sourceId)`.
- **Secret, vault fail-closed & error hygiene:**
  - Closed `EpgErrorCode` enum (`EPG_NETWORK_ERROR`, `EPG_HTTP_ERROR`, `EPG_SSRF_BLOCKED`, `EPG_REDIRECT_LIMIT`, `EPG_DOWNGRADE_BLOCKED`, `EPG_SIZE_LIMIT`, `EPG_GZIP_BOMB`, `EPG_XML_MALFORMED`, `EPG_XXE_BLOCKED`, `EPG_DISK_LOW`, `EPG_VAULT_UNAVAILABLE`, `EPG_PREEMPTED`, `EPG_QUARANTINED`) mapped to static user strings; never persist or log raw `Throwable.message` or raw URLs.
  - `CatalogUrlVault.maskUrlForDisplay(url)` outputs only `scheme://host[:port]/<truncatedPath<=64>`.
  - Add `CatalogUrlVault.ensurePersistentKeyAvailable(): Boolean` (eagerly probes `getOrCreateKey()` to close the cold-boot `fallbackKey == null` gap at [CatalogUrlVault.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogUrlVault.kt#L27-L33)) and check `vault.isMemoryOnly` **both before and after `encryptEpgSourceUrl()`**. Add `override val isFallbackMemoryOnly: Boolean = true` to `InMemoryCatalogCryptoBackend` ([CatalogUrlVault.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogUrlVault.kt#L114-L120)) for deterministic unit tests.
  - Validate XMLTV `<icon src>` via `PUBLIC_ONLY` `http`/`https` (`<= 512` chars); invalid URLs become `null`.

---

## 6. Hardened `XmltvStreamParser`, Concurrency & Operational Controls

- **`XmltvStreamParser` (behind `EpgStreamParser` interface, `[Minor-3]`):**
  - Android `XmlPullParser` with `FEATURE_PROCESS_DOCDECL = false` and `FEATURE_VALIDATION = false` (fail closed with `SecurityException` if `getFeature(...)` stays `true`).
  - Drive parsing via `parser.nextToken()`: hard-reject `DOCDECL` tokens and non-predefined named `ENTITY_REF` tokens; allow the 5 predefined XML entities (`amp`, `lt`, `gt`, `quot`, `apos`) and XML 1.0 numeric character references (`&#...;` / `&#x...;`, **verifying `parser.text != null`** so unresolved `#...` tokens fail closed instead of appending `null`).
  - Enforce `MAX_NESTING_DEPTH = 16`, `MAX_ATTRS_PER_TAG = 32`, `<= 20_000` staged `<channel>` cap, and a capped streaming text accumulator (never unbounded `nextText()`).
  - API 24-safe ASCII timestamp parser (`YYYYMMDDHHmm[ss] [±HHMM|Z]`, default UTC) and whitespace/fraction-safe 0-indexed `xmltv_ns` parser (`" 1 . 4 / 12 . 0/1 "` → `"S02E05"`), zero `java.time.*`.
  - Stage all `<channel>` entries (`<= 20_000`), dynamically build active matched `xmltv_id` filter keys + shift bounds across Tiers 0–3, apply shift-expanded retention window `[now - retentionPastMs - max(0, maxShiftMs), now + retentionFutureMs - min(0, minShiftMs)]` **before** incrementing `maxProgramsPerSync`, handle interleaved missing `stop` via a per-channel pending map (`min(next.start, start + 4h)` iff `next.start > start`, EOF flush `start + 1h` with window + cap checks), and call `coroutineContext.ensureActive()` every `250` tokens.
- **Non-blocking Expo bridge & kill-switches:**
  - Lock-free synchronous `epgAcquirePlaybackPreemption(ownerId)` / `epgReleasePlaybackPreemption(ownerId)` (`ConcurrentHashMap.newKeySet<String>()`) immediately canceling `activeSyncJob` (`< 50 ms`).
  - Non-blocking Expo `Coroutine` builders on `Dispatchers.IO` for all EPG sync & SQLite operations.
  - Build-time `EXPO_PUBLIC_IPTV_EPG_ENABLED !== "false"`; persisted native `SharedPreferences` (`doggytv_epg_prefs`) `epgMode` (`off | manual | auto`, default `"manual"`); backoff `15m → 1h → 6h → 24h` + `quarantined` after `5` failures.
  - Separate `checkEpgUpdatesIfNeeded()` in [background-fetch.ts](../utils/background-fetch.ts) (preserving existing mock assertions in `background-fetch.test.ts` and independent of playlist `updateInterval === 0`), checking `diskCacheHydrated && !focusScopeStack.includes("intro-splash")` and delegating `epgMode == AUTO && !isPlaybackPreempted() && activePressureTier == NORMAL && usableSpace >= 50 MB` to native `syncAll(opportunistic = true)`. JS `store/epg-store.ts` evicts on trim set `{5, 10, 15, 60, 80}`.

---

## 7. Unified JioTV + IPTV Service & 10-Foot TV UX Spec

- **Unified `services/epg-service(.web).ts`:** Timestamp-overlap Now/Next (`now ? p.startEpochMs >= now.endEpochMs : p.startEpochMs > nowMs`, boundary test at `nowMs === startEpochMs`), `canUseCorsProxy()` guard on Web, and `index.web.ts` `tvg-id`/`tvg-name`/`tvg-shift` M3U extraction + `<= 300`-channel Web EPG cap.
- **JioTV `/guide` batch strategy (Stage 3):** Add cache-only `getEpgWindowBatch` (`<= 120` IDs, returning `programs` + `isStale`, leveraging existing `idx_epg_channel_window` at [JioTVCacheDb.kt](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVCacheDb.kt#L66)) across `JioTVCacheDb.kt`, `JioTVModule.kt`, `modules/jiotv-player/src/{types,index}.ts`, `modules/jiotv-player/src/__tests__/index.test.ts`, [jiotv-adapter.ts](../services/jiotv-adapter.ts), [jiotv-adapter.web.ts](../services/jiotv-adapter.web.ts#L7), and `services/__tests__/jiotv-adapter.test.ts`. Restrict network `refreshEpg(id)` strictly to the focused row after `300 ms` dwell via a bounded FIFO queue (`<= 2` concurrent).
- **10-Foot TV surfaces & E2E invariants:**
  - **5-tab `TVTabSidebar` untouched** (`Home, Channels, Search, Favorites, Settings`).
  - **Stage 2A:** `EpgNowNextPanel` keeps `"Live Program Broadcast"` as no-EPG fallback title (preserving [channels.test.tsx](../app/__tests__/channels.test.tsx#L97)), `300 ms` dwell, and a `0 Hz` boundary `setTimeout` at `nowProgram.endEpochMs + 1000`. Debounced (`>= 250 ms`) `epgNowTitle` updates [ChannelsListRows.tsx](../components/ChannelsListRows.tsx#L259-L264) (`<= 2` re-rendered cells; `JioChannelRow` retains `metaLabel` unless cached `epgNowTitle` is non-empty). [player.tsx](../app/player.tsx#L154-L165) preserves `hudActions[0..3]` (`play, mute, guide, favorite`) and calls owner-keyed preemption (`"player"` / `"channels-preview"`). Register `settings/epg-sources` in `app/_layout.tsx` and append strictly after `memory-inspector` in [settings.tsx](../app/(tabs)/settings.tsx#L157) with a subtitle that **never** contains both `"channels"` and `"last updated:"` ([e2e_firetv.py](../scripts/e2e_firetv.py#L1110-L1117)). Append bar #8 `"IPTV EPG SQLite"` in [memory-inspector.tsx](../app/settings/memory-inspector.tsx#L121) using `actionRowYRef.current - 240` so all 8 bars appear across `parsed_top ∪ parsed_scrolled` on `960×540dp`, and update `_INSPECTOR_SUBSYSTEM_LABELS` ([e2e_firetv.py](../scripts/e2e_firetv.py#L1120)).
  - **Stage 3 (`/guide`):** Register root-stack `app/guide.tsx` in `app/_layout.tsx` + add `"guide"` to `ALLOWED_SCREEN_ROUTES` ([tv-navigation-store.ts](../store/tv-navigation-store.ts#L6-L12)). Wire `KEYCODE_GUIDE` in `channels.tsx` (IPTV + JioTV) and `useSpatialNavigation.ts` (Home) without intercepting Col 0/1. Player `"Full Guide"` sits inside the drawer / end of `hudActions`, explicitly unloads playback (**IPTV `await videoRef.current?.unloadAsync()`, JioTV `await getJioTVAdapter().stopPlayback()`, Web `hlsRef.current?.destroy()`**), releases `"player"` preemption, and calls **`router.replace("/guide")`**. Single vertical `FlatList` (`<= 120` cursor-paged rows, `windowSize = 3/5`, `removeClippedSubviews = false`, `72dp`), cursor-first Left/Right inside a `2.5h` window (`5 × 30m`, `<= 2` cells), Rew/FF + `[`/`]` Web keys + clickable `±2h` buttons, unified filter strip, auto-degrade on `activePressureTier !== "normal"`.
  - **Stage 4 (Optional):** Append `"Fix TV Guide Match / Time Offset"` strictly after `groups`/`remove-group` in `ChannelContextMenuModal.tsx`; bounded live program search in `search.tsx` (`idx_epg_programs_title_window`, `Coroutine`, `ESCAPE '\'`, `minLen >= 3`, `350 ms` debounce, `LIMIT 30`); `HomeHeroBanner.tsx` live `NOW:` subtitle; `README.md`.

---

## 8. Phased Implementation Plan (8 Stages)

| Stage | Branch (off `feat/epg-xmltv-guide`) | Mode | Primary Outcome & Gate |
| :--- | :--- | :--- | :--- |
| **Bootstrap** | `task/epg-bootstrap-adr` | Automated | Commit Reviewer Pass 4 `APPROVED` ADR (`specs/epg-xmltv-guide-architecture-adr.md`) |
| **EPG-0** | `task/epg-s0-security-and-purge-foundation` | Automated | Fix `purgeAllCachesInternal()` & `upsertPlaylist()`, add cancellable IP-pinned `SafeHttpFetcher`, extend `memory-budget.json` & `getBudgetMap()` |
| **EPG-1A** | `task/epg-s1a-xmltv-parser-and-catalog-v2` | Automated | `CatalogCacheDb` v2, `CatalogUrlVault` fail-closed probe, M3U `x-tvg-url`/`tvg-shift`, hardened `XmltvStreamParser` |
| **EPG-1B** | `task/epg-s1b-epg-db-matcher-and-coordinator` | Automated | Isolated `EpgCacheDb` (`idx_epg_channel_map_pk`, ordered vacuum reclaim), 4-tier matcher, `EpgSyncCoordinator`, non-blocking bridge & `epgDbBytes` |
| **EPG-2A** | `task/epg-s2a-now-next-ui-and-settings` | Automated | Unified `epg-service`/`epg-store`, Channels/Player Now/Next, `/settings/epg-sources`, Bar #8, `docs/epg-self-host-guide.md` |
| **EPG-2B** | `task/epg-s2b-e2e-script-and-r8-verification` | Automated | `scripts/e2e_firetv.py` budget checks, `scripts/test_e2e_firetv.py`, and `:app:assembleRelease` R8 audit |
| **EPG-2C** | *(manual hardware gate)* | `needs-human` | Physical 1 GB Fire TV Stick Lite (`AFTSS`) soak & PSS/jank/preemption/trim sign-off blocking `EPG-3` |
| **EPG-3** | `task/epg-s3-windowed-2d-guide` | Automated (post-2C) | Root-stack windowed 2D `/guide` grid, JioTV cache-only batch read & pressure-tier degradation |
| **EPG-4** | `task/epg-s4-manual-mapping-and-discovery` | Automated (Optional) | Manual Tier-0 mapping/offset modal, bounded live program search, Home Hero EPG & `README.md` |

---

## 9. Verified Adjacent Hazards & Installed Skills Audit

- **Hazard 1 (Fixed in EPG-0):** [TvMemoryModule.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/TvMemoryModule.kt#L625) calls `pruneAndEnforceSizeCap(0L)`, deleting all user playlists despite [memory-inspector.tsx](../app/settings/memory-inspector.tsx#L421) promising playlists stay safe.
- **Hazard 2 (Fixed in EPG-0):** [CatalogCacheDb.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogCacheDb.kt#L380) uses `CONFLICT_REPLACE`, firing `ON DELETE CASCADE` on every `syncPlaylist()` (including `304`/`500`).
- **Hazard 3 (Fixed in EPG-0):** [CatalogSyncCoordinator.kt](../modules/tv-memory/android/src/main/java/com/ashuchan/tvmemory/CatalogSyncCoordinator.kt#L54-L59) uses `instanceFollowRedirects = true`, incomplete IP checks, and uncapped gzip/`deflate`.
- **Baseline note:** `tv_static_audit.py . --strict` on `main` currently reports `0 Blockers / 4 pre-existing Majors` on `channels.tsx` (dynamic `removeClippedSubviews`), so PR gates check `--paths <changed files>` for `0 Blockers / 0 new Majors`.
- **Skills audit:** Existing repo/plugin skills (`native-modules-and-new-architecture`, `react-native-best-practices`, `bitmap-memory-analyzer`, `android-profiler`, `r8-analyzer`, `android-tv-ux`) cover every requirement — no external skills need installation.
