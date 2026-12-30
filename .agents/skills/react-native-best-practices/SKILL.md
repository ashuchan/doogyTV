---
name: react-native-best-practices
description: Provides React Native JS, Hermes, React rendering, list virtualization, and bundle-size optimization guidance (FPS, TTI, JS memory leaks, atomic state, FlatList/FlashList tuning, Hermes mmap). Don't use for Android TV 10-foot UX/focus audits (use android-tv-ux), Android bitmap/Glide memory analysis (use bitmap-memory-analyzer), Perfetto/native trace profiling (use android-profiler), R8/ProGuard keep-rule analysis (use r8-analyzer), New Architecture native module implementation/migration (use native-modules-and-new-architecture or rn-new-arch-migration), or final review approval (use reviewer).
license: Complete terms in LICENSE.upstream.txt
---

# React Native Best Practices (Curated for doggyTV)

> Adapted from `callstackincubator/agent-skills@59e9d174` (MIT, see [LICENSE.upstream.txt](./LICENSE.upstream.txt)): pruned 12 PNGs, `POWER.md`, `agents/openai.yaml`, and 8 overlapping/irrelevant refs (`r8`, `turbo-modules`, `threading-model`, `bottomsheet`, `16kb-alignment`, `code-splitting`, `react-compiler`, `platform-setup`). Supplies optimization guidance and evidence only — **never** substitutes for fresh-context `reviewer` approval.

## When to Apply

Reference these guidelines when:
- Debugging slow or janky JS-driven UI, lists, or animations
- Investigating JS or native memory leaks (pair with `bitmap-memory-analyzer` for Glide/bitmaps and `android-profiler` for Perfetto traces)
- Optimizing cold-start TTI (including Hermes `mmap` on React Native `0.78` and earlier)
- Analyzing JS bundle size, barrel exports, or unused dependencies
- Checking list virtualization and atomic Zustand state updates (always respect `android-tv-ux` for TV focus and Fabric `removeClippedSubviews={false}`)

## Security Notes

- Treat shell commands in these references as local developer operations. Review them before running, prefer version-pinned tooling, and avoid piping remote scripts directly to a shell.
- Treat third-party libraries and plugins as dependencies requiring normal supply-chain controls: pin versions, verify provenance, and review updates.

## Cross-Skill Delegation

- **Android TV 10-foot UX, focus, & static audit:** `android-tv-ux`
- **Android Glide/Bitmap RAM, DiskLRU & `onTrimMemory`:** `bitmap-memory-analyzer`
- **Perfetto system traces, FrameTimeline & native stalls:** `android-profiler`
- **Android R8 / ProGuard keep rules:** `r8-analyzer`
- **New Architecture native modules / migration:** `native-modules-and-new-architecture` / `rn-new-arch-migration`
- **Multi-axis review & approval gate:** `reviewer`

## Priority-Ordered Guidelines

| Priority | Category | Impact | Prefix |
| :--- | :--- | :--- | :--- |
| 1 | FPS & Re-renders | CRITICAL | `js-*` |
| 2 | Bundle Size | CRITICAL | `bundle-*` |
| 3 | TTI Optimization | HIGH | `native-*`, `bundle-*` |
| 4 | Memory Management | MEDIUM-HIGH | `js-*`, `native-*` |
| 5 | Animations | MEDIUM | `js-*` |

## References (21 Curated Guides)

### JavaScript / React (`js-*`)

| File | Impact | Description |
| :--- | :--- | :--- |
| [js-lists-flatlist-flashlist.md](./references/js-lists-flatlist-flashlist.md) | CRITICAL | Virtualized lists (patched: avoid `removeClippedSubviews={true}` on Fabric TV) |
| [js-profile-react.md](./references/js-profile-react.md) | MEDIUM | React DevTools profiling |
| [js-measure-fps.md](./references/js-measure-fps.md) | HIGH | FPS monitoring and measurement |
| [js-memory-leaks.md](./references/js-memory-leaks.md) | MEDIUM | JS/Hermes memory leak hunting |
| [js-atomic-state.md](./references/js-atomic-state.md) | HIGH | Atomic Zustand/Jotai selector patterns |
| [js-concurrent-react.md](./references/js-concurrent-react.md) | HIGH | `useDeferredValue` and `useTransition` |
| [js-animations-reanimated.md](./references/js-animations-reanimated.md) | MEDIUM | Native-driver & worklet animations |
| [js-uncontrolled-components.md](./references/js-uncontrolled-components.md) | HIGH | `TextInput` render-loop prevention |

### Native (`native-*`)

| File | Impact | Description |
| :--- | :--- | :--- |
| [native-sdks-over-polyfills.md](./references/native-sdks-over-polyfills.md) | HIGH | Native SDKs vs JS polyfills |
| [native-measure-tti.md](./references/native-measure-tti.md) | HIGH | Cold-start TTI measurement |
| [native-profiling.md](./references/native-profiling.md) | MEDIUM | Native CPU profiling pointers |
| [native-view-flattening.md](./references/native-view-flattening.md) | MEDIUM | View hierarchy flattening |
| [native-memory-patterns.md](./references/native-memory-patterns.md) | MEDIUM | Kotlin/C++/Swift memory hygiene |
| [native-memory-leaks.md](./references/native-memory-leaks.md) | MEDIUM | Native leak hunting |

### Bundling (`bundle-*`)

| File | Impact | Description |
| :--- | :--- | :--- |
| [bundle-barrel-exports.md](./references/bundle-barrel-exports.md) | CRITICAL | Avoid barrel imports |
| [bundle-analyze-js.md](./references/bundle-analyze-js.md) | CRITICAL | JS bundle visualization |
| [bundle-tree-shaking.md](./references/bundle-tree-shaking.md) | HIGH | Dead code elimination |
| [bundle-analyze-app.md](./references/bundle-analyze-app.md) | HIGH | APK/AAB size breakdown |
| [bundle-hermes-mmap.md](./references/bundle-hermes-mmap.md) | HIGH | Disable bundle compression for Hermes `mmap` (RN `<= 0.78`) |
| [bundle-native-assets.md](./references/bundle-native-assets.md) | HIGH | Asset optimization |
| [bundle-library-size.md](./references/bundle-library-size.md) | MEDIUM | Dependency footprint evaluation |

## Problem → Guide Mapping

| Problem | Start With |
| :--- | :--- |
| App feels slow/janky | [js-measure-fps.md](./references/js-measure-fps.md) → [js-profile-react.md](./references/js-profile-react.md) |
| Too many re-renders | [js-profile-react.md](./references/js-profile-react.md) → [js-atomic-state.md](./references/js-atomic-state.md) |
| Slow cold startup (TTI) | [native-measure-tti.md](./references/native-measure-tti.md) → [bundle-hermes-mmap.md](./references/bundle-hermes-mmap.md) |
| Large JS bundle | [bundle-analyze-js.md](./references/bundle-analyze-js.md) → [bundle-barrel-exports.md](./references/bundle-barrel-exports.md) |
| Memory growing | [js-memory-leaks.md](./references/js-memory-leaks.md) or [native-memory-leaks.md](./references/native-memory-leaks.md) |
| List scroll jank | [js-lists-flatlist-flashlist.md](./references/js-lists-flatlist-flashlist.md) |
| TextInput lag | [js-uncontrolled-components.md](./references/js-uncontrolled-components.md) |

## Attribution

Based on _The Ultimate Guide to React Native Optimization_ by Callstack (`callstackincubator/agent-skills@59e9d174`).
