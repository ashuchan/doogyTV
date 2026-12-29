---
name: stremio-addon-protocol-v3
description: "Implement and review Stremio Addon Protocol v3 HTTP clients (manifest, catalog, meta, stream, subtitles) with RFC 3986 encoding, streaming JSON caps, behaviorHints, and Debrid path-secret redaction. Use when building Stremio-compatible catalog/search/stream/subtitle discovery in Android, Kotlin, React Native, or TypeScript clients. Pair with media3-datasources-networking (without cross-protocol redirects) and media3-hls-dash-adaptive-streaming on Android Media3. Don't use for hosting/writing scrapers, TorrServer REST calls (use torrserver-streaming-lifecycle), or Media3 DRM."
---

# Stremio Addon Protocol v3 Client Skill

Implement Stremio-compatible addon discovery and stream resolution cleanly without hardcoded scrapers, path-secret leaks, or DOM memory spikes.

## 1. Core HTTP Endpoints

Normalize manually pasted `stremio://.../manifest.json` → `https://.../manifest.json` (never register a `stremio://` OS intent-filter). Strip trailing `/manifest.json` to derive `baseUrl`. Enforce **`https://` only** for addon base URLs, port allowlist `{443, 1024..65535}`, and reject embedded `userinfo` (`user:pass@`).

| Resource | Route Pattern | Notes |
| :--- | :--- | :--- |
| Manifest | `GET {base}/manifest.json` | Declares `id`, `version`, `name`, `resources`, `types`, `catalogs`, optional `idPrefixes`. |
| Catalog / Search | `GET {base}/catalog/{type}/{catalogId}[/{extra}].json` | Validate `catalogId` strictly (`^[A-Za-z0-9._-]{1,64}$`, rejecting `..`, `/`, `\`, `?`, `#`, `%`, whitespace) and RFC-3986-encode. `extra` joins `key=encode(val)` with `&` (e.g., `genre=Action&skip=20`, `search=breaking%20bad`). |
| Metadata | `GET {base}/meta/{type}/{id}.json` | Full title details + `videos[]` array (`videos[].id` = `{imdbId}:{season}:{episode}` for series). |
| Streams | `GET {base}/stream/{type}/{id}.json` | Returns `url` (direct HTTPS/Debrid) or `infoHash` (+ 0-based `fileIdx`, `sources`, `behaviorHints`). |
| Subtitles | `GET {base}/subtitles/{type}/{id}[/{extra}].json` | Optional `videoHash`, `videoSize`, `filename`. Load chosen subtitle file on demand only. |

## 2. Mandatory Protocol & Parsing Rules

- **RFC 3986 Path Encoding (`%20`, NEVER `+`):** Encode UTF-8 bytes outside `[A-Za-z0-9._~-]` as uppercase `%XX`. Never use `java.net.URLEncoder.encode` for path segments (turns spaces into `+`, breaking `search=...json`). In JavaScript/TypeScript, note `URLSearchParams` also emits `+` and `encodeURIComponent` leaves `! ' ( ) *` unencoded — write an explicit RFC 3986 encoder helper for both platforms.
- **String + Object `manifest.resources`:** Support both shorthand `"stream"` and object form `{ "name": "stream", "types": ["movie", "series"], "idPrefixes": ["tt", "kitsu:"] }`, falling back to top-level `manifest.types` and `manifest.idPrefixes`.
- **Catalog `extra[].isRequired` Filtering:** Never query catalogs with any `isRequired: true` extra property (such as search-only catalogs) when populating Home/Board rails.
- **`idPrefixes` Fanout Routing:** Query `meta`, `stream`, and `subtitles` only on enabled addons whose matching resource supports `type` and matches `idPrefixes` (when declared).
- **Streaming JSON Caps (Low-RAM Safety):** Parse responses with streaming parsers (e.g., `android.util.JsonReader`) instead of full DOM trees on mobile/TV. Enforce byte and item caps: manifest `<= 2 MB` (`<= 512 KB` stricter default), catalog `<= 4 MB` (`<= 100` items/page), meta `<= 2 MB` (`<= 2,000` episodes/series), stream `<= 2 MB` (`<= 100` streams/addon), subtitles list `<= 2 MB` (`<= 50` entries/addon).
- **Bounded Parallel Fanout:** Limit concurrent addon calls (e.g., max 4) with short per-addon timeouts (`8s` open / `5s` connect / `8s` read; stricter `4–6s` catalog/stream budgets are fine) and partial-result streaming so one slow addon never blocks the UI.

## 3. Stream Variants & `behaviorHints`

- **Direct `url`:** Play via HTTPS-enforcing media DataSource. Validate `behaviorHints.proxyHeaders.request` strictly: HTTPS hop-0 origin only; allowlist `{User-Agent, Referer, Origin, Authorization}`; reject `[\r\n\u0000-\u001F\u007F]`, values `> 1024 B`, case-insensitive duplicate keys, `Cookie`, and hop-by-hop headers (`Host`, `Range`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Upgrade`, `Proxy-*`, `X-Forwarded-*`). Strip `Authorization`, `Cookie`, `Proxy-Authorization`, `Referer`, and `Origin` on cross-origin redirects. When wiring Android Media3, note sibling `media3-datasources-networking` shows `.setAllowCrossProtocolRedirects(true)` — **do not** enable cross-protocol redirects here because HTTPS-only and header-strip rules require explicit per-hop validation. See `media3-hls-dash-adaptive-streaming` for adaptive HLS/DASH buffering and subtitle behavior.
- **BitTorrent `infoHash`:** `fileIdx` is **0-based**. Pass `sources` (`tracker:http|https|udp://...`) after validation (cap count, reject CRLF and private/loopback tracker hosts).
- **`bingeGroup`:** When advancing to the next episode, prefer matching `behaviorHints.bingeGroup` and skip `season == 0` (Specials).
- **`notWebReady` / `externalUrl` / `ytId` / `nzbUrl`:** On Web clients, flag `notWebReady: true` or `infoHash` as unsupported; never crash on non-HTTP stream variants.
- **0-Based `fileIdx` Trap:** Stremio `fileIdx` is 0-based; backends like TorrServer use 1-based `file_stats[].id`. Delegate torrent resolution to `torrserver-streaming-lifecycle`.

## 4. Security & Debrid Path-Secret Hygiene

Debrid-backed Stremio addons embed long-lived paid API keys directly inside URL path segments (e.g., `/realdebrid=<KEY>/manifest.json` or `/<base64-config>/manifest.json`):

- **Keep raw manifest & resolved stream URLs out of JS/AsyncStorage/logs/diagnostics/router params:** Store addon URLs in OS-backed encrypted storage (e.g., Android Keystore AES-256-GCM in `noBackupFilesDir`); expose only opaque `addonId`, masked host (`host/[configured]`), and short-TTL `streamTicketId` handles to UI layers.
- **Never route through third-party CORS proxies:** Perform a single safe percent-decode first, then match **case-insensitively** and reject `/manifest.json`, Debrid/secret keywords (`realdebrid|alldebrid|torbox|premiumize|debridlink|apikey|api_key|token|auth|key=|eyj`), `|`/`%7c`/`%7C`, and `>= 24`-char high-entropy path segments before any proxy call.
- **Dual Input Validation:** Validate `type` (`^[a-z0-9_-]{1,32}$`, restricted to `movie|series|channel|tv` on catalog/detail), `catalogId` (`^[A-Za-z0-9._-]{1,64}$`, rejecting `..`, `/`, `\`, `?`, `#`, `%`, whitespace), `id` (`^[A-Za-z0-9._:-]{1,128}$`, rejecting `..`, `/`, `\`, `?`, `#`, `%`, whitespace), and fixed-prefix lowercase-hex `streamTicketId` handles (e.g., `^[a-z0-9_]+_[0-9a-f]{32}$`, such as `^vod_tkt_[0-9a-f]{32}$`) identically in client and native layers.
- **No Plaintext LAN QR Pairing:** Do not serve unencrypted HTTP forms over shared Wi-Fi to receive Debrid-bearing addon URLs; prefer OS remote-app paste or explicit user-triggered native clipboard import (clearing the clipboard afterward on Android 9+). Never auto-read the clipboard on modal mount; on any fallback `TextInput`, set `FLAG_SECURE` and disable OS autofill/autocomplete.
- **Zero Hardcoded Scrapers:** Ship no third-party scraper or auto-installed stream addon URLs.

## 5. Red Flags (Stop & Correct)

- Using `URLEncoder.encode` or `URLSearchParams` (`+`) for Stremio `extra` path segments.
- Accepting `http://`, embedded `userinfo`, or unvalidated ports for addon base URLs.
- Parsing multi-MB catalog/meta responses with `JSONObject` DOM on 1 GB TV devices.
- Forwarding `proxyHeaders.request` blindly onto redirect hops, non-HTTPS origins, or cross-protocol redirects.
- Auto-reading the clipboard on modal mount or serving a plaintext LAN HTTP QR form for addon URLs.
- Eagerly downloading all 50 external subtitle files on playback start.
- Allowing external deep links to open internal detail/player routes or inject addon `type`/`id`/`catalogId`/ticket parameters.
