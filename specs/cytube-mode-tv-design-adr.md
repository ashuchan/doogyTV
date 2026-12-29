# CyTube Mode for doggyTV — Unified Architecture ADR & Multi-Platform TV-First UX Spec

**Audience:** Engineering team and maintainer reviewing the CyTube Mode architecture before implementation.  
**Status:** **APPROVED & SIGNED OFF** — Fresh-Context Design Review Pass 3 (0 Blockers, 0 Majors).  
**Primary Artifact:** Local Markdown ADR & Multi-Platform TV/Mobile UX Spec (target path: `specs/cytube-mode-tv-design-adr.md`; no production code edited in this phase).  
**Target Devices:** Android TV, Google TV, Amazon Fire TV (including **Fire TV Stick Lite, 1 GB RAM**), Android phones and tablets (including portrait tablets `width >= 768dp`), and static Expo Web (honest unsupported fallback card).  
**Stack:** `react-native-stock` (React Native `0.76.9`, Expo SDK `52`, New Architecture / Fabric enabled, Kotlin `1.9.25`, `minSdk 24`, `compileSdk 35`, `targetSdk 34`, AndroidX Media3 `1.5.1`).

---

## Executive Summary

Add an opt-in, view-only, TV-first **CyTube Mode** (synchronized multi-user watch rooms compatible with `cytu.be` and self-hosted `calzoneman/sync` instances) inside `doggyTV` by introducing a **zero-secret shared media core (`modules/tv-media-core/`, package `com.ashuchan.mediacore`)** alongside an **isolated native protocol module (`modules/cytube-player/`, package `com.ashuchan.cytube`)**. Existing `modules/jiotv-player/` retains exclusive private custody of `AndroidKeyStoreVault`, `JioTVCacheDb`, Widevine/ClearKey DRM, and `SingleFlightTokenCoordinator` while delegating shared Media3 playback arbitration, surface hosting, hardened HTTPS transport, and owner-scoped remote key/screen-security bridges to `:tv-media-core`.

All CyTube networking runs natively in Kotlin over **Engine.IO v4 / Socket.IO v4** using pure-JVM `org.java-websocket:Java-WebSocket:1.5.7` (**0 new `.so` libraries**, **0 OkHttp `3.14.9` conflict** with `expo-av`) paired with:
- **IP-pinned, TOCTOU-free HTTPS/WSS transport** (single DNS resolution per hop, dual-stack fallback across validated IPs, fresh per-hop `SniValidatingSSLSocketFactory(originalHost)` rewriting `peerHost` for Conscrypt HTTPS verification without DNS re-resolution, and immutable `logicalUri` for Media3 HLS/DASH relative redirects/segments);
- **Pre-JSON raw-prefix allowlisting** (closed 14-event read-only playback set parsed strictly before JSON allocation, dropping chat/JS/CSS/MOTD/polls in O(1)) and a **hostile-room WebSocket flood breaker**;
- **Bounded O(n) HTML directory scanning**, a **closed media-type allowlist (`{"fi", "hl", "cm", "yt"}` — banning `cu` custom HTML embeds outright)**, and a **strict `1.0f` monotonic drift-correction sync governor** (deadband, `STATE_BUFFERING` guard, `5s` seek cooldown, and `SYNC_DEGRADED` seek-storm breaker);
- **Zero-PII structured diagnostics (`CyTubeDiagnosticsRing`)** and **independent dual crash-loop quarantines**.

Roll out across **four reversible phases** gated by a **Phase 0 hardware/protocol verification spike**:
- **Phase 0 (1–2 days):** Live `cytu.be` protocol/markup verification + 1 GB Fire TV Stick Lite WebView PSS pivot spike + `react-native-webview@13.12.5` `req.isMainFrame` / YouTube Error 153 / merged-manifest permission audit.
- **Phase 1 (Zero WebView, Flagged Off by `BuildConfig.ENABLE_CYTUBE_MODE=false`):** Ship `:tv-media-core` + `:cytube-player` for native Media3 room playback (`fi`, `hl`, `cm` with server-pre-resolved `meta.direct` + error-resilient capped WebVTT sidecars), adaptive 3-source TV sidebar (`[ A | B ]` for 2 sources; `[ CyTube ▾ ]` → `SourcePickerModal` for 3+), `<MobileSourceBar />` on all non-TV devices (fixing portrait tablet `channels.tsx` layout and providing a non-TV JioTV list fallback), unified Search integration, owner-scoped `MainActivity.kt` `SecureScreenHost`/`TVKeyBridge`, and static Expo Web unsupported card with zero `corsproxy.io` leakage.
- **Phase 2 (Gated by Phase 0 Fire TV PSS Spike):** Ship lazy, nonce-CSP and `req.isMainFrame`-locked `react-native-webview@13.12.5` for `yt` room playback with unconditional `ExoPlayer` decoder release before WebView mount, threshold-aware RAM gating, non-interpolated JS→WebView dispatch, and `MainActivity.kt` WebView D-pad fall-through escape.
- **Phase 3 (Consolidation):** Migrate legacy M3U player, channel preview, and intro splash onto `:tv-media-core`, retire `expo-av`, upgrade `SafeHttpDataSource` cleanly to OkHttp `4.12.0` pinned `Dns`, and reclaim DEX/APK headroom.

---

## §1. What / Why / How

### What We Are Building
- An opt-in, **view-only** CyTube watch-room mode (video + synchronized playback + queue drawer + room password gate + custom `calzoneman/sync` instance manager; **chat is excluded from v1** to protect 10-foot readability, low-RAM Fire TV stability, and moderation/XSS attack surface).
- A three-source architecture (`IPTV` / `JioTV` / `CyTube`) with zero cross-source secret leakage, strangler-fig outer wrapper dispatchers in `app/player.tsx` and `app/(tabs)/channels.tsx`, fail-closed external deep-link gating, non-destructive `cytube:*` Favorites/Recently Watched/Custom Groups/Search coexistence, and an honest static Expo Web fallback (`services/cytube-adapter.web.ts`).
- Defense-in-depth across untrusted public/self-hosted rooms: compile-time + runtime kill switches, closed media-type allowlist, pre-JSON 14-event allowlist + flood circuit breaker, IP-literal DNS-pinning (closing DNS-rebinding TOCTOU on both HTTP and WebSocket in Phase 1), bounded WebSocket continuation framing, linear-time HTML scanning, zero-PII diagnostics, and independent crash-loop quarantines.

### Why This Design Beats Alternatives
- **No OTA hotfixes:** [AndroidManifest.xml](../android/app/src/main/AndroidManifest.xml#L24) sets `expo.modules.updates.ENABLED="false"`. Compile-time gating (`doggytv.enableCyTubeMode=false`), runtime feature flags, and dual crash-loop auto-quarantines (`CYTUBE_QUARANTINED` and `YT_WEBVIEW_QUARANTINED`) ensure an upstream CyTube breaking change or low-RAM WebView crash never bricks M3U or JioTV playback.
- **Strict secret-boundary isolation:** Merging CyTube directly into `modules/jiotv-player/` would co-locate untrusted third-party room HTML/WebSocket parsers in the same Kotlin package as `AndroidKeyStoreVault` and Jio JWTs. Extracting a **zero-secret `:tv-media-core`** preserves `jiotv-player`'s private vault custody while eliminating duplicated `ExoPlayer`, `MediaSession`, `AudioFocus`, `SurfaceView`/`SubtitleView`, `SafeHttpDataSource`, `SecureScreenHost`, and `TVKeyBridge` logic.
- **OkHttp `3.14.9` conflict avoidance:** `expo-av` (`~15.0.2`) at [package.json:25](../package.json#L25) pins legacy OkHttp `3.14.9` until Phase 3 removes it. Using `org.java-websocket:Java-WebSocket:1.5.7` (pure JVM, ~140 KB JAR, 0 `.so`) + IP-literal-rewritten `HttpsURLConnection` with `SniValidatingSSLSocketFactory` inside `SafeHttpDataSource` closes DNS-rebinding TOCTOU in Phase 1 with zero dependency conflict.
- **1 GB Fire TV Stick Lite survivability:** Deferring `react-native-webview` to Phase 2 behind a quantitative Phase 0 PSS pivot gate guarantees Phase 1 ships with zero Chromium renderer overhead (~90–140 MB PSS saved), while Phase 2 unconditionally releases Media3 `ExoPlayer` before mounting WebView so single-decoder hardware never contends.

### How It Fits Together

```mermaid
flowchart TB
  subgraph JS["React Native 0.76.9 / Expo 52 (Zero Raw Secrets, Strangler-Fig Dispatch)"]
    TABS["TVTabSidebar (adaptive 2/3-source) + MobileSourceBar (all non-TV)"]
    MODALS["In-Tree TVModalContainer (SourcePicker, CyTubePassword, Queue, MediaTrackDrawer, Errors)"]
    DISPATCH["Outer Route Wrappers: app/player.tsx (fail-closed gate) & app/(tabs)/channels.tsx"]
    CSTORE["useCyTubeStore (7-key partialize, hard <=8192 B UTF-8 guard)"]
    NAV["useTVNavigationStore (activeSource: iptv | jiotv | cytube)"]
    UNI["services/unified-channels.ts (IPTV + JioTV + CyTube resolver & search merge)"]
    WEB["services/cytube-adapter.web.ts (honest unsupported card; 0 corsproxy.io)"]
    YT["Phase 2: Lazy Hardened CyTubeYouTubeWebView (nonce CSP, isMainFrame lock, typed dispatch)"]
  end

  subgraph CORE["modules/tv-media-core (com.ashuchan.mediacore — Zero Secrets, Media3 1.5.1)"]
    MCMOD["TVMediaCoreModule (ComponentCallbacks2, WakeLock, owner-scoped SecureScreen, caps)"]
    ARB["MediaCoreArbiter (owner-fenced ExoPlayer, MediaSession, AudioFocus, unconditional release)"]
    SURF["MediaSurfaceHostView (AspectRatioFrameLayout + Fabric re-measure + SurfaceView + SubtitleView)"]
    HTTP["SafeHttpDataSource (immutable logicalUri, IP-pinned dual-stack, per-hop SNI peerHost)"]
    KEY["TVKeyBridge + owner-scoped SecureScreenHost (claimDigits, 80ms dedupe, mediaKeyConsumeOwners)"]
  end

  subgraph CYT["modules/cytube-player (com.ashuchan.cytube — Isolated Untrusted Protocol)"]
    CMOD["CyTubeModule (ENABLE_CYTUBE_MODE gate, joinGeneration fence, slug/registry checks)"]
    DIR["CyTubeDirectoryClient + CyTubeDirectoryScanner (O(n) scanner, 512 KB cap, heuristic NSFW)"]
    WS["EngineIoV4Client (Java-WebSocket 1.5.7, BoundedDraft6455, pre-JSON 14-event filter, flood breaker)"]
    RES["CyTubeMediaResolver (allowlist fi/hl/cm/yt, cu banned, port 443, <=8 VTT treatErrorsAsEOS)"]
    SYNC["CyTubeSyncGovernor (strict 1.0f, deadband, buffering guard, 5s cooldown, SYNC_DEGRADED)"]
    RING["CyTubeDiagnosticsRing (200-entry zero-PII FIFO, 8-char SHA-256 roomHash)"]
    QUAR["CyTubeQuarantineStore (IO commit, background clear, foreground re-arm)"]
  end

  subgraph JIO["modules/jiotv-player (com.ashuchan.jiotv — Private Vault & DRM Custody)"]
    JMOD["JioTVModule + AndroidKeyStoreVault + JioTVCacheDb + DRM + TokenCoordinator"]
  end

  TABS --> NAV
  DISPATCH --> CSTORE
  DISPATCH --> MODALS
  DISPATCH --> UNI
  DISPATCH -->|".android.ts"| CMOD
  DISPATCH -->|".android.ts"| SURF
  DISPATCH -.->|"Phase 2 yt only"| YT
  DISPATCH -.->|".web.ts"| WEB
  CMOD --> DIR
  CMOD --> WS
  CMOD --> RES
  CMOD --> SYNC
  CMOD --> RING
  CMOD --> QUAR
  CMOD --> ARB
  DIR --> HTTP
  RES --> HTTP
  SYNC --> ARB
  JMOD -->|"api :tv-media-core"| ARB
  JMOD --> HTTP
  JMOD --> KEY
  CMOD --> KEY
  ARB --> SURF
  MCMOD --> ARB
```

```mermaid
sequenceDiagram
  participant JS as CyTubePlayerScreen (JS)
  participant Mod as CyTubeModule (Kotlin)
  participant Arb as MediaCoreArbiter (:tv-media-core)
  participant Http as SafeHttpDataSource (IP-Pinned)
  participant WS as EngineIoV4Client (Java-WebSocket)
  participant Cy as CyTube Instance / Shard (HTTPS/WSS)
  participant Gov as CyTubeSyncGovernor

  Note over JS: 350ms room-zap debounce; fail-closed gate ran before mount
  JS->>Mod: connectRoom(instanceId, slug)
  Note over Mod: Verify ENABLE_CYTUBE_MODE, slug ^[a-zA-Z0-9_-]{1,30}$,<br/>registered instanceId; increment joinGeneration fence
  Mod->>Http: GET https://<instanceHost>/socketconfig/<slug>.json (<=64 KB, no cross-host redirect)
  Http->>Cy: Single DNS resolve -> DefaultIpPolicy -> dual-stack IP connect + Host + fresh SniValidatingSSLSocketFactory(peerHost)
  Cy-->>Mod: servers[{url:"https://<shardHost>[:port]", secure:true}]
  Note over Mod: Filter secure==true ONLY; shardHost==instanceHost or *.instanceHost;<br/>port in {443,2053,2083,2087,2096,8443}; rewrite -> wss://.../socket.io/?EIO=4&transport=websocket
  Mod->>WS: Connect (validated IP + BoundedDraft6455.copyInstance + HTTPS SNI)
  Cy-->>WS: 0{"sid":...,"pingInterval":25000,"pingTimeout":20000}
  WS->>Cy: 40 (Socket.IO namespace CONNECT)
  Cy-->>WS: 40{"sid":...}
  WS->>Cy: 42["joinChannel",{"name":slug}]
  opt Password-protected room
    Cy-->>WS: 42["needPassword", true]
    Mod-->>JS: onCyTubeState(PASSWORD_REQUIRED)
    Note over JS: Mount CyTubePasswordModal + setSecureScreen("cytube:password", true)
    JS->>Mod: submitPassword(pw)
    WS->>Cy: 42["channelPassword", pw] (wipe CharArray in finally)
  end
  Note over WS: Pre-JSON raw-prefix filter (14 allowed events; drop chat/JS/CSS/polls in O(1))<br/>+ Flood breaker (>60 frames/sec or >10 changeMedia/10s -> CYTUBE_FLOOD_DISCONNECTED)
  Cy-->>WS: 42["channelOpts", {...}] (project strictly {pagetitle<=120, password})
  Cy-->>WS: 42["playlist", [...]] & 42["setCurrent", uid]
  Cy-->>WS: 42["changeMedia", {type, id, meta.direct, meta.textTracks, currentTime, paused}]
  Note over Mod: Verify joinGeneration still current; allowlist {fi,hl,cm,yt}; ban cu -> CYTUBE_UNSUPPORTED_MEDIA
  alt Native media (fi / hl / cm)
    Mod->>Arb: acquirePlayback("cytube:player") + load MediaSource (port 443, <=8 VTT treatLoadErrorsAsEndOfStream=true)
    WS->>Cy: 42["playerReady"]
    loop Coalesced mediaUpdate ticks (<=1/sec)
      Cy-->>WS: 42["mediaUpdate", {currentTime, paused}]
      Gov->>Arb: Strict 1.0f speed: lead-in hold / 2.5s deadband / skip STATE_BUFFERING / >=5s cooldown / >=3 seeks in 30s -> SYNC_DEGRADED
    end
  else Phase 2 YouTube (yt, 11-char ID, RAM gate passed)
    Mod->>Arb: releaseForExternalSurface("cytube:player") [UNCONDITIONAL exoPlayer.release()]
    Mod-->>JS: onCyTubeMedia({type:"yt", videoId, anchorTime, paused})
    Note over JS: Lazy-mount CyTubeYouTubeWebView (nonce CSP, isMainFrame lock, JSON-serialized __cyTubeDispatch, 3.5s deadband at 1.0f)
  end
```

---

## §2. Options & Pros/Cons Matrices

### A. System Architecture Best-of-3 Debate

| Criterion | Option 1: Monolithic (Inside `jiotv-player`) | Option 2: JS-Only `socket.io-client` + `expo-av` | Option 3: Isolated `:cytube-player` + `:tv-media-core` | **Selected Hybrid (Option 3 Spine)** |
| :--- | :--- | :--- | :--- | :--- |
| **Secret Boundary** | Shared package with `AndroidKeyStoreVault` *(high blast radius)* | JS bridge handles untrusted URLs/HTML *(weak SSRF)* | Zero-secret `:tv-media-core`; vault stays private in `:jiotv-player` | **Isolated `:cytube-player` + zero-secret `:tv-media-core`** |
| **WebSocket Engine** | Native OkHttp (clashes with `expo-av` `3.14.9`) | `socket.io-client` in Hermes (GC jank, no IP-pinning, no continuation cap) | Pure-JVM `Java-WebSocket:1.5.7` (0 `.so`, 0 OkHttp clash) | **`Java-WebSocket:1.5.7` + `BoundedDraft6455` + pre-JSON 14-event filter + flood breaker** |
| **DNS-Rebinding TOCTOU** | Unpinned `HttpURLConnection` | Vulnerable (JS `fetch` / OS resolver) | IP-literal connect + `Host` + per-hop SNI `peerHost` + `HostnameVerifier` | **Closed in Phase 1 (HTTP + WS, immutable `logicalUri`); OkHttp `4.12.0` pinned `Dns` in Phase 3** |
| **YouTube (`yt`) Strategy** | Always-bundled WebView Ph 1 *(1 GB Fire TV OOM risk)* | Always-mounted WebView | Ph 1 zero WebView (`fi`/`hl`/`cm`); Ph 2 lazy hardened WebView | **Ph 1 zero WebView; Ph 2 lazy `react-native-webview@13.12.5` behind Ph 0 PSS gate** |
| **Sync & Audio Passthrough** | Rate-warping breaks HDMI ARC `AC-3`/`E-AC-3` | JS timers drift and seek-storm | Strict `1.0f` monotonic governor + seek-storm breaker | **Strict `1.0f` everywhere (`2.5s`/`3.5s` deadband, buffering guard, `5s` cooldown, `SYNC_DEGRADED`)** |
| **ExoPlayer / Codec Arbitration** | Single module but tangled lifecycle | Dual engines (`expo-av` + Media3) | Owner-fenced `MediaCoreArbiter` + unconditional release for WebView | **Owner-fenced `MediaCoreArbiter`, owner-scoped `SecureScreenHost`, `TVKeyBridge` ownership** |
| **Web Platform** | Stub | Broken by CORS / `corsproxy.io` risk | Honest `.web.ts` unsupported card | **`services/cytube-adapter.web.ts` honest unsupported card (0 `corsproxy.io` leakage)** |
| **Main Trade-off** | Unacceptable security coupling | Fails SSRF, OOM, and drift control | 2 local Gradle subprojects + Phase 1 `MainActivity.kt` import move | **Clean long-term Media3 spine (`:tv-media-core`) reused in Phase 3 `expo-av` retirement** |

### B. Multi-Source TV & Tablet UX Best-of-3 Debate

| Dimension | Option A: 3-Way Horizontal Pill in Sidebar | Option B: Top Source Tabs on Content Canvas | Option C: Adaptive Sidebar Pill + `SourcePickerModal` + `<MobileSourceBar />` | **Selected Hybrid (Option C)** |
| :--- | :--- | :--- | :--- | :--- |
| **Sidebar Fit (`240dp` / `192dp` inner)** | `[M3U \| JTV \| CYT]` overflows or drops `< 14dp` floor | Preserves rail width but steals `44dp` vertical space on `540dp` TV | 2 sources: `[ A \| B ]`; 3+ sources: `[ CyTube ▾ ]` opening `SourcePickerModal` | **Adaptive: 1 source hidden, 2 sources inline toggle, 3+ sources `[ <Active> ▾ ]` → `SourcePickerModal`** |
| **Collapsed Badge (`96dp` / `39dp` inner)** | Cramped | N/A | 3-char monogram: `"M3U"`, `"JTV"`, `"CYT"` (`14dp` bold) | **`"M3U"` / `"JTV"` / `"CYT"` in `39dp` inner pill (`48dp` usable after `48dp` overscan)** |
| **Portrait Tablets (`width >= 768`, non-TV)** | Stranded (no `TVTabSidebar`; dead `102dp` left margin) | Shown everywhere | Gate both `isTivimateLayout` and `<MobileSourceBar />` on `isTVDevice() \|\| isGoogleTV()` | **Consistent `isTVDevice() \|\| isGoogleTV()` split on `Home` & `Channels` + compact non-TV JioTV list fallback** |
| **Room Browser Layout** | Live auto-preview *(decoder/RAM spike)* | Grid of cards *(no metadata room)* | 2-col static-first (`Instance/Sections` + `Hero Now-Playing Card + FlatList`) | **Static-first 2-col TV browser (0 browse-time decoders); responsive mobile/tablet browser** |
| **Chat on 10-Foot TV** | Side chat pane *(unreadable, XSS/moderation risk)* | Overlay chat ticker *(distracting)* | Excluded in v1 (view-only watch party) | **View-only in v1 (video + queue + sync HUD + room password + instance picker)** |

---

## §3. Final Architecture Specification

### 3.1 Module Layout, Expo Autolinking, R8 Keep Rules & Compile-Time Gate

1. **Three-Module Native Topology (0 new `.so` libraries, 0 `MainApplication.kt` edits):**
   - **`modules/tv-media-core/` (`com.ashuchan.mediacore`):** Zero-secret shared playback, networking, surface, and TV key/screen-security library.
     - `modules/tv-media-core/package.json`: `"name": "tv-media-core"`, `"main": "src/index.ts"`, `peerDependencies: { "expo": "*", "expo-modules-core": "*", "react": "*" }`.
     - `modules/tv-media-core/expo-module.config.json`:
       ```json
       {
         "platforms": ["android"],
         "android": {
           "modules": ["com.ashuchan.mediacore.TVMediaCoreModule"]
         }
       }
       ```
     - `modules/tv-media-core/android/build.gradle`: applies `applyKotlinExpoModulesCorePlugin()`, `useCoreDependencies()`, `useDefaultAndroidSdkVersions()`, `useExpoPublishing()`, sets `namespace 'com.ashuchan.mediacore'`, Java/Kotlin `17`, `defaultConfig { consumerProguardFiles 'consumer-rules.pro' }`, and pins `androidx.media3:media3-{exoplayer,exoplayer-hls,exoplayer-dash,datasource,ui,session,common}:1.5.1` + `androidx.core:core-ktx:1.13.1` + `kotlinx-coroutines-android:1.8.1`.
   - **`modules/cytube-player/` (`com.ashuchan.cytube`):** Isolated untrusted CyTube directory, Engine.IO/Socket.IO v4 client, media resolver, sync governor, diagnostics ring, and quarantine store.
     - `modules/cytube-player/package.json`: `"name": "cytube-player"`, `"main": "src/index.ts"`, `peerDependencies: { "expo": "*", "expo-modules-core": "*", "react": "*" }`.
     - `modules/cytube-player/expo-module.config.json`:
       ```json
       {
         "platforms": ["android"],
         "android": {
           "modules": ["com.ashuchan.cytube.CyTubeModule"]
         }
       }
       ```
     - `modules/cytube-player/android/build.gradle`: `namespace 'com.ashuchan.cytube'`, `defaultConfig { consumerProguardFiles 'consumer-rules.pro' }`, `implementation project(':tv-media-core')`, `implementation 'org.java-websocket:Java-WebSocket:1.5.7'`, Java/Kotlin `17`, `buildFeatures { buildConfig = true }`, and:
       ```groovy
       def enableCyTubeMode = (findProperty('doggytv.enableCyTubeMode') ?: 'false').toBoolean()
       buildConfigField "boolean", "ENABLE_CYTUBE_MODE", enableCyTubeMode.toString()
       ```
   - **`modules/jiotv-player/` (`com.ashuchan.jiotv`):** Retains private custody of `AndroidKeyStoreVault`, `JioTVCacheDb`, `JioTVApiClient`, `SingleFlightTokenCoordinator`, `JioResolvingDataSource`, `JioMediaDrmCallback`, and `JioDrmSessionController`. Adds `api project(':tv-media-core')` in [modules/jiotv-player/android/build.gradle:50-67](../modules/jiotv-player/android/build.gradle#L50-L67), keeps `typealias SecureScreenHost = com.ashuchan.mediacore.SecureScreenHost`, delegates [JioTVModule.kt:172-176, 322, 347](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVModule.kt#L172-L176) to owner token `"jiotv"`, and turns `JioTVKeyBridge` ([JioTVKeyBridge.kt:11-56](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVKeyBridge.kt#L11-L56)) into a thin delegating facade over `com.ashuchan.mediacore.TVKeyBridge` so existing JioTV tests remain source/binary compatible.
   - **Autolinking Contract:** `useExpoModules()` at [android/settings.gradle:35](../android/settings.gradle#L35) discovers `./modules/*` and binds Gradle subprojects `:tv-media-core`, `:cytube-player`, and `:jiotv-player` matching each module's `package.json` `"name"` — requiring zero manual `include` lines or [MainApplication.kt:24-28](../android/app/src/main/java/com/ashuchan/doggytv/MainApplication.kt#L24-L28) edits (verified in Phase 0/1 via `./gradlew projects`).

2. **Compile-Time & Runtime Fail-Closed Gate (`ENABLE_CYTUBE_MODE`):**
   - Define `doggytv.enableCyTubeMode=false` in [android/gradle.properties:53-57](../android/gradle.properties#L53-L57) AND persist it via Expo's `withGradleProperties` mod inside `plugins/with-cytube.js` so `expo prebuild --clean` preserves the default-off flag (overridable via `-Pdoggytv.enableCyTubeMode=true` for local dev, sideload QA, and opt-in E2E runs).
   - `CyTubeModule` exposes `Constant("compileTimeEnabled") { BuildConfig.ENABLE_CYTUBE_MODE }` for JS UI gating (Settings hides or labels CyTube unavailable when `false`).
   - **Native fail-closed invariant:** Every `AsyncFunction` and mutating `Function` on `CyTubeModule` executes `if (!BuildConfig.ENABLE_CYTUBE_MODE) throw CodedException("CYTUBE_DISABLED", "CyTube mode is disabled in this build.", null)` as its first line, and independently validates `slug` (`^[a-zA-Z0-9_-]{1,30}$`) and registered `instanceId` before opening any socket or HTTP connection.
   - **JS fail-closed invariant:** Enforced in `app/player.tsx`'s outer route wrapper before any store mutation or playback hook runs (see §3.2 #1 and §3.6).

3. **Phase 1 `MainActivity.kt` Alignment & R8 Keep Rules (`MEDIACORE_KEEP` + `CYTUBE_KEEP`):**
   - **Phase 1 `MainActivity.kt` migration:** Update [MainActivity.kt:22-23](../android/app/src/main/java/com/ashuchan/doggytv/MainActivity.kt#L22-L23) in **Phase 1** to import `com.ashuchan.mediacore.SecureScreenHost` and `com.ashuchan.mediacore.TVKeyBridge`, and upgrade [MainActivity.kt:25-58](../android/app/src/main/java/com/ashuchan/doggytv/MainActivity.kt#L25-L58) from an integer counter to an **owner-scoped `MutableSet<String>`** honoring `:app`'s `BuildConfig.ALLOW_E2E_SCREENCAP` (`android/app/build.gradle:108, 114`). `FLAG_SECURE` immediately protects `CyTubePasswordModal` in Phase 1 without waiting for Phase 2 and cannot be cleared by JioTV logout/destroy.
   - **Phase 2 `MainActivity.kt` additions (only):** WebView D-pad fall-through escape and `TVKeyBridge.shouldConsumeMediaKeys()` check (detailed in §3.4 & §4.1).
   - **R8 / ProGuard Consumer & Plugin Rules:**
     - `modules/tv-media-core/android/consumer-rules.pro` (attached via `consumerProguardFiles 'consumer-rules.pro'`) keeps:
       - `-keep class com.ashuchan.mediacore.TVMediaCoreModule { *; }`
       - `-keep class com.ashuchan.mediacore.MediaSurfaceHostView { *; }`
       - `-keep class com.ashuchan.mediacore.MediaCoreArbiter { public *; }`
       - `-keep class com.ashuchan.mediacore.SafeHttpDataSource { *; }`
       - `-keep class com.ashuchan.mediacore.SniValidatingSSLSocketFactory { *; }`
       - `-keep class com.ashuchan.mediacore.TVKeyBridge { public *; }`
       - `-keep interface com.ashuchan.mediacore.SecureScreenHost { *; }`
     - `modules/cytube-player/android/consumer-rules.pro` (attached via `consumerProguardFiles 'consumer-rules.pro'`) keeps:
       - `-dontwarn org.slf4j.**` *(required because `org.java-websocket:Java-WebSocket:1.5.7` compiles against `org.slf4j:slf4j-api`, which is absent at runtime on Android release R8 builds)*
       - `-keep class com.ashuchan.cytube.CyTubeModule { *; }`
       - `-keepclassmembers class com.ashuchan.cytube.CyTubeErrorCode { *; }`
       - `-keepclassmembers class com.ashuchan.cytube.CyTubeDiagEventCode { *; }`
       - `-keep class com.ashuchan.cytube.EngineIoV4Client { *; }`
       - `-keep class com.ashuchan.cytube.BoundedDraft6455 { *; }`
       - `-keep class org.java_websocket.** { *; }`
     - Belt-and-suspenders Config Plugin mirror: Extract shared `plugins/lib/proguard-utils.js` with generic `upsertDelimitedBlock(content, beginMarker, endMarker, block)` called by **both** `plugins/with-jiotv.js` (upserting `# BEGIN JIOTV_KEEP` + `# BEGIN MEDIACORE_KEEP`) and `plugins/with-cytube.js` (upserting `# BEGIN MEDIACORE_KEEP` + `# BEGIN CYTUBE_KEEP`, mirroring the exact rules above including `-dontwarn org.slf4j.**`). Existing `PROGUARD_BLOCK` and `upsertProguardBlock` exports at [plugins/with-jiotv.js:142-143](../plugins/with-jiotv.js#L142-L143) remain backward-compatible.

---

### 3.2 Security, TOCTOU-Free HTTP/WebSocket, Deep Links & Content Hardening

1. **Deep-Link Validation & Runtime-Disabled Fail-Closed Gate ([utils/deep-link-validator.ts](../utils/deep-link-validator.ts#L1-L102) & [app/player.tsx](../app/player.tsx#L74-L145)):**
   - Update `DEEP_LINK_CHANNEL_ID_RE` ([deep-link-validator.ts:1-2](../utils/deep-link-validator.ts#L1-L2)):
     ```ts
     export const DEEP_LINK_CHANNEL_ID_RE =
       /^(ch-[a-z0-9]+|jiotv:[a-zA-Z0-9_-]{1,32}|cytube:(official|inst-[a-z0-9]{1,12}):[a-zA-Z0-9_-]{1,30}|demo-\d+)$/;
     ```
   - Tighten `sanitizePlayerRouteId` ([deep-link-validator.ts:83-101](../utils/deep-link-validator.ts#L83-L101)):
     - Reject `/`, `\`, `#`, `..`, ASCII control characters (`[\u0000-\u001F\u007F]`), `://`, `?`, `&`, and whitespace (`\s`) across **all** IDs.
     - Route **any** `rawId` matching `/^(jiotv|cytube):/i` through `validateDeepLinkChannelId(rawId)` **even when `%` is absent**.
     - Keep `rawId.includes("%")` routed through `validateDeepLinkChannelId(rawId)`.
   - **Outer Dispatcher Fail-Closed Gate (`app/player.tsx`):** `PlayerScreen`'s outer wrapper subscribes reactively via `useCyTubeStore((s) => s.enabled)` and `useCyTubeStore((s) => s.customInstances)` (rather than only a one-shot `useCyTubeStore.getState()` read) so cold-start `cytube:*` deep links fail closed before AsyncStorage hydration (`enabled` defaults `false`) yet transition cleanly if persisted `enabled: true` hydrates. It checks `isCyTubeChannelId(sanitizedRouteId)` **first** — before `addToRecentlyWatched` ([player.tsx:748](../app/player.tsx#L748)), before native tuning, and before `<LegacyPlayerScreen />`. Parse `instanceId` and `slug` from `sanitizedRouteId`:
     - If `!compileTimeEnabled || !cyTubeEnabled || cyTubeQuarantined`, **OR** if `instanceId !== "official"` and `instanceId` is not registered in `customInstances`, render a fail-closed unavailable/Settings prompt card (`[Open Settings]` / `[Go Back]`) with **zero** native calls, **zero** WebSocket/HTTP activity, **zero** `addToRecentlyWatched` mutation, and **no** fall-through to `<LegacyPlayerScreen />`.
   - **Native Kotlin Enforcement (`CyTubeModule.kt` & `CyTubeInstanceRegistry.kt`):**
     - Independently enforce `BuildConfig.ENABLE_CYTUBE_MODE`, validate `slug` against `^[a-zA-Z0-9_-]{1,30}$`, and require `instanceId` to be `"official"` or an already-registered `inst-[a-z0-9]{1,12}` inside `CyTubeInstanceRegistry`. Arbitrary hostnames or URLs can never be injected via deep links.
     - Never register `android:scheme="cytube"` in `AndroidManifest.xml`; `cytube://room/<instanceId>/<slug>` is strictly an internal sentinel.

2. **True DNS-Rebinding TOCTOU Prevention — HTTP (`SafeHttpDataSource.kt` in `:tv-media-core`):**
   - **Why `JioHttpDataSource` Must Be Upgraded:** [JioHttpDataSource.kt:181-193, 483](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L181-L193) validates `dnsResolver.resolveAll(host)` and then passes the original hostname URI to `URL(uri.toString()).openConnection()`, creating a DNS-rebinding TOCTOU window between validation and connect.
   - **Phase 1 Solution (Immutable `logicalUri` + Dual-Stack IP-Literal Connect + Fresh Per-Hop `SniValidatingSSLSocketFactory` with Conscrypt `peerHost` Override; 0 OkHttp `3.14.9` conflict):**
     1. **Immutable `logicalUri`:** Keep `logicalUri: URI` (always carrying `originalHost`) strictly immutable per hop for `finalUri` / `getUri()` and RFC 3986 relative redirect resolution (`logicalUri.resolve(location.trim())`, preserving Media3 HLS/DASH relative segment resolution just as in [JioHttpDataSource.kt:407, 427](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L407)). Construct the IP-literal connect `URL` **strictly inside `openSingleHop(...)`** for `openConnection()`.
     2. **Hop Validation & Port Policy:** Validate `logicalUri` per hop (no userinfo, no trailing dot, no IPv6 `%scope`, no whitespace, `https://` when `policy.enforceHttps == true`, effective port in `policy.allowedPorts`). Expose `allowedPorts: Set<Int> = setOf(443)` on `SafeHttpPolicy`:
        - Media / HLS / DASH / WebVTT sidecars: `allowedPorts = setOf(443)`.
        - CyTube instance control (`GET /`, `GET /socketconfig/<slug>.json`, optional `cm` fallback on instance): `allowedPorts = setOf(443, 2053, 2083, 2087, 2096, 8443)`.
     3. **Single DNS Resolution + All-IP Policy Check:** Resolve `val addresses = policy.dnsResolver.resolveAll(originalHost)` **strictly once per hop**. Reject immediately if `addresses.isEmpty()` or if **any** returned `InetAddress` fails `DefaultIpPolicy` ([JioHttpDataSource.kt:53-126](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L53-L126)).
     4. **Dual-Stack IPv6/IPv4 Connect Fallback (Connect Phase Only):** Inside `openSingleHop`, iterate through the validated `addresses` list on TCP `ConnectException` / `SocketTimeoutException` strictly during `conn.connect()` **before** writing `outputStream` or reading `responseCode` (bounded by remaining `openBudgetMs`), ensuring non-idempotent shared JioTV `POST` payloads (auth/DRM) are never transmitted twice across IPs. For each candidate `InetAddress`, build a connect `URL` replacing only the authority host with the IP literal (wrapping IPv6 literals in `[...]`), preserving path, query, and port.
     5. **`Host` Header Formatting:** Set the HTTP `Host` request property to `originalHost` when the effective port is `443` (`logicalUri.port == -1 || logicalUri.port == 443`), and to `"$originalHost:${logicalUri.port}"` on non-443 ports.
     6. **Fresh Per-Hop `SniValidatingSSLSocketFactory(originalHost)` & `hostnameVerifier` (HTTPS Only):** Only attach `SniValidatingSSLSocketFactory` and `hostnameVerifier` when `conn is HttpsURLConnection` (preserving `enforceHttps = false` HTTP `MockWebServer` unit tests). Instantiate a **brand-new** `SniValidatingSSLSocketFactory(originalHost)` on every HTTPS hop (so Android's `HttpsURLConnection` connection pool never reuses TLS sockets across virtual hosts sharing an IP/CDN edge). Override **all** `SSLSocketFactory.createSocket(...)` overloads:
        - **Crucial Conscrypt `peerHost` Override:** `createSocket(s: Socket, host: String, port: Int, autoClose: Boolean)` **must** delegate to `delegate.createSocket(s, originalHost, port, autoClose)` — replacing the IP literal `host` argument with `originalHost` so Conscrypt sets `handshakeSession.peerHost == originalHost` for `endpointIdentificationAlgorithm = "HTTPS"` with **zero DNS re-resolution** (because wrapping an already-connected `Socket` never triggers DNS lookup!).
        - Configure `sslParameters.serverNames = listOf(SNIHostName(originalHost))` AND `sslParameters.endpointIdentificationAlgorithm = "HTTPS"` on every created `SSLSocket` across all overloads.
        - Explicitly attach `conn.hostnameVerifier = HostnameVerifier { _, session -> HttpsURLConnection.getDefaultHostnameVerifier().verify(originalHost, session) }` — delegating strictly to Android's default verifier with `originalHost`, ignoring the IP-literal `hostname` argument, and **never** returning unconditional `true`.
   - **Phase 3 Upgrade:** Once `expo-av` (and its OkHttp `3.14.9` pin) is removed, swap the transport backing `SafeHttpDataSource` to OkHttp `4.12.0` with a custom pinned `Dns` + connection-pool-native SNI/ALPN/HTTP2 support while keeping the exact same `SafeHttpPolicy` interface.

3. **True DNS-Rebinding TOCTOU Prevention — WebSocket (`EngineIoV4Client.kt` on `Java-WebSocket:1.5.7`):**
   - Resolve `shardHost` strictly once via `dnsResolver.resolveAll(shardHost)`, reject if empty or if **any** returned `InetAddress` fails `DefaultIpPolicy`.
   - Iterate validated `InetAddress` entries on TCP connect failure (dual-stack fallback within connect timeout), pinning the active `validatedInetAddress` via `wsClient.setDnsResolver { validatedInetAddress }` so `Java-WebSocket` connects exclusively to the already-validated IP with zero second DNS lookup.
   - Override `onSetSSLParameters(sslParameters: SSLParameters)` to enforce `sslParameters.endpointIdentificationAlgorithm = "HTTPS"` and `sslParameters.serverNames = listOf(SNIHostName(shardHost))`.

4. **Safe Shard Host Validation, Control Redirects & Custom Instance Validation:**
   - **`socketconfig` `servers[]` selection:** Filter strictly `secure == true` (**never** fall back to `secure == false`). Require `https://` scheme, `shardHost == instanceHost || shardHost.endsWith(".$instanceHost")`, and effective port in `{443, 2053, 2083, 2087, 2096, 8443}` before rewriting to `wss://<shardHost>[:port]/socket.io/?EIO=4&transport=websocket`.
   - **Control fetches (`GET /`, `GET /socketconfig/<slug>.json`, optional `cm` fallback):** Enforce `allowCrossHostRedirects = false` and `maxRedirects = 3` strictly within exact `instanceHost` (using `allowedPorts = setOf(443, 2053, 2083, 2087, 2096, 8443)`).
   - **Custom instance registration (`app/settings/cytube-instances.tsx` AND native `CyTubeInstanceRegistry.kt`):**
     - `https://` only; IDNA/punycode ASCII FQDN `<= 64` chars (each DNS hostname label strictly `<= 63` octets per RFC 1035; total FQDN aligned with `useCyTubeStore`'s 8 KB persistence budget); UI display `label <= 64` chars (sanitized).
     - Require **at least one `.`** (blocking single-label intranet hostnames such as `https://router/`).
     - Reject IPv4/IPv6 literals, `localhost`, `.local`, `.internal`, `.arpa`, trailing dot, underscores, userinfo, and whitespace.
     - Port must be in `{443, 2053, 2083, 2087, 2096, 8443}`, and every resolved IP must pass `DefaultIpPolicy`.

5. **`SafeHttpPolicy` Split Timeouts, Unbounded Streaming Body & WebVTT Guard:**
   - **Split timeouts:**
     - `openBudgetMs = 5_000L` (`10_000L` for `GET /` directory HTML) bounds DNS + TCP connect + TLS handshake + redirect hops + response headers.
     - `streamingReadTimeoutMs = 15_000L` applies to `conn.readTimeout` whenever `isStreamingMedia = true` (eliminating the inherited bug in [JioHttpDataSource.kt:487](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L487) where `readTimeout = remainingMs` could drop to `100ms` during playback).
   - **Unbounded streaming body (`isStreamingMedia = true`):** When `isStreamingMedia = true`, **disable `maxResponseBytes` enforcement** in both `open()` (`contentLength` check) and `read()` (byte counter cap), removing the 64 MB ceiling inherited from [JioHttpDataSource.kt:46, 430, 513](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L46) so multi-GB `fi`/`cm` direct MP4/MKV streams play uninterrupted. Streaming media enforces `enforceHttps = true`, `allowedPorts = setOf(443)`, `maxRedirects = 5`.
   - **Non-streaming byte caps (`isStreamingMedia = false`):**
     - `socketconfig/<slug>.json`: `maxResponseBytes = 64 KB`.
     - Optional `cm` manifest fallback: `maxResponseBytes = 64 KB`.
     - Directory HTML (`GET /`): `maxResponseBytes = 512 KB`.
     - WebVTT sidecars: dedicated `SingleSampleMediaSource` factory with `isStreamingMedia = false`, `maxResponseBytes = 2 MB`, `enforceHttps = true`, `allowedPorts = setOf(443)`, capped at `<= 8` sidecar tracks per media item.

6. **Closed Media-Type Allowlist (`cu` Ban), `channelOpts` Projection, Title Sanitization & Closed Error Enums:**
   - **Closed media-type allowlist:** `{"fi", "hl", "cm", "yt"}`. Every other CyTube media type (`cu` custom HTML embeds, `gd`, `rt`, `tw`, `vi`, `dm`, `pt`, `od`, unknown) is rejected natively with `CYTUBE_UNSUPPORTED_MEDIA` — **never** loaded into WebView and **never** dispatched to `Linking.openURL`.
   - **YouTube ID validation:** `yt` IDs must match `^[A-Za-z0-9_-]{11}$` before reaching JS or WebView.
   - **`channelOpts` projection:** Project strictly `{ pagetitle (<= 120 chars sanitized), password: Boolean }`, discarding `externalcss`, `externaljs`, and all remaining keys.
   - **Text sanitization (`CyTubeTextSanitizer.kt`):** Applied to room titles, media titles, queue labels, and custom instance labels: strip ASCII control chars (`U+0000–U+001F`, `U+007F`) **and** Unicode BiDi override/isolate/mark characters (`U+202A–U+202E`, `U+2066–U+2069`, `U+200E`, `U+200F`), collapse consecutive whitespace to a single space, trim, and clamp (`<= 120` chars runtime; `<= 40` chars persisted in `savedRooms`).
   - **Closed `CyTubeErrorCode` enum:** Raw exception strings, stack traces, URLs, room slugs, hostnames, and passwords never cross the Expo Modules bridge:
     `CYTUBE_DISABLED`, `CYTUBE_NETWORK_ERROR`, `CYTUBE_INSECURE_TRANSPORT`, `CYTUBE_ROOM_NOT_FOUND`, `CYTUBE_PASSWORD_REQUIRED`, `CYTUBE_PASSWORD_INVALID`, `CYTUBE_KICKED`, `CYTUBE_FLOOD_DISCONNECTED`, `CYTUBE_PROTOCOL_ERROR`, `CYTUBE_UNSUPPORTED_MEDIA`, `CYTUBE_MEDIA_PLAYBACK_ERROR`, `CYTUBE_YT_RAM_UNAVAILABLE`, `CYTUBE_YT_EMBED_BLOCKED`, `CYTUBE_QUARANTINED`, `CYTUBE_YT_WEBVIEW_QUARANTINED`.

7. **Phase 2 WebView Hardening (`CyTubeYouTubeWebView.tsx` on `react-native-webview@13.12.5`):**
   - **Inline HTML shell (`source={{ html: shellHtml, baseUrl: 'https://com.ashuchan.doggytv/' }}`):**
     - `<head>` includes `<meta name="referrer" content="strict-origin-when-cross-origin">` and a per-mount random cryptographic nonce CSP:
       ```html
       <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-<perMountRandomNonce>' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube-nocookie.com https://www.youtube.com; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; base-uri 'none'; form-action 'none';" />
       ```
     - **Exact `YT.Player` construction options** inside the nonce-tagged `<script nonce="<perMountRandomNonce>">` (zero placeholders):
       ```js
       new YT.Player("player", {
         host: "https://www.youtube-nocookie.com", // Phase 0 verifies against Error 153; fallback to "https://www.youtube.com" only if Phase 0 requires it
         videoId: initialVideoId,
         playerVars: {
           controls: 0,
           disablekb: 1,
           fs: 0,
           rel: 0,
           iv_load_policy: 3,
           playsinline: 1,
           enablejsapi: 1,
           origin: "https://com.ashuchan.doggytv"
         },
         events: { onReady, onStateChange, onError }
       });
       ```
   - **Trailing-slash `originWhitelist`** (eliminating prefix-match bypasses such as `https://www.youtube.com.evil.com`):
     ```ts
     originWhitelist={[
       "https://com.ashuchan.doggytv/",
       "https://www.youtube-nocookie.com/",
       "https://www.youtube.com/",
     ]}
     ```
   - **Hardened `WebView` props:** `webviewDebuggingEnabled={false}`, `incognito={true}`, `cacheEnabled={false}`, `allowFileAccess={false}`, `allowFileAccessFromFileURLs={false}`, `allowUniversalAccessFromFileURLs={false}`, `javaScriptCanOpenWindowsAutomatically={false}`, `setSupportMultipleWindows={false}`, `mixedContentMode="never"`, `geolocationEnabled={false}`, `thirdPartyCookiesEnabled={false}`, `mediaPlaybackRequiresUserAction={false}`, `allowsInlineMediaPlayback={true}`, `allowsFullscreenVideo={false}`.
   - **`onShouldStartLoadWithRequest(req)` with `req.isMainFrame` separation:** Parse `new URL(req.url)` inside `try/catch` (returning `false` on parse error):
     - When `req.isMainFrame === true`: allow **only** `parsed.protocol === "https:" && parsed.hostname === "com.ashuchan.doggytv" && (parsed.pathname === "/" || parsed.pathname === "")`.
     - When `req.isMainFrame === false` (subframe): allow **only** `parsed.protocol === "https:" && (parsed.hostname === "www.youtube-nocookie.com" || parsed.hostname === "www.youtube.com") && /^\/embed\/[A-Za-z0-9_-]{11}$/.test(parsed.pathname)`.
     - Deny everything else (`http:`, `intent:`, `market:`, `file:`, `javascript:`, `data:`, `blob:`, arbitrary external links). *(Phase 0 verifies `req.isMainFrame` population on `react-native-webview@13.12.5` Android.)*
   - **Non-interpolated JS→WebView command bridge:** RN dispatches commands solely via:
     ```ts
     webViewRef.current?.injectJavaScript(
       `window.__cyTubeDispatch(${JSON.stringify(JSON.stringify(closedCmd))}); true;`
     );
     ```
     where `closedCmd` is a closed discriminated union:
     `{ op: "load", videoId: string, startSec: number } | { op: "play" } | { op: "pause" } | { op: "seek", sec: number } | { op: "mute", muted: boolean }`, pre-validated for 11-char `videoId` (`^[A-Za-z0-9_-]{11}$`) and `Number.isFinite(sec)` — **zero** string interpolation of untrusted room/title/URL data.
   - **Hardened WebView→RN `onMessage`:** Verify event origin equals `"https://com.ashuchan.doggytv"`, raw string length `<= 1024` bytes, and closed JSON schema (`ready | state | time | error`); drop all other frames.
   - **Merged-manifest permission & provider audit:** Phase 0/2 verifies `manifest-merger-release-report.txt` adds zero forbidden permissions (including API 33+ `READ_MEDIA_VIDEO`/`READ_MEDIA_AUDIO`/`READ_MEDIA_IMAGES`) and that `RNCWebViewFileProvider` carries `android:exported="false"`.

---

### 3.3 Upstream CyTube Protocol, Pre-JSON Event Filtering, Bounded Framing & Directory Scanner

1. **Engine.IO v4 / Socket.IO v4 State Machine, Pre-JSON Allowlist & Flood Breaker (`EngineIoV4Client.kt`):**
   - **Handshake:** Open WSS to `/socket.io/?EIO=4&transport=websocket` → receive `0{"sid":...,"pingInterval":...,"pingTimeout":...}` → send `40` → receive `40{"sid":...}` → send `42["joinChannel",{"name":"<slug>"}]`.
   - **Password flow:** On `42["needPassword", true]`, transition state to `PASSWORD_REQUIRED`; when user submits password, copy to `CharArray`, transmit `42["channelPassword", pw]`, and overwrite the `CharArray` with `'\u0000'` in a `finally` block (matching [JioTVModule.kt:189-194](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVModule.kt#L189-L194)).
   - **Pre-JSON raw-prefix allowlist (O(1) hostile-event drop):** On every incoming `42<optional-ack-digits>["<event>",...]` text frame, scan **only** the raw event-name prefix directly in the `String` **before allocating any `JSONArray` or `JSONObject`**. Parse JSON strictly for the closed **14-event read-only playback set**:
     ```kotlin
     val ALLOWED_READ_ONLY_EVENTS = setOf(
       "changeMedia", "mediaUpdate", "setCurrent", "playlist",
       "queue", "delete", "moveVideo", "setPlaylistMeta",
       "channelOpts", "needPassword", "errorMsg", "kick",
       "noflood", "usercount"
     )
     ```
     Immediately discard all other events in O(1) before JSON allocation — explicitly including `channelCSSJS`, `setChannelJS`, `setChannelCSS`, `setMotd`, `announcement`, `chatMsg`, `userlist`, `addUser`, `userLeave`, `setUserMeta`, `setUserRank`, `pm`, `poll`, `updatePoll`, `closePoll`, `emoteList`, and any unknown event.
   - **Hostile-room WebSocket flood circuit breaker:**
     - **Inbound frame rate breaker:** Track inbound WebSocket frames in a 1-second sliding window. If sustained inbound rate exceeds **`60` frames/sec** (2 consecutive 1-second buckets `> 60` frames, or an immediate burst `> 120` frames in 1 second), close the socket immediately with `CYTUBE_FLOOD_DISCONNECTED` (no automatic reconnect).
     - **Latest-only `mediaUpdate` coalescing:** Coalesce rapid `mediaUpdate` payloads onto the main looper at **`<= 1/sec`** (keeping only the latest payload).
     - **`changeMedia` swap breaker:** If **`> 10` `changeMedia` events** arrive within any `10s` sliding window, disconnect immediately with `CYTUBE_FLOOD_DISCONNECTED` (preventing codec/WebView thrashing in hostile rooms).
   - **Protocol mechanics:** Handle Socket.IO ack IDs (`42<digits>[...]`), Engine.IO heartbeat (`2` → `3`), disconnect opcodes (`1`, `41`, `44`), `42["playerReady"]` after media load, `setCurrent` integer `uid`, playlist cap `<= 500` items, jittered reconnect backoff `[1s, 2s, 4s, 8s, 15s]` (max 5 attempts; disabled after `CYTUBE_FLOOD_DISCONNECTED` or `CYTUBE_KICKED`), and a `10s` background grace close.

2. **Bounded WebSocket Framing (`BoundedDraft6455.kt`):**
   - Subclass `Draft_6455(emptyList<IExtension>(), 262_144)` (disabling `permessage-deflate` ZIP-bomb amplification and capping single-frame payloads at `256 KB`).
   - Track cumulative bytes across RFC 6455 fragmented continuation frames (`!fin` / `Opcode.CONTINUOUS`), throwing `LimitExceededException` whenever the cumulative message exceeds `262_144` bytes.
   - **Mandatory `Java-WebSocket:1.5.7` overrides:**
     1. **Override `copyInstance(): Draft`** returning a fresh `BoundedDraft6455()` — critical because `Java-WebSocket`'s `WebSocketImpl` calls `draft.copyInstance()`, and base `Draft_6455.copyInstance()` returns a stock unbounded `Draft_6455`.
     2. **Override `reset()`** to zero the cumulative continuation byte counter on connection reset.
     3. **Ignore RFC 6455 interleaved control frames (`Opcode.PING`, `Opcode.PONG`, `Opcode.CLOSING`)** inside the continuation accumulator so heartbeat pings arriving mid-fragment do not corrupt or miscount continuation totals.

3. **`cm` Custom Media & Resilient WebVTT Sidecar Resolution (`CyTubeMediaResolver.kt`):**
   - For `cm` items, consume server-pre-resolved `data.meta.direct` (selecting best HTTPS port-443 stream matching device codecs) and `data.meta.textTracks` first. Only fall back to fetching the remote JSON manifest (`<= 64 KB`, same-host or HTTPS port-443 allowlist) when `meta.direct` is absent and Phase 0 confirms upstream requires it.
   - **WebVTT sidecar error resilience:** Attach up to `<= 8` `.vtt` sidecar tracks via:
     ```kotlin
     SingleSampleMediaSource.Factory(webVttDataSourceFactory)
       .setTreatLoadErrorsAsEndOfStream(true)
     ```
     inside `MergingMediaSource` so a 404, timeout, TLS failure, or `> 2 MB` `.vtt` response degrades cleanly to "no subtitles" without aborting primary video playback.

4. **Bounded O(n) Directory Scanner (`CyTubeDirectoryClient.kt` & `CyTubeDirectoryScanner.kt`):**
   - Fetch `GET https://<instanceHost>/` via `SafeHttpDataSource` (`openBudgetMs = 10_000L`, `maxResponseBytes = 512 KB`, `allowCrossHostRedirects = false`).
   - Parse room listings using a single-pass O(n) state-machine scanner (zero catastrophic-backtracking regexes, zero DOM/WebView allocation), emitting `<= 250` rooms with `CyTubeTextSanitizer`-cleaned titles (`<= 120` chars) and validated slugs (`^[a-zA-Z0-9_-]{1,30}$`).
   - Apply honest **heuristic NSFW tagging** (keyword/label classification; documented as best-effort because `cytu.be` has no authoritative NSFW flag) gated behind `useCyTubeStore.nsfwAllowed` (default `false`), paired with persistent per-room **`Hide Room`** via `ChannelContextMenuModal`.

---

### 3.4 Shared `:tv-media-core` Arbitration, Owner-Scoped Bridges, Memory Lifecycle & Surface Invariants

1. **`MediaCoreArbiter` (Single-Decoder Ownership & Low-RAM Buffering):**
   - Owner-fenced API: `acquirePlayback(ownerToken)`, `stopPlayback(ownerToken)`, `setKeepScreenOn(ownerToken, enabled)`, and `releaseForExternalSurface(ownerToken)`. `CyTubePlayerScreen` calls `:tv-media-core` directly — never `getJioTVAdapter()`.
   - **Unconditional release for WebView:** `releaseForExternalSurface("cytube:player")` **unconditionally** executes `exoPlayer.release()`, `mediaSession?.release()`, and `abandonAudioFocus()` on **all** Android devices before `CyTubeYouTubeWebView` mounts, preventing single-decoder MediaCodec contention on Fire TV / Android TV.
   - **Low-RAM `DefaultLoadControl`:** On devices where `isLowRamDevice(ctx)` ([JioTVPlaybackController.kt:248-254](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlaybackController.kt#L248-L254)) returns `true`, configure Media3 `DefaultLoadControl` with `minBufferMs = 5_000`, `maxBufferMs = 15_000`, `bufferForPlaybackMs = 1_500`, `bufferForPlaybackAfterRebufferMs = 3_000`, `targetBufferBytes = 12 * 1024 * 1024`, `backBufferDurationMs = 0`.

2. **Owner-Scoped `SecureScreenHost` & `TVKeyBridge.mediaKeyConsumeOwners` Release:**
   - **Owner-scoped `FLAG_SECURE`:** `SecureScreenHost` in `:tv-media-core` exposes `setSecureScreen(ownerToken: String, enabled: Boolean)` and `clearSecureScreen(ownerToken: String)`. `MainActivity.kt` backs this with a UI-thread `MutableSet<String>` (replacing the integer counter at [MainActivity.kt:26-44](../android/app/src/main/java/com/ashuchan/doggytv/MainActivity.kt#L26-L44)) and toggles `WindowManager.LayoutParams.FLAG_SECURE` whenever `secureScreenOwners.isNotEmpty() && !BuildConfig.ALLOW_E2E_SCREENCAP`.
     - `TVMediaCoreModule` exposes `setSecureScreen(ownerToken, enabled)` so `CyTubePasswordModal` acquires/releases `"cytube:password"`.
     - Existing `JioTVModule` call sites delegate with owner token `"jiotv"` (calling `clearSecureScreen("jiotv")` on `logout()` / `OnDestroy`). Consequently, JioTV logout or destroy can **never** strip CyTube's `FLAG_SECURE`.
   - **Owner-scoped `mediaKeyConsumeOwners`:** `TVKeyBridge` adds `mediaKeyConsumeOwners = ConcurrentHashMap.newKeySet<String>()` alongside `digitClaimOwners` and the 80ms monotonic media-toggle dedupe ([JioTVKeyBridge.kt:23-56](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVKeyBridge.kt#L23-L56)). In Phase 2, `CyTubeYouTubeWebView` acquires `"cytube:yt"` while mounted so `MainActivity.dispatchKeyEvent` consumes `KEYCODE_MEDIA_PLAY_PAUSE`/`PLAY`/`PAUSE` for JS bridge routing; `"cytube:yt"` is released unconditionally on **all** of: `CyTubeYouTubeWebView` unmount, `CyTubeModule`'s `OnActivityEntersBackground`, `CyTubeModule.OnDestroy`, and `MainActivity.onDestroy()` — guaranteeing media keys are never left swallowed for JioTV.

3. **Threshold-Aware WebView RAM Gate & `ComponentCallbacks2` Pressure Bridge:**
   - Before mounting Phase 2 `CyTubeYouTubeWebView`, `TVMediaCoreModule.canMountWebView()` checks `ActivityManager.MemoryInfo`:
     ```kotlin
     !memInfo.lowMemory && (memInfo.availMem - memInfo.threshold) >= 150L * 1024L * 1024L
     ```
     If false, CyTube rejects `yt` with `CYTUBE_YT_RAM_UNAVAILABLE` and renders a clean recovery card instead of triggering an OOM kill.
   - `TVMediaCoreModule` registers a `ComponentCallbacks2` listener on `applicationContext` in `OnCreate` and unregisters it in `OnDestroy`, emitting `onMemoryPressure` (`TRIM_MEMORY_RUNNING_LOW` / `TRIM_MEMORY_RUNNING_CRITICAL`) so `CyTubePlayerScreen` can tear down WebView proactively before Android kills the process.

4. **`MediaSurfaceHostView` Fabric Layout & Aspect-Ratio Re-Measure:**
   - Extends `ExpoView` with `override val shouldUseAndroidLayout: Boolean = true` and **no** manual `onLayout` override (unlike the simpler `JioTVPlayerView.kt:83-86` which only wrapped a raw `SurfaceView`).
   - Hosts an `AspectRatioFrameLayout` containing a non-focusable `SurfaceView` (`setZOrderMediaOverlay(false)`) and a `SubtitleView` configured with `setBottomPaddingFraction(0.08f)` (keeping captions safely inside the 5% TV overscan safe zone).
   - On `Player.Listener.onVideoSizeChanged(videoSize)` (guarded for `videoSize.height > 0`), update `aspectRatioFrameLayout.setAspectRatio(...)` **and** trigger a Fabric-safe re-measure/re-layout pass on the view (`post { measure(MeasureSpec.makeMeasureSpec(width, EXACTLY), MeasureSpec.makeMeasureSpec(height, EXACTLY)); layout(left, top, right, bottom); requestLayout() }`) so React Native `0.76.9` Fabric never leaves a stale aspect ratio after media swaps.
   - Forward `Player.Listener.onCues(cueGroup)` to `SubtitleView` and explicitly clear cues (`setCues(emptyList())`) on stop, media swap, or view detach.

---

### 3.5 Strict `1.0f` Sync Governor, Zap Fencing, Zero-PII Diagnostics & Dual Crash-Loop Quarantine

1. **`CyTubeSyncGovernor.kt` (Strict `1.0f` Playback Speed — Zero Rate-Warping):**
   - **Playback speed locked strictly at `1.0f` on BOTH Media3 and YouTube WebView.** Rate-warping (`0.95x`/`1.05x`) is prohibited because it breaks Fire TV HDMI ARC `AC-3`/`E-AC-3` passthrough, triggers `SonicAudioProcessor` CPU/pitch artifacts on low-end ARM sticks, and is unsupported by the YouTube IFrame API (which only exposes `0.25` increments).
   - **Input validation & seekability guards:**
     - Reject any `mediaUpdate` / `changeMedia` with `!currentTime.isFinite()`.
     - Skip positive drift seeks whenever `!player.isCurrentMediaItemSeekable || player.isCurrentMediaItemLive || durationSec <= 0.0`.
   - **Negative lead-in hold:** Clamp negative `currentTime` to `[-15.0s, 0.0s]`, holding playback paused at `0ms` until a monotonic `SystemClock.elapsedRealtime()` countdown reaches `0`, then starting playback at `1.0f`.
   - **Monotonic target projection:** Compute expected live room position via `anchorSec + (SystemClock.elapsedRealtime() - anchorElapsedMs) / 1000.0` (never wall-clock `System.currentTimeMillis()`, avoiding NTP jumps).
   - **Deadband:**
     - Media3 (`fi` / `hl` / `cm`): `|drift| < 2.5s` → steady `1.0f` no-op.
     - YouTube WebView (`yt`): `|drift| < 3.5s` → steady `1.0f` no-op.
   - **`STATE_BUFFERING` guard:** Never issue a corrective drift seek while the active player is in `STATE_BUFFERING`.
   - **Seek cooldown:** Enforce a minimum **`5_000ms`** monotonic interval between corrective drift seeks (exempting only the initial room-join / `changeMedia` position snap).
   - **Seek-storm breaker (`SYNC_DEGRADED`):** If **`>= 3` corrective seeks** occur within any `30s` monotonic window, transition the room sync state to **`SYNC_DEGRADED`** (displaying HUD badge `"Free-run • Press Sync to Resync"`), halting all automatic drift seeks until the user presses `Sync to Live` or the next `changeMedia` event arrives. **`SYNC_DEGRADED` resets and clears the 30s seek-storm window on both manual `Sync to Live` and the next `changeMedia`.**
   - **Distinct pause semantics:** Maintain distinct `LOCAL_PAUSED` (user explicitly paused locally; ignores incoming `paused: false` room ticks until user presses Play, which snaps immediately to projected live position) vs `ROOM_PAUSED` (room host paused playback; resumes automatically when `paused: false` arrives).

2. **Room-Switch Zap Debounce & `joinGeneration` Fencing:**
   - `CyTubePlayerScreen` applies a **`350ms` room-switch debounce** (matching `JIO_ZAP_DEBOUNCE_MS = 350` at [app/player.tsx:69](../app/player.tsx#L69)) when rapidly zapping between rooms via Queue/Channel Up-Down.
   - `CyTubeModule.kt` maintains a monotonic `joinGeneration: AtomicLong`. Every `connectRoom` or `disconnectRoom` increments `joinGeneration`; every async `socketconfig` response, WebSocket open callback, `changeMedia` handler, and Media3 `prepare()` checks `gen == joinGeneration.get()` before touching `MediaCoreArbiter` or emitting JS events, guaranteeing zero stale audio leaks if the user backs out or zaps mid-handshake.

3. **Zero-PII `CyTubeDiagnosticsRing.kt` (200-Entry FIFO):**
   - Mirrors `JioDiagnosticsRing` ([JioErrorModels.kt:67-128](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioErrorModels.kt#L67-L128)) with a strictly closed struct containing zero free-form strings:
     ```kotlin
     data class CyTubeDiagEvent(
       val timestampMs: Long,
       val eventCode: CyTubeDiagEventCode,
       val httpStatus: Int? = null,
       val roomHash: String? = null, // 8-char lowercase hex SHA-256 prefix of "$instanceId:$slug" (^[0-9a-f]{8}$)
       val mediaType: String? = null, // closed {"fi","hl","cm","yt"} or "other"
       val durationMs: Long? = null,
       val errorEnum: CyTubeErrorCode? = null
     )
     ```
   - `roomHash` is validated against `^[0-9a-f]{8}$`. Raw room slugs, custom instance hostnames, stream URLs, query parameters, and room passwords **never** appear in Logcat, JS exceptions, or the Settings `CyTube Diagnostics (N events)` inspection modal.

4. **Dual Crash-Loop Quarantine with Foreground Re-Arm (`CyTubeQuarantineStore.kt`):**
   - Maintains two independent quarantine flags in `noBackupFilesDir`-backed `SharedPreferences`: **`CYTUBE_QUARANTINED`** (native protocol/Media3 crashes) and **`YT_WEBVIEW_QUARANTINED`** (Phase 2 WebView renderer/OOM crashes).
   - **Lifecycle marker discipline:**
     - On room join (or WebView mount), write the dirty-session marker synchronously via `commit()` on a dedicated IO executor.
     - On clean disconnect, WebView unmount, or `OnActivityEntersBackground`, clear the dirty-session marker immediately on the IO executor so OS background-reclaim kills never count as crashes.
     - **Foreground re-arm:** Inside `OnActivityEntersForeground`, if a CyTube room or YouTube WebView remains active after returning to the foreground, immediately re-arm the dirty-session marker on the IO executor so post-resume crashes are still accurately detected.
   - **Quarantine trip rule:** On next launch, if a dirty marker persists within the same `Settings.Global.BOOT_COUNT` (`-1` fallback) and monotonic `elapsedRealtime()` `5-minute` window, record a crash; **2 crashes within 5 minutes** trips the corresponding quarantine flag. Expose independent reset actions in Settings (`Reset CyTube Quarantine` and Phase 2 `Reset YouTube WebView Quarantine`).

---

### 3.6 JS Store Persistence (`<= 8 KB`), Strangler-Fig Dispatch & Unified Coexistence

1. **`store/cytube-store.ts` (Strict `<= 8 KB` Persisted Budget):**
   - Uses Zustand `persist` with a 7-key `partialize`:
     ```ts
     {
       enabled: boolean;               // default false
       youtubeWebViewEnabled: boolean; // default false (Phase 2)
       nsfwAllowed: boolean;           // default false
       selectedInstanceId: string;     // default "official" (<= 17 chars)
       customInstances: Array<{ id: string; host: string; port: number; label: string }>; // <= 5 items; host<=64, label<=64
       savedRooms: Array<{ instanceId: string; slug: string; title: string }>;            // <= 30 items; slug<=30, title<=40 (id reconstructed in memory)
       hiddenRoomKeys: string[];       // <= 50 items ("<instanceId>:<slug>", <= 48 chars each)
     }
     ```
   - **Provable worst-case byte budget (reconstructing canonical `id = "cytube:${instanceId}:${slug}"` on hydrate avoids duplicating `instanceId` + `slug`):**
     - `customInstances` (5 × max lengths): `941 B`
     - `savedRooms` (30 × max lengths): `3,781 B`
     - `hiddenRoomKeys` (50 × max lengths): `2,551 B`
     - Envelope + 4 scalar fields: `~178 B`
     - **Total worst-case compact ASCII JSON:** **`7,451 B` (`< 8,192 B` = 8 KB)**.
   - **Hard write guard:** Custom `createCyTubeBoundedStorage()` enforces `Buffer.byteLength(serialized, "utf8") <= 8_192` (UTF-8 byte length, protecting against multibyte titles/labels), truncating oldest `hiddenRoomKeys` or rejecting overflow mutations before `AsyncStorage.setItem` rather than silently exceeding 8 KB.
   - Public directory room lists, live playback state, queue items, and sync telemetry stay strictly in-memory (never persisted).

2. **Strangler-Fig Outer Wrapper Dispatchers:**
   - **`app/player.tsx`:** Keep existing M3U/JioTV implementation intact as internal `<LegacyPlayerScreen />`. The exported `PlayerScreen` subscribes reactively via `useCyTubeStore((s) => s.enabled)` and `useCyTubeStore((s) => s.customInstances)` (not a one-shot `getState()` read), parses `sanitizedRouteId`, and checks `isCyTubeChannelId(sanitizedRouteId)` **first**:
     - If CyTube ID fails the §3.2 #1 gate (compile-time off, runtime disabled before or after hydration, quarantined, or unregistered custom instance), render the fail-closed unavailable/Settings card immediately (0 native calls, 0 `addToRecentlyWatched`, no fall-through).
     - Otherwise render `<CyTubePlayerScreen roomKey={sanitizedRouteId} />`.
     - Non-CyTube IDs fall through cleanly to `<LegacyPlayerScreen />`.
   - **`app/(tabs)/channels.tsx`:** Fix line 134–135 ([channels.tsx:134-135](../app/%28tabs%29/channels.tsx#L134-L135)) so `isTivimateLayout` uses **`isTVDevice() || isGoogleTV()`** (matching [app/(tabs)/_layout.tsx:10](../app/%28tabs%29/_layout.tsx#L10) and eliminating the dead `102dp` left margin on portrait tablets `width >= 768` where `TVTabSidebar` is not mounted!). Outer dispatcher routes `activeSource === "cytube"` to `<CyTubeBrowserScreen />` and keeps M3U + JioTV (plus a compact single-column non-TV JioTV fallback list when `!isTivimateLayout && isJioTVMode && jioAuthState === "LOGGED_IN"`) untouched.

3. **Navigation, Unified Channel Resolver, Search & Web Stub:**
   - **`store/tv-navigation-store.ts`:** Extend `TVSourceMode` ([tv-navigation-store.ts:3](../store/tv-navigation-store.ts#L3)) to `"iptv" | "jiotv" | "cytube"`, accept `"cytube"` prefix in `isAllowedScreenFocusKey` ([tv-navigation-store.ts:18](../store/tv-navigation-store.ts#L18)), and add `clearCyTubeFocusMemory()`.
   - **`app/_layout.tsx`:** Register `<Stack.Screen name="settings/cytube-instances" options={{ title: "CyTube Instances" }} />` alongside existing settings sub-routes ([app/_layout.tsx:280-282](../app/_layout.tsx#L280-L282)).
   - **`types/channel.ts` & `services/unified-channels.ts`:** Extend `Channel.source` ([types/channel.ts:12](../types/channel.ts#L12)) to `"iptv" | "jiotv" | "cytube"` and add `isOrphanedCyTube?: boolean`. Extend `resolveUnifiedChannelsByIds` ([unified-channels.ts:8-39](../services/unified-channels.ts#L8-L39)) with trailing optional parameter `cyTubeById?: Record<string, Channel>` (preserving existing `services/__tests__/unified-channels.test.ts` call sites) to resolve `cytube:*` IDs against live directory + `savedRooms` without ever deleting Favorites/Recently Watched/Custom Groups entries when CyTube is disabled, quarantined, or a custom instance is removed — returning a labeled placeholder with `isOrphanedCyTube: true`.
   - **`components/ChannelCard.tsx` & `components/ChannelListItem.tsx`:** Update **both** [ChannelListItem.tsx:83-92](../components/ChannelListItem.tsx#L83-L92) and [ChannelCard.tsx](../components/ChannelCard.tsx#L79-L160) (used by `Home` Continue Watching) to render `isOrphanedCyTube` gracefully (`"CyTube unavailable — Enable in Settings or press Menu to remove"`), and route orphaned taps in `app/(tabs)/index.tsx` and `app/(tabs)/favorites.tsx` to `/settings` (matching `isOrphanedJioTV`).
   - **`app/(tabs)/search.tsx` & `mergeSearchResults`:** When `compileTimeEnabled && cytubeEnabled && !cyTubeQuarantined`, `SearchScreen` queries **only** in-memory `savedRooms` + cached public directory (never triggering a network scrape on keystroke), filters out `hiddenRoomKeys` and NSFW-tagged rooms when `!nsfwAllowed`, and merges `[jioMatches, cyTubeMatches, m3uMatches]` through `mergeSearchResults` ([services/unified-channels.ts:75-91](../services/unified-channels.ts#L75-L91)), keeping trailing optional parameter `cyTubeMatches: Channel[] = []` so existing `services/__tests__/unified-channels.test.ts` call sites remain backward-compatible while preserving `MAX_SEARCH_RESULTS = 200` and ID deduplication.
   - **`services/cytube-adapter.web.ts`:** Mirrors [services/jiotv-adapter.web.ts](../services/jiotv-adapter.web.ts#L1-L88) with `isAvailable: false`, rendering an honest unsupported card on Expo Web with **zero** `corsproxy.io` requests (keeping `utils/m3u-parser.ts:70, 104` isolated to M3U).

---

## §4. TV-First 10-Foot & Mobile/Tablet UX Specification

### 4.1 Focus, Modal & Phase 2 WebView Remote Discipline
- **In-tree portals only:** Every CyTube overlay (`SourcePickerModal`, `CyTubePasswordModal`, `CyTubeQueueDrawer`, `MediaTrackDrawer`, `CyTubeErrorModal`, `CyTubeDiagnosticsModal`) renders inside `TVModalContainer` (pushing/popping a `focusScopeStack` ID on `useTVNavigationStore`; never React Native `<Modal>`).
- **Phase 2 `MainActivity.kt` WebView D-pad Escape:** When `currentFocus is android.webkit.WebView`, `MainActivity.dispatchKeyEvent` intercepts TV D-pad/Select/Menu/Back keys (`DPAD_*`, `DPAD_CENTER`, `ENTER`, `MENU`, `BACK`) **before** WebView can trap focus, parks focus on `decorView`, and bridges them to React Native spatial navigation. When `TVKeyBridge.shouldConsumeMediaKeys()` is true (`mediaKeyConsumeOwners` contains `"cytube:yt"`), `KEYCODE_MEDIA_PLAY_PAUSE`/`PLAY`/`PAUSE` are consumed after emitting `onTVKeyEvent` so WebView cannot double-toggle playback.

### 4.2 Adaptive Source Switching (`TVTabSidebar` & `<MobileSourceBar />`)
- **TV Sidebar (`components/TVTabSidebar.tsx`):** Preserves `EXPANDED_WIDTH = 240dp` (`192dp` usable after `48dp` left overscan) and `COLLAPSED_WIDTH = 96dp` (`48dp` usable / `39dp` inner badge width, [TVTabSidebar.tsx:25-29, 396-448](../components/TVTabSidebar.tsx#L25-L29)).
  - **1 enabled source (`IPTV` only):** Hide source pill.
  - **2 enabled sources (e.g., `IPTV` + `CyTube` or `IPTV` + `JioTV`):** Render inline 2-way toggle `[ IPTV | CyTube ]` (or `[ IPTV | JioTV ]`), preserving existing 1-click switch ergonomics.
  - **3 enabled sources (`IPTV` + `JioTV` + `CyTube`):** Render compact pill `[ <Active> ▾ ]` (at `>= 14dp` bold) whose Select opens in-tree `SourcePickerModal` (3 vertical rows with radio state and keyboard/D-pad shortcuts).
  - **Collapsed badge (`39dp` inner):** 3-character monogram at `14dp` bold: `"M3U"`, `"JTV"`, or `"CYT"` (colored with the CyTube teal accent).
- **Non-TV Mobile & Portrait/Landscape Tablets (`!(isTVDevice() || isGoogleTV())`):**
  - Render `<MobileSourceBar />` at the top of **both** `Home` (`app/(tabs)/index.tsx`) and `Channels` (`app/(tabs)/channels.tsx`) whenever `>= 2` sources are enabled, showing `IPTV`, `JioTV` (when enabled & logged in), and `CyTube` (when compile-time + runtime enabled).
  - Because `channels.tsx:134` is fixed to `isTVDevice() || isGoogleTV()`, portrait tablets (`width >= 768`) cleanly render `<MobileSourceBar />` without dead `102dp` left padding, and tapping `JioTV` on any non-TV Android device renders a compact single-column JioTV fallback channel list (so every visible chip in `<MobileSourceBar />` works end-to-end).

### 4.3 Color Tokens, Screens, HUD & Settings Placement
- **WCAG-Verified CyTube Accent Tokens (`constants/colors.ts` & `utils/tv-utils.ts`):**
  - Dark mode (`TV_COLORS.cyTubeBadge` / `darkColors.cyTube`): **`#5CC4B8`** — **`8.84:1` AAA** on `#12131C` canvas, **`8.06:1` AAA** on `#1B1C2A` panel.
  - Light mode (`lightColors.cyTube`): **`#0F766E`** — **`5.47:1` AA** on `#FFFFFF` card, **`5.20:1` AA** on `#FFF8F0` background.
- **Home (`app/(tabs)/index.tsx`) when `activeSource === "cytube"`:** Keep the unified **Continue Watching** row at top (showing M3U + JioTV + CyTube recents, with `ChannelCard` handling `isOrphanedCyTube`) and replace the M3U/JioTV category carousels below with **Saved CyTube Rooms** + **Top Public Rooms** carousels.
- **Channels (`CyTubeBrowserScreen`):**
  - **TV (`isTV`):** Static-first 2-column layout (zero browse-time decoders): Left column (`Instance Selector`, `Saved Rooms`, `Public Rooms`, `Join by Slug`); Right column (top **Now-Playing Hero Card** showing sanitized title, user count, media-type badge `HLS`/`MP4`/`YT`, password lock icon, plus `FlatList` of room rows with `Menu` → `ChannelContextMenuModal` supporting `Favorite`, `Add to Group`, `Save Room`, and `Hide Room`).
  - **Mobile/Tablet (`!isTV`):** Responsive single/2-column list under `<MobileSourceBar />` with pull-to-refresh and inline `Join by Slug` button.
- **Player (`CyTubePlayerScreen`) TV HUD (6 Focusable Items, Overscan-Safe `48×27dp`):**
  - Bottom bar: `[ Play/Pause ] [ Mute ] [ Sync to Live ] [ Queue ] [ Tracks ] [ Favorite ]` (plus `[ Back ]` on non-TV touch devices).
  - Top status strip: Sanitized room title, live viewer count (`usercount`), sync badge (`Synced` / `Lead-in -Xs` / `Room Paused` / `Local Pause` / `Free-run • Press Sync to Resync` when `SYNC_DEGRADED`).
  - Generalize [components/JioTVTrackDrawer.tsx](../components/JioTVTrackDrawer.tsx#L1-L180) into `MediaTrackDrawer` supporting `"audio" | "quality" | "captions"` (preserving existing `JioTVTrackDrawer` re-export for zero breakage).
  - `CyTubePasswordModal`: Renders in `TVModalContainer`, acquires `setSecureScreen("cytube:password", true)` on mount and releases on unmount/submit.
- **Settings (`app/(tabs)/settings.tsx`):** Append the **CyTube Mode** section strictly **after** the JioTV Mode rows ([settings.tsx:155-156, 751](../app/%28tabs%29/settings.tsx#L155-L156)) so existing IPTV and JioTV D-pad row indices never shift. Rows:
  1. `Enable CyTube Mode` toggle (hidden/disabled label when `!compileTimeEnabled`).
  2. `Manage CyTube Instances` → pushes `/settings/cytube-instances`.
  3. `Show NSFW-Tagged Rooms` toggle (default Off, with clear disclaimer that tagging is heuristic).
  4. `Enable YouTube Rooms (WebView)` toggle *(Phase 2 only; shows low-RAM warning when `isLowRamDevice`)*.
  5. `CyTube Diagnostics (N events)` → opens zero-PII `CyTubeDiagnosticsModal`.
  6. `Reset CyTube Quarantine` (shown when `CYTUBE_QUARANTINED`) and `Reset YouTube WebView Quarantine` *(Phase 2, shown when `YT_WEBVIEW_QUARANTINED`)*.

---

## §5. Phased Rollout, Quantitative Targets & Verification Plan

### 5.1 Quantitative Targets

| Metric | Target | Measurement Gate |
| :--- | :--- | :--- |
| Native `.so` libraries added (Phases 1–2) | **0** | APK `lib/` diff check |
| `useCyTubeStore` persisted AsyncStorage size | **`<= 8,192` bytes UTF-8** (hard enforced) | Unit test worst-case + multibyte UTF-8 test |
| Phase 1 Fire TV Stick Lite peak PSS (Media3 room) | **`<= 260 MB`** (0 Chromium processes) | `adb shell dumpsys meminfo com.ashuchan.doggytv` |
| Phase 2 Fire TV Stick Lite peak PSS (WebView `yt`) | **App + renderer `< 420 MB`**, `0` LMK kills over 10-min soak | Phase 0 hardware pivot gate |
| Unit & component test coverage (new TS & Kotlin) | **`>= 90%` line/branch** | Jest `--coverage` + Gradle `jacocoTestReport` |
| Zero PII in Logcat / Diagnostics / JS Errors | **0** raw slugs, custom hosts, URLs, or passwords | Automated regex scan in JUnit + E2E Logcat check |
| Room join → first video frame (`fi`/`hl`/`cm`) | **`< 3.5s`** p95 on broadband Wi-Fi | Phase 1 E2E telemetry |

### 5.2 Phased Rollout

- **Phase 0 — Verification Spike (1–2 days, no production release):**
  1. Probe live `cytu.be` `GET /`, `GET /socketconfig/<slug>.json`, and Engine.IO v4 / Socket.IO v4 frames to confirm current `servers[]` schema, `cm` `meta.direct`/`meta.textTracks` prevalence, and directory HTML markers.
  2. Run a standalone prototype of `react-native-webview@13.12.5` on a physical **1 GB Fire TV Stick Lite** loading `YT.Player` (`youtube-nocookie.com` vs `youtube.com` for Error 153 check, `req.isMainFrame` population check, 10-minute PSS measurement, and `manifest-merger-release-report.txt` inspection). **Go/No-Go Pivot:** If Fire TV Stick Lite suffers LMK kills or exceeds `420 MB` combined PSS, lock Phase 2 `yt` WebView off on `isLowRamDevice` devices (`CYTUBE_YT_RAM_UNAVAILABLE`) while enabling it on `>= 2 GB` TVs/phones/tablets.
- **Phase 1 — Core Media3 Spine & CyTube Native Mode (Zero WebView, Flagged Off `doggytv.enableCyTubeMode=false`):**
  - Extract `:tv-media-core`, wire `:jiotv-player` onto `api project(':tv-media-core')`, migrate `MainActivity.kt` to owner-scoped `SecureScreenHost` + `TVKeyBridge`.
  - Ship `:cytube-player` (`fi`/`hl`/`cm` playback, TOCTOU-free HTTP/WSS, pre-JSON 14-event allowlist + flood breaker, `BoundedDraft6455`, strict `1.0f` sync governor, zero-PII diagnostics ring, dual quarantine with foreground re-arm), `plugins/with-cytube.js`, adaptive sidebar, `<MobileSourceBar />`, `channels.tsx` portrait tablet fix, Search integration, and `.web.ts` stub.
- **Phase 2 — Hardened YouTube WebView (Gated on Phase 0 Spike):**
  - Add `react-native-webview@13.12.5`, lazy `CyTubeYouTubeWebView` with nonce CSP, trailing-slash `originWhitelist`, `req.isMainFrame` gate, JSON-serialized `__cyTubeDispatch`, unconditional `ExoPlayer` release before mount, RAM gate, `ComponentCallbacks2` memory pressure teardown, and `MainActivity.kt` WebView D-pad escape + `mediaKeyConsumeOwners` release.
- **Phase 3 — Media3 Consolidation & `expo-av` Retirement:**
  - Migrate legacy M3U player, `channels.tsx` preview, and `app/_layout.tsx` intro splash onto `:tv-media-core`, remove `expo-av`, upgrade `SafeHttpDataSource` to OkHttp `4.12.0` pinned `Dns`, and verify APK/DEX reduction.

### 5.3 Automated Verification Gates

1. **Static Audit & Typecheck:**
   - `npm run typecheck` (`tsc --noEmit`), `expo prebuild --clean` idempotency check, `./gradlew projects` confirming `:tv-media-core`, `:cytube-player`, `:jiotv-player`.
   - Run external `tv_static_audit.py --strict` (confirming zero `<Modal>`, `>= 14dp` TV typography floor, overscan safe margins, and zero forbidden permissions).
   - Release R8 build (`./gradlew :app:assembleRelease`) with zero missing-class warnings (verifying `-dontwarn org.slf4j.**` and `MEDIACORE_KEEP` + `CYTUBE_KEEP`).
2. **Kotlin JUnit / Robolectric / MockWebServer (`>= 90%` JaCoCo on `:tv-media-core` & `:cytube-player`):**
   - `SafeHttpDataSource`: Run JVM JUnit tests either with **`-Dsun.net.http.allowRestrictedHeaders=true`** (since OpenJDK strips manual `Host` headers otherwise) or by asserting `SniValidatingSSLSocketFactory` / wrapped `Socket` directly, alongside Robolectric/`MockWebServer` tests proving: (a) `resolveCount == 1` per hop (zero DNS re-resolution), (b) `SniValidatingSSLSocketFactory.createSocket(s, ip, port, autoClose)` passes `originalHost` (never the IP literal) to `delegate.createSocket`, (c) `logicalUri` remains immutable for relative redirects and `getUri()`, (d) dual-stack fallback skips an unreachable validated IPv6 to connect to validated IPv4 within `openBudgetMs` strictly during `conn.connect()` before writing `outputStream` or reading `responseCode`, (e) `isStreamingMedia = true` streams `> 64 MB` without hitting `maxResponseBytes` and uses `streamingReadTimeoutMs`, and (f) non-443 ports are rejected on media but `{443, 2053, 2083, 2087, 2096, 8443}` are accepted on CyTube control.
   - `BoundedDraft6455`: Verify **`assertTrue(BoundedDraft6455().copyInstance() is BoundedDraft6455)`**, `reset()` clears byte totals, interleaved `Opcode.PING` during valid multi-frame fragmentation succeeds, and cumulative continuation payloads `> 262_144` bytes throw `LimitExceededException`.
   - `EngineIoV4Client`: Verify pre-JSON raw-prefix allowlist drops `chatMsg`/`channelCSSJS`/`setChannelJS`/`setMotd`/`poll` without JSON parsing, `> 60` frames/sec and `> 10` `changeMedia` in `10s` disconnect with `CYTUBE_FLOOD_DISCONNECTED`, `secure == false` shards are rejected, and `joinGeneration` discards stale callbacks.
   - `CyTubeMediaResolver`: Verify `cu` returns `CYTUBE_UNSUPPORTED_MEDIA` and a failing/404/oversized `.vtt` sidecar uses `setTreatLoadErrorsAsEndOfStream(true)` without aborting video playback.
   - `CyTubeSyncGovernor`: Verify strict `1.0f` speed, `2.5s`/`3.5s` deadband, `STATE_BUFFERING` skip, `5_000ms` cooldown, `>= 3` seeks in `30s` → `SYNC_DEGRADED` (resetting the 30s seek-storm window on both manual `Sync to Live` and the next `changeMedia`), negative lead-in hold, and `LOCAL_PAUSED` vs `ROOM_PAUSED`.
   - `CyTubeQuarantineStore` & `CyTubeDiagnosticsRing` & `SecureScreenHost`: Verify foreground re-arm, background clear, `roomHash` SHA-256 regex compliance, and owner-scoped `FLAG_SECURE` isolation (`JioTVModule.logout()` does not clear `"cytube:password"`).
3. **TypeScript Jest / RNTL (`>= 90%` coverage):**
   - `deep-link-validator.ts` (including unencoded `cytube:`/`jiotv:` injection attempts), `app/player.tsx` fail-closed gate (reactive Zustand selectors, zero native calls / zero `addToRecentlyWatched` when disabled or unregistered instance), `store/cytube-store.ts` `<= 8,192`-byte UTF-8 write guard, `services/unified-channels.ts` (resolution + 3-source `mergeSearchResults`), `TVTabSidebar` (1/2/3 source modes), `<MobileSourceBar />`, `ChannelCard` / `ChannelListItem` (`isOrphanedCyTube`), `CyTubeYouTubeWebView` (`isMainFrame` + trailing-slash `originWhitelist` + JSON-serialized `__cyTubeDispatch`), and `plugins/with-cytube.js` + `plugins/with-jiotv.js` order-independent tests.
4. **Fire TV Hardware E2E (`scripts/e2e_firetv.py` & `scripts/test_e2e_firetv.py`):**
   - Keep default `--phases` at **`"0,1,2,3,4,5,6,7"`** ([e2e_firetv.py:1671-1672](../scripts/e2e_firetv.py#L1671-L1672)) while CyTube ships flagged off, adding opt-in CyTube phases **`8..11`** (8: CyTube Settings + instance registration; 9: Public room Media3 playback + sync HUD; 10: Password modal `FLAG_SECURE` + Queue/Track drawers; 11: Phase 2 YouTube WebView D-pad escape + PSS budget) so default runs and existing `scripts/test_e2e_firetv.py` assertions stay green (updating `parse_phases` to allow `0..11` when phases `8..11` land).
   - Extend `FORBIDDEN_RELEASE_PERMISSIONS` ([e2e_firetv.py:56-66](../scripts/e2e_firetv.py#L56-L66)) with API 33+ **`android.permission.READ_MEDIA_VIDEO`**, **`android.permission.READ_MEDIA_AUDIO`**, and **`android.permission.READ_MEDIA_IMAGES`**.
   - Add a merged-manifest check in Phase 0 verifying `RNCWebViewFileProvider` carries **`android:exported="false"`** inside `manifest-merger-release-report.txt` ([e2e_firetv.py:40-42](../scripts/e2e_firetv.py#L40-L42)).

### 5.4 Human 10-Foot Physical Couch Verification Checklist
- [ ] Cold launch on Fire TV Stick Lite with `doggytv.enableCyTubeMode=false`: Settings, Sidebar, Home, Channels, Search, Favorites, and JioTV behave identically to baseline (`0` regressions).
- [ ] Enable CyTube QA build: verify adaptive sidebar switches cleanly between 2-source inline toggle and 3-source `[ <Active> ▾ ]` → `SourcePickerModal`, with `"CYT"` legible at 10 feet in the collapsed `96dp` rail.
- [ ] Join a live `hl`/`fi` room and a password-protected room: verify `FLAG_SECURE` blocks `adb screencap` on password prompt (in release build), video renders cleanly inside overscan safe zones, subtitles sit `>= 8%` above bottom edge, and rapid room zapping leaves zero background audio.
- [ ] Verify portrait tablet (`width >= 768dp`) and Android phone show `<MobileSourceBar />` with zero dead left margin and working `IPTV`, `JioTV`, and `CyTube` lists.
- [ ] Phase 2 only: play a `yt` room on Fire TV, press `DPAD_UP`/`DOWN`/`LEFT`/`RIGHT`/`BACK` and remote `PLAY_PAUSE` — verify focus never traps inside WebView, `adb shell dumpsys meminfo` stays under budget, and backing out into JioTV leaves remote media keys working normally.

---

## §6. Order-Independent Config Plugin Merging (`plugins/with-cytube.js`)

1. **Shared `plugins/lib/network-security-config.js`:**
   - Parses and merges `<domain-config>` entries idempotently in canonical sorted order so running `[withJioTv, withCyTube]` or `[withCyTube, withJioTv]` yields byte-identical `android/app/src/main/res/xml/network_security_config.xml` (preserving `<base-config cleartextTrafficPermitted="true">` with system-only roots for legacy LAN M3U, enforcing `cleartextTrafficPermitted="false"` for `jio.com` and `cytu.be`).
   - Preserves exact byte output when `applyJioTvDangerousFiles(tmp)` runs alone so [plugins/__tests__/with-jiotv.test.js:114](../plugins/__tests__/with-jiotv.test.js#L114) (`expect(fs.readFileSync(nscPath, "utf8")).toBe(NETWORK_SECURITY_CONFIG_XML)`) remains 100% green without modification.
2. **Shared `plugins/lib/proguard-utils.js`:**
   - Provides `upsertDelimitedBlock(existing, beginMarker, endMarker, block)` used by `with-jiotv.js` (`# BEGIN JIOTV_KEEP`, `# BEGIN MEDIACORE_KEEP`) and `with-cytube.js` (`# BEGIN MEDIACORE_KEEP`, `# BEGIN CYTUBE_KEEP`), keeping both plugins idempotent and order-independent.
3. **`plugins/with-cytube.js` Mods:**
   - `withAndroidManifest`: Runs `assertNoCyTubeIntentScheme(manifest)` (throwing if any `<activity>` or `<activity-alias>` declares `android:scheme="cytube"`), ensures `android:networkSecurityConfig="@xml/network_security_config"`, and ensures API 33+ `READ_MEDIA_{VIDEO,AUDIO,IMAGES}` are listed in `blockedPermissions` / `tools:node="remove"` alongside [app.json:31-41](../app.json#L31-L41).
   - `withGradleProperties`: Persists `doggytv.enableCyTubeMode=false` idempotently (updating only if absent so explicit developer overrides aren't clobbered during local runs, while ensuring clean prebuilds default to `false`).
   - `withDangerousMod`: Updates `network_security_config.xml` via `plugins/lib/network-security-config.js` and upserts `# BEGIN MEDIACORE_KEEP` + `# BEGIN CYTUBE_KEEP` (including `-dontwarn org.slf4j.**`) in `android/app/proguard-rules.pro`.

---

## §7. Risks & Locked Decisions

| Risk / Decision Area | Locked Decision | Residual Mitigation |
| :--- | :--- | :--- |
| Upstream `cytu.be` HTML or `socketconfig` drift | Phase 0 live probe + O(n) tolerant scanner + `ENABLE_CYTUBE_MODE` kill switch | Non-fatal directory error card; user can still `Join by Slug` or switch custom instance |
| DNS-rebinding TOCTOU in Phase 1 (before OkHttp 4) | Immutable `logicalUri` + single DNS resolve + dual-stack IP connect + fresh per-hop `SniValidatingSSLSocketFactory(originalHost)` | Phase 3 migrates cleanly to OkHttp `4.12.0` pinned `Dns` |
| Hostile public room DoS (chat spam / JS injection / rapid swaps) | Pre-JSON raw-prefix 14-event allowlist + `>60 fps` / `>10 changeMedia/10s` flood breaker + `BoundedDraft6455` (`256 KB`) + `cu` ban | Auto-disconnect with `CYTUBE_FLOOD_DISCONNECTED` (no reconnect loop) |
| 1 GB Fire TV Stick Lite WebView OOM | Zero WebView in Phase 1; Phase 0 PSS spike gate + unconditional `ExoPlayer` release + `150 MB` above-threshold RAM gate + `YT_WEBVIEW_QUARANTINED` | Auto-disables `yt` on low-RAM sticks while keeping native `fi`/`hl`/`cm` rooms active |
| Cross-source secret / UI state leakage | Private `:jiotv-player` vault + zero-secret `:tv-media-core` + owner-scoped `SecureScreenHost` + owner-scoped `TVKeyBridge` + `CyTubeDiagnosticsRing` SHA-256 `roomHash` | Static tests enforce zero cross-package imports between `:cytube-player` and `:jiotv-player` |
| HDMI ARC audio passthrough & seek storms | Strict `1.0f` playback speed + `2.5s`/`3.5s` deadband + `STATE_BUFFERING` guard + `5s` cooldown + `SYNC_DEGRADED` breaker | User can manually resync anytime via HUD `Sync to Live` |

---

## §8. Candidate External Skills (For Optional Follow-Up Adoption)

- **`AmazonAppDev/devices-agent-skills` (`rn-tv-ui-best-practices`)** — Useful reference for Fire TV D-pad focus choreography and Leanback layout guidelines during Phase 1/2 implementation.
- **`rohitg00/awesome-claude-code-toolkit` (`websocket-realtime`)** — Useful reference patterns for reconnection jitter and backpressure testing when implementing `EngineIoV4Client`.
- **`mikolajadamowicz/react-native-tv-best-practices`** — **[Skip]** Overlaps with `doggyTV`'s custom spatial navigation (`useTVRemoteControl` / `TVModalContainer`) and would conflict with repo conventions.
- **Post-Phase-0 Local WebView Hardening Skill (Optional):** Once the Phase 0 Fire TV Stick Lite spike captures empirical `react-native-webview@13.12.5` Error 153, `req.isMainFrame`, and PSS benchmarks, consider packaging those findings into a workspace-local skill.

---

## Appendix: Verified Repository Citations

- [package.json:25, 42](../package.json#L25) — `expo-av: "~15.0.2"` (OkHttp `3.14.9` pin) and `react-native: "0.76.9"`.
- [app.json:27-50](../app.json#L27-L50) — Android permissions, `blockedPermissions`, and Expo plugins (`./plugins/with-jiotv`).
- [android/settings.gradle:34-35](../android/settings.gradle#L34-L35) — `useExpoModules()` automatic local module discovery under `./modules/*`.
- [android/gradle.properties:38, 53-57](../android/gradle.properties#L38) — `newArchEnabled=true`, `EX_DEV_CLIENT_NETWORK_INSPECTOR=false`, target location for `doggytv.enableCyTubeMode=false`.
- [android/app/build.gradle:108, 114](../android/app/build.gradle#L108) — `:app` `BuildConfig.ALLOW_E2E_SCREENCAP` flag.
- [android/app/src/main/AndroidManifest.xml:24, 33-39](../android/app/src/main/AndroidManifest.xml#L24) — `expo.modules.updates.ENABLED="false"` and allowed deep-link schemes (`doggytv`, `com.ashuchan.doggytv`).
- [android/app/src/main/java/com/ashuchan/doggytv/MainApplication.kt:24-28](../android/app/src/main/java/com/ashuchan/doggytv/MainApplication.kt#L24-L28) — Autolinked `PackageList` (0 edits needed).
- [android/app/src/main/java/com/ashuchan/doggytv/MainActivity.kt:22-58, 74-179](../android/app/src/main/java/com/ashuchan/doggytv/MainActivity.kt#L22-L58) — `SecureScreenHost` (upgraded from integer counter to owner-scoped `Set<String>`), `JioTVKeyBridge` → `TVKeyBridge`, and `dispatchKeyEvent` interception.
- [modules/jiotv-player/android/build.gradle:50-67](../modules/jiotv-player/android/build.gradle#L50-L67) — Pinned Media3 `1.5.1` dependencies and target for `api project(':tv-media-core')`.
- [modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt:46, 53-126, 181-193, 407, 427, 430, 483-488, 513](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioHttpDataSource.kt#L46) — `DefaultIpPolicy`, `MAX_MEDIA_BYTES`, `currentUri.resolve(...)`, `finalUri`, `openSingleHop` `readTimeout`, and `maxResponseBytes` read cap.
- [modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVKeyBridge.kt:11-56](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVKeyBridge.kt#L11-L56) — `SecureScreenHost`, `digitClaimOwners`, and 80ms monotonic media-toggle dedupe.
- [modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVModule.kt:172-176, 189-194, 322, 347](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVModule.kt#L172-L176) — `setSecureScreen`, `CharArray` wipe in `finally`, and `logout`/`OnDestroy` `clearSecureScreen` call sites.
- [modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioErrorModels.kt:67-128](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioErrorModels.kt#L67-L128) — `JioDiagnosticsRing` zero-PII 200-entry FIFO pattern mirrored by `CyTubeDiagnosticsRing`.
- [modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlayerView.kt:23, 83-86](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlayerView.kt#L23) — `shouldUseAndroidLayout = true` and baseline raw `SurfaceView` `onLayout`.
- [modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlaybackController.kt:248-254](../modules/jiotv-player/android/src/main/java/com/ashuchan/jiotv/JioTVPlaybackController.kt#L248-L254) — `isLowRamDevice` threshold (`<= 1,600 MB`).
- [utils/deep-link-validator.ts:1-2, 83-101](../utils/deep-link-validator.ts#L1-L2) — `DEEP_LINK_CHANNEL_ID_RE` and `sanitizePlayerRouteId`.
- [utils/m3u-parser.ts:70, 104](../utils/m3u-parser.ts#L70) — `corsproxy.io` M3U web proxy (strictly off-limits to CyTube).
- [utils/tv-utils.ts:3-81, 95-125](../utils/tv-utils.ts#L3-L81) — `isTVDevice()`, `isGoogleTV()`, `isLargeScreen()`, `TV_OVERSCAN_X = 48`, `TV_OVERSCAN_Y = 27`, `TV_SIDEBAR_COLLAPSED_WIDTH = 96`, `TV_SIDEBAR_EXPANDED_WIDTH = 240`, `TV_COLORS`, `TV_TYPOGRAPHY`.
- [constants/colors.ts:1-45](../constants/colors.ts#L1-L45) — Light/dark theme surfaces (`#12131C`, `#1B1C2A`, `#FFFFFF`, `#FFF8F0`).
- [types/channel.ts:1-20](../types/channel.ts#L1-L20) — `Channel` interface (`source`, `isOrphanedJioTV`).
- [services/unified-channels.ts:8-39, 75-91](../services/unified-channels.ts#L8-L39) — `resolveUnifiedChannelsByIds` and `mergeSearchResults`.
- [services/jiotv-adapter.web.ts:1-88](../services/jiotv-adapter.web.ts#L1-L88) — Honest Expo Web adapter stub pattern.
- [store/tv-navigation-store.ts:3-21, 65-72](../store/tv-navigation-store.ts#L3-L21) — `TVSourceMode`, `isAllowedScreenFocusKey`, `clearJioTVFocusMemory`.
- [app/_layout.tsx:267-285](../app/_layout.tsx#L267-L285) — Root navigation `Stack.Screen` definitions.
- [app/(tabs)/_layout.tsx:10, 30](../app/%28tabs%29/_layout.tsx#L10) — `isTV = isTVDevice() || isGoogleTV()` gating `TVTabSidebar`.
- [app/(tabs)/index.tsx:136-155](../app/%28tabs%29/index.tsx#L136-L155) — Home `continueWatchingChannels` and orphaned channel tap routing.
- [app/(tabs)/channels.tsx:94, 134-135, 1322](../app/%28tabs%29/channels.tsx#L134-L135) — `isTivimateLayout` tablet bug (`isLargeScreen()` inclusion) and `isJioTVMode` render branch.
- [app/(tabs)/search.tsx:24, 73-181](../app/%28tabs%29/search.tsx#L24) — `MAX_SEARCH_RESULTS = 200` and unified debounced search merge.
- [app/(tabs)/favorites.tsx:57-80](../app/%28tabs%29/favorites.tsx#L57-L80) — Unified Favorites resolution and orphaned tap routing.
- [app/(tabs)/settings.tsx:155-156, 751](../app/%28tabs%29/settings.tsx#L155-L156) — JioTV Settings section placement preserving D-pad row indices.
- [app/player.tsx:69, 74-145, 748](../app/player.tsx#L69) — `JIO_ZAP_DEBOUNCE_MS = 350`, `sanitizedRouteId`, and `addToRecentlyWatched`.
- [components/TVTabSidebar.tsx:25-29, 230-284, 396-448](../components/TVTabSidebar.tsx#L25-L29) — Sidebar dimensions, overscan padding, and source pill styles.
- [components/ChannelCard.tsx:79-160](../components/ChannelCard.tsx#L79-L160) — Continue Watching card rendering.
- [components/ChannelListItem.tsx:83-92](../components/ChannelListItem.tsx#L83-L92) — Orphaned channel indicator rendering.
- [components/JioTVTrackDrawer.tsx:1-180](../components/JioTVTrackDrawer.tsx#L1-L180) — Track drawer generalized to `MediaTrackDrawer`.
- [components/ChannelContextMenuModal.tsx:75-100](../components/ChannelContextMenuModal.tsx#L75-L100) — Context menu action array (`Hide Room` addition).
- [plugins/with-jiotv.js:5-47, 103-147](../plugins/with-jiotv.js#L5-L47) — `NETWORK_SECURITY_CONFIG_XML`, `PROGUARD_BLOCK`, `upsertProguardBlock`.
- [plugins/__tests__/with-jiotv.test.js:114](../plugins/__tests__/with-jiotv.test.js#L114) — Exact `NETWORK_SECURITY_CONFIG_XML` equality assertion.
- [scripts/e2e_firetv.py:40-42, 56-66, 847-860, 1671-1672](../scripts/e2e_firetv.py#L40-L42) — `MERGED_MANIFEST_REPORT_PATH`, `FORBIDDEN_RELEASE_PERMISSIONS`, `parse_phases`, and default `--phases "0,1,2,3,4,5,6,7"`.
- [scripts/test_e2e_firetv.py:519-522, 801](../scripts/test_e2e_firetv.py#L519-L522) — Existing phase parser unit tests.
