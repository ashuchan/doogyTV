# JioTV Mode for doggyTV — Unified Architecture ADR & TV-First 10-Foot UX Spec

**Audience:** Engineering team and maintainer reviewing Option A before implementation.  
**Status:** **APPROVED & SIGNED OFF** — Fresh-Context Design Review Pass 3 (0 Blockers, 0 Majors; v1 decisions locked on `feat/jiotv-mode`).  
**Primary Artifact:** Local Markdown ADR & TV UX Spec (saved alongside the repo's existing specs directory; no production code edited in this phase).  
**Target Devices:** Android TV, Google TV, and Fire TV (including Fire TV Stick Lite, 1–1.5 GB RAM) over **any Indian ISP/Wi-Fi** — no Jio broadband or Jio SIM data required on the TV.  
**Stack:** `react-native-stock` (React Native `0.76.9`, Expo SDK `52`, New Architecture / Fabric enabled, Kotlin `1.9.25`, `minSdk 24`, `compileSdk 35`, `targetSdk 34`).

---

## Executive Summary

Add a TV-first **JioTV Mode** inside `doggyTV` by isolating every sensitive, streaming, and platform responsibility inside one local Android Kotlin Expo module (`modules/jiotv-player/` using `expo-modules-core 2.2.3` and pinned **AndroidX Media3 `1.5.1`**). JavaScript never sees raw tokens, refresh credentials, cookies, one-time passcodes (OTPs), or signed stream URLs; it sends user intents and renders sanitized state from closed typed enums, keeping AsyncStorage under 4 KB while leaving existing M3U playlists, Favorites, Search, and Expo Web untouched.

On any Indian Wi-Fi connection, the app talks to JioTV's Android Mobile OTP API (requiring only a Jio mobile number elsewhere to receive an OTP), renews 120-second Akamai stream tokens in-flight without black-frame flashes, enforces strict HTTPS/SSRF/redirect rules, and separates Widevine device provisioning from Jio license authentication so unprovisioned TVs never fail or leak credentials. The 10-foot experience preserves all five sidebar routes, replaces Fire TV's awkward soft keyboard with a zero-IME 3×4 remote dialpad, enforces 5% overscan safe zones (`48×27dp`) and a `14dp` font floor, and keeps low-RAM Fire TV Sticks smooth with a static-first browser and single-decoder playback handoff.

Roll out in two reversible phases after a 1–2 day Phase 0 verification spike against live Indian non-Jio Wi-Fi: ship JioTV Mode behind a flag alongside `expo-av`, then consolidate onto Media3 and OkHttp `4.12.0` once Fire TV soak tests pass.

---

## What / Why / How

### What We Are Building
- An opt-in **JioTV Mode** integrated into `doggyTV` that plays Live TV across 800+ channels (Widevine L3, ClearKey, and HLS AES-128) with Now/Next program guide (EPG), audio language and video quality pickers, direct channel-number jump, and clean coexistence with M3U playlists, Favorites, Custom Groups, Recently Watched, and Search.
- Native **Expo Modules API** integration so New Architecture / Fabric works without modifying [the app bootstrap class](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainApplication.kt#L24-L28), paired with an idempotent Expo Config Plugin that survives `expo prebuild --clean`.
- A TV-first 10-foot interface tuned for both numberless Alexa Voice Remotes and numpad Android TV remotes, with an honest unsupported fallback card on Expo Web.

### Why This Design Beats Alternatives
- **No over-the-air hotfixes:** [the Android manifest](../android/app/src/main/AndroidManifest.xml#L23) disables Expo Updates, so crashes or upstream API shifts require a local kill-switch/auto-quarantine or a new APK.
- **No Jio network dependency:** Using Jio's mobile app API (`devicetype=phone`, `isott=false`, `RJIL_JioTV`) works on Airtel, ACT, BSNL, and any Indian ISP, while avoiding JioFiber/STB-only endpoints.
- **Current player cannot run JioTV:** [the current player](../app/player.tsx#L741-L747) uses `expo-av` (`~15.0.2`), which pulls ExoPlayer `2.18.1` and OkHttp `3.14.9` and lacks Widevine L3 custom license headers, in-flight `__hdnea__` token rewriting, custom retry policy, and hardcoded-off `isLooping` for live video.
- **Existing hygiene gaps uncovered:** [the error boundary](../app/error-boundary.tsx#L24-L111) logs raw error details, falls back to wildcard `postMessage` origins, attaches global `error`/`unhandledrejection` listeners feeding `sendErrorToIframeParent`, and displays raw exception messages/stacks; [the M3U parser](../utils/m3u-parser.ts#L16-L17) misses Jio auth query parameters; [the background sync helper](../utils/background-fetch.ts#L31-L34) leaks a 15-minute interval; and [the Gradle properties](../android/gradle.properties#L53) enable the dev-client network inspector globally.

### How It Fits Together

```mermaid
flowchart TB
  subgraph JS["React Native 0.76.9 / Expo 52 (Zero Raw Tokens in JS)"]
    UI["Home, Channels, Search, Favorites, Settings, Player"]
    PORTAL["In-Tree TVModalContainer (OTP, Language, Dialpad, Pickers, Errors)"]
    NAV["useTVNavigationStore (activeSource, sidebarFocusSlot, topScope)"]
    JSTORE["useJioTVStore (flag, masked status, O(1) indices, <4 KB persisted)"]
    PSTORE["usePlaylistStore (M3U playlists, untouched)"]
    UNI["Memoized Unified Selector (Favorites / Custom Groups / Search)"]
    WEB["Expo Web Stub (honest unsupported card + untouched hls.js)"]
  end

  subgraph Native["modules/jiotv-player (Expo Modules API, Kotlin, Media3 1.5.1, 0 new .so)"]
    MOD["JioTVModule (OTP, status, catalog/EPG, search, diag, logout)"]
    SYS["TVSystem Bridge (FLAG_KEEP_SCREEN_ON, AudioFocus, Media3 MediaSession, lowRam, claimDigits)"]
    CTRL["JioTVPlaybackController (singleton shared ExoPlayer + viewToken + zapGeneration)"]
    VIEW["JioTVPlayerView (ExpoView + SurfaceView, non-focusable)"]
    VAULT["AndroidKeyStoreVault (AES-256-GCM, 12B IV, 128b tag, AAD, AtomicFile, epoch)"]
    DB["JioTVCacheDb (SQLite WAL in noBackupFilesDir, pre-DDL INCREMENTAL, 25 MB cap)"]
    COORD["SingleFlightTokenCoordinator (per-channel mutex, server Date/monotonic TTL, epoch)"]
    HTTP["JioHttpDataSource (instanceFollowRedirects=false, max 5 hops, port 443, IPv6/body caps)"]
    RDS["JioResolvingDataSource (host-scoped query/Cookie replace, interruptible 5s budget)"]
    DRM["JioDrmSessionController + JioMediaDrmCallback (split provision vs key, per-source swap)"]
    POL["JioLoadErrorHandlingPolicy (backoff, 3012 fail-fast, 5-in-60s breaker)"]
    RING["JioDiagnosticsRing (200-event closed typed struct FIFO)"]
    EXO["Media3 1.5.1 ExoPlayer"]
  end

  UI --> NAV
  UI --> PORTAL
  UI --> UNI
  UNI --> PSTORE
  UNI --> JSTORE
  JSTORE -->|".android.ts"| MOD
  PORTAL -->|".android.ts"| MOD
  UI -->|".android.ts"| VIEW
  UI -.->|".web.ts"| WEB
  MOD --> VAULT
  MOD --> DB
  MOD --> COORD
  MOD --> SYS
  MOD --> RING
  VIEW --> CTRL
  CTRL --> EXO
  CTRL --> SYS
  EXO --> RDS
  EXO --> DRM
  EXO --> POL
  RDS --> HTTP
  RDS --> COORD
  DRM --> HTTP
  DRM --> COORD
  COORD --> HTTP
  CTRL --> RING
```

```mermaid
sequenceDiagram
  participant Loader as Media3 Loader
  participant RDS as JioResolvingDataSource
  participant Http as JioHttpDataSource
  participant DRM as JioMediaDrmCallback
  participant Coord as SingleFlightTokenCoordinator
  participant Vault as AndroidKeyStoreVault
  participant Jio as Jio Auth / CDN (HTTPS)
  participant WV as Widevine Provisioning (HTTPS)

  Loader->>RDS: Manifest, segment, or AES-128 key request
  RDS->>Coord: getActiveToken(channelId, budget=5s)
  alt Remaining TTL > 25s (monotonic server Date clock)
    Coord-->>RDS: Cached snapshot (0ms)
  else <= 25s or invalidated by 401/403
    Coord->>Vault: Read encrypted JWT + startEpoch
    opt JWT near expiry
      Coord->>Http: Refresh JWT (or 1x exchangetoken fallback)
      Http->>Jio: Single-hop HTTPS POST (no 301/302/303 follow)
      Jio-->>Coord: New JWT + HTTP Date header
      Coord->>Vault: AtomicFile write ONLY if sessionEpoch == startEpoch
    end
    Coord->>Http: Fetch fresh playback URL / __hdnea__
    Http->>Jio: Single-hop HTTPS GET
    Jio-->>Coord: Fresh token + HTTP Date header
  end
  RDS->>Http: DataSpec with REPLACED __hdnea__/hdnts & Jio-only Cookie
  Http->>Jio: Max 5 manual HTTPS hops (SSRF + allowlist + strip cross-host)

  Loader->>DRM: executeProvisionRequest (unprovisioned device)
  DRM->>Http: Unauthenticated HTTPS request (signedRequest query param, ZERO Jio headers)
  Http->>WV: Dedicated provisioning host allowlist (NO JWT retry on 401/403)

  Loader->>DRM: executeKeyRequest (license)
  DRM->>Coord: Fetch immutable auth header snapshot
  DRM->>Http: Fresh immutable DataSpec POST (Jio license allowlist)
  Http->>Jio: Single-hop HTTPS POST (hard-reject cross-host redirect)
  opt License HTTP 401/403
    DRM->>Coord: 1x single-flight JWT refresh
    DRM->>Http: New immutable DataSpec POST (retry once)
  end
```

---

## Options & Pros/Cons Matrices

### A. System Architecture Best-of-3 Debate

| Criterion | Option 1: Pragmatic & Minimal | Option 2: Scalable & Extensible | Option 3: Risk & Operations-First | **Selected Hybrid (Option 3 Spine)** |
| :--- | :--- | :--- | :--- | :--- |
| **Core Approach** | Thin Media3 module; keep `expo-av` permanently | Remove `expo-av` in Phase 1; multi-provider plugin architecture | Isolated Kotlin boundary; zero-secret JS; 2-phase migration | **Option 3 + Expo Config Plugin + `jiotv:` ID prefix + Expo Modules API** |
| **RN 0.76.9 Registration** | Unspecified custom module | Custom native module | Native module | **Expo Modules API (`expo-modules-core 2.2.3`, zero `MainApplication.kt` edits)** |
| **Media3 & HTTP Stack** | `1.4.1` + `DefaultHttpDataSource` | `1.5.1` + OkHttp `4.12.0` (drops `expo-av` Ph 1) | `1.5.1` + `DefaultHttpDataSource` Ph 1 | **`1.5.1` + custom `JioHttpDataSource` Ph 1; OkHttp `4.12.0` pinned-`Dns` Ph 2** |
| **DRM Callback** | `HttpMediaDrmCallback` | `HttpMediaDrmCallback` | `HttpMediaDrmCallback` | **Direct `MediaDrmCallback` split: unauthenticated provision vs authenticated key** |
| **Raw Secret Custody** | Passed through JS bridge | Native Kotlin only | Native Kotlin only | **Native Kotlin `AndroidKeyStoreVault` only + `AtomicLong` epoch** |
| **Catalog & EPG Store** | `expo-file-system` JSON + JS `Map` | `expo-sqlite` SDK 52 WAL + FTS5 | Native Kotlin `SQLiteOpenHelper` WAL | **Native `SQLiteOpenHelper` WAL + pre-DDL `INCREMENTAL` auto-vacuum + 25 MB cap** |
| **No-OTA Recovery** | Manual kill-switch only | Manual kill-switch only | 3-tier + auto-quarantine + breaker | **3-tier + auto-quarantine (2 in 60s) + 5-in-60s circuit breaker** |
| **New `.so` / npm Deps** | 0 `.so` / 0 DB npm deps | 0 `.so`; adds `expo-sqlite` | 0 `.so` / 0 new npm deps | **0 `.so` / 0 new npm deps** |
| **Phase 1 Blast Radius** | Low | High (big-bang `expo-av` removal) | Low (flagged off, strangler-fig) | **Low (flagged off, strangler-fig)** |
| **Main Trade-off** | JS token exposure; 2 engines forever | High Ph 1 risk; coupled migration | Dual test suites; temp DEX bloat | **Dual test suites (Jest + JUnit) + temporary ~3–5 MB DEX until Phase 2** |

### B. TV-First 10-Foot UX Best-of-3 Debate

| Dimension | P1: Native TV Primitives | P2: Cross-Platform Shared | P3: Low-RAM / Fire TV First | **Synthesized Final UX** |
| :--- | :--- | :--- | :--- | :--- |
| **Source Switching** | Pinned pill in sidebar; `#6AA6E8` JioTV badge | Row-0 `<SourceSwitcher />` stealing ~44dp on `540dp` TV | Sidebar slot above `Home` (toggled on `LEFT`/`RIGHT` — accidental trap) | **Sidebar `[ IPTV \| JioTV ]` pill (`OK` toggles only; `RIGHT`/`BACK` collapse; `#6AA6E8` badge)** |
| **OTP Login** | Center-`5` dialpad + plaintext LAN HTTP QR *(dropped)* | Shared 3×4 keypad + `expo-secure-store` | Center-`5` 3×4 keypad + no LAN server | **Center-`5` 3×4 dialpad + hardware `0–9` + hardened keyboard fallback; no LAN server in v1** |
| **Token Storage Reconciliation** | Omitted secure store *(fixed)* | `expo-secure-store` (JS-visible) | `expo-secure-store` (JS-visible) | **Native `AndroidKeyStoreVault` (stronger: zero raw tokens in JS; Web memory-only)** |
| **800+ Channel Browser** | 3-zone + static card (opt-in preview) | Reuses 3-pane + default `600ms` live preview *(high RAM)* | 2-col static hero + virtualized `FlatList` | **2-col static-first (`windowSize=5`, padded `removeClippedSubviews`); opt-in preview only if `!isLowRam` + `1,200ms` dwell** |
| **Numberless Remote** | Dialpad / `#` badge | `0–9` toast only | `MENU → Jump to Channel #` + Search prefix | **Both: hardware `0–9` OSD + `MENU → Jump to Channel #` dialpad + Search prefix** |
| **Player HUD & Media Keys** | Hides Back (missed Fullscreen); overloads `MEDIA_PREVIOUS` | Hides Back & Fullscreen; `topScope` gating | `350ms` zap debounce; 30s unload; deferred `MediaSession` | **Zero Back & zero Fullscreen; `350ms` debounce; 30s unload; v1 `media3-session` `MediaSession` (`80ms` dedupe); `CH+/-` = `166`/`167`; standard `MEDIA_PREVIOUS` preserved** |
| **Safe Zones & Font Tokens** | `48×27dp` (5%); explicit tokens bypassing 26dp cap | `48×27dp` on new screens | Keeps `40×24dp` (<5%) | **`TV_OVERSCAN_X=48` / `TV_OVERSCAN_Y=27` (consolidated w/ deprecated `TV_SAFE_MARGIN_*`) + explicit `28/22/18/16/14dp` role tokens** |

> **Architecture vs. TV UX Reconciliation:** The TV UX debate recommended `expo-secure-store` and a separate `TVSystemModule`. This unified spec **subsumes both** into the single `modules/jiotv-player/` native module: `AndroidKeyStoreVault` keeps raw tokens strictly in Kotlin (never bridged to JS, strictly stronger than `expo-secure-store`), and `TVSystem` helpers (`FLAG_KEEP_SCREEN_ON`, `AudioFocus`, Media3 `MediaSession`, `claimDigits`, `getDeviceCapabilities`) live in the same module so we maintain one native boundary with zero extra npm dependencies.

---

## Final Architecture Specification

### 1. Security, Custom HTTP, Split DRM & Session Fencing

- **Custom `JioHttpDataSource` (Phase 1, 0 new deps):** Extends `BaseDataSource(true)` and implements Media3 `HttpDataSource` over `HttpURLConnection` with `instanceFollowRedirects = false`. Powers `JioResolvingDataSource`, `JioDrmDataSourceFactory`, and `JioHttpClient` (auth/catalog/EPG).
  - **Redirect & SSRF contract on every hop (max `MAX_REDIRECTS = 5`):**
    - Resolve relative `Location` via RFC 3986 (`URI.resolve`); reject empty, malformed, or **userinfo-bearing** (`https://user:pass@...`) URIs.
    - Enforce `https://` strictly on initial URI and every hop (`JIO_INSECURE_TRANSPORT` on any downgrade or non-HTTPS scheme), and restrict ports to **default (`-1`) or `443` only**.
    - **Normalize hostnames** (lowercase, reject or strip trailing-dot FQDNs such as `api.jio.com.`, reject IPv6 scope IDs containing `%` or `Inet6Address.scopeId != 0`) before allowlist matching.
    - Resolve `InetAddress.getAllByName(host)` and reject loopback (`127.0.0.0/8`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, `fe80::/10`), site-local (`fec0::/10`), unspecified (`0.0.0.0`, `::`), multicast (`224.0.0.0/4`, `ff00::/8`), CGNAT (`100.64/10`), IPv6 ULA (`fc00::/7`), NAT64 (`64:ff9b::/96` and RFC 8215 local-use `64:ff9b:1::/48`, including embedded non-global IPv4), 6to4 (`2002::/16`), documentation (`2001:db8::/32`), and IPv4-mapped IPv6 embedding any of those.
    - **Non-streaming response byte-size caps (OOM guard for 1 GB Fire TV Sticks):** Auth/OTP/token/DRM license responses `<= 256 KB`; `geturl` playback metadata `<= 64 KB`; catalog streaming `JsonReader` `<= 10 MB`; per-channel EPG streaming `JsonReader` `<= 2 MB`. Abort and close the stream immediately if `Content-Length` or bytes read exceeds the cap.
    - **Non-idempotent POST redirect rule:** On auth/API/DRM POSTs, **reject `301`/`302`/`303`** redirects outright; preserve POST body **only** on `307`/`308` targeting allowlisted HTTPS hosts.
    - **Cross-host credential rule:** Hard-reject redirects to non-allowlisted hosts on auth/API/DRM POSTs; on media CDN GETs, strip `Cookie`, `Authorization`, `Proxy-Authorization`, Jio headers (`crmid`, `srno`, `deviceId`, `uniqueId`, `appkey`, `lbcookie`), and `__hdnea__`/`hdnea`/`hdnts` query params (or hard-reject if Phase 0 confirms all valid edges stay allowlisted).
    - **Budget, interrupts & Media3 accounting:** Enforce a 5-second total budget across hops, clamp connect/read timeouts to `remainingBudgetMs`, check `Thread.interrupted()` per hop, disconnect superseded connections in `finally`, preserve `Range` / `dataSpec.position` / `length` for HLS byte-range segments, and fire `BaseDataSource` callbacks (`transferInitializing`, `transferStart`, `bytesTransferred`, `transferEnd`) for accurate ABR bandwidth estimation.
    - **Unit-test seam:** Accept an injectable `DnsResolver` / `IpPolicy` interface so `MockWebServer` happy-path redirect tests can bind to loopback `127.0.0.1` while negative SSRF tests exercise the real production policy verbatim.
    - **DNS-rebinding TOCTOU caveat:** JDK `HttpURLConnection` re-resolves DNS internally after validation. Phase 1 mitigates via TLS hostname verification + strict Jio host allowlist; **Phase 2 OkHttp `4.12.0` closes the window completely** by pinning the validated `InetAddress` list via a custom `Dns` resolver with `followRedirects(false)` / `followSslRedirects(false)`.
- **Host-Scoped `JioResolvingDataSource` & Interruptible Sync-to-Async Bridging:**
  - Replaces (never appends) `__hdnea__`, `hdnea`, or `hdnts` query params and syncs the matching Jio `Cookie` key only on allowlisted Jio CDN hosts. Checks `Thread.interrupted()` and throws `JioRateLimitedException(retryAfterMs)` immediately on active `429` cooldowns (never sleeps inside `resolveDataSpec`).
  - **Loader/DRM thread bridge (`SingleFlightTokenCoordinator`):** Both `ResolvingDataSource.Resolver.resolveDataSpec` and `MediaDrmCallback` execute synchronously on Media3 worker threads. Never use un-interruptible `runBlocking` (which can leak blocked threads or deadlock coroutine `Mutex` on rapid zaps). Dispatch token/refresh work as a cancellable coroutine `Deferred` bound to a supervisor scope keyed by `(channelId, zapGeneration)` with an **active waiter count**, and await via `CompletableFuture.get(remainingBudgetMs, TimeUnit.MILLISECONDS)` clamped to the `5s` budget. Check `Thread.interrupted()` before/after; in `catch (TimeoutException)`, decrement waiters and cancel the shared `Deferred` **only** when active waiters reach `0` or `zapGeneration` advances (so one caller's timeout never aborts a coalesced peer). In `catch (InterruptedException)`, perform the same waiter-guarded cancel **and call `Thread.currentThread().interrupt()`** before throwing so Media3 loader cancellation propagates cleanly.
  - **TTL & clock-skew fallback:** Anchor expiry strictly to `SystemClock.elapsedRealtime()`. When the HTTP `Date` header and JWT `exp`/`expires_in` or `__hdnea__` `exp=` are valid, compute `remainingMs = expMs - serverDateMs` anchored monotonically to response receipt via `elapsedRealtime()` (avoiding device wall-clock drift on un-synced Fire TV Sticks after cold boot; if `Date` is absent/unparseable or `exp` is missing/non-positive, fall back to a conservative `60s` TTL for `__hdnea__`, clamped `[30s, 120s]`).
- **Direct `MediaDrmCallback` (`JioMediaDrmCallback`) — Strictly Split Provisioning vs. Key License:**
  - Zero shared mutable header maps (no `HttpMediaDrmCallback` / `setKeyRequestProperty` races).
  - **`executeProvisionRequest(uuid, request)` (Widevine device provisioning):** Routes through a **dedicated unauthenticated** HTTPS-only `JioHttpDataSource` allowlisting only verified Widevine provisioning hosts (e.g., `www.googleapis.com` / exact Phase 0-verified `ProvisionRequest.defaultUrl` host). Attaches **zero Jio auth/session headers**, performs **no JWT refresh retry** on `401`/`403`, enforces the same 5-hop/port-443/SSRF/256 KB-cap/5s-budget limits, and uses the **tentative** Media3 `1.5.1` wire format (`signedRequest` query param with empty POST body — **must be confirmed against Media3 `1.5.1` `HttpMediaDrmCallback` source and live traffic in Phase 0**).
  - **`executeKeyRequest(uuid, request)` (content license):** Fetches a fresh immutable auth header snapshot from `SingleFlightTokenCoordinator` via the same interruptible `CompletableFuture` bridge, builds a fresh immutable `DataSpec` POST against the Jio license allowlist (hard-rejecting cross-host redirects), and executes **at most one** single-flight JWT refresh + retry on `401`/`403`.
  - **ClearKey:** Inline keys use `LocalMediaDrmCallback` (zero network call, keys stay in Kotlin); remote ClearKey license URLs route through `executeKeyRequest`.
  - **Per-channel multi-DRM zap swap:** Configure `MediaSource.Factory.setDrmSessionManagerProvider` (or recreate the `MediaSource` per tune) according to each channel's `drmType` (`WIDEVINE`, `CLEARKEY_INLINE`, `CLEARKEY_REMOTE`, `HLS_AES128`, or `NONE` / `DrmSessionManager.DRM_UNSUPPORTED`). Increment `zapGeneration: AtomicLong` and cancel all in-flight token/DRM/loader requests before attaching the next channel so rapid zaps across mixed DRM schemes never apply stale sessions.
- **Safe Post-Detach Widevine L1 → L3 Fallback (`JioDrmSessionController`):**
  - Runs strictly on ExoPlayer's `applicationLooper` thread, separated from `JioLoadErrorHandlingPolicy`.
  - **Trigger error codes (fallback eligible):** `ERROR_CODE_DRM_PROVISIONING_FAILED`, `ERROR_CODE_DRM_DEVICE_REVOKED`, `ERROR_CODE_DRM_SYSTEM_ERROR`, `MediaDrm.MediaDrmStateException`, `NotProvisionedException` after failed L1 init, or `ERROR_CODE_DECODER_INIT_FAILED` on a secure L1 decoder.
  - **Non-fallback denials (fail fast, no L3 retry):** Server HTTP `403` / Jio `3012` / L1-only policy or HDCP denial, `ERROR_CODE_DRM_CONTENT_ERROR`, `ERROR_CODE_DRM_LICENSE_EXPIRED`, and `ERROR_CODE_DRM_DISALLOWED_OPERATION`.
  - **Scope & reset rule:** Latch `forceWidevineL3` **per app session** (reset only on app cold restart or explicit Settings → Reset DRM Preference) so broken-L1 TVs never stall on every channel zap. Executes at most once per session: flips flag → calls `player.stop()` and `player.clearMediaItems()` → releases the old `DefaultDrmSessionManager` (with an ownership guard so `FrameworkMediaDrm.release()` is never double-invoked) → rebuilds `FrameworkMediaDrm` with `securityLevel = "L3"` → attaches fresh `MediaSource` → calls `player.prepare()`.
- **`AndroidKeyStoreVault` & Session Epoch:**
  - Non-exportable AES-256-GCM key (`setRandomizedEncryptionRequired(true)`), fresh 12-byte IV, 128-bit GCM tag, AAD binding `schemaVersion + "|" + keyAlias`, stored via `androidx.core.util.AtomicFile` in `noBackupFilesDir`. On key invalidation or corrupt envelope, deletes alias + blob, wipes memory, increments `keystore_self_heal`, and transitions to `LOGGED_OUT`. **Zero plaintext fallback** (`VAULT_UNAVAILABLE` fails closed).
  - Monotonic `sessionEpoch: AtomicLong` checked under the vault lock before every async write so pre-logout refreshes can never resurrect cleared sessions.
- **OTP Hardening, `FLAG_SECURE` & Closed Typed Diagnostics:**
  - Persist send cooldown (**`60s` base resend cooldown**; `5 min` escalation after 3 sends in 15 min — single native source of truth exposed via `resendAvailableAtEpochMs` / `remainingCooldownSec`) and 5-attempt challenge cap in native `SharedPreferences`. Pair stored wall-clock timestamps with last-seen `SystemClock.elapsedRealtime()` (clamping cooldown forward on detected device clock rollback so setting the clock back cannot bypass throttling). Zero the Kotlin `CharArray` in `finally`; acknowledge that immutable JS/Kotlin `String` parameters cannot be zeroed in place and mitigate via strict non-retention (never log, cache, persist, or embed in exceptions).
  - Validate Indian mobile numbers authoritatively in Kotlin (`/^[6-9]\d{9}$/` after stripping optional `+91`/`91`/spaces/hyphens).
  - **`FLAG_SECURE` policy for OTP login:** Apply `WindowManager.LayoutParams.FLAG_SECURE` on `currentActivity?.runOnUiThread` (null-safe) while the OTP login modal (`scopeId: "jiotv-login"`) is active in release builds and clear it on dismiss. Because `modules/jiotv-player` is an Android library module with its own `BuildConfig` separate from `:app`, supply `allowE2eScreencap: Boolean` from `:app` (or toggle `FLAG_SECURE` inside `MainActivity` directly from `:app`'s `BuildConfig.ALLOW_E2E_SCREENCAP`, asserted `false` in release CI) so Phase 9 ADB screencaps remain inspectable without weakening production OTP screen protection.
  - **`JioDiagnosticsRing` closed typed struct (zero free-form strings):** Each of the 200 FIFO entries contains strictly `{ timestampMs: Long, eventCode: JioDiagEventCode, httpStatus: Int?, channelId: String?, durationMs: Long?, errorEnum: JioErrorCode? }` — **no** message, URL, body, or header fields, making PII/token leakage structurally impossible rather than relying on scrubbing. Validate `channelId` against `^[a-zA-Z0-9_-]{1,32}$` on write (storing `null` otherwise) so malformed callers cannot smuggle arbitrary data or tokens into diagnostics.
  - Emit only closed typed error enums mapped to static safe messages over the bridge — never raw exceptions, URLs, HTTP bodies, or tokens.
- **Network Security Config & Release Inspector Gate:**
  - `network_security_config.xml`: `<base-config cleartextTrafficPermitted="true">` (preserves legacy HTTP M3U playlists) with **system-only trust anchors**, plus `<domain-config cleartextTrafficPermitted="false">` for `jio.com` (`includeSubdomains="true"`) and Phase 0-verified Jio-exclusive CDN hosts (never blanket-block all of `akamaized.net`). Attach `android:networkSecurityConfig="@xml/network_security_config"` on `<application>` in [AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml#L22) (preserving `usesCleartextTraffic="true"` comment/compatibility for legacy HTTP M3U) and assert the attribute in `scripts/e2e_firetv.py`.
  - Hard release CI gate: disable/exclude `EX_DEV_CLIENT_NETWORK_INSPECTOR` in release builds, assert `android:debuggable="false"`, assert `android:networkSecurityConfig="@xml/network_security_config"`, assert `ALLOW_E2E_SCREENCAP=false`, and verify zero `HttpLoggingInterceptor` logging.
- **Crash-Loop Quarantine & 3-Tier Kill Switch:** If JioTV crashes twice within 60 seconds during startup/tune, set a local quarantine flag (`JIO_QUARANTINED`), keep M3U playback running cleanly, and offer one-click retry/reset in Settings.

### 2. Data Storage, Coexistence & Expo Modules Boundary

- **Idempotent Expo Config Plugin (`plugins/with-jiotv.js`) & `app.json`:** Register `'./plugins/with-jiotv'` in [app.json](../app.json#L45-L48) (`plugins` array currently contains only `['expo-router', 'expo-asset']`). The plugin generates `network_security_config.xml`, sets `android:networkSecurityConfig="@xml/network_security_config"`, adds `ACCESS_NETWORK_STATE` (also added explicitly in [app.json](../app.json#L27-L29)), verifies **no `jiotv` `<intent-filter>` scheme** exists in the manifest, injects a delimited R8/ProGuard keep block into [proguard-rules.pro](../android/app/proguard-rules.pro#L1-L14) (Media3 + `icu.jehadurre.jiotv` keep rules, matching `expo-module.config.json`; currently only `reanimated` and `turbomodule` are kept), and validates `expo-module.config.json` autolinking without touching [MainApplication.kt](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainApplication.kt#L24-L28).
- **Local Module Autolinking Contract (`modules/jiotv-player/`, `expo-modules-core 2.2.3`):**
  - `expo-modules-autolinking` (invoked via `useExpoModules()` in [android/settings.gradle](../android/settings.gradle#L35)) defaults `nativeModulesDir` to `./modules` (`mergeLinkingOptions.js:83` JSDoc `@param`, `:90` `nativeModulesDir || 'modules'`), so **no `searchPaths` edits** are needed in `settings.gradle` or `app.json`.
  - Required files:
    - `modules/jiotv-player/package.json` (`"name": "jiotv-player"`, `"main": "src/index.ts"`, peer `expo-modules-core`).
    - `modules/jiotv-player/expo-module.config.json` (`"platforms": ["android"]`, `"android": { "modules": ["icu.jehadurre.jiotv.JioTVModule"] }`).
    - `modules/jiotv-player/android/build.gradle`: applies `applyKotlinExpoModulesCorePlugin()`, `useDefaultAndroidSdkVersions()`, `useExpoPublishing()`, sets `android.namespace = "icu.jehadurre.jiotv"` (AGP 8+ requirement), aligns `compileOptions` (`sourceCompatibility`/`targetCompatibility = JavaVersion.VERSION_17`) and `kotlinOptions.jvmTarget = "17"` (matching `ExpoModulesCorePlugin.gradle` `applyKspJvmToolchain`), and declares pinned Media3 `1.5.1` artifacts (including `media3-session:1.5.1`).
  - **Expo Modules DSL View contract (`View(JioTVPlayerView::class)`):**
    - Props: `channelId: String?`, `isMuted: Boolean`, `resizeMode: String` (`"contain" | "cover"`), `isActive: Boolean`.
    - Events: `onPlaybackState`, `onTrackInfo`, `onError`, `onFirstFrame`.
- **Catalog & EPG SQLite WAL Cache (`jiotv_cache.db`):**
  - Store `jiotv_cache.db` inside `context.noBackupFilesDir` (defense-in-depth alongside `allowBackup="false"`).
  - Execute `PRAGMA auto_vacuum = INCREMENTAL;` **before** DDL in `SQLiteOpenHelper.onConfigure`/`onCreate`; if opening an existing DB where `PRAGMA auto_vacuum != 2`, run `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;` **outside a transaction** during `onOpen` before starting normal reads/writes.
  - Streaming `JsonReader` atomic swap rejecting `< 50` channels so truncated responses never wipe valid caches.
  - Normalized `epg_programs` (`PRIMARY KEY (channel_id, start_epoch_ms) WITHOUT ROWID`, UTC `epochMs`, indexed on `(channel_id, start_epoch_ms, end_epoch_ms)` and `(end_epoch_ms)`) + `epg_fetch_state`.
  - Prune `end_epoch_ms < now - 2h` on sync/foreground; cap lookahead at `+48h` (`+24h` on `<= 1.5 GB` RAM); `PRAGMA incremental_vacuum(64)`; **25 MB** hard ceiling; **6h** TTL (clamped `[1h, 12h]`); offline stale-read tagged `isStale: true`.
  - Lazy EPG fetch throttling: `300ms` focus-dwell debounce, per-channel dedupe, max **2 concurrent** fetches, `Job.cancel()` on focus loss/blur.
- **Unified IDs & Non-Secret Sentinel:**
  - Keep [types/channel.ts](../types/channel.ts#L1-L11) backward-compatible with optional fields (`source`, `channelNumber`, `language`, `languages`, `isHD`, `isLive`, `entitlement`, `drmType`).
  - Use `jiotv:<channelId>` IDs and internal `url = "jiotv://channel/<channelId>"` sentinel (no `jiotv` manifest scheme!). [isSafeHttpUrl](../utils/m3u-parser.ts#L7-L14) already rejects it, protecting CORS proxy and M3U fetch paths. Explicitly route `jiotv:` away from `expo-av`, `hls.js`, and `usePlaylistStore`.
  - Never delete orphaned `jiotv:*` IDs from Favorites, Recently Watched, or [custom groups](../store/custom-group-store.ts#L1-L60) on logout/quarantine — show a clear placeholder card with a Settings shortcut or manual remove action.
- **Search Bridge:** `150ms` debounce, monotonic `requestId` discarding stale responses, cancelled prior SQLite coroutine, `limit = 50` pagination, minimal `{ id, name, logo, category }` projection. **Merged budget clarification:** `<= 50ms` target covers **merged** M3U + JioTV search (noting [app/(tabs)/search.tsx](../app/(tabs)/search.tsx#L68-L85) currently performs a linear JS `.toLowerCase().includes` scan over up to 25k channels after a `250ms` debounce). JioTV native query uses escaped `LIKE` against indexed lowercase `name_norm`/`category_norm` columns for ~1k channels (upgradeable to FTS5 if catalog exceeds 5k).
- **Single Shared `ExoPlayer` (`JioTVPlayerView` Fabric/`SurfaceView` Lifecycle):** Owned by singleton `JioTVPlaybackController` with monotonic `viewToken: AtomicLong` ownership. `JioTVPlayerView` (`ExpoView` hosting a non-focusable `SurfaceView`, `setZOrderMediaOverlay(false)`, `IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS`) claims a new `viewToken` on `onAttachedToWindow` / `isActive=true`, applies aspect-ratio resize on `onLayout`, and on `onDetachedFromWindow` / Fabric recycle calls `player.clearVideoSurfaceView(this.surfaceView)` **only if `activeViewToken == this.viewToken`**, ensuring a stale unmount can never blank a newly attached fullscreen view.

---

## TV-First 10-Foot UX Specification

### 1. Platform Boundaries & Focus Graph (`react-native-stock`)
- **Zero RN `<Modal>` Dialogs:** Every overlay (OTP login, Language picker, Channel Jump dialpad, Quick Guide, Audio/Quality pickers, Error Recovery, Sign-Out confirm) renders inside [the in-tree modal portal](../components/TVModalContainer.tsx#L1-L60) so [MainActivity's `EditText` escape handler](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainActivity.kt#L46-L74) always intercepts keys.
- **Strict `topScope === MY_SCOPE_ID` Gating:** Migrate [the sidebar](../components/TVTabSidebar.tsx#L115) and [the player](../app/player.tsx#L303) away from `focusScopeStackLength === 0`. Push `"player-guide"` onto `focusScopeStack` inside `useEffect` mount/unmount. Warn in `__DEV__` if stack depth > 3.
- **TalkBack Early Return, Remote Key Mapping (`MainActivity.kt`), & `useTVRemoteControl.ts` Contract:**
  - Keep `if (am?.isTouchExplorationEnabled == true) return super.dispatchKeyEvent(event)` as line 1.
  - Map `KEYCODE_0..9` (`"digit"`), `KEYCODE_DEL` (`"backspace"`), `KEYCODE_INFO` (`"info"`), `KEYCODE_MEDIA_AUDIO_TRACK` (`"audioTrack"`), `KEYCODE_CAPTIONS` (`"captions"`), **`KEYCODE_GUIDE` (`172`, `"guide"`)** *(note: `KeyEvent.KEYCODE_TV_EPG` does not exist in Android SDK — do not reference it)*, and `KEYCODE_LAST_CHANNEL` (`"lastChannel"` — **never** overload `KEYCODE_MEDIA_PREVIOUS`).
  - **Backward-compatible `hooks/useTVRemoteControl.ts` extensions:** Add optional callbacks `onInfo`, `onDigit?: (digit: number) => void`, `onBackspace`, `onAudioTrack`, `onCaptions`, `onGuide`, and `onLastChannel`. Preserve existing `KEYCODE_INFO` → `onMenu` fallback ([MainActivity.kt](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainActivity.kt#L88-L93)) whenever no `onInfo` handler is registered.
  - **Key consumption & repeat rules:** Matching live [MainActivity.kt](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainActivity.kt#L100-L108), restrict `event.repeatCount == 0` strictly to action/toggle keys (`"select"`, `"menu"`, `"info"`, `"guide"`, `"lastChannel"`, `"digit"`, `"backspace"`, `"playPause"`, `"play"`, `"pause"`, `"audioTrack"`, `"captions"`). **Allow repeat (`event.action == ACTION_DOWN`, no `repeatCount == 0` gate)** on directional keys (`"up"`, `"down"`, `"left"`, `"right"`) for smooth scrolling across 800+ channels and on held media/channel keys (`"rewind"`, `"fastForward"`, `"channelUp"`, `"channelDown"`). Consume (`return true` for both `ACTION_DOWN` and `ACTION_UP`) for `"up"`, `"down"`, `"left"`, `"right"`, `"select"`, `"menu"`, `"info"`, `"guide"`, `"lastChannel"`, and actively claimed `"digit"`/`"backspace"` (so native focus never shifts under JS). Allow `super.dispatchKeyEvent(event)` passthrough for media/channel keys (`"playPause"`, `"play"`, `"pause"`, `"rewind"`, `"fastForward"`, `"channelUp"`, `"channelDown"`, `"audioTrack"`, `"captions"`) and unclaimed `"digit"`/`"backspace"`.
  - **Thread-safe owner-keyed `claimDigits` ref-count:** Maintain `private val digitClaimOwners = ConcurrentHashMap.newKeySet<String>()` in `JioTVPlaybackController` (package `icu.jehadurre.jiotv`), exposed via `JioTVModule.acquireClaimDigits(ownerId: String)` / `releaseClaimDigits(ownerId: String)` (and cleared on logout/destroy) so stacked overlays (e.g., Channel Jump dialpad mounted over the JioTV browser) cannot clobber each other on unmount. Access from `:app` ([MainActivity.kt](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainActivity.kt#L42-L97), package `icu.jehadurre.doggytvapp`) must be null-safe during cold boot before JS mounts. Emit `"digit"`/`"backspace"` **only** when `currentFocus !is EditText && !isTouchExplorationEnabled && JioTVPlaybackController.shouldClaimDigits()`; when unclaimed, fall through to `super.dispatchKeyEvent(event)`.

### 2. Source Switching (`IPTV ↔ JioTV`)
- Preserve all 5 `TVTabSidebar` routes (`0: Home`, `1: Channels`, `2: Search`, `3: Favorites`, `4: Settings`) and `sidebarIndex`.
- Add `activeSource: "iptv" | "jiotv"`, `sidebarFocusSlot: "source" | "tabs"`, and namespaced `screenFocusMemory["${source}:${screen}"]` in [the TV navigation store](../store/tv-navigation-store.ts#L1-L42). Keep `screenFocusMemory` bounded to the fixed route set (`home`, `channels`, `search`, `favorites`, `settings`) and clear all `jiotv:*` entries on logout.
- Pinned `[ IPTV | JioTV ]` toggle sits directly below the `doggyTV` logo (`40dp` tall; total sidebar height `368dp` inside `486dp` safe area).
- **Phase 1 overscan geometry fix (`TVTabSidebar.tsx:288`, `utils/tv-utils.ts:97-98`, `utils/__tests__/tv-utils.test.ts:128-129`):** Update `sidebarOverlay`'s `paddingLeft: 16` to `TV_OVERSCAN_X` (`48dp`) **and** widen `TV_SIDEBAR_COLLAPSED_WIDTH` (`64dp → 96dp`, giving `48dp` inner width for `20dp` icons and the `"dTV"` monogram) and `TV_SIDEBAR_EXPANDED_WIDTH` (`208dp → 240dp`, giving `192dp` inner width so the `[ IPTV | JioTV ]` pill fits unclipped at the `14dp` font floor with `2.5dp` focus ring and `1.04×` scale). Update the assertions in [tv-utils.test.ts](../utils/__tests__/tv-utils.test.ts#L128-L129) (`96` / `240`) and note the resulting `32dp` content shift on [channels.tsx:932](../app/(tabs)/channels.tsx#L932) (`102dp`) and [index.tsx:552](../app/(tabs)/index.tsx#L552) (`108dp`), keeping `864dp` (`816dp` minus right overscan) for content on the `960dp` TV canvas.
- **Focus rules:** `UP` from `Home` focuses `"source"`; `DOWN` returns to `Home`; **`OK` toggles source** (never `LEFT`/`RIGHT`); **`RIGHT` or `BACK` always collapses sidebar to content**.
- **Color rule:** `#E0A138` amber-gold = active D-pad focus ring everywhere; `#6AA6E8` sky-blue (`7.25:1 AAA`) = JioTV source badge.
- Switching while logged out opens the in-window OTP Login Gate; pressing `Back` restores `IPTV` and prior focus memory.

### 3. Frictionless 10-Foot OTP Login & Safe Sign-Out
- **Primary zero-IME flow** (`scopeId: "jiotv-login"`, top-anchored inside upper 40% of `960×540dp` canvas):
  - Left column: step indicator (`1 of 2` / `2 of 2`), `+91` 10-digit display or 6-digit OTP boxes (`24dp` bold), `#E86E6E` inline error banner, `Resend OTP` countdown (**`60s` base cooldown**, `5 min` escalation after 3 sends in 15 min — driven strictly by native `resendAvailableAtEpochMs` / `remainingCooldownSec`, zero JS-side timer drift; live-region announcements at `60s / 30s / 10s / 0s`), remote legend.
  - Right column: reusable **3×4 TV Numeric Dialpad** (`1–9`, `⌫`, `0`, `CLR`), **initial focus on center `5`** (≤2 hops to any key). Accepts both D-pad `OK` and hardware `0–9` / `DEL`.
- Valid 10-digit mobile (`^[6-9]\d{9}$`) auto-focuses `Send OTP`; 6 OTP digits auto-submits once (cancellable on `Back`). Wrong OTP shakes (`<= 180ms`), clears **only** the 6 OTP digits, keeps phone number, refocuses `5`. Signing in from `SESSION_EXPIRED` auto-resumes `returnToChannelId`.
- **Optional keyboard fallback:** `"Use System Keyboard"` mounts a hardened `TextInput` (`disableFullscreenUI={true}`, `blurOnSubmit={true}`, `keyboardType="number-pad"`, `Keyboard.dismiss()` on submit/cancel + `DPAD_UP`/`DOWN` focus parking).
- **Explicitly deferred:** Embedded LAN HTTP QR companion server is **excluded from v1** pending a dedicated HTTPS/device-code relay ADR.
- **Sign-out confirmation:** `Settings → JioTV Account → Sign Out` uses `TVConfirmModal` (`variant="danger"`, **default focus = `Cancel`**), calls native `logout()` (increments `sessionEpoch`, wipes vault, stops playback, clears WakeLock), and switches to `IPTV`.

### 4. Browsing 800+ JioTV Channels (Low-RAM Fire TV Architecture)
- **2-column layout** inside `48dp` H / `27dp` V safe margins:
  - `Col 0` (`176dp`): Top `Language: [All ▾]` pill (`OK` opens 3-column `LanguagePickerModal`, intersected O(1) with category — never clears category silently) + Categories / Custom Groups.
  - `Col 1`: Static **Now/Next EPG Hero Card** (`0ms` metadata update; **zero live video decoder by default**) + virtualized `FlatList` (`CHANNEL_ITEM_HEIGHT = 54`, `getItemLayout`, `initialNumToRender={10}`, `maxToRenderPerBatch={8}`, `windowSize={5}`, `updateCellsBatchingPeriod={50}`, `removeClippedSubviews={Platform.OS === "android"}`, internal row padding `4dp` H / `3dp` V so `2.5dp` focus ring & `1.04×` scale never clip).
- **Opt-in preview:** Default **OFF** on TV; when enabled in Settings, runs **only** after `1,200ms` dwell **and** `!deviceCapabilities.isLowRam`.
- **Direct Channel Number Jump:** Hardware `0–9` opens top-right OSD (`1.5s` auto-commit or `OK`, `Back` cancels); numberless Alexa remotes use `MENU → Jump to Channel #` dialpad (`scopeId: "channel-jump"`) or Search prefix matching.
- **Images & empty state:** `expo-image` (`40×30dp`, `cachePolicy="memory-disk"`, `recyclingKey={item.id}`, `transition={0}`, `allowDownscaling={true}`, 2-letter monogram fallback). Empty `category ∩ language` shows focusable `[Clear Language]` (default) and `[Clear All Filters]`.

### 5. Fullscreen Player HUD, Pickers, Error Recovery & Lifecycle
- **TV HUD strips virtual Back & Fullscreen:** Hide both `HUD_BACK` and `HUD_FULLSCREEN` on TV (`app/player.tsx:897`). For JioTV streams, the 6-item strip is `Play/Pause` *(default focus)*, `Mute`, `Quick Guide`, `Audio Language`, `Video Quality`, `Favorite` (`HUD_MAX_IDX = 5` in [app/player.tsx](../app/player.tsx#L33-L40), bound at [line 359](../app/player.tsx#L359)). For M3U IPTV streams lacking native Audio/Quality pickers, define a **per-stream `maxHudIdx`** (mirroring `minHudIdx` at [app/player.tsx:299](../app/player.tsx#L299)) — `4` visible items (`maxHudIdx = 3` in the stripped strip) — or render Audio/Quality as disabled honest single-track slots so D-pad `RIGHT` never steps onto a hidden index.
- **Honest metadata:** `LIVE` badge + real detected resolution only; progress bar only when real EPG `startTime`/`endTime` enclose `now`; `REWIND`/`FAST_FORWARD` seek only when `isSeekable === true`.
- **Zapping & overlays (LIFO `topScope`):** `UP`/`DOWN` and `CH+`/`CH-` (`166`/`167`) update Zap OSD in `0ms` and debounce native stream teardown/load by **`350ms`**. `LAST_CHANNEL` toggles previous channel. `LEFT` opens Quick Guide (`player-guide`, `340dp`); `MENU`/`INFO`/`HUD_AUDIO`/`HUD_QUALITY`/`MEDIA_AUDIO_TRACK` open right drawers (`300dp`; `Auto (Recommended)` default; honest single-track state). `BACK` unwinds picker → guide → HUD → exit player (restoring exact last-watched channel row).
- **Typed error recovery (`scopeId: "player-error"`):**
  - `JIO_PLAN_3012` → default **Next Channel** (+ `Open Guide`, `Back`; 0 retries).
  - `JIO_REAUTH_REQUIRED` → default **Sign In Again** (auto-resumes channel after OTP) (+ `Switch to IPTV`).
  - `GEO_BLOCKED` → honest Indian-IP notice, default **Switch to IPTV** (+ `Retry`; no VPN/bypass copy).
  - `JIO_DRM_UNSUPPORTED` / `JIO_DRM_LICENSE_DENIED` → default **Next Channel** (+ `Open Guide`).
  - `JIO_PLAYBACK_ERROR` / `JIO_CIRCUIT_OPEN` → bounded retry, then default **Retry** (+ `Try 480p`, `Next Channel`).
- **System lifecycle (inside `modules/jiotv-player/`):** `isLooping={channel.isLive === false}`. `FLAG_KEEP_SCREEN_ON` enabled **only** while `isPlaying && AppState === "active" && !error`. `AUDIOFOCUS_GAIN` pauses/ducks on assistant overlays. **Media3 `MediaSession`** (`androidx.media3:media3-session:1.5.1`) publishes title/Now EPG/logo/state with an **`80ms` monotonic (`SystemClock.elapsedRealtime()`) dedupe guard** shared between `MainActivity.dispatchKeyEvent` (`KEYCODE_MEDIA_PLAY_PAUSE`/`PLAY`/`PAUSE`) and a **`ForwardingPlayer` wrapping `exoPlayer` (or `MediaSession.Callback.onMediaButtonEvent`)** — because `MediaSession.Builder(context, exoPlayer)` forwards media-button commands directly by default — so a single remote press never double-toggles playback. Release `MediaSession` cleanly on logout/destroy. Backgrounding pauses immediately, clears WakeLock, updates `MediaSession` to `STATE_PAUSED`, cancels pending zap/EPG timers, and calls **`unloadAsync()` / `stop()` after 30s** to free MediaCodec buffers.

### 6. Overscan, Typography, HDR-Safe Palette & Accessibility
- **Overscan:** Export `TV_OVERSCAN_X = 48` and `TV_OVERSCAN_Y = 27` (exact 5% of `960×540dp`) in [utils/tv-utils.ts](../utils/tv-utils.ts#L95-L96) and mark legacy `TV_SAFE_MARGIN_X = 40` / `TV_SAFE_MARGIN_Y = 24` as `@deprecated` aliases pointing to a unified migration schedule so two competing names do not diverge long-term. **Phase 1 updates `TVTabSidebar.tsx:288` (`paddingLeft: 16 → 48dp`) together with `TV_SIDEBAR_COLLAPSED_WIDTH` (`64 → 96dp`), `TV_SIDEBAR_EXPANDED_WIDTH` (`208 → 240dp`), and [tv-utils.test.ts:128-129](../utils/__tests__/tv-utils.test.ts#L128-L129)** so neither the collapsed monogram nor the expanded logo and `[IPTV | JioTV]` pill clip under 5% overscan.
- **Typography tokens (bypassing `getFontSize()`'s `26dp` cap):** `28dp` screen header, `22dp` section/overlay title, `17–18dp` row/body (`24dp` dialpad digits), `15–16dp` EPG/buttons, **`14dp` absolute floor**. Fix `app/(tabs)/_layout.tsx:27` (`fontSize: isTV ? 14 : 12`) to reach `0 / 0 / 0` on `tv_static_audit.py --strict`.
- **HDR-safe tokens (WCAG verified):** `#12131C` canvas, `#1B1C2A` panel, `#222436` chip, `#E6E2DC` text (`14.33:1`), `#9D9791` secondary (`6.40:1`), `#E0A138` focus ring (`8.21:1`), `#6AA6E8` JioTV badge (`7.25:1`), `#E86E6E` error (`6.06:1`), `#459A49` success (`5.26:1`), `#D96B78` (`5.57:1`), solid `rgba(18, 19, 28, 0.92–0.94)` HUDs (no `expo-blur` over video). Replace legacy `rgba(255, 179, 56, ...)` leaks in touched files.
- **Motion & A11y:** GPU `transform`/`opacity` `<= 180ms` (`useNativeDriver: true`) with `isReduceMotionEnabled()` snap-to-zero; combined single-swipe `accessibilityLabel` on channel rows; `accessibilityViewIsModal={true}` on modals; TV-native copy only (*"Press OK"*, *"Press Menu"*, *"Press Back"*, zero *"Tap"*/*"Swipe"*).

---

## Phased Rollout, Targets & Verification Plan

### Quantitative Targets (Fire TV Stick Lite, 1–1.5 GB RAM, Non-Jio Indian Wi-Fi)
- **Zap latency (first frame):** `<= 2.5s` p50 (`<= 4.0s` p95) cold; `<= 1.2s` p50 (`<= 2.0s` p95) warm.
- **120s `__hdnea__` renewal:** `0` black-frame flashes and `0` decoder resets across a 6-minute soak.
- **Catalog, EPG & search:** `<= 400ms` atomic WAL swap (~1,000 channels); `<= 50ms` **merged** search (25k M3U + 1k JioTV, benchmarked against [app/(tabs)/search.tsx](../app/(tabs)/search.tsx#L68-L85)); `jiotv_cache.db <= 25 MB`.
- **Memory & storage:** `<= 220 MB` total PSS during active 1080p stream; `<= +45 MB` PSS delta on mode switch; `<= 4 KB` JioTV AsyncStorage; `< 10%` `gfxinfo` jank.
- **APK size (`armeabi-v7a` baseline `34.54 MiB`):** Phase 1 adds ~3–5 MB DEX and **0 new `.so` files** (note: [android/gradle.properties](../android/gradle.properties#L32) builds all 4 ABIs — `armeabi-v7a,arm64-v8a,x86,x86_64` — by default; pass `-PreactNativeArchitectures=armeabi-v7a` for Fire TV Stick Lite test builds until Phase 2 ABI splits); Phase 2 targets `<= 34.54 MiB`.

### Execution Phases
1. **Phase 0 — Live Non-Jio ISP Verification & Repo Hygiene (1–2 days):** Pin `adyukt/livetv` commit/license and run the Phase 0 checklist in the Technical Appendix. Fix `app/error-boundary.tsx` (`:24–28`, `:42–45`, `:51–65`, `:67–71`, `:97`, `:98–102`, `:111`), expand `SENSITIVE_QUERY_PARAM_RE` (and note adjacent gap: `isPrivateOrLoopbackHost` in [utils/m3u-parser.ts](../utils/m3u-parser.ts#L19-L53) omits CGNAT `100.64.0.0/10` and multicast), fix `background-fetch.ts` interval leak, fix `isLooping={channel.isLive === false}` (`app/player.tsx:747`), call `unloadAsync()` on the intro `<Video ref={videoRef}>` on skip/finish/unmount ([app/_layout.tsx](../app/_layout.tsx#L185-L199)), fix `app/(tabs)/_layout.tsx:27` (`fontSize: isTV ? 14 : 12`), add percent-decoded deep-link allowlist, add explicit `ACCESS_NETWORK_STATE` to `app.json`, add scoped `network_security_config.xml` + `android:networkSecurityConfig="@xml/network_security_config"`, gate `EX_DEV_CLIENT_NETWORK_INSPECTOR=false` and `ALLOW_E2E_SCREENCAP=false` for release, and extend `scripts/e2e_firetv.py` manifest assertions.
2. **Phase 1 — Isolated Native JioTV Mode (Flagged Off):** Build `modules/jiotv-player/` (Expo Modules API, Media3 `1.5.1` incl. `media3-session:1.5.1`, `JioHttpDataSource` + port-443/IPv6/body-size caps + injectable `DnsResolver`/`IpPolicy`, `JioResolvingDataSource` + interruptible `CompletableFuture` bridge, split `JioMediaDrmCallback` + per-channel multi-DRM swap & `zapGeneration`, `JioDrmSessionController` on `applicationLooper` + session-latched L1→L3 error map, `AndroidKeyStoreVault` + `sessionEpoch`, `JioTVCacheDb` in `noBackupFilesDir` with out-of-tx pre-DDL `INCREMENTAL`, `SingleFlightTokenCoordinator` with waiter-count cancellation, `JioLoadErrorHandlingPolicy`, closed typed `JioDiagnosticsRing` with regex-validated `channelId`, crash-loop quarantine, `TVSystem` WakeLock/`AudioFocus`/Media3 `MediaSession` (`ForwardingPlayer` dedupe)/owner-keyed `claimDigits` ref-count) + `plugins/with-jiotv.js` registered in `app.json` + R8 keep rules (`icu.jehadurre.jiotv` + Media3) in `proguard-rules.pro` (validate `enableProguardInReleaseBuilds=true` in Phase 1 before Phase 2); build JS `useJioTVStore`, `jiotv://channel/<id>` sentinel resolver, orphaned `jiotv:*` UX, `TVTabSidebar` `48dp` safe-zone (`96`/`240dp` rail widths) + source toggle, zero-IME OTP modal (`60s` native cooldown, `FLAG_SECURE`), 2-col 800+ browser, TV player HUD (per-stream `maxHudIdx`)/pickers/error cards, `.web.ts` stub, `useTVRemoteControl.ts` extensions, and `MainActivity.kt` key mappings (`KEYCODE_GUIDE`, directional repeat preserved, preserving `KEYCODE_INFO`→`onMenu` fallback).
3. **Phase 2 — Single-Engine Consolidation:** Migrate IPTV/M3U player, preview, and intro video off `expo-av`; remove `expo-av` (keeping explicit `androidx.media3:media3-session:1.5.1` pin); swap `JioHttpDataSource` transport to OkHttp `4.12.0` (`followRedirects(false)`, `followSslRedirects(false)`, pinned validated `Dns` closing TOCTOU, zero logging in release); enable ABI splits + R8.

### Automated Verification Gates
- **Static & Type:** `tv_static_audit.py . --strict` (`0 Blockers, 0 Majors, 0 Minors`), `npm run typecheck`, `expo export -p web` (verifies `.web.ts` stub + `?tv=1`).
- **JS Unit Tests (Jest + RNTL, `>= 90%` coverage on new/changed code):** `useJioTVStore` isolation, `jiotv:` / `jiotv://channel/<id>` sentinel guards, orphaned `jiotv:*` UX, `error-boundary.tsx` (incl. `:51–65` listeners), `SENSITIVE_QUERY_PARAM_RE`, deep-link allowlist, `background-fetch` cleanup, Search debounce/`requestId`, OTP validation/cooldown, `topScope` gating, `isLooping`, Web fallback.
- **Kotlin Unit Tests (JUnit + Robolectric + `MockWebServer` + JaCoCo, `>= 90%`):**
  - `JioHttpDataSource`: `instanceFollowRedirects=false`, relative `Location`, hostname normalization/trailing-dot/IPv6-scope-ID rejection, port restriction (default `-1` / `443` only), userinfo rejection, `301`/`302`/`303` POST rejection, `307`/`308` POST preservation, cross-host strip (GET) vs hard-reject (POST), SSRF rejection (`127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `192.168.1.1`, `100.64.0.1`, `::1`, `fc00::1`, `fec0::1`, `64:ff9b::10.0.0.1`, `64:ff9b:1::10.0.0.1`, `2002::1`, `2001:db8::1`, `::ffff:127.0.0.1`, `fe80::1%eth0`) via real `IpPolicy` while happy-path redirects run via injectable `DnsResolver`, non-streaming body-size cap abort (`256 KB` / `64 KB` / `10 MB` / `2 MB`), `>5` hop abort, `https→http` downgrade block, `Range` / `BaseDataSource` callbacks, interrupt/5s budget abort.
  - `JioMediaDrmCallback`: split test verifying **`executeProvisionRequest` sends ZERO Jio auth/session headers, performs NO JWT refresh retry on `401`/`403`, rejects non-provisioning hosts, and uses the Phase 0-confirmed provisioning wire format**; concurrency test verifying zero header races on `executeKeyRequest` + single `401`/`403` retry; inline ClearKey via `LocalMediaDrmCallback`; multi-DRM zap swap cancelling prior `zapGeneration`.
  - `JioDrmSessionController`: L1→L3 executes strictly on `applicationLooper`, only on enumerated fallback-eligible errors (never `403`/`3012`/HDCP), latches per app session, detaches (`stop()`/`clearMediaItems()`) before release, and never double-releases `FrameworkMediaDrm`.
  - `SingleFlightTokenCoordinator` (interruptible `CompletableFuture` waiter-count cancel + `Thread.currentThread().interrupt()` restore, server `Date` monotonic TTL + missing/invalid fallback), `AndroidKeyStoreVault`, OTP `60s` cooldown + clock-rollback clamp + 5-attempt cap + `CharArray` wipe, `JioTVCacheDb` (`noBackupFilesDir`, out-of-transaction pre-DDL `auto_vacuum=2`), `JioDiagnosticsRing` (200-event closed typed struct, `channelId` regex guard, zero free-form strings), `MediaSession` (`ForwardingPlayer` / `onMediaButtonEvent`) + `MainActivity` `80ms` dedupe + release on logout/destroy, owner-keyed `claimDigits` ref-count + unclaimed passthrough, `JioTVPlayerView` `viewToken` unmount guard.
- **Fire TV E2E (`scripts/e2e_firetv.py` Phases 0–12):**
  - **Phase 8:** Source switch + unauthenticated Login Gate `Back` restores IPTV + PSS delta `< +45 MB`.
  - **Phase 9:** Zero-IME OTP (`mInputShown=false`), `KEYCODE_0..9`/`DEL`, wrong-OTP preserves phone, sign-out default = `Cancel`, CI screenshot redaction.
  - **Phase 10:** 25× rapid `DPAD_DOWN`, category∩language filter, `KEYCODE_1 0 1` jump OSD, `MENU → Jump to Channel #`, `gfxinfo` jank `< 10%`, zero browse-time decoder.
  - **Phase 11:** Zero virtual Back/Fullscreen buttons, **`KEYCODE_CHANNEL_UP` (`166`) / `KEYCODE_CHANNEL_DOWN` (`167`)**, `LEFT` guide, `MENU`/`INFO` pickers, `BACK` restore, `FLAG_KEEP_SCREEN_ON` toggle, `KEYCODE_HOME` → `media_session` `state=2` (`PAUSED`).
  - **Phase 12:** Fixture errors (`3012`, `REAUTH_REQUIRED`, `GEO_BLOCKED`, `DRM_UNSUPPORTED`) + TalkBack smoke test.
  - **Manifest & soak checks:** `ACCESS_NETWORK_STATE` present, `android:networkSecurityConfig="@xml/network_security_config"` present, **no** `jiotv` intent-filter, `debuggable="false"`, `EX_DEV_CLIENT_NETWORK_INSPECTOR` disabled and `ALLOW_E2E_SCREENCAP=false` in release, 6-minute renewal soak (0 flashes), `logcat`/artifact secret-leak regex scan.

### Human 10-Foot Physical Couch Verification Checklist (Required Before Release)
- [ ] **Overscan & bezels:** Verify sidebar logo, `[IPTV | JioTV]` pill, Language pill, channel `#`, Now/Next HUD, Quick Guide, right drawers, and jump OSD are unclipped (`48×27dp`) on a TV panel with overscan enabled.
- [ ] **10-foot legibility:** From ~3 m (10 ft), confirm channel numbers, names, `LIVE`/resolution badges, Now/Next EPG, dialpad digits, OTP boxes, errors, and remote legends (`>= 14dp`) are crisp without squinting.
- [ ] **Dark-room HDR comfort:** Verify `#E0A138` focus rings, `#6AA6E8` badges, `#E6E2DC` text, modal scrims, and captions do not bloom, halo, or crush shadows.
- [ ] **Physical remotes:** Test both a numberless **Alexa Voice Remote** (`MENU` jump, D-pad repeat, `Play/Pause`, `Back`) and a numpad Android TV remote (`0–9`, `CH+/-`, `INFO`, `LAST_CHANNEL`), plus `350ms` zap feel and multi-step `Back` restore.
- [ ] **IME & OTP flow:** Complete real mobile + OTP login using only the remote (zero unexpected fullscreen IME, wrong-OTP retry keeps phone), plus `"Use System Keyboard"` `DPAD_UP`/`DOWN` escape.
- [ ] **Ambient Mode, Audio Focus & lifecycle:** Play past screensaver timeout (stays awake); pause (screensaver fires); trigger Alexa/Google Assistant (clean pause/duck); press `Home` (immediate pause + wake-lock clear); resume after 30s (clean live-edge reload).
- [ ] **TalkBack / VoiceView pass:** Confirm Source pill, dialpad keys, combined channel rows, pickers, error cards, and sign-out modal announce clear roles/states and remain navigable.
- [ ] **Weakest supported hardware:** Spot-check cold start, 800+ channel scroll stutter, 5× source switch, 20 sequential zaps, zero OOM kills, and thermals on **Fire TV Stick Lite (1 GB RAM)**.

---

## Risks & Locked Decisions

### Key Risks & Mitigations
- **Unofficial API / ToS / upstream drift (HIGH, no OTA):** Mitigated by Phase 0 pinning & live verification, opt-in ToS disclosure, persisted OTP cooldowns/attempt caps, 3-tier kill-switch, crash-loop auto-quarantine, and clean APK rollback.
- **DNS-rebinding TOCTOU on Phase 1 `HttpURLConnection` (MEDIUM — Accepted for Ph 1):** Mitigated by TLS hostname verification + strict Jio host allowlist; closed completely by OkHttp `4.12.0` pinned `Dns` in Phase 2.
- **Stale release build config & debug signing (HIGH):** Existing release config disables R8, enables `EX_DEV_CLIENT_NETWORK_INSPECTOR=true`, and signs with `debug.keystore`. Add release CI gates and env-injected signing key before distribution.
- **Temporary dual-decoder RAM footprint in Phase 1 (MEDIUM):** Mitigated by explicit intro `unloadAsync()`, preview teardown on blur/modal/JioTV focus, and singleton shared Media3 `ExoPlayer`.
- **No certificate pinning (ACCEPTED):** Omitted so CDN cert rotations cannot brick playback without OTA; Fire OS 7 (API 28) trusts system roots natively (verified in Phase 0).

### Locked Decisions (Signed Off)
1. **v1 Scope:** **Live TV + Now/Next EPG + Audio/Quality picker** (**7-day Catch-up Replay explicitly excluded from v1**).
2. **Branching & PR Policy:** Dedicated integration branch **`feat/jiotv-mode`** branched from `main`; all JioTV ticket PRs (`task/jiotv-*`) target `feat/jiotv-mode` and merge automatically once verification and fresh-context review gates pass (`allow_auto_merge` enabled on `ashuchan/doogyTV`).
3. **Project-Local External Skills Installed (`.agents/skills/`):** 9 curated skills installed strictly inside `doggyTV/.agents/skills/` (zero mutation to `agent-kit` or `~/.gemini/config/plugins/`; upstream licenses saved as `LICENSE.upstream.txt`):
   - `sunnat629/android-media-pack` (`Apache-2.0`): `media3-drm-widevine-setup`, `media3-datasources-networking`, `media3-hls-dash-adaptive-streaming`, `media3-view-ui-player`, `media3-test-utils-robolectric`
   - `android/skills` (`Apache-2.0`): `android-intent-security`, `r8-analyzer`
   - `zakariaf/ReactNative-Skills` (`MIT`): `native-modules-and-new-architecture`
   - `rajivmanivannan/rn-new-arch-migration-skill` (`MIT`): `rn-new-arch-migration`

---

<details>
<summary><strong>Technical Appendix — Endpoints, Dependencies, Citations & Candidate Skills</strong></summary>

### Verified Repo Citations
- [app/player.tsx](../app/player.tsx#L741-L747) — `<Video` (`741`), `source` (`744`), hardcoded `isLooping` (`747`); [lines 33–40](../app/player.tsx#L33-L40) `HUD_MAX_IDX` & focus constants, [line 299](../app/player.tsx#L299) `minHudIdx`, [line 359](../app/player.tsx#L359) `Math.min(HUD_MAX_IDX, idx + 1)`; [line 554–558](../app/player.tsx#L554-L558) `corsproxy.io` guard; [line 897](../app/player.tsx#L897) `HUD_FULLSCREEN` on TV; [line 644](../app/player.tsx#L644) legacy `rgba(255, 179, 56, 0.18)`.
- [app/_layout.tsx](../app/_layout.tsx#L185-L199) — intro `<Video ref={videoRef}>` never calls `unloadAsync()` on skip/finish/unmount (dual-decoder RAM risk during startup/early tune).
- [app/error-boundary.tsx](../app/error-boundary.tsx#L24-L111) — `console.debug` (`24–28`), `'*'` origin fallback (`42–45`), global `error`/`unhandledrejection` listeners (`51–65`), `console.error` patch (`67–71`), Web raw `message` (`97`) & `stack` (`98–102`), native raw `message` (`111`).
- [utils/m3u-parser.ts](../utils/m3u-parser.ts#L7-L68) — `isSafeHttpUrl` (`7–14`), `SENSITIVE_QUERY_PARAM_RE` (`16–17`), `isPrivateOrLoopbackHost` (`19–53`, adjacent gap: omits CGNAT `100.64.0.0/10` and multicast), `canUseCorsProxy` (`55–68`), `hashChannelId` (`169–181`).
- [app/(tabs)/search.tsx](../app/(tabs)/search.tsx#L68-L85) — linear JS `.toLowerCase().includes` scan after `250ms` debounce.
- [utils/tv-utils.ts](../utils/tv-utils.ts#L39-L156) — Web `?tv=1` / `>=960px` (`39–44`), `TV_SAFE_MARGIN_X=40`/`Y=24` (`95–96`, to be deprecated in favor of `TV_OVERSCAN_X=48`/`Y=27`), `TV_SIDEBAR_COLLAPSED_WIDTH=64` (`97`, Phase 1 → `96`), `TV_SIDEBAR_EXPANDED_WIDTH=208` (`98`, Phase 1 → `240`), `getFontSize(>=24)` cap (`154–156`).
- [utils/__tests__/tv-utils.test.ts](../utils/__tests__/tv-utils.test.ts#L128-L129) — asserts `TV_SIDEBAR_COLLAPSED_WIDTH = 64` and `TV_SIDEBAR_EXPANDED_WIDTH = 208` (update to `96` / `240` in Phase 1).
- [app/(tabs)/_layout.tsx](../app/(tabs)/_layout.tsx#L27) — mobile-only `fontSize: 12` (`tv_static_audit.py` baseline Minor).
- [components/TVTabSidebar.tsx](../components/TVTabSidebar.tsx#L115-L282) — `focusScopeStackLength === 0` (`115`), legacy `rgba(255, 179, 56, ...)` (`233, 237`), `paddingLeft: 16` (`288`, Phase 1 → `48dp` paired with `96`/`240dp` rail widths).
- [app/(tabs)/channels.tsx](../app/(tabs)/channels.tsx#L446-L932) — legacy `rgba(255, 179, 56, ...)` (`446, 482`), named `renderCategoryItem`/`renderTivimateChannelItem` callbacks (`710, 808`), `paddingLeft: TV_SIDEBAR_COLLAPSED_WIDTH + 6` (`932`, shifts `32dp` to `102dp` in Phase 1).
- [app/(tabs)/index.tsx](../app/(tabs)/index.tsx#L552) — `paddingLeft: TV_SIDEBAR_COLLAPSED_WIDTH + 12` (shifts `32dp` to `108dp` in Phase 1).
- [android/app/src/main/java/icu/jehadurre/doggytvapp/MainActivity.kt](../android/app/src/main/java/icu/jehadurre/doggytvapp/MainActivity.kt#L42-L108) — TalkBack early return (`42`), `EditText` `DPAD_UP`/`DOWN` focus parking (`46–74`), `KEYCODE_INFO` → `"menu"` mapping (`88–93`), `isActionKey` excluding directional keys (`100–108`).
- [hooks/useTVRemoteControl.ts](../hooks/useTVRemoteControl.ts#L4-L21) — current callbacks (no `onInfo`/`onDigit`/`onBackspace`/`onAudioTrack`/`onCaptions`/`onGuide`/`onLastChannel` yet).
- [android/app/src/main/AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml#L22-L38) — `usesCleartextTraffic="true"` (`22`, add `android:networkSecurityConfig="@xml/network_security_config"`), `expo.modules.updates.ENABLED="false"` (`23`), allowed schemes `doggytv` & `icu.jehadurre.doggytvapp` (`32–38`; no `jiotv`).
- [android/gradle.properties](../android/gradle.properties#L32-L53) — 4-ABI build (`32`), `newArchEnabled=true` (`38`), `EX_DEV_CLIENT_NETWORK_INSPECTOR=true` (`53`).
- [android/app/build.gradle](../android/app/build.gradle#L68-L113) — R8 default `false` (`68`), `signingConfigs.debug` on release (`112`).
- [android/app/proguard-rules.pro](../android/app/proguard-rules.pro#L1-L14) — currently only `reanimated` and `turbomodule` keep rules (add Media3 + Expo module rules in Phase 1).
- [app.json](../app.json#L27-L48) — only `INTERNET` declared (add `ACCESS_NETWORK_STATE`); `plugins` has only `['expo-router', 'expo-asset']` (add `'./plugins/with-jiotv'`).
- [android/settings.gradle](../android/settings.gradle#L35) — `useExpoModules()` autolinking (`expo-modules-core 2.2.3`; auto-discovers `./modules`).
- [scripts/e2e_firetv.py](../scripts/e2e_firetv.py#L55-L65) — `FORBIDDEN_RELEASE_PERMISSIONS` + Phases `0–7`.

### Reference Non-Jio-Network JioTV Mobile API Surface (`adyukt/livetv`)
- **Send OTP:** `POST https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/send` (Base64 `+91<10-digits>`)
- **Verify OTP:** `POST https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/verify` (`devicetype=phone`, `os=android`, `appname=RJIL_JioTV`)
- **JWT Refresh:** `POST https://auth.media.jio.com/tokenservice/apis/v1/refreshtoken?langId=6`
- **Session Recovery:** `GET https://tv.media.jio.com/apis/v2.0/loginotp/refresh?langId=6` → `POST https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/exchangetoken`
- **Playback URL:** `POST https://jiotvapi.media.jio.com/playback/apis/v1.1/geturl` (`isott=false`, `devicetype=phone`, `versionCode=422`, `stream_type=Live&channel_id=<id>`)
- **Public Catalog (no login):** `GET https://jiotvapi.cdn.jio.com/apis/v3.1/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=422` (+ 9-channel `v1.4` allowlist)
- **Public EPG (no login):** `GET https://jiotvapi.cdn.jio.com/apis/v1.3/getepg/get?offset=<day>&channel_id=<id>&langId=6`

### Pinned Phase 1 Media3 Dependencies (Zero New `.so` Files)
- `androidx.media3:media3-exoplayer:1.5.1`
- `androidx.media3:media3-exoplayer-hls:1.5.1`
- `androidx.media3:media3-exoplayer-dash:1.5.1`
- `androidx.media3:media3-datasource:1.5.1`
- `androidx.media3:media3-ui:1.5.1`
- `androidx.media3:media3-session:1.5.1` *(explicitly pinned for `androidx.media3.session.MediaSession`; no fragile transitive reliance on `androidx.media:media` after `expo-av` removal in Phase 2)*
- `androidx.media3:media3-common:1.5.1`

### Unified Retry & Circuit-Breaker Matrix
| Condition | Owner & Action | Cap / Backoff |
| :--- | :--- | :--- |
| HTTP `401` / `403` (stream) | Invalidate → single-flight refresh / `exchangetoken` → retry (or `JIO_REAUTH_REQUIRED`) | Max **2 refreshes / 60s / channel** |
| HTTP `401` / `403` (DRM license) | `JioMediaDrmCallback.executeKeyRequest`: 1× JWT refresh → fresh immutable `DataSpec` | **1 retry** |
| HTTP `401` / `403` (Widevine provisioning) | `JioMediaDrmCallback.executeProvisionRequest`: **no JWT refresh, no Jio headers** | **0 auth retries** |
| Jio error `3012` | Fail fast (`C.TIME_UNSET`), preserve session, persist scope marker, emit `JIO_PLAN_3012` | **0 retries** |
| HTTP `429` | Throw `JioRateLimitedException(retryAfterMs)` immediately; async backoff `[2s, 30s]` | Max **2 retries** (60s auth cooldown) |
| HTTP `5xx` / timeout / socket reset | Jittered backoff (`500ms`, `1.5s`, `4s`); skip if offline | Max **3 retries** |
| Widevine L1 acquisition failure | `JioDrmSessionController` on `applicationLooper`: detach → guarded release → rebuild L3 | **1 fallback** |
| Terminal burst | Circuit breaker (`JIO_CIRCUIT_OPEN`) | **5 failures / 60s → 30s cooldown** |
| Non-HTTPS, non-`443` port, private/loopback/site-local/NAT64/6to4/doc IP, IPv6 scope ID, body-size cap exceeded, `>5` hops, userinfo, trailing dot, `301`/`302`/`303` POST, cross-host POST | `JioHttpDataSource` fail fast (`C.TIME_UNSET`) | **0 retries** |

### Deep-Link Allowlist & `SENSITIVE_QUERY_PARAM_RE`
- Percent-decode once (reject residual `%` double-encoding or whitespace), reject extra query params, match `/^(ch-[a-z0-9]+|jiotv:[a-zA-Z0-9_-]{1,32}|demo-\d+)$/`. Never register `jiotv` scheme in `AndroidManifest.xml`.
- Add `__hdnea__`, `hdnea`, `hdnts`, `exp`, `hmac`, `acl` (plus Phase 0 candidate auth params `jct`, `pxe`, `st`, `et`, `b` and any other observed params) to `SENSITIVE_QUERY_PARAM_RE`.

### Phase 0 `adyukt/livetv` Live-Verification Checklist (Gate Before Coding)
- Pin exact commit hash and license.
- Verify exact endpoints/headers (`deviceId`, `uniqueId`, `crmid`, `srno`, `appkey`) on a non-Jio Indian Wi-Fi ISP (e.g., Airtel/ACT).
- Capture actual HTTP redirect chains & CDN hostnames to populate `network_security_config.xml` and `JioHttpDataSource` allowlist (and decide strip vs hard-reject on non-allowlisted media GET redirects).
- Confirm `__hdnea__` transport (query, `Cookie`, or both), ClearKey mode (inline JSON vs remote URL), `3012` scope (account vs per-channel), and exact Media3 `1.5.1` `HttpMediaDrmCallback.executeProvisionRequest` wire format (`signedRequest` query param vs raw POST body) + real `ProvisionRequest.defaultUrl` host.
- Confirm Fire OS 7 (API 28) system-only CA trust and audio-focus / `AUDIO_BECOMING_NOISY` behavior with `MODIFY_AUDIO_SETTINGS` removed.

### Installed Project-Local External Skills (`.agents/skills/` — Audited, 0 Conflicts)
- `android/skills` (`https://github.com/android/skills` — Media3 & Android TV lifecycle patterns)
- `sunnat629/android-media-pack` / `vennamprasad/awesome-android-ai-agent-skills` (pick at most 1 Media3/DRM pack)
- `zakariaf/ReactNative-Skills` / `almasumdev/awesome-react-native-agent-skills` (Expo Modules API / RN 0.76 Bridgeless; `maikotrindade/awesome-react-native-skills` Codegen ref only)
- `rajivmanivannan/rn-new-arch-migration-skill` (RN 0.76 New Arch readiness checklist)

</details>
