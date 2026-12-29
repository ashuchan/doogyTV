---
name: torrserver-streaming-lifecycle
description: "Integrate TorrServer REST API for RAM ring-buffer live BitTorrent streaming on Android TV / Fire TV / LAN clients (echo, add/get/drop/rem, 0-to-1 fileIdx mapping, BEP 9 timeout, preload, orphan cleanup, and pinned-LAN SSRF guards). Use when connecting a media player to TorrServer. Don't use for Stremio catalog/meta/stream parsing (use stremio-addon-protocol-v3) or embedded libtorrent4j engines."
---

# TorrServer Streaming Lifecycle Skill

Connect HTTP video players (e.g., Media3 ExoPlayer) safely to **TorrServer** (RAM ring-buffer, zero flash writes on low-storage Android TV / Fire TV sticks) without file-index mismatches, hung BEP 9 fetches, leaked swarms, or SSRF exposure.

## 1. Core REST API Contract

Cap all JSON responses from `POST {base}/torrents` at **`<= 512 KB`**.

| Endpoint | Purpose | Required Safeguards |
| :--- | :--- | :--- |
| `GET {base}/echo` | Health/version probe | `2s` timeout for Settings checks and status badges. |
| `POST {base}/torrents` (`add`) | Add magnet/infoHash | Send `{"action":"add","link":magnet,"title":safeTitle,"save_to_db":false}` to avoid polluting server DB or retaining history (`<= 512 KB` cap). |
| `POST {base}/torrents` (`get`) | Poll metadata / `file_stats` | Send `{"action":"get","hash":hash}`; poll every `500ms` under a hard cancellable `20s` BEP 9 deadline (`<= 512 KB` cap). |
| `GET {base}/stream/{name}?link={hash}&index={id}&preload` | Warm head + tail pieces | Sanitize and RFC-3986-encode `{name}` (reject `/`, `\`, `..`, `?`, `#`, control chars, or use a fixed basename like `stream`). Bounded `10s` timeout so MP4 `moov` and MKV `Cues` sit in RAM before player open. |
| `GET {base}/stream/{name}?link={hash}&index={id}&play` | Progressive HTTP Range stream | Same `{name}` sanitization. Unbounded body, `Accept-Encoding: identity`, HTTP `206` / `200`-skip / `416` handling, `15–30s` post-header `readTimeout`. |
| `POST {base}/torrents` (`drop` + `rem`) | Teardown & release RAM | Send `{"action":"drop","hash":hash}` then `{"action":"rem","hash":hash}` asynchronously off Main thread (`Dispatchers.IO`); `2s` timeout each (`<= 512 KB` cap). |

## 2. File Index Mapping (0-Based Stremio → 1-Based TorrServer Trap)

Stremio `stream.fileIdx` is **0-based**; TorrServer `file_stats[].id` and `&index=` are **1-based (`i + 1`)**.

Always resolve deterministically:

1. **Explicit `fileIdx != null`:**
   ```kotlin
   require(idx >= 0) { "fileIdx must be non-negative" }
   fileStats.firstOrNull { it.id == idx + 1 } ?: fileStats.getOrNull(idx)
   ```
   Cross-check playable video extension or `behaviorHints.filename` if present before failing.
2. **Omitted `fileIdx`:**
   - First prefer case-insensitive basename match against `behaviorHints.filename`.
   - Next, for series (`SxxExx`), match episode regex among non-sample video files.
   - Otherwise filter `file_stats` to video extensions (`.mkv`, `.mp4`, `.m4v`, `.webm`, `.ts`, `.avi`, `.mov`), exclude `sample` clips (`< 50 MB` with `sample` in path when larger videos exist), and pick the **largest video file's 1-based `id`**.

## 3. Magnet Assembly, BEP 9 Timeout & Teardown

- **InfoHash Validation:** Validate strictly against `^[a-fA-F0-9]{40}$` and normalize to lowercase. Construct `magnet:?xt=urn:btih:{hash}`.
- **Tracker Sanitization:** Append up to `16` sanitized `tracker:` URLs (`http://`, `https://`, `udp://`) from `stream.sources`, rejecting CRLF/whitespace/private-host trackers. **RFC-3986-percent-encode each `&tr=` value** (never `java.net.URLEncoder.encode`, which emits `+`). Do not pass raw `dht:` entries as `&tr=`.
- **Cancellable BEP 9 Poll:** Poll `{"action":"get","hash":hash}` every `500ms` until `file_stats` is non-empty, capped at `20,000ms` and immediately cancellable on Back/stream switch. On timeout, run `drop` + `rem` and emit a typed timeout error.
- **Crash-Safe Orphan Cleanup:**
  1. Persist `lastActiveTorrentHash` in non-secret runtime KV storage **before** sending `action: "add"` (the validated 40-hex hash is already known, so crashes mid-`add` are still swept).
  2. On stop, switch, error, background grace expiry, or `OnDestroy`: stop player immediately on UI thread, then fire `drop` + `rem` asynchronously off Main thread. Clear `lastActiveTorrentHash` **only after `rem` returns HTTP `200`**.
  3. On lazy subsystem initialization after restart, sweep any remaining `lastActiveTorrentHash` (do not wake networking at app boot when the feature is disabled).

## 4. Pinned-LAN HTTP & SSRF Security Profile

- **Origin Pinning & Zero Off-Origin Redirects:** Pin strictly to user-configured `(scheme, host, port)` stored in encrypted native storage (e.g., Android Keystore). Allow **0 redirects** (or strictly 0 off-origin redirects where `scheme + host + port` must match the pinned origin identically).
- **Single-Resolution DNS Pinning (Zero Second DNS Lookup):** AOSP `HttpsURLConnectionImpl` executes a second DNS lookup + raw TCP connect *before* calling `sslSocketFactory.createSocket()`, so an `SSLSocketFactory`-only check is bypassable by DNS rebinding. For non-literal hostnames, use either:
  1. `OkHttp` with a validating `Dns` implementation (`followRedirects(false)`, `followSslRedirects(false)`), **or**
  2. IP-literal URL pinning (`URL("${scheme}://${ipLiteral}:${port}${rawPathAndQuery}")` using the pre-validated `InetAddress`, bracketed `[${ipLiteral}]` for IPv6, explicit `Host` omitting default `:443`/`:80`, an `SSLSocketFactory` attaching `SNIHostName(originalHost)` **only** when `originalHost` is a DNS hostname, `HostnameVerifier` verifying `originalHost`, and resolving any relative `Location` against `originalUri`).
- **Cleartext Restriction:** Permit cleartext `http://` **only** for private LAN / loopback / ULA / CGNAT CIDRs: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `100.64.0.0/10`, `::1`, and `fc00::/7`. Public IPs and public hostnames **must** use `https://`. Display an explicit warning when pairing Basic Auth over cleartext `http://`.
- **Mandatory Blocklist:** Always block `0.0.0.0/8`, `169.254.0.0/16`, `224.0.0.0/4`, `240.0.0.0/4`, `::`, `fe80::/10`, `ff00::/8`, scoped IPv6 (`scopeId != 0`), and IPv4-mapped equivalents. Validate literal IPv4/IPv6 pins numerically without DNS lookup.
- **Zero Header Leakage:** Never forward untrusted addon `proxyHeaders.request` to TorrServer. Attach vault-stored Basic Auth strictly to the pinned origin.
- **Low-RAM Coordination:** On `1 GB` Fire TV devices, prefer a LAN TorrServer over running a second local APK process, cap the player's `LoadControl` byte buffer (e.g., `20 MiB`, `prioritizeTimeOverSizeThresholds = false`, `backBuffer = 0`), and debounce remote seeks (`~400ms`) to prevent Range-request storms.

## 5. Red Flags (Stop & Correct)

- Passing Stremio's 0-based `fileIdx` directly as TorrServer `&index=`, or omitting the `idx >= 0` guard.
- Omitting `"save_to_db": false` on `action: "add"`, or skipping the `<= 512 KB` response cap on `POST /torrents`.
- Using `URLEncoder.encode` (`+`) for `&tr=` magnet trackers or passing raw unsanitized `{name}` into `/stream/{name}`.
- Relying on an `SSLSocketFactory`-only DNS check with `HttpsURLConnection` (vulnerable to second DNS lookup / rebinding).
- Executing `drop` / `rem` synchronously on Android's Main thread inside `OnDestroy` (causes ANRs).
- Persisting `lastActiveTorrentHash` only *after* `add` completes, or clearing it before `rem` confirms HTTP `200`.
- Allowing the pinned TorrServer HTTP client to follow off-origin redirects or accept cleartext `http://` for public IPs/hostnames.
