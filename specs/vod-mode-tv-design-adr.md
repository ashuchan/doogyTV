# VOD & Live Torrent Mode for doggyTV — Unified Architecture ADR & TV-First 10-Foot UX Spec (v3)

**Audience:** Engineering team, fresh-context reviewers, and maintainer reviewing/implementing Stremio-compatible VOD Mode.
**Status:** **APPROVED & SIGNED OFF** — Fresh-Context Design Review Pass 3 (0 Blockers, 0 Majors, 0 Minors, 4 non-blocking implementation nits; v3 decisions locked on `feat/stremio-vod-mode`).
**Primary Artifact:** Local Markdown ADR & TV UX Spec (saved alongside [`jiotv-mode-tv-design-adr.md`](./jiotv-mode-tv-design-adr.md)).
**Target Codebase:** `/home/antigravity/ashuchan/doogyTV` (`LICENSE:1-23` MIT; React Native `0.76.9`, Expo SDK `52.0.36`, New Architecture / Fabric enabled, `expo-router ~4.0.17`, `expo-image ~2.0.6`, `expo-av ~15.0.2`, Kotlin `1.9.25`, `minSdk 24`, `compileSdk 35`, `targetSdk 34`, NDK `26.1.10909125`, Media3 `1.5.1` in `modules/jiotv-player/`).
**Target Devices:** Amazon Fire TV Stick Lite / 4K (**1–1.5 GB RAM, 8 GB eMMC, 32-bit `armeabi-v7a`, Fire OS 7 / API 28**), Android TV / Google TV (API 24–35), Android phones/tablets, and Expo Web (RAM-only fallback).

---

## Executive Summary

Add an opt-in **VOD & Live Torrent Mode** (`activeSource = "vod"`) built on the **Stremio Addon Protocol v3** by registering a lazily initialized native Expo module (`com.ashuchan.vod.VodModule`) alongside `JioTVModule` inside the existing single Gradle module (`modules/jiotv-player/expo-module.config.json`). When VOD Mode is disabled, boot latency and memory overhead stay at **0 ms / 0 KB**, and existing IPTV (M3U), JioTV Mode, 5-tab navigation, and `sidebar-nav-*` contracts remain unchanged.

Default Phase 1–2 builds stay **100% MIT-clean** with **0 KB new `.so` libraries** by pairing **Direct HTTPS / Debrid playback** (Phase 1) with a **TorrServer RAM ring-buffer REST backend** (Phase 2 — zero eMMC flash writes on 8 GB Fire TV Sticks), reserving an embedded `libtorrent4j` engine strictly for an opt-in Phase 3 out-of-process `:torrent` Service gated to `>= 2 GiB` non-low-RAM devices. All sensitive data — addon manifest URLs with path-embedded Debrid API keys, LAN TorrServer credentials, and resolved stream URLs — stays strictly inside Kotlin (`VodSecretVault` AES-256-GCM + opaque `vod_tkt_<32hex>` tickets). A single shared Media3 `1.5.1` `ExoPlayer`, a single-instance `20 MiB` low-RAM `AdaptiveModeLoadControl` (`prioritizeTimeOverSizeThresholds = false`, `backBuffer = 0`), zero-second-DNS-lookup SSRF pinning, and a persisted `VodCrashFence` protect 1 GB Fire TV Sticks with no OTA updates.

---

## What / Why / How

### What We Are Building
- **Stremio Addon Protocol v3 Client (Zero Hardcoded Scrapers):** User-configured `manifest.json` URLs supplying `catalog` (Latest/Trending rails + genre/type browsing), `meta` (movie/series seasons & episodes), `stream` (direct HTTPS/HLS/MKV/MP4 + BitTorrent `infoHash`), and `subtitles`. Zero auto-installed addons; optional explicit user-confirmed Cinemeta metadata-only helper button on empty onboarding.
- **Pluggable Transport Ladder:** Phase 1 `DirectHttpEngine` (HTTPS/Debrid) → Phase 2 `TorrServerEngine` (pinned LAN/local RAM ring-buffer, `0 KB` `.so`) → Phase 3 opt-in `-PdoggyStandaloneTorrent=true` isolated `:torrent` Service (`>= 2 GiB` non-low-RAM, POSIX I/O, 16 KB ELF).
- **Unified Media3 `1.5.1` VOD Player:** Reuses `JioTVPlaybackController` + upgraded `JioTVPlayerView` (`FrameLayout` → `AspectRatioFrameLayout` + `SurfaceView` + non-focusable HDR-safe `SubtitleView`), delegating `OffsettingTextRenderer`, `SubtitleSanitizer` + `ScopedSubtitleFileDataSource`, `DecoderCapabilityProbe`, `PlaybackLeaseGate`, and `400ms` debounced seeking.
- **10-Foot TV + Mobile/Web UX:** Preserves all 5 tabs (`index`, `channels`, `search`, `favorites`, `settings`), adds 1 stack route (`app/vod-detail.tsx`), upgrades `TVTabSidebar` to a zero-OTP-trap 1/2/3-mode switcher, adds `<MobileModeHeader />` for `!isTV` mobile/narrow-web, and keeps `vod-adapter.web.ts` strictly RAM-only with zero `corsproxy.io` usage.

### Why This Architecture
- **No OTA Hotfixes:** `AndroidManifest.xml:24` sets `expo.modules.updates.ENABLED="false"`. Poison addons, bad MKVs, or codec crashes require persisted `VodCrashFence` quarantine + Settings Safe Mode recovery isolated from IPTV/JioTV.
- **Fire TV Stick Lite Physics (1 GB RAM / 8 GB eMMC / 32-bit `armeabi-v7a`):** Embedding `libtorrent4j` in the default APK adds ~24–40 MB uncompressed `.so` across 4 ABIs (`expo.useLegacyPackaging=false`), risks `mmap` VA exhaustion / eMMC wear / `ENOSPC`, and fights Android's Low Memory Killer. TorrServer RAM ring-buffering + `20 MiB` Media3 buffer + `cachePolicy="disk"` posters keeps peak memory within realistic `dumpsys meminfo TOTAL PSS` budgets.
- **Zero-Secret JS Boundary:** Stremio Debrid addons embed long-lived API keys inside URL path segments (not query params), bypassing `utils/m3u-parser.ts:64-79` `canUseCorsProxy()`. Keeping clipboard import, vault storage, HTTP fetching, and stream tickets inside Kotlin eliminates credential leaks to AsyncStorage, React DevTools, ErrorBoundary, or `corsproxy.io`.
- **Media3 `1.5.1` API Accuracy:** Default Media3 `1.5.1` transcodes subtitles at extraction time into `application/x-media3-cues` (bypassing deprecated `SubtitleDecoderFactory`), `TextRenderer` is `final`, and `DefaultLoadControl` tracks per-`PlayerId` state internally. Delegating `OffsettingTextRenderer` + a single-instance `AdaptiveModeLoadControl` avoids silent no-ops and `NullPointerException`s.

### How It Fits Together

```mermaid
flowchart TB
  subgraph JS["React Native 0.76.9 / Expo 52 (Zero Raw Addon URLs or Stream Secrets in JS)"]
    INTENT["app/+native-intent.tsx (Blocks external /vod-detail, vod:, stremio:, magnet:)"]
    NAV["TVTabSidebar (1/2/3-mode) + MobileModeHeader (Tabs header)"]
    TABS["5 Fixed Tabs: Home / Discover / Search / Watchlist / Settings"]
    DETAIL["app/vod-detail.tsx + VodStreamPickerModal (TVModalContainer)"]
    HANDOFF["vod-session-handoff.ts (RAM-only vodNonce + streamTicketId)"]
    PLAYER["app/player.tsx (Unified TV HUD, 400ms Seek Debounce, Sub/Audio Drawers)"]
    LEASE["PlaybackLeaseGate (4 Owners: intro, channels-preview, expo-av, Media3)"]
    WEB["vod-adapter.web.ts (Direct HTTPS, RAM-only, ZERO corsproxy.io)"]
  end

  subgraph Native["modules/jiotv-player (Single Gradle Module, Media3 1.5.1, 0 New .so Ph 1-2)"]
    VMOD["VodModule (lazy ensureVodInitialized, explicit addAddonFromClipboard)"]
    VAULT["VodSecretVault (AES-256-GCM doggytv_vod_vault_v1, noBackupFilesDir)"]
    TICKET["VodStreamTicketStore (RAM-only 15m TTL, vod_tkt_<32hex>)"]
    VDB["VodCacheDb (SQLite WAL, db+wal <= 20 MB, rawQuery PRAGMAs, vod_runtime_kv)"]
    FENCE["VodCrashFence (AtomicFile quarantined + armedAtEpochMs 120s, BG + 15s disarm)"]
    STREMIO["StremioAddonClient (JsonReader, RFC 3986 %20, object resources, idPrefixes)"]
    TORR["TorrServerEngine (Ph 2, id==fileIdx+1, preload, async drop+rem)"]
    SUBSAN["SubtitleSanitizer (BOM/UTF-8/CP1252, O(n) stripper) + ScopedSubtitleFileDataSource"]
    HTTP["HttpPolicyDataSource (Zero-2nd-DNS-Lookup, 6 profiles, Range 206/200/416)"]
    PROBE["DecoderCapabilityProbe (API 29+ HW / API 24-28 SW-denylist + AudioCapabilities)"]
    CTRL["JioTVPlaybackController (PlaybackMode + shared gen + stopPlaybackBlocking)"]
    LOAD["AdaptiveModeLoadControl (Single Instance, 1 Allocator, prioritizeTimeOverSize=false)"]
    RFAC["DoggyRenderersFactory + Delegating OffsettingTextRenderer"]
    VIEW["JioTVPlayerView (FrameLayout -> AspectRatioFrameLayout + SurfaceView + SubtitleView)"]
    KEYS["MainActivity + JioTVKeyBridge (shouldClaimSeek + 120ms ForwardingPlayer dedupe)"]
  end

  INTENT --> TABS
  NAV --> TABS --> DETAIL --> HANDOFF --> PLAYER --> LEASE
  TABS & DETAIL & PLAYER -->|".android.ts"| VMOD
  TABS & DETAIL -.->|".web.ts"| WEB
  PLAYER -->|".android.ts"| VIEW
  VMOD --> VAULT & TICKET & VDB & FENCE & STREMIO & TORR & SUBSAN & PROBE & CTRL
  STREMIO & TORR & SUBSAN --> HTTP
  CTRL --> LOAD & RFAC & HTTP & SUBSAN & VIEW
  KEYS --> CTRL & PLAYER
```

```mermaid
sequenceDiagram
  participant User as TV Remote / Mobile UI
  participant Detail as app/vod-detail.tsx
  participant Handoff as vod-session-handoff.ts
  participant Lease as PlaybackLeaseGate
  participant Player as app/player.tsx
  participant VMod as VodModule (Kotlin)
  participant Ctrl as JioTVPlaybackController
  participant Http as HttpPolicyDataSource
  participant Sub as ScopedSubtitleFileDataSource

  User->>Detail: Open title & choose Streams
  Detail->>VMod: getStreams(type, id)
  Note over VMod: Validate dual regexes (type, id)
  VMod->>Http: Parallel HTTPS GET /stream/{type}/{id}.json (JsonReader caps)
  VMod->>VMod: Rank via DecoderCapabilityProbe + mint vod_tkt_<32hex> (15m TTL)
  VMod-->>Detail: Sanitized VodStreamSummary[] (ZERO raw URLs/keys)

  User->>Detail: Select stream
  Detail->>Handoff: createVodPlaybackHandoff(streamTicketId, meta, resumeMs)
  Handoff-->>Detail: single-use RAM-only vodNonce
  Detail->>Player: router.push(/player?vodNonce=...)
  Player->>Handoff: consumeVodPlaybackHandoff(vodNonce)
  Player->>Lease: acquireLease("native-media3")
  Note over Lease: Awaits prior expo-av unloadAsync + Image.clearMemoryCache (low-RAM)
  Player->>VMod: playStreamTicket(streamTicketId, startPositionMs)
  VMod->>Ctrl: stopPlaybackBlocking(1500ms) [MainLooper fast-path]
  VMod->>VMod: Arm VodCrashFence (AtomicFile vod_crash_fence.json)
  opt External subtitle selected (on-demand ONLY)
    VMod->>Http: Download single subtitle (<= 2 MB, Accept-Encoding: identity)
    VMod->>Sub: SubtitleSanitizer -> cacheDir/vod_subs/<sha256>.(srt|vtt|ass)
  end
  Ctrl->>Http: Prepare video/manifest (zero 2nd DNS lookup; post-header readTimeout reset)
  Ctrl->>Sub: MergingMediaSource + SingleSampleMediaSource (canonical vod_subs/ only)
  Note over Ctrl: OnActivityEntersBackground (post-pause) OR 15s rendered dwell disarms VodCrashFence
  User->>Player: Press Back / Exit
  Player->>VMod: saveWatchState(mediaKey, posMs, durMs, completed>=90%)
  Player->>VMod: stopPlaybackBlocking(1500ms)
  VMod->>Ctrl: Stop ExoPlayer, clear cues, disarm VodCrashFence, async TorrServer drop+rem
```

---

## Best-of-3 Debate Summary & Options Matrices

Three independent fresh-context Architect agents (*Pragmatic & Minimal*, *Scalable & Extensible*, *Risk & Operations-First*) evaluated the problem and converged on **TorrServer-first (0 `.so` default)**, **native Keystore secret custody**, and **single shared Media3 `1.5.1` playback**, resolving 8 key disagreements:

### Table A: System Architecture Comparison Matrix

| Criterion | Option A: Pragmatic & Minimal | Option B: Scalable & Extensible | Option C: Risk & Operations-First | **Approved Hybrid (ADR v3)** |
| :--- | :--- | :--- | :--- | :--- |
| **Gradle / Expo Topology** | Merge into `JioTVModule` | Split into 3 local Gradle modules | 2 Expo modules (`JioTVModule` + `VodModule`) in 1 Gradle module | **Option C:** Single Gradle module, separate lazy `VodModule` (`0 ms` boot cost, zero autolinking churn) |
| **Catalog / Progress Storage** | Bounded AsyncStorage (~47 KB) | Native SQLite WAL (`25 MB`) + sync outbox | Native SQLite WAL (`20 MB`, `< 4 KB` prefs) | **B+C:** Native `VodCacheDb` (`db + wal <= 20 MB`, `rawQuery` PRAGMAs, `vod_runtime_kv`, zero secrets) + `< 4 KB` AsyncStorage |
| **HTTP / DNS-Rebinding Closure** | `HttpURLConnection` profiles | `HttpURLConnection` profiles | OkHttp `4.12.0` in Ph 1 *(risks `expo-av` OkHttp `3.14.9` clash)* | **Phase 0-Gated Zero-2nd-DNS:** Primary `OkHttp 4.x` + `PolicyValidatingDns` if Ph 0 confirms `expo-av` coexistence; else IP-literal URL + `Host` + `SniPinningSslSocketFactory` + `HostnameVerifier` until Ph 4 |
| **Addon URL Entry on TV** | Ephemeral plaintext LAN HTTP QR | Ephemeral plaintext LAN HTTP QR | Ephemeral plaintext LAN HTTP QR + lockout | **Enforces JioTV ADR `:271`:** No plaintext LAN HTTP server in v1 (protects Debrid keys); native explicit-click `addAddonFromClipboard()` + `FLAG_SECURE` remote-app paste |
| **Torrent Engine Path** | Direct + TorrServer (SPI) | Direct + TorrServer + in-process `fallocate` opt-in | Direct + TorrServer Ph 1–2; `:torrent` out-of-process (`>= 2 GB`) Ph 3 | **Option C:** Direct (Ph 1) → TorrServer (Ph 2, `0 KB` `.so`) → opt-in `-PdoggyStandaloneTorrent=true` `:torrent` (`>= 2 GiB`, POSIX I/O, 16 KB ELF) Ph 3 |
| **Audio Codecs & MIT License** | Platform `MediaCodec` only | Opt-in LGPL FFmpeg | Strict MIT default | **Strict MIT default (`0 KB` FFmpeg `.so`)** + `DecoderCapabilityProbe` ranking + `VOD_UNSUPPORTED_AUDIO_CODEC` UX + opt-in `-PdoggyFfmpegAudio=true` excluded from CI/MIT |
| **No-OTA Crash Protection** | `SharedPrefs` counter | `AtomicFile` 2-in-120s | Disk `VodCrashFence` + Safe Mode | **Disk `VodCrashFence`** (`quarantined: Boolean`, `armedAtEpochMs` 120s API 24–29 window, BG & 15s-dwell disarm) + Settings `vod-reset-quarantine` |

### Table B: TV-First 10-Foot VOD UX Comparison Matrix

| Dimension | P1: New 6th Tab / Modal Stack | P2: Cycle-All Source Pill | P3: 5-Tab Semantic Remap + Segmented Rail | **Selected Design (ADR v3)** |
| :--- | :--- | :--- | :--- | :--- |
| **Mode Switcher & OTP Safety** | Breaks 5-tab layout & tests | Cycle hits logged-out JioTV OTP modal (blocks VOD!) | 1 hidden / 2 legacy toggle / 3 Left-Right segmented `[IPTV \| JioTV \| VOD]` | **Adaptive 1/2/3-mode `TVTabSidebar` (zero OTP trap; preserves 2-mode tests) + `<MobileModeHeader />`** |
| **Addon Onboarding** | Free-text typing on TV keyboard | Auto-read clipboard on mount (toast/privacy leak) | Explicit button-press native `addAddonFromClipboard()` + keyboard fallback | **Explicit click MainLooper `addAddonFromClipboard()` + `FLAG_SECURE` `TextInput`** |
| **Overlay & Focus Isolation** | RN `<Modal>` breaks key bridge | Global `Space` breaks tests | `TVModalContainer` (`topScope`), `spaceTriggersPlayPause` option | **Zero RN `<Modal>`, LIFO `topScope`, `48×27dp` overscan, `14dp` floor** |

---

## Locked Technical Specification

### §5.1 Module Layout, Shared Playback Isolation, `AdaptiveModeLoadControl`, `VodCrashFence` & `DecoderCapabilityProbe`

1. **Single Gradle Module (`modules/jiotv-player/`), Two Expo Modules:**
   - Register `"com.ashuchan.vod.VodModule"` alongside `"com.ashuchan.jiotv.JioTVModule"` in `modules/jiotv-player/expo-module.config.json`:
     ```json
     {
       "platforms": ["android"],
       "android": {
         "modules": [
           "com.ashuchan.jiotv.JioTVModule",
           "com.ashuchan.vod.VodModule"
         ]
       }
     }
     ```
   - Autolinked via `useExpoModules()` (`android/settings.gradle:35`) with zero `MainApplication.kt` edits in Phases 1–2 and `0 KB` new `.so` binaries.
   - Strictly lazy `ensureVodInitialized()` behind `@Volatile` + `initLock` only when `vodEnabled == true` (**0 ms / 0 KB boot overhead when disabled**).

2. **Shared `JioTVPlaybackController` Isolation & `stopPlaybackBlocking`:**
   - Add `enum class PlaybackMode { NONE, JIOTV, VOD }` + shared `playbackGeneration: AtomicLong` under `playbackOwnerLock` so stale JioTV callbacks/stops never touch VOD (and vice versa).
   - Separate closed enums `VodErrorCode` + `VodDiagnosticsRing` (200-entry FIFO, zero raw URLs, infoHashes, or secrets). Route `onPlayerError` strictly by active `PlaybackMode`.
   - Mode switches clear audio/text track overrides, disable text in `JIOTV`, reset `subtitleOffsetUs = 0L`, clear `SubtitleView` cues, and enforce `Player.REPEAT_MODE_OFF`.
   - `stopPlaybackBlocking(timeoutMs: Long = 1_500L): Boolean`: includes an explicit MainLooper fast-path (`if (Looper.myLooper() == Looper.getMainLooper()) { stopPlaybackOnMain(); return true }` — zero deadlock), otherwise posts to `Handler(Looper.getMainLooper())` awaiting `CountDownLatch(1)` (restoring thread interrupt status on `InterruptedException`). `releaseForExpoAvHandoff()` releases `ExoPlayer` on `isLowRamDevice` to free hardware `MediaCodec` pipelines.
   - `PlaybackLeaseGate` (`services/playback-lease-gate.ts`) serializes **all 4 decoder owners**:
     1. `intro` (`app/_layout.tsx:206` intro `<Video>`)
     2. `channels-preview` (`app/(tabs)/channels.tsx:1652` preview `<Video>` / JioTV preview)
     3. `player-expo-av` (`app/player.tsx:1200` IPTV M3U `<Video>`)
     4. `native-media3` (`JioTVPlaybackController` for `JIOTV` and `VOD`)
     On `isLowRamDevice`, acquiring `player-expo-av` or `native-media3` calls `Image.clearMemoryCache()` before allocating the decoder.

3. **Single-Instance `AdaptiveModeLoadControl` (Media3 `1.5.1` `LoadControl.Parameters`):**
   - Implement as a **single `LoadControl` class** (NEVER 3 separate `DefaultLoadControl` delegates, avoiding Media3 `1.5.1`'s internal `HashMap<PlayerId, PlayerLoadingState>` `NullPointerException` on mode swap).
   - Owns **one shared `DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE)`**, a `ConcurrentHashMap<PlayerId, PlayerLoadingState>`, and `@Volatile var activeProfile: BufferProfile`.
   - Calls `allocator.trim()` in `onStopped(playerId)`, `onReleased(playerId)`, and `switchProfile(newProfile)`.
   - Enforces **`prioritizeTimeOverSizeThresholds = false`** across **all 3 profiles**:

| Profile (`BufferProfile`) | Condition | `minBufferMs` | `maxBufferMs` | `playbackMs` | `afterRebufferMs` | `targetBufferBytes` | `backBufferMs` | `prioritizeTimeOverSizeThresholds` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `JIOTV_LIVE` | JioTV live streams | `4,000` | `12,000` | `1,500` | `2,500` | **`12 MiB`** (low-RAM) / **`24 MiB`** (std) | `0` (`retain=false`) | **`false`** |
| `VOD_LOW_RAM` | `isLowRamDevice \|\| totalMem <= 1600 MiB` | `10,000` | `25,000` | `2,000` | `4,000` | **`20 MiB`** | **`0`** (`retain=false`) | **`false`** |
| `VOD_STANDARD` | `> 1600 MiB` | `15,000` | `45,000` | `2,500` | `5,000` | **`48 MiB`** | `15,000` (`retain=false`) | **`false`** |

4. **`VodCrashFence` (Persisted Quarantine + Safe Mode, API 24–35):**
   - Persisted via `androidx.core.util.AtomicFile` at `noBackupFilesDir/vod_crash_fence.json`:
     ```json
     {
       "schemaVersion": 1,
       "armId": 104,
       "armed": true,
       "armedAtEpochMs": 1735490000000,
       "countedByHandler": false,
       "recentCrashTimestampsMs": [1735489940000],
       "quarantined": false
     }
     ```
   - Armed before VOD resolution/prepare (`@Volatile isVodFenceArmed = true`); disarmed on:
     1. clean `stopPlaybackBlocking()`,
     2. **`OnActivityEntersBackground` immediately after pausing playback** (funnelled through one idempotent controller helper per `[Nit-4]`), AND
     3. **15s continuous rendered playback dwell** after `onRenderedFirstFrame()`.
   - Chained `Thread.UncaughtExceptionHandler` gated strictly on `isVodFenceArmed`: wrapped in `try { recordCrashAndPersist(clockMs(), markCountedByHandler = true) } catch (_: Throwable) {} finally { previousHandler?.uncaughtException(t, e) }` so OOMs never mask delegation.
   - Cold-boot recovery (lazy inside `ensureVodInitialized()`):
     - Preserves persisted `quarantined == true`.
     - If `armed && !countedByHandler`:
       - **API 30+:** inspects `ActivityManager.getHistoricalProcessExitReasons(packageName, 0, 5)` (`REASON_CRASH` / `REASON_CRASH_NATIVE`).
       - **API 24–29 (Fire OS 7 = API 28):** appends **`armedAtEpochMs`** (NEVER `System.currentTimeMillis()`) and prunes outside the rolling `120_000 ms` (`120s`) window relative to `armedAtEpochMs` so two power-unplugs days apart never falsely trip quarantine.
     - Trips `quarantined = true` when `>= 2` crashes occur within `120s`, recording `VOD_QUARANTINE_TRIP` in `VodDiagnosticsRing` while leaving IPTV/JioTV 100% operational.
   - Recovery hooks: `VodModule.resetQuarantine()`, `VodModule.enterSafeModeDisableAllAddons()` (disables addons in vault while preserving watchlist/watch state), and conditional `vod-reset-quarantine` row in `app/(tabs)/settings.tsx`.

5. **`DecoderCapabilityProbe` & MIT/GPL Audio Decoder Boundary:**
   - Queries `MediaCodecList(MediaCodecList.REGULAR_CODECS)` decoders; gates `MediaCodecInfo.isHardwareAccelerated()` behind `Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q` (`isHardwareAccelerated && !isSoftwareOnly`), and on API 24–28 excludes `OMX.google.`, `c2.android.`, and `OMX.ffmpeg.`. Validates `videoCapabilities.isSizeSupported(w, h)` for 1080p/4K across `video/avc`, `video/hevc`, `video/av01`, `video/dolby-vision`.
   - Probes audio via non-deprecated Media3 `1.5.1` `AudioCapabilities.getCapabilities(context, AudioAttributes.DEFAULT, null)`.
   - **MIT/GPL Boundary:** Default MIT builds (`LICENSE:1-23`) ship **0 KB GPL/FFmpeg `.so` audio decoders** (platform `MediaCodec` + HDMI passthrough only). Probe ranks/badges compatible streams in `VodStreamPickerModal` and auto-prefers a supported audio track on multi-track MKVs. When no audio track is decodable, emits typed `VOD_UNSUPPORTED_AUDIO_CODEC` ("Switch Audio Track" / "Pick Another Stream"). Any future software audio decoder is gated behind LGPLv2.1 compliance review or opt-in non-MIT `-PdoggyFfmpegAudio=true` (default `false`, hard-asserted `false` in CI/MIT releases).

---

### §5.2 Media3 `1.5.1` Subtitles, `ScopedSubtitleFileDataSource`, `JioTVPlayerView` & Telemetry

1. **Delegating `OffsettingTextRenderer` + `DoggyRenderersFactory`:**
   - `DoggyRenderersFactory` (`setEnableDecoderFallback(true)`) wraps Media3's **`final TextRenderer`** via Kotlin delegation: `class OffsettingTextRenderer(private val delegate: TextRenderer, private val offsetUsProvider: () -> Long) : Renderer by delegate` (NEVER subclassing `final TextRenderer`).
   - Shifts `render(positionUs, elapsed)`, `resetPosition(positionUs)`, `enable(..., positionUs, ..., startPositionUs, offsetUs, ...)`, AND `replaceStream(..., startPositionUs, offsetUs, ...)` by `-subtitleOffsetUs` (`coerceAtLeast(0L)`, clamped `[-10s, +10s]`), keeping Media3's period timeline `offsetUs` untouched (`[Nit-3]`).
   - Resets `subtitleOffsetUs = 0L` deterministically on subtitle track switch; backward timeline shifts (`newOffsetUs > prevOffsetUs`) trigger a lightweight `player.seekTo(player.currentPosition)` on MainLooper.

2. **Capability-Separated MediaSource, On-Demand External Subtitles & `SubtitleSanitizer`:**
   - Video/manifest `DefaultMediaSourceFactory` uses **strictly `HttpPolicyDataSource.Factory`** (zero local file capability).
   - External addon subtitle lists (`<= 50/addon`) are downloaded **strictly on-demand** on user selection or single preferred-language auto-match (`STREMIO_SUBTITLE`, `<= 2 MB`, `Accept-Encoding: identity`), never eagerly all 50 on start.
   - `SubtitleSanitizer`: deterministic decode order (`BOM UTF-8/UTF-16LE/UTF-16BE` → strict `UTF-8 REPORT` → `Windows-1252` → `\n`-normalized UTF-8), `O(n)` single-pass HTML tag stripper preserving `-->` cue arrows, strict MIME mapping (`application/x-subrip`, `text/vtt`, `text/x-ssa`), written atomically to `context.cacheDir/vod_subs/<sha256>.(srt|vtt|ass)` (LRU `<= 8 MB`).
   - Attached via `MergingMediaSource(primaryVideoSource, SingleSampleMediaSource)` backed strictly by **`ScopedSubtitleFileDataSource`** (canonical file parent == `canonicalSubsDir`, `isFile`, `<= 2 MiB`, rejects symlinks/`..`/non-`file` schemes), re-preparing at `savedPositionMs`.
   - Embedded text tracks switch live via `TrackSelectionOverride` with bounds checks (`groupIndex`/`trackIndex`) + `"off"` via `setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)` cleared on media-item change.

3. **`JioTVPlayerView` Upgrade & Progress Telemetry:**
   - Removes manual `surfaceView.layout(0, 0, r - l, b - t)` in `JioTVPlayerView.kt:85` (retains `shouldUseAndroidLayout = true`).
   - Hosts a single non-focusable root `FrameLayout` containing `AspectRatioFrameLayout` (`onVideoSizeChanged` `(w * pixelWidthHeightRatio) / h` guarded `w > 0 && h > 0`; `resizeMode` `"contain"`/`"cover"`/`"stretch"`) wrapping `SurfaceView`, overlaid by non-focusable `SubtitleView` (`applyEmbeddedStyles=false`, `applyEmbeddedFontSizes=false`, HDR-safe `CaptionStyleCompat` `#E6E2DC` on `#B312131C`, `bottomPaddingFraction=0.08f`, cleared via `setCues(emptyList())` on detach/inactive/mode switch).
   - Registers **`"onPlaybackProgress"`** in `JioTVModule.kt:359` `View(JioTVPlayerView::class) { Events(...) }`; updates `JioTVPlayerViewProps` (`modules/jiotv-player/src/types.ts:85-99`) with `"stretch"` and `onPlaybackProgress`; emits `textTracks` + rich `audioTracks` in `onTrackInfo`.
   - Runs a `750ms` MainLooper `Handler` ticker ONLY while `VOD && isPlaying` — unconditionally cancelled on pause, stop, `STATE_IDLE`/`STATE_ENDED`, `OnActivityEntersBackground`, `onDetachedFromWindow`/`surfaceDestroyed`, and mode switch.

---

### §5.3 Zero-Second-DNS-Lookup `HttpPolicyDataSource` & Transport Profiles

- **Removes `PinnedAddressSslSocketFactory`-only anti-pattern:** AOSP `HttpsURLConnectionImpl` (`RealConnection.connect()`) runs a second DNS lookup + raw TCP connect *before* invoking `sslSocketFactory.createSocket()`.
- **Phase 0 Spike Locks Phase 1 Transport** (verified on Fire OS 7 / API 28 + API 34/35):
  - **Primary (Preferred if Phase 0 confirms `OkHttp 4.x` + `expo-av ~15.0.2` coexistence):** `OkHttp 4.x` + `PolicyValidatingDns` (`followRedirects(false)`, `followSslRedirects(false)`).
  - **Fallback (if `expo-av` OkHttp `3.14.9` conflict occurs):** IP-literal URL pinning (`URL("${scheme}://${ipLiteral}:${port}${rawPathAndQuery}")` using pre-validated `InetAddress`, bracketed `[${ipLiteral}]` for IPv6, explicit `Host` omitting default `:443`/`:80`, `SniPinningSslSocketFactory(originalHost)` attaching `SNIHostName(originalHost)` **only** when `originalHost` is a DNS hostname per `[Nit-1]`, `HostnameVerifier` verifying `originalHost`, and resolving relative `Location` redirects strictly against `originalUri`) for **both** HTTPS and HTTP LAN hostnames in Phases 1–3; Phase 4 retires `expo-av` and converges on `OkHttp 4.12.0` + `PolicyValidatingDns`.
- **6 Immutable Profiles:**

| Profile | Scheme & Ports | `(openBudgetMs, connectMs, readMs)` | Max Body | Redirects |
| :--- | :--- | :--- | :--- | :---: |
| `JIO_STRICT` | `https`, `{443}` | `(5s, 5s, 5s)` | Existing Jio caps | `5` |
| `STREMIO_ADDON_META` | `https`, `{443, 1024..65535}` | `(8s, 5s, 8s)` | `2 MB` / `4 MB` catalog | `3` |
| `STREMIO_SUBTITLE` | `https`, `{443, 1024..65535}` | `(8s, 5s, 8s)` | `2 MB` | `3` |
| `VOD_DIRECT_MEDIA` | `https`, `{443, 1024..65535}` | `(15s, 10s, 20s)` | Unbounded (`null`) | `5` |
| `TORRSERVER_PINNED_LAN` | Private LAN `http` or `https`, `{pinnedPort}` | `(20s, 5s, 30s)` | `512 KB` JSON / unbounded `/stream` | `0` off-host |
| `LOOPBACK_TORRENT` (Ph 3) | `http://127.0.0.1:{boundIpcPort}` | `(15s, 2s, 25s)` | Unbounded (`null`) | `0` |

- **Transport Invariants:** Decoupled timeouts with explicit post-header **`conn.readTimeout = readMs`** reset; `Accept-Encoding: identity` on media/Range/subtitles; HTTP `206` `Content-Range` start check, HTTP `200`-on-Range interruptible `skipFully`, HTTP `416` → `POSITION_OUT_OF_RANGE`; hop-0 `initialOrigin = (scheme, host, effectivePort)` stripping `Authorization`, `Cookie`, `Proxy-Authorization`, `Referer`, and `Origin` cross-origin; strict `behaviorHints.proxyHeaders.request` validation (`VOD_DIRECT_MEDIA` HTTPS hop-0 only, allowlist `{User-Agent, Referer, Origin, Authorization}`, reject `[\r\n\u0000-\u001F\u007F]`, `<= 1024 B`, no case-insensitive duplicates, forbid hop-by-hop headers & `Cookie`).
- **`TORRSERVER_PINNED_LAN` Hardening:** Cleartext `http://` strictly restricted to private LAN/loopback/ULA/CGNAT addresses (**public IPs/hosts MUST use `https://`**); blocks `0.0.0.0/8`, `169.254.0.0/16`, `224.0.0.0/4`, `240.0.0.0/4`, `::`, `fe80::/10`, `ff00::/8`, scoped IPv6, IPv4-mapped equivalents; literal IPv4/IPv6 validated numerically without DNS; explicit UI security warning when pairing Basic Auth over cleartext `http://`.

---

### §5.4 Stremio Addon Protocol v3 Client & `TorrServerEngine` (Phase 2)

- **`StremioAddonClient`:**
  - Custom RFC 3986 `%20` path-segment encoder (never `URLEncoder` `+`).
  - Parses both string (`"stream"`) and object (`{ name, types, idPrefixes }`) `manifest.resources`.
  - Excludes `catalog.extra[].isRequired == true` catalogs from VOD Home rails; routes `meta`/`stream`/`subtitles` by `idPrefixes`.
  - Uses streaming `android.util.JsonReader` (no multi-MB `JSONObject` DOM spikes on 32-bit 1 GB ART) with hard caps: `<= 100` catalog items/page, `<= 100` streams/addon, `<= 50` subs/addon, `<= 2,000` episodes/series.
  - Manual-paste-only `stremio://` → `https://` normalization (never registered as an OS intent-filter).
  - Zero hardcoded scrapers or auto-installed addons; empty screen offers primary `[Add Addon URL]` + optional unchecked user-confirmed `"Add Official Cinemeta Metadata (posters & episodes only — no streams)"`.
- **`TorrServerEngine` (Phase 2):**
  - `POST /torrents` (`save_to_db: false`), `20s` cancellable BEP 9 poll.
  - Explicit 0-based `fileIdx` → 1-based `file_stats[].id`: `file_stats.firstOrNull { it.id == idx + 1 } ?: fileStats.getOrNull(idx)` with `behaviorHints.filename` fallback and largest non-sample video selection when omitted.
  - `?preload` head+tail warm-up before `?play` HTTP Range playback.
  - Async `Dispatchers.IO` `drop`+`rem`, clearing `vod_runtime_kv["lastActiveTorrentHash"]` **ONLY** on HTTP `200`; lazy cold-start orphan sweep inside `ensureVodInitialized()` ONLY when `vodEnabled == true`.

---

### §5.5 Vault Custody, Native Clipboard, `VodCacheDb` & Deep-Link Gate

- **`VodSecretVault` & `VodStreamTicketStore`:** AES-256-GCM (`doggytv_vod_vault_v1`, `noBackupFilesDir/vod_secret_vault.bin`, 12B IV, 128-bit tag, AAD, `AtomicFile`, fail-closed) + RAM-only `VodStreamTicketStore` (15m TTL, `^vod_tkt_[0-9a-f]{32}$`).
- **Native Clipboard Import:** `VodModule.addAddonFromClipboard(clearAfterImport = true)` runs **strictly on explicit user button press** (never auto-read on modal mount), reads `ClipboardManager` safely on MainLooper (`SecurityException`/null → `VOD_CLIPBOARD_EMPTY`), saves into `VodSecretVault`, clears clip (`clearPrimaryClip()` on API 28+), returns sanitized summary only. Hardened `FLAG_SECURE` `TextInput` fallback (`autoComplete="off"`, `autoCorrect={false}`, `importantForAutofill="no"`, `disableFullscreenUI={true}`, DPAD escape, immediate React state wipe).
- **`VodCacheDb` (`noBackupFilesDir/vod_cache.db`):** Pre-DDL `INCREMENTAL` WAL, combined **`dbFile.length() + walFile.length() <= 20 MB`**; all result-returning PRAGMAs (`journal_size_limit = 4194304`, `wal_checkpoint(TRUNCATE)`, `incremental_vacuum(64)`, `auto_vacuum`) executed via **`db.rawQuery(...).use { it.moveToFirst() }`** (also retrofitting `JioTVCacheDb.kt:394`). Six strictly non-secret tables: `vod_addons` (no URLs/tokens), `vod_catalog_cache`, `vod_meta_cache`, `vod_watch_state` (canonical `media_key`, API 24-safe `MAX(updated_epoch_ms)` Continue Watching JOIN, `bingeGroup` skips `season == 0`), `vod_watchlist`, and `vod_runtime_kv`. Persisted VOD AsyncStorage prefs `< 4 KB`.
- **`app/+native-intent.tsx` Deep-Link Gate:** Handles BOTH full scheme URLs (`doggytv://...`) AND scheme-stripped paths (`/vod-detail?...`, `/player?...`). Allows only `validatePlayerDeepLinkUrl`; rewrites `/vod-detail`, VOD player params (`vodNonce`, `streamTicketId`), `vod:`, `stremio:`, `magnet:`, and all non-allowlisted paths unconditionally to `"/"`. Internal handoff to `app/player.tsx` uses single-use RAM-only `vodNonce` (`services/vod-session-handoff.ts`).
- **Locked Dual JS + Kotlin Regexes:**
  - `type`: `^[a-z0-9_-]{1,32}$` (constrained to `^(movie|series|channel|tv)$` on Stremio catalog/detail endpoints).
  - `id`: `^[A-Za-z0-9._:-]{1,128}$` (permits `:`, explicitly rejects `..`, `/`, `\`, `?`, `#`, `%`, whitespace).
  - `streamTicketId`: `^vod_tkt_[0-9a-f]{32}$`.

---

### §5.6 Remote Control Bridge & VOD Player Controls

- **`JioTVKeyBridge` & `MainActivity.kt`:** Add owner-keyed `acquireClaimSeek`/`releaseClaimSeek`/`clearClaimSeek`/`shouldClaimSeek` + `120ms` `shouldDispatchMediaSeek`. `MainActivity.kt` consumes `KEYCODE_MEDIA_REWIND` / `KEYCODE_MEDIA_FAST_FORWARD` (`return true` on BOTH `ACTION_DOWN` and `ACTION_UP`) when `shouldClaimSeek()` is true. `ForwardingPlayer` overrides `seekBack()`/`seekForward()` with `shouldDispatchMediaSeek()` (no-op when `mode != VOD`). Call `clearClaimSeek()` inside `releaseAll()`/`OnDestroy`/`logout`.
- **`app/player.tsx` VOD Mode:** Independent of live `channel`; skips `useRecentlyWatchedStore`; `isLooping = false`; claims `seek("player-vod")`; `400ms` debounced `LEFT`/`RIGHT`/`REWIND`/`FAST_FORWARD` (`±10s/±30s`); `UP`/`DOWN` HUD; `CAPTIONS`/`AUDIO_TRACK`/`MENU` drawers; flushes `saveWatchState` (`completed >= 90%`) strictly before `stopPlaybackBlocking()`; transparently re-resolves / reopens `VodStreamPickerModal` at saved `positionMs` if 15m ticket expired.
- **`hooks/useTVRemoteControl.ts` Web Keys:** `j`/`l` seek, `k`/`K` → `onPlayPause`, `c` captions, `a` audio, and explicit **`spaceTriggersPlayPause?: boolean` (default `false`, `[Nit-4]`)** so `Space` triggers `onPlayPause` ONLY during closed-HUD fullscreen player playback and falls back to `onSelect` everywhere else (`hooks/__tests__/useTVRemoteControl.test.ts:171,176` untouched).

---

### §5.7 TV & Mobile 5-Tab UX, 3-Mode Sidebar, Web Proxy Hardening & Hygiene

- **3-Mode `TVTabSidebar` Zero-OTP-Trap State Machine:** `TVSourceMode = "iptv" | "jiotv" | "vod"`, `isAllowedScreenFocusKey` extended for `"vod"` + `clearVodFocusMemory()`:
  - `enabledModes.length === 1`: hidden.
  - `enabledModes.length === 2`: exact legacy 1-slot OK toggle (`TVTabSidebar.test.tsx:254-326` untouched; `["iptv", "vod"]` toggles with zero OTP modal).
  - `enabledModes.length === 3`: `sidebarFocusSlot === "source"` uses **Left/Right segmented focus** across `[IPTV | JioTV | VOD]` inside `192dp` usable expanded rail (`gap: 4`, `paddingHorizontal: 6`, `14dp` floor); `Right` past `VOD` collapses; `OK` activates focused segment directly (opening `JioTVLoginModal` ONLY if focused `JioTV` is selected while logged out). In `JioTVLoginModal.onCancel` (`TVTabSidebar.tsx:369-372`), preserve existing `activeSource` (`[Nit-2]`) so cancelling JioTV OTP from `"vod"` stays in `"vod"`. Collapsed badge: `"M3U"` / `"JTV"` / `"VOD"`.
- **5-Tab VOD Mapping Table (all route names & `sidebar-nav-*` testIDs preserved):**

| Tab | Preserved Route & `testID` | VOD Mode Behavior (`activeSource === "vod"`) |
| :---: | :--- | :--- |
| `0` | `index` (`sidebar-nav-index`) | **VOD Home:** Continue Watching + non-`isRequired` Addon Catalog rails |
| `1` | `channels` (`sidebar-nav-channels`) | **VOD Discover:** Movies & Series poster grid + Addon/Genre filters |
| `2` | `search` (`sidebar-nav-search`) | **VOD Search:** Mode-scoped Stremio search (`activeSource === "vod"` only) |
| `3` | `favorites` (`sidebar-nav-favorites`) | **VOD Watchlist:** Backed by `VodCacheDb.vod_watchlist` |
| `4` | `settings` (`sidebar-nav-settings`) | **Shared Settings:** VOD section + conditional `vod-reset-quarantine` appended strictly AFTER About + JioTV; disabling VOD resets `activeSource` to `"iptv"` |

- **Mobile `<MobileModeHeader />` & Safe Area:** `<Tabs screenOptions={{ headerShown: !isTV && enabledModes.length >= 2, header }} />` with `useTabSafeAreaEdges` keyed strictly on `isTV = isTVDevice() || isGoogleTV()` (`app/(tabs)/_layout.tsx:10`) across all 5 tabs (incl. `channels.tsx` and migrating `index.tsx`). Register `<Stack.Screen name="vod-detail" options={{ headerShown: false }} />` in `app/_layout.tsx`. Guard `store/jio-tv-store.ts:368` logout reset with `if (nav.activeSource === "jiotv")`.
- **Low-RAM Poster Grid:** Zero `rgb565` prop; allowlisted CDN `w342`/`small` rewrite strictly on `image.tmdb.org` & `images.metahub.space`; `126×189dp`, `allowDownscaling={true}`, `cachePolicy={isLowRam ? "disk" : "memory-disk"}`, `recyclingKey`, `transition={0}`, `windowSize={3}`, `Image.clearMemoryCache()` in `PlaybackLeaseGate`.
- **Proxy, ErrorBoundary & Manifest Hygiene:** Harden `canUseCorsProxy()` (`utils/m3u-parser.ts:64`) to reject `/manifest.json`, Debrid/secret path keywords (`realdebrid|alldebrid|torbox|premiumize|debridlink|apikey|api_key|token|auth|key=|eyJ`), `|`/`%7c`, and `>= 24`-char high-entropy segments; ban `corsproxy.io` & keep RAM-only session in `vod-adapter.web.ts`; complete `isPrivateOrLoopbackHost` (`BL-01` trailing dots, `a>=240`, `fe80::/10` `/^fe[89ab][0-9a-f]?:/`, `::`, `0:0:0:0:0:0:0:0`, `0:0:0:0:0:0:0:1`, `64:ff9b::`, `2002::`, `2001:db8::`, CGNAT, RFC1918, `169.254/16`, `127/8`, `0/8`, `fc00::/7`). Preserve all `plugins/with-jiotv.js` exports + `# BEGIN VOD_KEEP` + reject `vod`/`stremio`/`magnet`; apply `redactSensitiveUrls()` across `error.message`, `error.stack`, and `errorInfo.componentStack` in `app/error-boundary.tsx`; preserve `"manifest-no-jiotv-scheme"` in `scripts/e2e_firetv.py:619` (`test_e2e_firetv.py:293,324`) and add companion `"manifest-no-vod-schemes"`.

---

### §5.8 Phase 3 Opt-In Isolated `:torrent` Engine

- Configured via `modules/jiotv-player/android/build.gradle` boolean property `-PdoggyStandaloneTorrent=true` (default `false`, stub sourceSet when false, zero `:app` product flavor).
- Runtime hard gate: **`!isLowRamDevice && totalMem >= 2 GiB`** (`VOD_DEVICE_UNSUPPORTED_EMBEDDED_TORRENT` on `< 2 GB` sticks, guiding to Debrid or Phase 2 LAN TorrServer).
- Buffer cap: **`<= 192 MB`** in `context.cacheDir/torrent_buf/`; `StatFs` preflight requires `availableBytes >= bufferCapBytes + 300 MiB` (`VOD_INSUFFICIENT_STORAGE`); strictly POSIX `pread`/`pwrite` (`storage_mode_sparse`, **never `mmap`** on 32-bit `armeabi-v7a`).
- 16 KB ELF alignment: `-Wl,-z,max-page-size=16384` + NDK r27+ upgrade from `26.1.10909125` (`android/build.gradle:11`), CI `readelf -l` asserting `p_align >= 0x4000`.
- `MainApplication.kt`: detect process name via `Application.getProcessName()` (API 28+) + **`/proc/self/cmdline`** fallback (API 24–27); early-return in **BOTH `onCreate()` AND `onConfigurationChanged()`** when ending with `":torrent"`; make `reactNativeHost` **`by lazy`**.
- Manifest isolation: `<service android:name="com.ashuchan.vod.torrent.TorrentEngineService" android:process=":torrent" android:exported="false" android:stopWithTask="true" />` resides strictly in opt-in `src/torrentEnabled/AndroidManifest.xml`, NEVER in default `src/main/AndroidManifest.xml`; Binder IPC passes `(port, X-Doggy-Range-Token)` verified with `MessageDigest.isEqual`.

---

## Phased Delivery Roadmap & `dumpsys meminfo TOTAL PSS` Gates

| Phase | Scope | Verification & Rollback Gates |
| :--- | :--- | :--- |
| **Phase 0 (1–2 days)** | OkHttp `4.x` vs `expo-av ~15.0.2` coexistence spike on Fire OS 7 (API 28) + API 34/35 (locks zero-2nd-DNS transport); prerequisite hygiene (`canUseCorsProxy`, `isPrivateOrLoopbackHost`, `error-boundary` redaction, `app/+native-intent.tsx`, `jio-tv-store.ts:368` guard, `JioTVCacheDb.kt:394` `rawQuery` retrofit, `e2e_firetv.py` `"manifest-no-vod-schemes"`, `utils/vod-validator.ts`, `services/playback-lease-gate.ts`). | `npm run typecheck`, Jest `>= 90%`, `python -B scripts/e2e_firetv.py --manifest-only`, zero behavior change with `vodEnabled = false`. |
| **Phase 1 (Core VOD)** | `VodModule`, `VodSecretVault`, `VodCacheDb`, `VodCrashFence`, `HttpPolicyDataSource`, `StremioAddonClient`, `SubtitleSanitizer`, `ScopedSubtitleFileDataSource`, `OffsettingTextRenderer`, `AdaptiveModeLoadControl`, `DecoderCapabilityProbe`, upgraded `JioTVPlayerView`, `MainActivity` seek claim, 3-mode `TVTabSidebar`, `<MobileModeHeader />`, 5-tab VOD views + `app/vod-detail.tsx` + `VodStreamPickerModal` + VOD `app/player.tsx`, `vod-adapter.web.ts`. | `>= 90%` Jest + Kotlin/JaCoCo; `expo export -p web`; `tv_static_audit.py . --strict` `0/0/0`; **Fire TV `TOTAL PSS`: `<= 190 MB` idle VOD grid, `<= 250 MB` steady / `<= 280 MB` peak 30-min 1080p soak** (`<= 350 MB` on `>= 2 GB` / 4K); instant `vodEnabled=false` kill-switch + persisted `VodCrashFence`. |
| **Phase 2 (TorrServer LAN)** | `TorrServerEngine` (`TORRSERVER_PINNED_LAN`, private-LAN HTTP only, `id == fileIdx + 1`, `20s` BEP 9 poll, `?preload`, async `drop`+`rem`, lazy cold-start orphan sweep), TorrServer Settings modal + cleartext Basic Auth notice. | Robolectric + MockWebServer tests (`169.254/16`/`240/4`/`fe80::/10` blocks, 0→1 `fileIdx`, failed-`rem` retention); deterministic Fire TV E2E with local TorrServer + legal test seeder; `torrServerEnabled=false` rollback. |
| **Phase 3 (Opt-In `:torrent`)** | Module Gradle `-PdoggyStandaloneTorrent=true` (default `false`); NDK r27+ + `-Wl,-z,max-page-size=16384`; `MainApplication.kt` dual guard + `by lazy reactNativeHost`; `src/torrentEnabled/AndroidManifest.xml`; `!isLowRamDevice && totalMem >= 2 GiB`, `<= 192 MB` POSIX I/O + `StatFs >= cap + 300 MiB`, Binder IPC token. | Default build: `0 KB` `.so` & zero `:torrent` service; opt-in build: CI `readelf -l` `p_align >= 0x4000`, `:torrent` RSS `< 90 MB`, `< 2 GB` refusal test. |
| **Phase 4 (Consolidation)** | Migrate M3U player, preview, and intro video off `expo-av` onto Media3 `1.5.1`; remove `expo-av`; converge all HTTP profiles onto `OkHttp 4.12.0` + `PolicyValidatingDns`; enable ABI splits + R8 release gate. | Full Jest + Kotlin + Fire TV E2E suite; zero `exoplayer2` / `okhttp3:3.x` classes in dependency graph. |

### Pass 3 Sign-Off & Non-Blocking Implementation Nits
- **Pass 1 (`CHANGES_REQUESTED` — 6B / 6M / 4m):** Caught Media3 `1.5.1` `final TextRenderer` bypass, `MainActivity.kt` ↔ `MediaSession` double-seek, 5 `JioHttpDataSource` streaming/Range/header bugs, Expo Router `doggytv://vod-detail` bypass, API 28 `VodCrashFence` / `isHardwareAccelerated()` crashes, and missing clipboard + async `stopPlayback()`.
- **Pass 2 (`CHANGES_REQUESTED` — 1B / 7M / 5m):** Caught AOSP `HttpsURLConnectionImpl` 2nd DNS lookup inside `RealConnection.connect()`, `DefaultLoadControl` 3-delegate `PlayerId` NPE, 3-mode `TVTabSidebar` unauthenticated JioTV OTP trap, and restored MIT/GPL, `canUseCorsProxy`, Phase 3 `:torrent`, and `TOTAL PSS` guardrails.
- **Pass 3 (`APPROVED` — 0B / 0M / 0m / 4 Nits):** All checklist items verified. Carry these 4 nits into implementation:
  - **`[Nit-1]`** Fallback IP-literal pinning: bracket IPv6 (`[${ipLiteral}]`), omit default ports (`:443`/`:80`) in `Host`, attach `SNIHostName(originalHost)` only for DNS hostnames (not IP literals), and set `-Dsun.net.http.allowRestrictedHeaders=true` in JVM tests.
  - **`[Nit-2]`** `TVTabSidebar.tsx:369` `JioTVLoginModal.onCancel`: leave `activeSource` unchanged on cancel so cancelling JioTV OTP from `"vod"` preserves `"vod"`.
  - **`[Nit-3]`** `OffsettingTextRenderer`: keep Media3's period timeline `offsetUs` untouched while shifting `positionUs`/`startPositionUs` by `-subtitleOffsetUs` in both `enable(...)` and `replaceStream(...)`.
  - **`[Nit-4]`** `hooks/useTVRemoteControl.ts`: expose explicit `spaceTriggersPlayPause?: boolean` (default `false`) and funnel `OnActivityEntersBackground` pause + progress ticker teardown + `VodCrashFence.disarm()` through one idempotent controller helper.

---

## Verified Repository Citations & Closed Enums

- `LICENSE:1-23` — MIT License (`0 KB` GPL/FFmpeg `.so` in default builds).
- `package.json:25,42` — `expo-av ~15.0.2`, `react-native 0.76.9`.
- `android/build.gradle:6-11` — `minSdkVersion 24`, `compileSdkVersion 35`, `targetSdkVersion 34`, `kotlinVersion 1.9.25`, `ndkVersion = "26.1.10909125"`.
- `android/app/src/main/java/com/ashuchan/doggytv/MainApplication.kt:21-56` — `reactNativeHost`, `onCreate()`, `onConfigurationChanged()`.
- `modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVModule.kt:359` — `View(JioTVPlayerView::class) { Events(...) }`.
- `modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlayerView.kt:85` — manual `surfaceView.layout(0, 0, r - l, b - t)` (removed).
- `modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVCacheDb.kt:394` — `PRAGMA incremental_vacuum(64)` (retrofit to `rawQuery`).
- `modules/jiotv-player/src/types.ts:85-99` — `JioTVPlayerViewProps`.
- `store/jio-tv-store.ts:368` — `nav.setActiveSource("iptv")` (guard with `if (nav.activeSource === "jiotv")`).
- `components/TVTabSidebar.tsx:26-27,369` — `240dp - 48dp = 192dp` rail & `onCancel`.
- `components/__tests__/TVTabSidebar.test.tsx:254-326` — 2-mode toggle & `sidebar-nav-index` contract.
- `hooks/__tests__/useTVRemoteControl.test.ts:171,176` — `Space` → `onSelect` baseline assertion.
- `app/(tabs)/_layout.tsx:10` — `const isTV = isTVDevice() || isGoogleTV();`.
- `app/(tabs)/settings.tsx:182,971` — `jiotv-reset-quarantine` conditional row pattern.
- `utils/m3u-parser.ts:29,64` — `isPrivateOrLoopbackHost` & `canUseCorsProxy`.
- `scripts/e2e_firetv.py:619` & `scripts/test_e2e_firetv.py:293,324` — preserved `"manifest-no-jiotv-scheme"` check name.
- `specs/jiotv-mode-tv-design-adr.md:271,308` — no plaintext LAN HTTP QR & Fire TV `<= 220 MB` PSS baseline.

### Closed Typed `VodErrorCode` Enum (Zero Free-Form Error Strings Over Bridge)
`VOD_NETWORK_ERROR`, `VOD_INSECURE_TRANSPORT`, `VOD_INVALID_ADDON_URL`, `VOD_ADDON_UNREACHABLE`, `VOD_ADDON_INVALID_MANIFEST`, `VOD_CLIPBOARD_EMPTY`, `VOD_VAULT_UNAVAILABLE`, `VOD_TICKET_EXPIRED`, `VOD_NO_STREAMS_FOUND`, `VOD_PLAYBACK_ERROR`, `VOD_UNSUPPORTED_AUDIO_CODEC`, `VOD_SUBTITLE_ERROR`, `VOD_QUARANTINED`, `VOD_TORRSERVER_UNREACHABLE`, `VOD_DEVICE_UNSUPPORTED_EMBEDDED_TORRENT`, `VOD_INSUFFICIENT_STORAGE`.
