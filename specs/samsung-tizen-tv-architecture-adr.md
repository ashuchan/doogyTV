# DoggyTV Samsung Smart TV (Tizen 6.5+) Port Architecture ADR (Winning Hybrid)

- **Status:** Accepted (2027-01-01; Fresh-Context Architecture Review Pass 5 `APPROVED` — 0 Blockers, 0 Majors)
- **Integration Branch:** `feat/samsung-tizen` (task branches `task/tizen-*`; NEVER push directly to `main`; append one structured JSONL line to `.agents/memory/work_log.jsonl` upon completing each task branch)
- **Target Hardware:** 2022+ Samsung Smart TVs (**Tizen 6.5+ / Chromium Blink M85+**, V8 8.5, `1920×1080` Web UI viewport, `devicePixelRatio === 1`)
- **Distribution:** Personal sideloading (`.wgt` via Samsung Developer Mode + `sdb` / VS Code Tizen TV extension)
- **Scope:** IPTV-first v1 (M3U playlists, Live HLS/MPEG-TS/MP4, Favorites, Custom Groups, Recently Watched, Search, Channels dwell preview, Fullscreen Samsung AVPlay, Samsung Smart Remote + IME + Back-to-exit); **JioTV via Hardened LAN Companion Proxy** architected as an optional Phase 2 drop-in behind `JioTVNativeBinding`
- **Zero-Regression Invariant:** Fire TV / Android TV (`android/`, `modules/*/android/`, `plugins/with-*.js`, `scripts/e2e_firetv.py`, `scripts/test_e2e_firetv.py`, `plugins/__tests__/with-jiotv.test.js`) MUST remain 100% untouched on all Tizen PRs

---

## 1. Executive Summary & Winning Hybrid Decision

DoggyTV already exports to web (`expo export -p web`) and carries a complete 10-foot TV UX calibrated to Fire TV's `960×540 dp` logical canvas (`898` numeric style literals across `39` TSX files, zero `position: fixed` modals). Rather than forking the repository or rewriting Android playback, we port DoggyTV to Samsung Tizen 6.5+ inside this single repository via a **Best-of-3 Hybrid Architecture**:

1. **Phase 0 — Chromium M85 Compatibility, Security Hygiene & CI Guards:** Fix verified M85 breakage ([app/_layout.tsx](../app/_layout.tsx#L109) `:focus-visible`; [app/(tabs)/channels.tsx](../app/(tabs)/channels.tsx#L2195-L2201) Web-only explicit 16:9 width preserving native `aspectRatio: 16 / 9` for Fire TV JioTV preview at `:1673`), add `isDurableStorageReady?(): boolean`, `initCatalog?(): Promise<boolean>`, and `hasStoredPlaylistUrl?(playlistId: string): boolean` (`() => false` on Android [modules/tv-memory/src/index.ts](../modules/tv-memory/src/index.ts) since `CatalogSyncCoordinator.kt:29` requires non-empty URLs) in [modules/tv-memory/src/types.ts](../modules/tv-memory/src/types.ts), harden [services/async-storage-migration.ts](../services/async-storage-migration.ts) (early-return after `:25` when non-durable; per-playlist `try/catch` + optional-chained `catalogGetPlaylist?.(p.id)`; retain `"doogy-tv-playlist"` and omit `MIGRATION_SENTINEL_KEY` on any failure/throw; gate `url: ""` + `displayHost` redaction strictly on `Platform.OS === "web" && persisted && tvMemory.hasStoredPlaylistUrl?.(p.id) === true`), kill-switch `corsproxy.io` on Tizen and harden Xtream/`allorigins` patterns + `redactUrlForLog()`, short-circuit `sendErrorToIframeParent()` on Tizen and render a zero-context `<button>` TV crash fallback in [app/error-boundary.tsx](../app/error-boundary.tsx), harden [.gitignore](../.gitignore), and stand up `scripts/ci_blast_radius_guard.py`, `scripts/tizen_static_audit.py` (`acorn` `ecmaVersion: 2021` + two-tier post-M85 stdlib check), `scripts/ci_coverage_gate.py` (`>= 90%`), and `.github/workflows/tizen-ci.yml`.
2. **Phase 1A — Zero-Fragility `file://` Boot, M85 Polyfills & `.wgt` Packaging:** Ship `tizen/config.xml` (minimal privileges `internet` + `tv.inputdevice`, `context-menu="disable"`, exact verified M85 CSP allowing `<object type="application/avplayer">` and `hls.js` blob workers), `tizen/icon.png` (`512×423` PNG), `tizen/tizen-boot.js` (M85 polyfills for `findLast`/`findLastIndex`/`at`/`Object.hasOwn`, `file:` `history.pushState`/`replaceState` 3rd-arg strip, pre-paint `#root`-scoped `zoom: 2` / `transform: scale(2)` scaling overriding `min-height: 100vh`), gate [app/_layout.tsx](../app/_layout.tsx#L72) `intro.mp4` via `EXPO_PUBLIC_TIZEN === "1"` with top-level OR `isTizenTV() || !introVideoAsset` in `isLowRamTV` (`:169`) + `<video src={introVideoAsset ?? undefined} />`, add 6-line `file:` `<Redirect href="/(tabs)" />` in [app/+not-found.tsx](../app/+not-found.tsx), and ship `python -B scripts/build_tizen.py` (sets `EXPO_PUBLIC_TIZEN=1`, depth-aware CSS/HTML/JS relative asset rewriting, fail-closed `tizen_static_audit.py`, unsigned CI POSIX `.wgt` zip + local `--sign <profile>` via `tizen package -t wgt`). Keep `$WEBAPIS` and `./tizen-boot.js` strictly out of [app/+html.tsx](../app/+html.tsx).
3. **Phase 1B — Non-Destructive Versioned Normalized IndexedDB Catalog (`< 1 MB` JS RAM):** Back [modules/tv-memory/src/index.web.ts](../modules/tv-memory/src/index.web.ts) with zero-runtime-dep `modules/tv-memory/src/web-idb.ts` (`channels`, `channel_streams`, `channel_categories` compound-keyed with `syncGen` (`["playlistId","syncGen",...]`) + `by_playlist_gen`; `by_sort`, `by_playlist_sort`, `by_id`, bounded `by_token <= 4` tokens & `MAX_SCAN_CANDIDATES = 400`; `initCatalog()` awaited in [services/catalog-db.web.ts](../services/catalog-db.web.ts) before migration sweeping both `syncGen > activeSyncGen` crashes and `syncGen < activeSyncGen` orphans; `catalogSyncPlaylist()` upserts `playlists` metadata row into IDB **before** `fetch()` and maintains `storedPlaylistUrlIds` exposed via `hasStoredPlaylistUrl(playlistId)`; `5 s` open watchdog; `QuotaExceededError` LRU prune; corruption self-heal), safe Fire-TV-preserving & offline-proof [store/playlist-store.ts](../store/playlist-store.ts) (`partialize` and `addRemotePlaylist()` gate `url: ""` + `displayHost` strictly on `Platform.OS === "web" && tvMemory.isDurableStorageReady?.() === true` + `hasStoredPlaylistUrl` check, preserving `p.displayHost` when `p.url === ""`), `displayHost?: string` added to `Playlist` & `CatalogPlaylist` + shared `formatPlaylistUrlLabel()` helper across both branches of [app/(tabs)/settings.tsx](../app/(tabs)/settings.tsx#L599), real `If-None-Match` sync resolving IDB-stored `url` when passed `""`, `hashChannelId()` parity, conservative `"lowRam"` tier on Tizen, real `getProcessMemoryStats()` IDB/localStorage byte counts, and full `< 1 MB` cold-boot/spotlight/empty-delete/splash wiring (`index.tsx`, `_layout.tsx:138`, `channels.tsx:229,1584`).
4. **Phase 1C — Single-AVPlay Fullscreen Player, 6-Layer Transparency, Sync Preview Handoff & `#56` Fixes:** Introduce `components/WebVideoSurface.{web,native}.tsx` (`native` no-op stub) and `services/web-player-engine.ts` (`TizenAvPlayBackend`, `HlsJsBackend`, `avPlayCoordinator`). Wrap `<Stack>` in [app/_layout.tsx](../app/_layout.tsx) (`RootLayoutNav`) with aliased `@react-navigation/native` `ThemeProvider as NavigationThemeProvider` (`colors.background: "transparent"`), keep `presentation: "fullScreenModal"` on `player` (`contentStyle: "transparent"` under Web/Tizen AVPlay, `#101116` on non-player screens), tag `rootContainer` (`:220`) with strict-TS-valid `<View id="avplay-root" style={styles.rootContainer}>` cleared via `html.avplay-fullscreen #avplay-root { background-color: transparent !important; }` + `player.tsx:1267,1660` + `html`/`body`/`#root` (all 6 layers), omit `"mute"` from `hudActions` under `TizenAvPlayBackend`, synchronously tear down `channels.tsx` muted `HlsJsBackend` preview via `avPlayCoordinator.releaseActivePreview()` before opening AVPlay, unify `AppState`/`visibilitychange` ownership through `WebVideoSurface`, enforce AVPlay hardware invariants + `15 s`/`20 s` watchdogs + `SCREEN_SAVER_ON` exit matrix, show `preview-waiting-placeholder` on Web when idle, enforce `isSafeHttpUrl`, and resolve all 5 items of GitHub Issue `#56`.
5. **Phase 1D — 1080p Scaling Hooks, Samsung Remote Keys, SolarCell Colors, IME Escape & Back-to-Exit:** Return `true` in `isTVDevice()` for `isTizenTV()`, apply `getTizenScaleFactor()`, intersect `registerKeyBatch()` with `getSupportedKeys()` (excluding Volume & Exit), map all Samsung keyCodes + SolarCell colors (`403`/`10135` -> Menu/Options, `404` -> Guide, `405` -> Info, `406` -> LastChannel, `413` -> Stop/Pause), handle IME `65376`/`65385`/`10009` without breaking `<INPUT>` Enter submit, skip DOM `.focus()` in `TVFocusable.tsx:168,195` & `TVTabSidebar.tsx:79`, add TV `onBack` to `search.tsx`/`favorites.tsx`/`settings.tsx`, wire Home Return (`10009`) -> `TVConfirmModal` (in `isAnyModalOpen`) -> `exitTizenApp()`, gate JioTV controls on `isAvailable`, and render `about.tsx` external links inline on Tizen.
6. **Phase 1E — Pure-Python RFC 6455 CDP Dual-Suite Headless Chromium E2E:** Run `python -B scripts/e2e_tizen.py` in CI executing **Suite A (`file://`)** (with M85 API-degradation preload, 6-layer DOM ancestor alpha-0 transparency walk, strict `tizen_mock_shim.js`, `FlatList` scroll/zoom geometry, remote/IME/Exit, graceful `IDB_FALLBACK_MEMORY`) + **Suite B (`http://127.0.0.1`)** (real Chromium IDB reload persistence, `If-None-Match` `304`, 25k-row heap check, zero plaintext `localStorage` URLs).
7. **Phase 1F — Physical Samsung TV + Fire TV Hardware Gate (`needs-human`):** Sideload signed `.wgt` onto 2022+ Samsung TV AND run Fire TV `e2e_firetv.py` regression smoke before merging `feat/samsung-tizen` -> `main`.
8. **Phase 2 (Optional) — JioTV via Hardened LAN Companion Proxy:** Drop-in `JioTVCompanionAdapter` behind `JioTVNativeBinding` (closed channel-ID routes, RFC1918/TV-IP ACL, 256-bit `X-DoggyTV-Token` + exact `Host` IP:port check, `<= 120 s` TV-IP-bound HMAC stream URLs, explicit DRM boundary, zero UI rewrites).

---

## 2. Best-of-3 Architecture Options & Trade-Off Matrix

| Axis | Proposal 1 (Pragmatic) | Proposal 2 (Scalable) | Proposal 3 (Risk & Ops) | Winning Hybrid & Rationale |
| :--- | :--- | :--- | :--- | :--- |
| **`file://` Boot & M85 JS** | `tizen-boot.js` history shim + `+not-found` redirect | `metro.config.js` private `expo-router` aliases | Static AST + banned API audit | **P1 + P3 (calibrated to V8 8.5):** `acorn` `ecmaVersion: 2021` + two-tier post-M85 stdlib check + M85 polyfills in `tizen-boot.js` + M85-degradation E2E preload + `EXPO_PUBLIC_TIZEN=1` `intro.mp4` DCE. Zero private `expo-router` coupling. |
| **1080p UI Scaling** | `#root` `960×540` `zoom: 2` | `TV_SCALE` refactor across 39 files | Verified M85 CSS audit | **P1 + P3:** `898` numeric style literals across `39` TSX files and zero `position: fixed` modals; `#root`-scoped `zoom: 2` overriding `min-height: 100vh` to `540px` keeps `<object id="av-player">` unzoomed on `body` and rasterizes crisp 1080p glyphs. |
| **Playback & Transparency** | `WebVideoSurface.{web,native}.tsx` + fullscreen AVPlay + muted `hls.js` preview | Unified 4-engine wrapper incl. Android | Instant-On `stop()+close()`, watchdogs, sync handoff | **P1 + P3 + Nav Theme Fix:** Zero Fire TV blast radius; `@react-navigation/native` `NavigationThemeProvider` (`colors.background: "transparent"`) + `<View id="avplay-root">` clears all 6 layers (incl. `<Background>` `rgb(242,242,242)`) while keeping `(tabs)` hidden (`display: "none"`). |
| **IndexedDB Catalog** | Per-playlist blob (`6–10 MB` RAM) | Normalized IDB (`< 1 MB` RAM) | Watchdogs, prune, self-heal, zero `localStorage` URLs | **P2 + P3 + Versioned `syncGen` KeyPath + Fire-TV Gate:** `["playlistId","syncGen",...]` keys prevent mid-re-sync overwrite/loss; `hasStoredPlaylistUrl: () => false` on Android keeps Fire TV `CatalogSyncCoordinator.kt:29` 100% intact. |
| **CI & E2E** | Playwright | Runtime capabilities | Blast-radius guard + `file://` E2E | **P3 + Dual-Suite Stdlib RFC 6455 CDP:** Suite A (`file://`) + Suite B (`http://127.0.0.1` real IDB), plus Tier 1 `test_e2e_firetv.py`, fail-closed `>= 90%` Jest coverage script, and `expo export -p android`. |

---

## 3. System Architecture Diagram

```mermaid
flowchart TD
  subgraph TV["Samsung Smart TV (Tizen 6.5+ / Chromium M85+ / 1920x1080)"]
    Boot["tizen/tizen-boot.js (M85 polyfills + file:// history shim + #root zoom:2 960x540)"] --> App["Expo Web Bundle (NavigationThemeProvider transparent + id=avplay-root + app/ + Zustand)"]
    App --> Nav["useTVRemoteControl + utils/tizen-runtime.ts (10009, SolarCell colors, IME, getSupportedKeys)"]
    App --> Cat["services/catalog-db.web.ts (await initCatalog -> migration) -> index.web.ts"]
    Cat --> IDB["modules/tv-memory/src/web-idb.ts (Versioned syncGen Compound-Key IDB < 1 MB JS RAM)"]
    App --> Preview["channels.tsx Dwell Preview -> WebVideoSurface.web.tsx (HlsJsBackend muted video)"]
    App --> Player["player.tsx Fullscreen -> WebVideoSurface.web.tsx (TizenAvPlayBackend + avPlayCoordinator)"]
    Player --> AVP["document.body object#av-player (Unzoomed 1920x1080 behind 6-layer transparent hole)"]
    Preview -. "sync releaseActivePreview()" .-> Player
    App -. "Phase 2 Optional (isAvailable=false in v1)" .-> JioWeb["services/jiotv-adapter.web.ts (JioTVCompanionAdapter)"]
  end

  subgraph LAN["Optional Phase 2 LAN Host (RFC1918 + TV-IP ACL)"]
    JioWeb -. "X-DoggyTV-Token + Host IP:port REST/SSE + <=120s TV-IP HMAC streams" .-> Proxy["companion-proxy/ (Closed /api/v1/stream/:channelId, zero ?url= SSRF)"]
  end

  subgraph FireTV["Protected Fire TV / Android Surface (ZERO TOUCH ON TIZEN PRs)"]
    Android["android/, modules/*/android/, plugins/with-*.js, scripts/e2e_firetv.py"]
  end
```

---

## 4. Detailed Subsystem Contracts

### 4.1 Packaging, CSP, M85 Polyfills, `intro.mp4` DCE & `file://` Boot (`tizen/`, `scripts/build_tizen.py`, `app/+not-found.tsx`)

- **`tizen/config.xml`:**
  - `<tizen:profile name="tv-samsung"/>`, `<tizen:application id="doggyTV001.DoggyTV" package="doggyTV001" required_version="6.5"/>`, `<icon src="icon.png"/>` (`tizen/icon.png` at **`512×423` px** PNG).
  - `<tizen:setting screen-orientation="landscape" context-menu="disable" background-support="disable" encryption="disable" install-location="auto" hwkey-event="enable"/>`.
  - `<access origin="*" subdomains="true"/>`.
  - **Strict Privilege Allowlist (v1):** ONLY `http://tizen.org/privilege/internet` and `http://tizen.org/privilege/tv.inputdevice`.
  - **Exact Pinned M85 `<tizen:content-security-policy>` (zero inline `<script>` tags):**
    `default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' http: https: data: blob:; media-src 'self' http: https: blob:; connect-src 'self' http: https:; font-src 'self' data:; object-src 'self'; plugin-types application/avplayer; frame-ancestors 'none'; base-uri 'self'; form-action 'none'`
- **`tizen/tizen-boot.js` (loaded synchronously in `<head>` BEFORE Expo bundle, ES2021-clean):**
  1. Installs spec-compliant polyfills when missing for `Array.prototype.findLast`, `Array.prototype.findLastIndex` (required by `@react-navigation/routers@7.6.4`), `Array.prototype.at`, `String.prototype.at`, and `Object.hasOwn`.
  2. Sets `window.__DOGGYTV_TIZEN__ = true` when `window.tizen` or `window.webapis` (or test shim) is present.
  3. On `window.location.protocol === "file:"`, wraps `history.pushState` / `replaceState` to call native `(state, title)` omitting the 3rd URL arg (zero Chromium `SecurityError`).
  4. Applies `document.documentElement.classList.add(CSS.supports("zoom", "2") ? "doggytv-tizen-scaled" : "doggytv-tizen-transform")` pre-paint.
- **`intro.mp4` Dead-Code Elimination ([app/_layout.tsx](../app/_layout.tsx#L72)):**
  - Gate `app/_layout.tsx:72` with `const introVideoAsset = process.env.EXPO_PUBLIC_TIZEN === "1" ? null : require("../assets/intro.mp4");` and export `EXPO_PUBLIC_TIZEN=1` in `scripts/build_tizen.py` during `expo export -p web` so Metro eliminates the 2.65 MB file with zero dangling JS references.
  - Use top-level OR in `app/_layout.tsx:169`:
    `const isLowRamTV = isTizenTV() || !introVideoAsset || (isTV && (Boolean(isLowRamStore) || Boolean(tvMemory?.getCapabilities?.()?.isLowRamDevice)));`
    and guard `<video src={introVideoAsset ?? undefined} ... />` at `:243`.
- **`app/+html.tsx` vs `scripts/build_tizen.py` Separation:**
  - [app/+html.tsx](../app/+html.tsx) aligns dark canvas (`#101116`) only and contains **ZERO** `$WEBAPIS` or `./tizen-boot.js` tags (preserving Vercel web builds).
  - `scripts/build_tizen.py` (`python -B`, stdlib only) exports `EXPO_PUBLIC_TIZEN=1 npx expo export -p web --output-dir build/tizen-pkg`, injects `<script src="$WEBAPIS/webapis/webapis.js"></script>`, `<script src="./tizen-boot.js"></script>`, and `#root`-scoped scaling + `avplay-fullscreen` CSS `<style>` into `build/tizen-pkg/index.html`, copies `tizen/config.xml`, `tizen/tizen-boot.js`, `tizen/icon.png`, performs **directory-depth-aware CSS `url(...)` rewriting** (`../../../assets/` inside `_expo/static/css/*.css`, unquoted/single/double quoted) and HTML/JS `./` rewriting, invokes `scripts/tizen_static_audit.py --dist build/tizen-pkg --strict` fail-closed, and produces unsigned POSIX `build/DoggyTV.wgt` (or delegates `--sign <profile>` to Samsung `tizen package -t wgt -s <profile>`).
- **[app/+not-found.tsx](../app/+not-found.tsx):** On `Platform.OS === "web" && typeof window !== "undefined" && window.location?.protocol === "file:"`, immediately returns `<Redirect href="/(tabs)" />`.

### 4.2 Chromium M85 Compatibility, Migration Safety & Phase 0 Hygiene

| # | Verified Location in `main` | Root Cause | Concrete Fix |
| :--- | :--- | :--- | :--- |
| 1 | [app/_layout.tsx](../app/_layout.tsx#L109) | `:focus-visible` (M86+) invalidates comma-grouped rule on M85. | Split `*:focus, [tabindex]:focus, button:focus, div:focus` into a standalone CSS rule separate from `:focus-visible`. |
| 2 | [app/(tabs)/channels.tsx](../app/(tabs)/channels.tsx#L2195-L2201) & [:1673](../app/(tabs)/channels.tsx#L1673) | `aspectRatio: 16 / 9` -> CSS `aspect-ratio` (M88+) collapses Web preview; removing globally breaks Fire TV JioTV preview at `:1673`. | Keep `...(Platform.OS !== "web" ? { aspectRatio: 16 / 9 } : {})` on `styles.previewVideoBox`; on Web measure `previewContainer` (`:1915`) via `onLayout` for clamped explicit 16:9 width (`280` fallback). |
| 3 | [utils/m3u-parser.ts](../utils/m3u-parser.ts#L43-L44), [L91-L106](../utils/m3u-parser.ts#L91-L106), [L154-L157](../utils/m3u-parser.ts#L154-L157), [L197](../utils/m3u-parser.ts#L197) & [app/player.tsx](../app/player.tsx#L999-L1008) | `corsproxy.io` leaks credentials; `allorigins` duplicated in `player.tsx:1004`. | Unconditionally return `false` from `canUseCorsProxy()` on `isTizenTV()`; block Xtream paths (`/live/`, `/movie/`, `/series/`, `/timeshift/`, `/get.php`, `/player_api.php`, `/xmltv.php`) & `allorigins` on desktop web; export & wire `redactUrlForLog()` across `m3u-parser.ts:197`, `playlist-store.ts:346`, `web-player-engine.ts`, `web-idb.ts`, and `settings.tsx:599,689`. |
| 4 | [modules/tv-memory/src/types.ts](../modules/tv-memory/src/types.ts), [modules/tv-memory/src/index.ts](../modules/tv-memory/src/index.ts) & [services/async-storage-migration.ts](../services/async-storage-migration.ts#L25), [L113-L158](../services/async-storage-migration.ts#L113-L158) | `migration.ts:140` strips `channels: []` when non-durable; Android `CatalogSyncCoordinator.kt:29` hard-rejects `url === ""`; `:152` deletes `"doogy-tv-playlist"` even if compaction throws. | Add `isDurableStorageReady?(): boolean`, `initCatalog?(): Promise<boolean>`, and `hasStoredPlaylistUrl?(playlistId: string): boolean` (*"returns `true` iff adapter durably stores a non-empty URL AND resolves `url === ''` inside `catalogSyncPlaylist()`"*) in `types.ts` (Issue 1). Return **`hasStoredPlaylistUrl: () => false`** in BOTH branches of Android `index.ts` (keeping `isDurableStorageReady`/`initCatalog` tied to `Boolean(nativeBinding)`), and all three `false` in `index.web.ts` stub until Issue 3. In `async-storage-migration.ts`: early-return right after `:25` when `tvMemory.isDurableStorageReady?.() === false`; per-playlist `try/catch` + outer `catch` setting `hasPlaylistMigrationFailure = true`; optional-chained `catalogGetPlaylist?.(p.id)`; preserve `local://` channels at `:135` and existing `p.displayHost` on retry; gate `url: ""` + `displayHost` redaction strictly on **`Platform.OS === "web" && persisted && tvMemory.hasStoredPlaylistUrl?.(p.id) === true`**; when `hasPlaylistMigrationFailure === true`, **exclude `"doogy-tv-playlist"` from `multiRemove` (`:152`)** and **omit `MIGRATION_SENTINEL_KEY` (`:158`)**. |
| 5 | [app/error-boundary.tsx](../app/error-boundary.tsx#L36-L93), [L106](../app/error-boundary.tsx#L106), [L116-L131](../app/error-boundary.tsx#L116-L131) | `sendErrorToIframeParent()` called from both `componentDidCatch` & listeners; `ErrorBoundary` sits above `ThemeProvider`. | Short-circuit `sendErrorToIframeParent()` with `if (isTizenTV()) return;`; render zero-context plain `<button>` Reload & Exit controls with inline `#F2B94B` focus styles + local `keydown` handler (no `TVFocusable`/`useTheme()`). |
| 6 | [.gitignore](../.gitignore#L1-L51) | Missing Samsung signing artifacts & build outputs. | Add `*.wgt`, `*.p12`, `*.crt`, `*.cer`, `*.csr`, `*.pri`, `*.pwd`, `profiles.xml`, `author-signature.xml`, `signature*.xml`, `*.duid`, `.tproject`, `.buildResult/`, `build/`. |

### 4.3 Playback Engine, 6-Layer Transparency Punch-Through, Sync Preview Handoff & Issue `#56`

- **Platform Split (`components/WebVideoSurface.{web,native}.tsx` + `services/web-player-engine.ts`):**
  - `WebVideoSurface.native.tsx` is a no-op stub; Fire TV `<Video>` and `<JioNativePlayerView>` remain 100% untouched (orthogonal to `#25`/`#35`).
  - `WebVideoSurface.web.tsx` exposes a unified imperative handle (`play`, `pause`, `retry`, `setMuted`, `release`) and owns Web/Tizen `visibilitychange` + lifecycle transitions; [app/player.tsx](../app/player.tsx) routes all Web/Tizen play/pause/retry/`isScreenFocused` (`:784-798`)/`AppState` (`:818-856`) calls strictly through `WebVideoSurface`.
- **Single-AVPlay Allocation & Synchronous Preview Handoff (`avPlayCoordinator`):**
  - Fullscreen `app/player.tsx` uses `TizenAvPlayBackend` on Tizen (fallback: `HlsJsBackend` on desktop web).
  - Dwell preview in [app/(tabs)/channels.tsx](../app/(tabs)/channels.tsx) stays strictly on muted `HlsJsBackend` (`<video muted playsInline>`), enforcing `isSafeHttpUrl(url)` (`BL-02`) and showing `preview-waiting-placeholder` when `!shouldBufferPreview` (`:1917-1976`).
  - `channels.tsx` registers its active preview releaser via `avPlayCoordinator.registerPreviewReleaser(fn)` which **synchronously** calls `hls.destroy()`, `video.pause()`, `video.removeAttribute("src")`, `video.load()`; invoked synchronously inside `channels.tsx` `stopPreviewNow()` (`:388-402`) AND inside `TizenAvPlayBackend.open()` before calling `webapis.avplay.open()`.
- **6-Layer Transparency Punch-Through (`avplay-fullscreen`):**
  - `<object id="av-player" type="application/avplayer">` mounts once on `document.body` (unzoomed `position: fixed; left: 0; top: 0; width: 1920px; height: 1080px; z-index: -1; pointer-events: none;`).
  - In [app/_layout.tsx](../app/_layout.tsx): import `{ ThemeProvider as NavigationThemeProvider, DefaultTheme } from "@react-navigation/native"` (aliased to avoid collision with `@/context/theme-context`'s `ThemeProvider` at `:8`). Wrap `<Stack>` in `RootLayoutNav` with `<NavigationThemeProvider value={{ ...DefaultTheme, colors: { ...DefaultTheme.colors, background: "transparent" } }}>`, clearing `@react-navigation/elements` `<Background>` (`rgb(242, 242, 242)`) while keeping `presentation: "fullScreenModal"` on `player` (so `(tabs)` stays `display: "none"`). Keep `screenOptions.contentStyle: { backgroundColor: "#101116" }` on non-player routes, set `contentStyle: { backgroundColor: "transparent" }` on `player` under Web/Tizen AVPlay, and tag `rootContainer` (`:220`) with strict-TS-valid `<View id="avplay-root" style={styles.rootContainer}>` (matching `app/player.tsx:1270` `id="video-container"`).
  - While `TizenAvPlayBackend` is active, `document.documentElement.classList.add("avplay-fullscreen")` clears **all 6 layers** (`html`, `body`, `#root`, `#avplay-root`, `player` Stack screen + `<Background>`, and `player.tsx:1267,1660` `container` & `videoContainer`) to `background-color: transparent !important`, while HUD gradients, Guide drawer, Loading/Error overlays, and Modals stay opaque/translucent. Unconditionally removed on `stop()`, `close()`, error, `hidden`, or unmount.
- **AVPlay Hardware Invariants & Mute Policy:**
  - Monotonic `sessionGeneration` token discards stale `prepareAsync` callbacks.
  - Every `stop()`/`close()` checks `webapis.avplay.getState()` (`NONE` skips both; `IDLE` skips `stop()` and calls `close()`).
  - After every `open(url)` (in `IDLE`, before `prepareAsync()`), call `setDisplayRect(0, 0, 1920, 1080)` and `setDisplayMethod("PLAYER_DISPLAY_MODE_LETTER_BOX")`.
  - Wrap `avplay.pause()` in `try/catch` (unpausable live streams fall back to `stop()+close()` and clean re-open on Play).
  - Instant-On `visibilitychange`: `hidden` → `stop()+close()` + `SCREEN_SAVER_ON`; `visible` → clean re-open/prepare.
  - `15 s` prepare / `20 s` stall watchdogs (max 2 retries); `setScreenSaver(SCREEN_SAVER_OFF)` strictly in `PLAYING`, unconditionally restored to `SCREEN_SAVER_ON` on `PAUSED`, `IDLE`, `ERROR`, `hidden`, `unmount`, and `pagehide`.
  - Omit `"mute"` from `hudActions` (`app/player.tsx:154-165`) under `TizenAvPlayBackend` (use Samsung TV hardware Volume/Mute keys).
- **GitHub Issue `#56` Full Resolution (5 items in Issue 4):** trim `channel?.url` in `activeStreamUrl`/`streamUri` (`:240-243,387,1264`); add `Boolean(channel)` to web playback effect deps (`:891-896,1042`); `if (cancelled) return;` before `console.error` (`:218`); clear stale `dbChannel` on zap (`:198-200`); `retryStream()` guard unit test in `app/__tests__/player.test.tsx`.

### 4.4 Non-Destructive Versioned IndexedDB Catalog (`modules/tv-memory/src/web-idb.ts`) & Store Wiring

- **Database:** `doggytv_catalog_v1` (zero external runtime deps; tested with `fake-indexeddb`).
- **Versioned Compound-Key Schema (`< 1 MB` JS catalog RAM, 0 data loss on interrupted re-sync):**
  - `playlists` (`keyPath: "id"`): `{ id, name, url, displayHost, etag, channelCount, lastSyncedMs, lastAccessedMs, activeSyncGen, syncState: "syncing" | "ready" }`.
  - `channels` (`keyPath: ["playlistId", "syncGen", "id"]`): `{ playlistId, syncGen, id, name, nameNorm, groupTitle, categories, logoUrl, tvgId, channelNumber, sortOrder, tokens }`. Indexes: `by_sort: ["sortOrder", "id"]`, `by_playlist_sort: ["playlistId", "syncGen", "sortOrder", "id"]`, `by_playlist_gen: ["playlistId", "syncGen"]`, `by_id: "id"` (non-unique), `by_token: "tokens"` (`{ multiEntry: true }`, **`<= 4` deduplicated lowercase tokens len `>= 2`** from name + primary category). **No `streamUrl` stored here.**
  - `channel_streams` (`keyPath: ["playlistId", "syncGen", "channelId"]`): `{ playlistId, syncGen, channelId, streamUrl }`; indexes `by_id: "channelId"` (non-unique), `by_playlist_gen: ["playlistId", "syncGen"]`.
  - `channel_categories` (`keyPath: ["playlistId", "syncGen", "categoryNorm", "sortOrder", "channelId"]`): indexes `by_category_sort: ["categoryNorm", "sortOrder", "channelId"]`, `by_playlist_gen: ["playlistId", "syncGen"]`.
  - `playlist_categories` (`keyPath: "playlistId"`): `{ playlistId, categories: string[] }`.
  - `favorites` (`keyPath: "channelId"`, index `by_added`), `recently_watched` (`keyPath: "channelId"`, index `by_watched`, cap `10`), `custom_groups` (`keyPath: "id"`, index `by_sort`).
- **Non-Destructive `syncGen` Commit, Pre-Fetch Metadata Upsert, Recovery & Guardrails:**
  - `initCatalog()` opens IDB (`5,000 ms` watchdog), builds in-memory `activeGenMap` + `storedPlaylistUrlIds: Set<string>`, sweeps interrupted staging ranges `[playlistId, activeSyncGen + 1 .. Infinity]`, AND sweeps any orphaned post-commit ranges `[playlistId, 0 .. activeSyncGen - 1]` for playlists with `activeSyncGen > 1`. [services/catalog-db.web.ts](../services/catalog-db.web.ts) `init()` awaits `tvMemory.initCatalog?.()` **before** `runAsyncStorageMigration()`.
  - `catalogSyncPlaylist(playlistId, url, name, forceRefresh)` upserts the `playlists` metadata row (`id`, `name`, `url`, `displayHost`, preserving existing `activeSyncGen`/`channelCount` or `0` for new rows) into IDB and adds `playlistId` to `storedPlaylistUrlIds` **before** calling `fetch()` (and removes `playlistId` on `catalogDeletePlaylist`). When passed `url === ""`, resolves the IDB-stored `url`; sends CR/LF-stripped `If-None-Match` only when `channelCount > 0`.
  - Chunked **500-row yielded transactions** write `nextGen = activeSyncGen + 1` into distinct key ranges without touching `activeSyncGen`. A single commit transaction flips `activeSyncGen = nextGen`, `syncState = "ready"`, `channelCount`, `etag`, and `playlist_categories`, then purges `[playlistId, 0 .. activeSyncGen - 1]` via `by_playlist_gen`.
  - All reads filter `row.syncGen === activeGenMap.get(row.playlistId)` and deduplicate cross-playlist reads by `id`; playlist delete removes strictly `playlistId === targetId`.
  - Prefix search caps cursor scans at **`MAX_SCAN_CANDIDATES = 400`** rows.
  - `QuotaExceededError` LRU-prunes oldest inactive playlist and retries once; corruption deletes & recreates DB cleanly, falling back to memory (`IDB_FALLBACK_MEMORY`, `isDurableStorageReady() === false`).
  - Wire `catalogGetDatabaseSize()`, `catalogPrune()`, `purgeAllCaches()`, AND `getProcessMemoryStats()` (`index.web.ts:533-549`, setting `catalogDbBytes = await catalogGetDatabaseSize()` and actual measured `localStorage` byte size for `asyncStorageBytes`) so [app/settings/memory-inspector.tsx](../app/settings/memory-inspector.tsx#L64) reports real numbers on Tizen.
- **Store, Cold-Boot & Screen Wiring (Web/Tizen vs Fire TV Parity):**
  - [types/playlist.ts](../types/playlist.ts) & [modules/tv-memory/src/types.ts](../modules/tv-memory/src/types.ts#L157-L164): add optional `displayHost?: string` to both `Playlist` and `CatalogPlaylist` (plus `channelCount?: number` on `Playlist`).
  - [store/playlist-store.ts](../store/playlist-store.ts):
    - Add `catalogRevision: number` (bumped on sync/add/delete) and `addRemotePlaylist(url, name)` (calls `catalogDb.syncPlaylist()` first — single fetch, zero 25k-channel JS array — stores `url: ""` + `displayHost` ONLY when `Platform.OS === "web" && tvMemory.isDurableStorageReady?.() === true && tvMemory.hasStoredPlaylistUrl?.(id) === true`, preserving `url` on native Android/Fire TV, then immediately refreshes `categories`, active `pagedChannels`, and `catalogRevision`).
    - `partialize` (`:470-480`): redact `url: ""` + `displayHost: p.displayHost ?? (p.url ? extractDisplayHost(p.url) : undefined)` strictly when `Platform.OS === "web" && tvMemory.isDurableStorageReady?.() === true && (p.url === "" || tvMemory.hasStoredPlaylistUrl?.(p.id) === true)`; preserve `url: p.url` unchanged on Android/Fire TV.
    - `merge()` (`:481-500`): retains `typeof p.url === "string"` (incl. `""`).
    - `hydrateFromDisk()` (`:213-244`): restores `channelCount` and `displayHost` from `CatalogPlaylist`.
    - `fetchPlaylists()`: syncs remote playlists via `catalogDb.syncPlaylist()` and clears `playlists[i].channels = []` on durable sync.
  - Wire [app/settings/add-playlist.tsx](../app/settings/add-playlist.tsx#L45-L46) and [components/AddPlaylistModal.tsx](../components/AddPlaylistModal.tsx#L85-L87) to `addRemotePlaylist()`.
  - [app/(tabs)/settings.tsx](../app/(tabs)/settings.tsx#L599): extract shared helper `formatPlaylistUrlLabel(playlist)` returning `playlist.displayHost || (playlist.url ? redactUrlForLog(playlist.url) : "Saved securely on TV")` and render `playlist.channelCount ?? playlist.channels?.length ?? 0` in BOTH TV (`:599,610`) and non-TV (`:689,700`) branches.
  - [app/(tabs)/index.tsx](../app/(tabs)/index.tsx): gate cold-boot auto-fetch (`:597`) on `diskCacheHydrated` (skip auto-fetch when any playlist already has `(p.channelCount ?? 0) > 0`), key `playlistUrlsKey` (`:595`) and `autoFetchedKeyRef` (`:601`) on `${p.id}:${p.url}`, re-run IDB shelf loader (`:202-226`) on `catalogRevision` unconditionally calling `setDbFeaturedChannels(res.channels)` and resetting `dbCategoryChannels` (clearing ghost shelves on empty delete), fall back `featuredChannels` (`:166`) -> `dbFeaturedChannels` & `genrePills` (`:171`) -> `storeCategories`, and resolve spotlight (`:268-275`) across `dbFeaturedChannels` and `dbCategoryChannels`.
  - [app/_layout.tsx](../app/_layout.tsx#L138-L140): count `(p?.channelCount ?? 0) > 0` in `hasChannels`; [app/(tabs)/channels.tsx](../app/(tabs)/channels.tsx#L229): include `catalogRevision` in `loadCategoryChannels` deps and check `!allChannels.length && !pagedChannels.length` at `:1584`.

### 4.5 1080p `#root`-Scoped Scaling, Remote Keymap, IME & Lifecycle

- **`#root`-Scoped Scaling CSS** (injected by `build_tizen.py` into `build/tizen-pkg/index.html`):
  ```css
  html.doggytv-tizen-scaled, html.doggytv-tizen-scaled body,
  html.doggytv-tizen-transform, html.doggytv-tizen-transform body {
    width: 1920px; height: 1080px; min-height: 1080px; overflow: hidden;
  }
  html.doggytv-tizen-scaled #root {
    width: 960px !important; height: 540px !important;
    min-height: 540px !important; max-height: 540px !important;
    overflow: hidden; zoom: 2;
  }
  html.doggytv-tizen-transform #root {
    width: 960px !important; height: 540px !important;
    min-height: 540px !important; max-height: 540px !important;
    overflow: hidden; transform: scale(2); transform-origin: 0 0;
  }
  ```
  Overrides `app/+html.tsx:18`'s `min-height: 100vh` and leaves `document.body > object#av-player` unzoomed. `utils/tv-utils.ts:isTVDevice()` returns `true` for `isTizenTV()`, and `getGridColumns()` / `getContentMaxWidth()` divide by `getTizenScaleFactor()`.
- **Safe Key Registration (`utils/tizen-runtime.ts`):** Intersects desired keys (`MediaPlay`, `MediaPause`, `MediaPlayPause`, `MediaStop`, `MediaRewind`, `MediaFastForward`, `ChannelUp`, `ChannelDown`, `Info`, `Guide`, `Tools`, `ColorF0Red`–`ColorF3Blue`, `0`–`9`) with `getSupportedKeys()` before `registerKeyBatch()` (per-key fallback). **NEVER registers `VolumeUp`, `VolumeDown`, `VolumeMute`, or `Exit`.**
- **KeyCode Map & IME ([hooks/useTVRemoteControl.ts](../hooks/useTVRemoteControl.ts), adding `onStop?: () => void`):** `10009` → `onBack`; `10252` → `onPlayPause`; `415` → `onPlay`; `19` → `onPause`; `413` → `onStop ?? onPause`; `412` → `onRewind`; `417` → `onFastForward`; `427`/`428` → `onChannelUp`/`onChannelDown`; `457` → `onInfo`; `458` → `onGuide`; `403` & `10135` → `onMenu ?? onOptions`; `404` → `onGuide`; `405` → `onInfo`; `406` → `onLastChannel`; `48`–`57` → `onDigit`. Capture-phase `stopImmediatePropagation()` ONLY when consumed; inside `<INPUT>`/`<TEXTAREA>` handle ONLY `65376`/`65385`/`10009`, leaving `Enter` (`13`) untouched.
- **No Double-Enter / Tab `onBack` / Home Exit / About:** Skip DOM `.focus()` on Tizen in `TVFocusable.tsx:168,195` AND `TVTabSidebar.tsx:79`; add TV `onBack` to `search.tsx`, `favorites.tsx`, `settings.tsx`; wire Home Return (`10009`) → `TVConfirmModal` (in `isAnyModalOpen`) → `exitTizenApp()`; show inline `linkNotice` in `app/settings/about.tsx` on Tizen.

### 4.6 Phase 2 Optional Seam — JioTV via Hardened LAN Companion Proxy

- **v1:** [services/jiotv-adapter.web.ts](../services/jiotv-adapter.web.ts) returns `isAvailable: false`, hiding JioTV controls; gate `app/player.tsx:1194` on `!getJioTVAdapter().isAvailable`.
- **Phase 2 (`companion-proxy/` + `services/jiotv-companion-adapter.web.ts`):** Closed channel-ID routes ONLY (zero `?url=` SSRF); API/SSE authenticated via 256-bit `X-DoggyTV-Token` + exact `Host` IP:port allowlist + RFC1918/TV-IP ACL (allowing `Origin: null` for `file://` and rejecting any non-null untrusted `Origin`); stream URLs use `<= 120 s` HMAC-SHA256 tokens bound to `tvIp + channelId + exp`; explicit DRM boundary (proxy-decrypted/clear HLS or Widevine license proxy via AVPlay `setDrm`); zero Jio creds on TV.

### 4.7 CI & 4-Tier Verification Pyramid

| Tier | Runner & Command | Blocking Gate Assertions |
| :--- | :--- | :--- |
| **Tier 1 — Unit, Coverage & Android Bundle** | `python -B scripts/ci_blast_radius_guard.py --base <PR_BASE_SHA>`, `npm run typecheck`, `npx jest --watchAll=false --coverage --coverageReporters=text --coverageReporters=json-summary` + `python -B scripts/ci_coverage_gate.py --base <PR_BASE_SHA> --threshold 90`, `npx expo export -p android --output-dir build/android-check`, `python -B -m unittest scripts/test_e2e_firetv.py scripts/test_*tizen*.py scripts/test_ci_blast_radius_guard.py scripts/test_ci_coverage_gate.py` | Zero diff to frozen Fire TV files; **programmatically enforced `>= 90%`** line/branch coverage on changed TS/TSX files; Android bundle exports cleanly; Fire TV & Tizen Python tests pass. |
| **Tier 2 — Build & Fail-Closed M85 Audit** | `python -B scripts/build_tizen.py` + `python -B scripts/tizen_static_audit.py --dist build/tizen-pkg --strict` | `subprocess.run(["node", ...])` parses 100% of JS via `acorn` **`ecmaVersion: 2021`**; **two-tier post-M85 stdlib audit** (polyfill-required set verified against `tizen-boot.js` load order vs hard-banned unpolyfilled set); banned M85 CSS check; zero `intro*.mp4` + 100% of rewritten `./` and `../` asset paths exist on disk; exact CSP, privilege allowlist, zero `corsproxy.io`/`rorkai.com`, zero certs/secrets, valid POSIX `.wgt`. |
| **Tier 3 — Pure-Python RFC 6455 CDP Dual E2E** | `python -B scripts/e2e_tizen.py` (stdlib RFC 6455 WS client, `--remote-debugging-port=0` `DevToolsActivePort` discovery, Chrome/Chromium at `1920×1080`, `dpr=1`) | **Suite A (`file://<abs>/build/tizen-pkg/index.html`):** M85 API-degradation preload deletes post-M85 prototypes before `tizen-boot.js`; cold boot on Home, 0 console/SecurityError/404/CSP violations, 0 `corsproxy.io`/`rorkai.com` traffic, `#root` `960×540` `zoom: 2` + `FlatList` `onLayout`/`scrollToOffset` geometry, preview `width > 100 px`, sync preview release -> AVPlay open + **6-layer DOM ancestor walk asserting alpha `0` from `<WebVideoSurface>` to `<html>`** + CH± + `visibilitychange` `stop/close`, single-fire Enter, tab `onBack`, IME `65376`/`65385` blur, Home Exit confirm, graceful `IDB_FALLBACK_MEMORY`. **Suite B (`http://127.0.0.1` serving `build/tizen-pkg/`):** Real Chromium IDB reload persistence, `If-None-Match` `304`, 25k-row heap check, zero plaintext `localStorage` URLs. |
| **Tier 4 — Physical Samsung TV + Fire TV Gate** | Manual sideload (`--sign <profile>` via `tizen package -t wgt` + `sdb`) + Fire TV smoke (`needs-human`) | 2022+ Samsung TV hardware AVPlay HLS/MPEG-TS/MP4 behind 6-layer transparent hole, 10-foot `zoom: 2` + `FlatList` scroll, SolarCell remote/Color/IME/CEC Volume, Instant-On standby/resume, cold-restart IDB persistence, 15-min soak, **AND** physical Fire TV `e2e_firetv.py` zero-regression sign-off before `feat/samsung-tizen` -> `main`. |

---

## 5. Discovered External Open-Source Skills (Reference Audit)

| External Repository | Scope & Useful Patterns | Disposition |
| :--- | :--- | :--- |
| **`Samsung/tizen-agent-skills`** (`https://github.com/Samsung/tizen-agent-skills`) | Official Samsung reference patterns for Tizen SDK setup, `config.xml` profiles/privileges, `tizen.tvinputdevice`, and AVPlay. | Reference only; proposed to user for optional `workflow-optimizer` evaluation (never silently installed). |
| **`dragoshont/tizen-tv-builder`** (`https://github.com/dragoshont/tizen-tv-builder`) | Samsung TV certificate/DUID security hygiene, SDB connection, and `.wgt` signing ergonomics. | Hygiene rules adopted into ADR; proposed to user for optional `workflow-optimizer` evaluation. |

---

## 6. Key Non-Negotiable Implementation Invariants

1. **Zero Fire TV Regression:** `scripts/ci_blast_radius_guard.py` MUST fail closed on any Tizen PR touching `android/`, `modules/*/android/`, `plugins/with-*.js`, `scripts/e2e_firetv.py`, `scripts/test_e2e_firetv.py`, or `plugins/__tests__/with-jiotv.test.js`; Android `modules/tv-memory/src/index.ts` returns `hasStoredPlaylistUrl: () => false` and preserves `url` across migration/`partialize`.
2. **M85 Compatibility:** 100% of built JS parses under `acorn` `ecmaVersion: 2021`, passes two-tier post-M85 stdlib check, and boots under Tier 3's M85 API-degradation preload.
3. **Single Hardware AVPlay Owner & 6-Layer Transparency:** Only `app/player.tsx` acquires `avPlayCoordinator`; preview stays on muted `HlsJsBackend` with synchronous teardown; all 6 ancestor layers clear to alpha `0` under `avplay-fullscreen`.
4. **Never Register Volume/Exit Keys:** `VolumeUp`, `VolumeDown`, `VolumeMute`, and `Exit` stay owned by Samsung TV OS / HDMI-ARC CEC.
5. **No `corsproxy.io` or Legacy Iframe Telemetry on Tizen:** Verified statically (`tizen_static_audit.py`) and dynamically (`e2e_tizen.py`).
6. **Offline-Safe Migration & Zero Plaintext `localStorage` URLs on Tizen:** Redaction happens only after IDB confirms the playlist row exists (`hasStoredPlaylistUrl`), `"doogy-tv-playlist"` and `MIGRATION_SENTINEL_KEY` fail closed on error/throw, and Android/Fire TV `url` is untouched.
7. **Zero Secrets or Signing Certs in Git:** `.gitignore` and `tizen_static_audit.py` block all `.wgt`, `.p12`, `.crt`/`.cer`/`.csr`/`.pri`/`.pwd`, `profiles.xml`, `signature*.xml`, `*.duid`, and `build/`.
8. **Hardware Gate Before `main`:** `feat/samsung-tizen` MUST NOT be merged into `main` until Tier 4 Physical Samsung TV + Fire TV zero-regression sign-off (`needs-human`) is complete.
