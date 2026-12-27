# DoggyTV Backlog

Follow-up items from **Fresh Review Pass 4 (`APPROVED`)** and subsequent PR preparation decisions.

---

## Resolved in This PR

### BL-05 — Cancel or invalidate in-flight playlist fetch on modal dismiss
- **Status:** Resolved in `components/AddPlaylistModal.tsx`
- **Change:** Added a monotonic `requestIdRef` cancel token invalidated in `handleCancel()` and on unmount, and kept the Cancel button active while `loading` is `true` so dismissing mid-flight prevents late completions or rejections from mutating Zustand state or firing `onClose`/`onSuccess`. Covered in `components/__tests__/AddPlaylistModal.test.tsx`.

### BL-06 — Surface `renameGroup` and `deleteGroup` UI controls
- **Status:** Resolved in `components/AddToGroupModal.tsx`
- **Change:** Added inline Rename (with Save/Cancel) and Delete controls for each custom group on both TV (D-pad Left/Right/Select/Back navigation + focus clamping) and mobile/web. Back cancels an active inline rename without dismissing the modal. Covered in `components/__tests__/AddToGroupModal.test.tsx`.

### BL-08 — AndroidManifest hardening & `.env` untracking
- **Status:** Resolved
- **Changes:**
  - `android/app/src/main/AndroidManifest.xml`: set `android:allowBackup="false"`, added `tools:node="remove"` for all 9 unneeded release permissions (`ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION`, `CAMERA`, `MODIFY_AUDIO_SETTINGS`, `READ_EXTERNAL_STORAGE`, `RECORD_AUDIO`, `SYSTEM_ALERT_WINDOW`, `VIBRATE`, `WRITE_EXTERNAL_STORAGE`) leaving only `INTERNET` (debug retains `SYSTEM_ALERT_WINDOW` in `android/app/src/debug/AndroidManifest.xml`), kept TV `uses-feature`/`banner`, and documented keeping `android:usesCleartextTraffic="true"` because `http://` IPTV streams (e.g., `iptv-org` and LAN playlists) require cleartext traffic.
  - `app.json`: added `android.blockedPermissions` for all 9 removed permissions (including `CAMERA`) so future `expo prebuild` runs do not re-add them.
  - `package.json` / `package-lock.json`: uninstalled unused `expo-location`, `expo-image-picker`, and `expo-haptics` packages to eliminate transitive `ACTIVITY_RECOGNITION`, `READ_GSERVICES`, `ACCESS_COARSE/FINE_LOCATION`, `CAMERA`, `VIBRATE`, and `WRITE_EXTERNAL_STORAGE` manifest merges.
  - `.gitignore` & git index: added `.env` to `.gitignore` and untracked it via `git rm --cached .env` (contents not read). *Note: rotate any sensitive values if `.env` ever held secrets.*

---

## Open Follow-Ups (Pass 4 Non-Blocking Minors)

### BL-01 — Harden `isPrivateOrLoopbackHost` edge cases
- **Priority:** Medium (Defense-in-Depth Security)
- **File:** `utils/m3u-parser.ts:26-53`
- **Problem / Risk:** `isPrivateOrLoopbackHost` currently blocks `localhost`, `*.local`, `0.0.0.0`, `::1`, private/link-local IPv6 prefixes (`fe80:`, `fc`, `fd`), RFC1918/loopback/link-local IPv4, and `::ffff:` mapped dotted/hex IPv4 addresses. However, it misses a few edge cases for direct callers or quirky URL normalizations:
  - Trailing dots preserved by WHATWG `URL` (e.g., `http://localhost./` or `http://printer.local./`).
  - Unspecified IPv6 address (`::`) and uncompressed IPv6 loopback (`0:0:0:0:0:0:0:1`).
  - CGNAT range `100.64.0.0/10` (`100.64.*` – `100.127.*`).
- **Recommended Fix:**
  - Strip trailing dots (`.replace(/\.+$/, "")`) before checking `localhost` and `.local`.
  - Block `host === "::"` and `host === "0:0:0:0:0:0:0:1"`.
  - Extend `isPrivateOrLoopbackIpv4(a, b)` to return `true` when `a === 100 && b >= 64 && b <= 127`.
- **Verification Criteria:**
  - Unit tests in `utils/__tests__/m3u-parser.test.ts` assert `localhost.`, `printer.local.`, `::`, `0:0:0:0:0:0:0:1`, `100.64.0.1`, and `100.127.255.254` are blocked, while `100.63.255.254`, `100.128.0.1`, `fc2.com`, and `fcdn.example.com` remain allowed.
  - `npm run typecheck` and `npx jest utils/__tests__/m3u-parser.test.ts` exit `0`.

---

### BL-02 — Add explicit `isSafeHttpUrl` guard in Channels web preview
- **Priority:** Low (Security Consistency)
- **File:** `app/(tabs)/channels.tsx:499-527`
- **Problem / Risk:** The web preview effect assigns `focusedChannel.url` directly to `video.src` and `hls.loadSource(...)` without a local `isSafeHttpUrl` check. While `parseM3u` already filters non-`http:`/`https:` URLs on ingestion, corrupted or manually migrated `AsyncStorage` data could bypass ingestion checks.
- **Recommended Fix:**
  - Guard the effect body with `if (!isSafeHttpUrl(focusedChannel.url)) return;` (matching `app/player.tsx`).
- **Verification Criteria:**
  - Unit test in `app/__tests__/channels.test.tsx` confirms non-`http(s)` URLs (e.g., `javascript:...`) are never passed to `video.src` or `hls.loadSource`.
  - `npm run typecheck` and `npx jest app/__tests__/channels.test.tsx` exit `0`.

---

### BL-03 — Add bounded retry cap for HLS `MEDIA_ERROR` recovery
- **Priority:** Medium (Reliability)
- **File:** `app/player.tsx:513-515`
- **Problem / Risk:** `Hls.ErrorTypes.NETWORK_ERROR` caps retries at `MAX_NETWORK_RETRIES = 3`, then destroys/nulls `hlsRef.current` and displays the error overlay. By contrast, `Hls.ErrorTypes.MEDIA_ERROR` calls `hls.recoverMediaError()` with no retry cap, which can loop indefinitely on corrupt or unsupported streams.
- **Recommended Fix:**
  - Track `mediaRetryCount` alongside `networkRetryCount` with `MAX_MEDIA_RETRIES = 3`.
  - After exceeding the cap, call `setError(...)`, `setLoading(false)`, `hls.destroy()`, and clear `hlsRef.current = null` (only if `hlsRef.current === hls`).
- **Verification Criteria:**
  - Unit test in `app/__tests__/player.test.tsx` emits 4+ fatal `MEDIA_ERROR` events and asserts `recoverMediaError()` is called at most 3 times, `destroy()` is called, and `"Cat got the signal?"` is shown.
  - `npm run typecheck` and `npx jest app/__tests__/player.test.tsx` exit `0`.

---

### BL-04 — Guard native `retryStream()` against unmount during `unloadAsync()`
- **Priority:** Low (Correctness / Lifecycle)
- **File:** `app/player.tsx:161-172`
- **Problem / Risk:** On native platforms, `retryStream()` runs `video.unloadAsync().catch(() => {}).finally(reload)` without checking whether the screen is still mounted when `unloadAsync()` settles. Unmounting mid-retry can invoke `videoRef.current?.loadAsync(...)` or state setters after teardown.
- **Recommended Fix:**
  - Maintain an `isMountedRef` (set `true` on mount, `false` in effect cleanup) and return early inside `reload` and the `.catch(...)` handler if `!isMountedRef.current`.
- **Verification Criteria:**
  - Unit test in `app/__tests__/player.test.tsx` resolves a deferred `unloadAsync()` after `unmount()` and asserts `loadAsync()` is not called.
  - `npm run typecheck` and `npx jest app/__tests__/player.test.tsx` exit `0`.

---

### BL-07 — Raise per-file coverage & modularize large screens
- **Priority:** Low (Testing & Maintainability)
- **Files:** `app/(tabs)/channels.tsx`, `app/player.tsx`
- **Problem / Risk:** Overall repository coverage meets the >=90% gate, but these two large screens (~1,000–1,085 lines each) sit below 90% individually (`channels.tsx` ~82% stmts, `player.tsx` ~88% stmts) and embed web HLS/preview lifecycle code inline.
- **Recommended Fix:**
  - Extract shared web HLS/MP4 playback management into a dedicated hook (e.g., `hooks/useWebVideoPlayer.ts`) and add targeted unit tests to push both screens above 90% statements/lines and lift overall branch/function coverage.
- **Verification Criteria:**
  - `npx jest --coverage --watchAll=false` shows >=90% stmts and lines for both `channels.tsx` and `player.tsx`.
