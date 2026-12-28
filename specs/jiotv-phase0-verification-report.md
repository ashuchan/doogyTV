# JioTV Mode — Phase 0 Verification Report

**Date:** 2026-12-28  
**Branch:** `task/jiotv-phase0-hygiene-and-verification` (targeting `feat/jiotv-mode`)  
**Parent Spec:** [jiotv-mode-tv-design-adr.md](./jiotv-mode-tv-design-adr.md)

---

## 1. Verified Reference & Media3 Contracts

### Pinned `adyukt/livetv` Reference
- **Repository:** `https://github.com/adyukt/livetv` (`main`)
- **Pinned Commit:** `8c02be408df1c99b57988d84faf7860d92c0ddda` (`2026-12-26T19:44:12Z`)
- **License:** `MIT`
- **Commit Summary:** `feat: prioritize enabled audio languages, declutter banner/chooser UI, and support STB color keys`

### Verified Media3 `1.5.1` Widevine Provisioning Wire Format
Inspected `androidx/media` tag `1.5.1`, file `libraries/exoplayer/src/main/java/androidx/media3/exoplayer/drm/HttpMediaDrmCallback.java` (lines 115–125):
- **Method:** `POST` (via `DrmUtil.executePost`)
- **URL:** `request.getDefaultUrl() + "&signedRequest=" + Util.fromUtf8Bytes(request.getData())`
- **Body:** `null` (empty POST body)
- **Headers:** `Collections.emptyMap()` (**zero Jio auth/session headers**)

This confirms the ADR's split `JioMediaDrmCallback` contract: `executeProvisionRequest` must use a dedicated unauthenticated HTTPS-only policy with zero Jio headers and zero JWT refresh retries on `401`/`403`.

### Live Non-Jio Public Endpoint Probes (0 Redirects, No OTP Required)

| Endpoint | HTTP Status | Latency | Payload Bytes | `Date` Header | `Cache-Control` |
| :--- | :---: | :---: | :---: | :--- | :--- |
| `GET https://jiotvapi.cdn.jio.com/apis/v3.1/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=422` | `200` | `2914 ms` | `1,196,629` | `Mon, 28 Dec 2026 18:15:05 GMT` | *(none)* |
| `GET https://jiotvapi.cdn.jio.com/apis/v1.3/getepg/get?offset=0&channel_id=173&langId=6` | `200` | `397 ms` | `173,177` | `Mon, 28 Dec 2026 18:15:08 GMT` | `max-age=1800` |

**Takeaways for Phase 1:**
- Both public catalog (`~1.2 MB`, well under the `10 MB` cap) and per-channel EPG (`~173 KB`, well under the `2 MB` cap) return valid `Date` headers for monotonic clock-skew anchoring on non-Jio networks.
- `v1.3/getepg/get` advertises `Cache-Control: max-age=1800` (`30 min`), confirming the ADR's clamped `[1h, 12h]` TTL / `6h` default avoids excess traffic while respecting server caching hints.

---

## 2. Phase 0 Repo Hygiene & Security Fixes Completed

- **Error Boundary Hardening (`app/error-boundary.tsx`):** Removed `console.debug` raw error logging and the `console.error` monkey-patch; parsed `document.referrer` via `new URL(...).origin` and dropped the `'*'` wildcard `postMessage` fallback; kept global `error`/`unhandledrejection` listeners routed through the hardened helper; redacted raw messages and stack traces on Web and native TV outside `__DEV__`.
- **M3U SSRF & Token Param Expansion (`utils/m3u-parser.ts`):** Added Jio auth params (`__hdnea__`, `hdnea`, `hdnts`, `exp`, `hmac`, `acl`, `jct`, `pxe`, `st`, `et`, `b`) to `SENSITIVE_QUERY_PARAM_RE`; added CGNAT `100.64.0.0/10`, IPv4 multicast `224.0.0.0/4`, IPv6 site-local (`fec0::/10`), multicast (`ff00::/8`), and scope-ID (`%`) checks to `isPrivateOrLoopbackHost`.
- **Deep-Link Validation (`utils/deep-link-validator.ts`):** Added strict single-decode allowlist validator (`DEEP_LINK_CHANNEL_ID_RE`, `ALLOWED_DEEP_LINK_SCHEMES`), full URL validator rejecting extra query params, and `sanitizePlayerRouteId` wired into `app/player.tsx`.
- **Timer & Decoder Lifecycle (`utils/background-fetch.ts`, `app/_layout.tsx`):** Tracked and cleared the 15-minute poll interval via `stopBackgroundFetch()` (called before rescheduling and on root unmount); unloaded intro `<Video>` on skip, finish, close, and unmount to prevent dual-decoder RAM overlap.
- **Live Video Loop & TV Font Floor (`types/channel.ts`, `app/player.tsx`, `app/(tabs)/_layout.tsx`):** Added optional `isLive?: boolean`, replaced hardcoded `isLooping` with `isLooping={channel.isLive === false}`, and updated `tabBarLabelStyle.fontSize` to `isTV ? 14 : 12` (bringing `tv_static_audit.py --strict` to `0/0/0`).
- **Android Manifest, Network Security & Release Gates (`app.json`, `AndroidManifest.xml`, `network_security_config.xml`, `gradle.properties`, `app/build.gradle`, `scripts/e2e_firetv.py`):** Explicitly declared `ACCESS_NETWORK_STATE`, enforced system-only HTTPS for `*.jio.com` (preserving HTTP M3U compatibility with system-only trust anchors), asserted zero `jiotv` `<intent-filter>` schemes, defaulted `EX_DEV_CLIENT_NETWORK_INSPECTOR=false`, and added `ALLOW_E2E_SCREENCAP` (`false` hardcoded in `release`).

---

## 3. Deferred Authenticated Live Checks (Execute Before Flipping Phase 1 Feature Flag On)

The following require a real Jio mobile number + OTP and/or physical Fire OS 7 (API 28) hardware and must be captured before enabling JioTV Mode by default:

- [ ] Verify OTP send/verify, JWT refresh, `exchangetoken`, and `geturl` redirect chains and CDN hostnames on a non-Jio Indian Wi-Fi ISP (e.g., Airtel/ACT) to finalize the `network_security_config.xml` and `JioHttpDataSource` host allowlists.
- [ ] Confirm `__hdnea__` transport (query string, `Cookie` header, or both) and any additional auth query parameter names.
- [ ] Confirm ClearKey mode (inline JWK JSON vs. remote license URL) and `3012` JSON envelope scope (account-level vs. per-channel).
- [ ] Confirm Fire OS 7 (API 28) trusts all Jio and Widevine provisioning intermediate CAs with system-only `<trust-anchors>`.
- [ ] Confirm Fire TV Stick Lite audio-focus & `AUDIO_BECOMING_NOISY` behavior with `MODIFY_AUDIO_SETTINGS` removed.
- [ ] Perform a clean release rebuild + env-injected production keystore signing before external distribution.
