---
name: android-profiler
description: Records and analyzes Android Perfetto system traces, CPU call stacks, Java/native heap profiles, FrameTimeline jank, and PerfettoSQL queries across devices and emulators. Use when capturing or analyzing a trace/heap profile or writing PerfettoSQL. Don't use for Android bitmap/Glide/onTrimMemory memory audits (use bitmap-memory-analyzer), JS/React/Hermes render or bundle profiling (use react-native-best-practices), general non-trace bug diagnosis (use debugger), or non-Android/backend profiling.
license: Complete terms in LICENSE.upstream.txt
metadata:
  author: Google LLC
  last-updated: '2026-12-18'
  keywords:
  - android performance
  - debugging
  - profiling
  - recording
  - trace analysis
  - memory leaks
  - LeakCanary
  - bottleneck
  - jank
  - SQL
---

> **Modification notice (Apache-2.0 §4(b)):** Adapted from `android/skills@c3391a1f` (`profilers/android-profiler/`) for doggyTV supply-chain safety and Fire OS 7 (API 28) TV limits.

> **Fire OS 7 (API 28) & Supply-Chain Safety Gates:**
> - **API floors:** `heapprofd` requires **API 29+**, `traced_perf` requires **API 30+**, and `android profiler systemtrace` requires **API 31+**. On Fire OS 7 (API 28), use `record_android_trace` (`atrace` / `memory_counters.pftxt` trimmed to `size_kb: 8192`; on API 30+ 1 GB TV sticks trim `cpu_profile.pftxt` to `8192–16384`) or `dumpsys meminfo` / `dumpsys gfxinfo`.
> - **Explicit user confirmation required** before: (1) first-run `trace_processor` binary download (SHA-256 verified `v59.1` prebuilt), (2) downloading/running `record_android_trace` or `heap_profile` (pinned to immutable commit `1e9c61e9844affd7dccd3d42d9ea9f3a3d10cf6d`), or (3) installing/updating `android` CLI (delegate to `android-cli-plugin` when connected — never run silent `curl | bash`).

Find the workflow that fits the user's request, then follow it step by step.

## Prerequisites and Setup

Before executing any workflows, read [`references/env_setup.md`](references/env_setup.md). It defines
what to set `$SKILL_ROOT` to - the anchor every other path in this skill is
written against.

## Workflows

Each workflow is `$SKILL_ROOT/workflows/<name>/<name>.md`. Pick the matching
workflow and follow its procedure.

- `recording`
  - Use when: capturing a new system trace, Java heap dump, native heap profile, CPU callstack sample or custom trace config from a device or emulator, for example to investigate jank, slow rendering, slow startup, recompositions or a memory leak.
  - Needs: a device with USB debugging enabled; the package name for app profiles.
- `system-trace-analysis`
  - Use when: finding the root cause of jank, frame drops, low game frame rate, GPU-bound rendering, slow app startup, latency stalls, thread or CPU bottlenecks, or memory problems in a Perfetto trace, even when the user only describes a symptom; pulling specific data (slices, threads, counters, memory) from a trace; or writing, debugging or running a PerfettoSQL query with `trace_processor`, including SQL errors, `SPAN_JOIN` and re-runnable scripts, even when a trace file is not provided.
  - Needs: a trace file, URL or Perfetto UI link to query a trace or diagnose a symptom; nothing to write or debug a query.

How to choose:

- Follow the workflow that matches the request. If the user has a trace and only describes a symptom (for example, jank or slow startup), follow `system-trace-analysis`.
- If the request has several jobs (for example, record a trace and then analyze it), state the plan (which workflows, in what order), then run them in that order.

Ask the user only when no workflow matches or a required input is missing (for
example, no trace to analyze, or no package name to record). When the request
is vague (for example, "my app is slow"), ask what the symptom is and whether
to record a new trace or analyze an existing one. When you ask, list the
workflows that apply to the user's request, with a one-line description of
what each does.
