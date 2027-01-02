#!/usr/bin/env python3
"""DoggyTV Amazon Fire TV End-to-End Test Runner (Pure Python 3.11+ stdlib).

Replaces the obsolete PowerShell `verify-tv-focus.ps1` script (which checked
native Android `focused="true"` — invalid under Option A Pure JS Focus Scope,
where native focus parks on `decorView` and JS draws the `#E0A138` ring).

Usage examples:
    python -B scripts/e2e_firetv.py --manifest-only
    python -B scripts/e2e_firetv.py --ip 192.168.1.50 --dry-run
    python -B scripts/e2e_firetv.py --ip 192.168.1.50 --build --install --clean
    python -B scripts/e2e_firetv.py --ip 192.168.1.50:5555 --phases 0,1,2,3
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import ipaddress
import json
import math
import os
import platform
import re
import shutil
import struct
import subprocess
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path
from typing import Any

APP_PACKAGE = "com.ashuchan.doggytv"
MAIN_ACTIVITY = f"{APP_PACKAGE}/.MainActivity"
DEFAULT_PORT = 5555
DEFAULT_APK = Path("android/app/build/outputs/apk/release/app-release.apk")
MANIFEST_PATH = Path("android/app/src/main/AndroidManifest.xml")
MERGED_MANIFEST_REPORT_PATH = Path(
    "android/app/build/outputs/logs/manifest-merger-release-report.txt"
)
REMOTE_UI_DUMP = "/sdcard/doggytv_e2e.xml"
MEMORY_BUDGET_PATH = Path("config/memory-budget.json")


def load_memory_budget(path: Path | None = None) -> dict[str, Any] | None:
    """Loads memory and performance budget contract if present."""
    if path is not None:
        if not path.is_file():
            return None
        candidate = path
    else:
        candidate = MEMORY_BUDGET_PATH
        if not candidate.is_file():
            repo_candidate = Path(__file__).resolve().parent.parent / MEMORY_BUDGET_PATH
            if repo_candidate.is_file():
                candidate = repo_candidate
            else:
                return None
    try:
        data = json.loads(candidate.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            print(f"[WARN] Failed to load memory budget from {candidate}: expected JSON object")
            return None
        return data
    except (json.JSONDecodeError, OSError) as exc:
        print(f"[WARN] Failed to load memory budget from {candidate}: {exc}")
        return None

# Android KeyEvents
KEY_UP = 19
KEY_DOWN = 20
KEY_LEFT = 21
KEY_RIGHT = 22
KEY_CENTER = 23
KEY_BACK = 4
KEY_MENU = 82
KEY_CHANNEL_UP = 166
KEY_CHANNEL_DOWN = 167
KEY_WAKEUP = 224
MAX_PHASE = 10
DEFAULT_ZAP_COUNT = 10
DEFAULT_SCROLL_STEPS = 30

# Permissions that must NOT appear in release manifest (see BL-08)
FORBIDDEN_RELEASE_PERMISSIONS: tuple[str, ...] = (
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.CAMERA",
    "android.permission.MODIFY_AUDIO_SETTINGS",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.RECORD_AUDIO",
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.VIBRATE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
)

ANDROID_NS = "{http://schemas.android.com/apk/res/android}"
TOOLS_NS = "{http://schemas.android.com/tools}"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
SAFE_HOSTNAME_RE = re.compile(r"\A[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\Z")
SAFE_INPUT_TEXT_RE = re.compile(r"\A[A-Za-z0-9 _.,:@/+=-]+\Z")
MAX_PNG_PIXELS = 16_000_000  # Up to 4K+ screenshots
POST_PURGE_EPG_MAX_MB = 0.5
MAX_EPG_FIXTURE_URL_LEN = 512
DEFAULT_EPG_SQLITE_MAX_MB: dict[str, float] = {"lowRam": 12.0, "standard": 24.0}

# Intentionally stricter than ADR ALLOW_RFC1918_LAN: rejects ?, &, %, IPv6 brackets,
# .local, whitespace, control characters, and userinfo for shell/ADB/report safety.
_SAFE_URL_RE = re.compile(r"\A[A-Za-z0-9._:/+=-]+\Z")
_RFC1035_LABEL_RE = re.compile(r"\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\Z")
_HEX_OR_DIGITS_RE = re.compile(r"\A(?:0[xX][0-9A-Fa-f]+|[0-9]+)\Z")

_BLOCKED_IPV4_NETWORKS: tuple[ipaddress.IPv4Network, ...] = (
    ipaddress.IPv4Network("0.0.0.0/8"),
    ipaddress.IPv4Network("127.0.0.0/8"),
    ipaddress.IPv4Network("169.254.0.0/16"),
    ipaddress.IPv4Network("100.64.0.0/10"),
    ipaddress.IPv4Network("224.0.0.0/4"),
    ipaddress.IPv4Network("240.0.0.0/4"),
    ipaddress.IPv4Network("192.0.2.0/24"),
    ipaddress.IPv4Network("198.51.100.0/24"),
    ipaddress.IPv4Network("203.0.113.0/24"),
)
_LAN_IPV4_NETWORKS: tuple[ipaddress.IPv4Network, ...] = (
    ipaddress.IPv4Network("10.0.0.0/8"),
    ipaddress.IPv4Network("172.16.0.0/12"),
    ipaddress.IPv4Network("192.168.0.0/16"),
)


# ---------------------------------------------------------------------------
# Data models
# ---------------------------------------------------------------------------


@dataclasses.dataclass
class CheckResult:
    phase: int
    name: str
    passed: bool
    detail: str
    warning: bool = False
    artifact: str | None = None


@dataclasses.dataclass
class PngImage:
    width: int
    height: int
    channels: int  # 3 (RGB) or 4 (RGBA)
    pixels: bytes  # raw unpacked row-major uint8 bytes (width * height * channels)

    def _sample_step(self, max_samples: int = 20000) -> int:
        total = self.width * self.height
        if total <= max_samples:
            return 1
        return max(1, int((total / max_samples) ** 0.5))

    def average_luminance(self) -> float:
        step = self._sample_step()
        c = self.channels
        px = self.pixels
        stride = self.width * c
        total_lum = 0.0
        count = 0
        for y in range(0, self.height, step):
            row_off = y * stride
            for x in range(0, self.width, step):
                i = row_off + x * c
                r, g, b = px[i], px[i + 1], px[i + 2]
                total_lum += 0.2126 * r + 0.7152 * g + 0.0722 * b
                count += 1
        return total_lum / count if count else 0.0

    def is_mostly_dark(self, threshold: float = 60.0) -> bool:
        return self.average_luminance() <= threshold

    def gold_pixel_stats(self) -> tuple[int, tuple[float, float] | None]:
        """Counts `#F2B94B` Burnished Champagne Gold focus-ring pixels and returns centroid."""
        step = self._sample_step(max_samples=80000)
        c = self.channels
        px = self.pixels
        stride = self.width * c
        count = 0
        sum_x = 0
        sum_y = 0
        for y in range(0, self.height, step):
            row_off = y * stride
            for x in range(0, self.width, step):
                i = row_off + x * c
                r, g, b = px[i], px[i + 1], px[i + 2]
                if abs(r - 242) <= 40 and abs(g - 185) <= 38 and abs(b - 75) <= 45:
                    count += 1
                    sum_x += x
                    sum_y += y
        if count == 0:
            return 0, None
        return count, (sum_x / count, sum_y / count)

    def diff_ratio(self, other: "PngImage", channel_delta: int = 18) -> float:
        if (
            self.width != other.width
            or self.height != other.height
            or self.channels < 3
            or other.channels < 3
        ):
            return 1.0
        step = self._sample_step(max_samples=40000)
        c1, c2 = self.channels, other.channels
        p1, p2 = self.pixels, other.pixels
        s1, s2 = self.width * c1, other.width * c2
        changed = 0
        total = 0
        for y in range(0, self.height, step):
            o1, o2 = y * s1, y * s2
            for x in range(0, self.width, step):
                i1, i2 = o1 + x * c1, o2 + x * c2
                if (
                    abs(p1[i1] - p2[i2]) > channel_delta
                    or abs(p1[i1 + 1] - p2[i2 + 1]) > channel_delta
                    or abs(p1[i1 + 2] - p2[i2 + 2]) > channel_delta
                ):
                    changed += 1
                total += 1
        return changed / total if total else 0.0


# ---------------------------------------------------------------------------
# Zero-dependency PNG decoder (8-bit RGB / RGBA, all 5 filter types)
# ---------------------------------------------------------------------------


def _paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _unfilter_scanlines(raw: bytes, width: int, height: int, bpp: int) -> bytes:
    row_len = width * bpp
    expected = height * (1 + row_len)
    if len(raw) < expected:
        raise ValueError(f"Truncated PNG scanline data: got {len(raw)}, expected {expected}")
    out = bytearray(height * row_len)
    mv_raw = memoryview(raw)
    pos = 0
    for y in range(height):
        flt = raw[pos]
        pos += 1
        row_out = y * row_len
        if flt == 0:
            out[row_out : row_out + row_len] = mv_raw[pos : pos + row_len]
        elif flt == 1:
            row_src = raw[pos : pos + row_len]
            for x in range(bpp):
                out[row_out + x] = row_src[x]
            for x in range(bpp, row_len):
                out[row_out + x] = (row_src[x] + out[row_out + x - bpp]) & 0xFF
        elif flt == 2:
            row_src = raw[pos : pos + row_len]
            if y == 0:
                out[row_out : row_out + row_len] = row_src
            else:
                prev_out = row_out - row_len
                for x in range(row_len):
                    out[row_out + x] = (row_src[x] + out[prev_out + x]) & 0xFF
        elif flt == 3:
            row_src = raw[pos : pos + row_len]
            if y == 0:
                for x in range(bpp):
                    out[row_out + x] = row_src[x]
                for x in range(bpp, row_len):
                    out[row_out + x] = (row_src[x] + (out[row_out + x - bpp] >> 1)) & 0xFF
            else:
                prev_out = row_out - row_len
                for x in range(bpp):
                    out[row_out + x] = (row_src[x] + (out[prev_out + x] >> 1)) & 0xFF
                for x in range(bpp, row_len):
                    out[row_out + x] = (
                        row_src[x] + ((out[row_out + x - bpp] + out[prev_out + x]) >> 1)
                    ) & 0xFF
        elif flt == 4:
            row_src = raw[pos : pos + row_len]
            if y == 0:
                for x in range(bpp):
                    out[row_out + x] = row_src[x]
                for x in range(bpp, row_len):
                    out[row_out + x] = (row_src[x] + out[row_out + x - bpp]) & 0xFF
            else:
                prev_out = row_out - row_len
                for x in range(bpp):
                    out[row_out + x] = (row_src[x] + out[prev_out + x]) & 0xFF
                for x in range(bpp, row_len):
                    a = out[row_out + x - bpp]
                    b = out[prev_out + x]
                    c = out[prev_out + x - bpp]
                    p = a + b - c
                    pa = abs(p - a)
                    pb = abs(p - b)
                    pc = abs(p - c)
                    pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                    out[row_out + x] = (row_src[x] + pr) & 0xFF
        else:
            raise ValueError(f"Unsupported PNG filter type: {flt}")
        pos += row_len
    return bytes(out)


def decode_png(data: bytes) -> PngImage:
    """Decodes an 8-bit non-interlaced RGB or RGBA PNG using stdlib only."""
    if not data.startswith(PNG_SIGNATURE):
        raise ValueError("Invalid PNG signature")
    pos = len(PNG_SIGNATURE)
    width = height = bit_depth = color_type = interlace = 0
    idat_chunks: list[bytes] = []
    ihdr_seen = False
    iend_seen = False

    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        chunk_type = data[pos + 4 : pos + 8]
        chunk_start = pos + 8
        chunk_end = chunk_start + length
        if chunk_end + 4 > len(data):
            raise ValueError(f"Truncated PNG chunk: {chunk_type!r}")
        payload = data[chunk_start:chunk_end]
        expected_crc = struct.unpack(">I", data[chunk_end : chunk_end + 4])[0]
        actual_crc = zlib.crc32(chunk_type + payload) & 0xFFFFFFFF
        if actual_crc != expected_crc:
            raise ValueError(f"CRC mismatch in PNG chunk: {chunk_type!r}")
        pos = chunk_end + 4

        if chunk_type == b"IHDR":
            if length != 13:
                raise ValueError(f"Invalid IHDR length: {length}")
            width, height, bit_depth, color_type, compression, flt_method, interlace = (
                struct.unpack(">IIBBBBB", payload)
            )
            if compression != 0 or flt_method != 0:
                raise ValueError("Unsupported PNG compression/filter method")
            if width <= 0 or height <= 0:
                raise ValueError(f"Invalid PNG dimensions: {width}x{height}")
            if width * height > MAX_PNG_PIXELS:
                raise ValueError(f"PNG dimensions exceed limit: {width}x{height}")
            ihdr_seen = True
        elif chunk_type == b"IDAT":
            if not ihdr_seen:
                raise ValueError("IDAT chunk encountered before IHDR")
            idat_chunks.append(payload)
        elif chunk_type == b"IEND":
            iend_seen = True
            break

    if not ihdr_seen:
        raise ValueError("Missing IHDR chunk")
    if not iend_seen:
        raise ValueError("Missing IEND chunk")
    if bit_depth != 8:
        raise ValueError(f"Unsupported PNG bit depth: {bit_depth} (expected 8)")
    if interlace != 0:
        raise ValueError("Interlaced PNG is not supported")
    if color_type == 2:
        channels = 3
    elif color_type == 6:
        channels = 4
    else:
        raise ValueError(f"Unsupported PNG color type: {color_type} (expected RGB/RGBA)")

    expected_raw = height * (1 + width * channels)
    try:
        decomp = zlib.decompressobj()
        raw = decomp.decompress(b"".join(idat_chunks), expected_raw + 1)
        if len(raw) > expected_raw:
            raise ValueError("Decompressed PNG exceeds expected size")
    except zlib.error as exc:
        raise ValueError(f"Corrupt PNG compressed data: {exc}") from exc
    pixels = _unfilter_scanlines(raw, width, height, channels)
    return PngImage(width=width, height=height, channels=channels, pixels=pixels)


def compare_focus_movement(
    img_a: PngImage,
    img_b: PngImage,
    min_centroid_shift: float = 8.0,
    min_diff_ratio: float = 0.002,
) -> tuple[bool, dict[str, Any]]:
    """Checks whether focus ring centroid shifted or screen visually changed."""
    gold_a, cent_a = img_a.gold_pixel_stats()
    gold_b, cent_b = img_b.gold_pixel_stats()
    centroid_shift = 0.0
    if cent_a is not None and cent_b is not None:
        centroid_shift = ((cent_b[0] - cent_a[0]) ** 2 + (cent_b[1] - cent_a[1]) ** 2) ** 0.5
    diff = img_a.diff_ratio(img_b)
    moved = (centroid_shift >= min_centroid_shift) or (diff > min_diff_ratio)
    return moved, {
        "gold_pixels_before": gold_a,
        "gold_pixels_after": gold_b,
        "centroid_shift_px": round(centroid_shift, 2),
        "diff_ratio": round(diff, 5),
    }


# ---------------------------------------------------------------------------
# UI Hierarchy Oracles
# ---------------------------------------------------------------------------


def extract_texts_from_layout_json(raw_json: str) -> list[str]:
    """Extracts visible text and accessibility descriptions from `android layout` JSON."""
    data = json.loads(raw_json)
    found: list[str] = []

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for key in ("text", "contentDescription", "content-desc", "label", "hint"):
                val = node.get(key)
                if isinstance(val, str) and val.strip():
                    found.append(val.strip())
            for key, val in node.items():
                if key in ("children", "nodes", "elements", "root", "window", "windows"):
                    _walk(val)
        elif isinstance(node, list):
            for item in node:
                _walk(item)

    _walk(data)
    return found


def extract_texts_from_uiautomator_xml(raw_xml: str) -> list[str]:
    """Extracts `text` and `content-desc` values from uiautomator XML dump."""
    start = raw_xml.find("<?xml")
    if start == -1:
        start = raw_xml.find("<hierarchy")
    if start == -1:
        return []
    xml_body = raw_xml[start:]
    end = xml_body.rfind("</hierarchy>")
    if end != -1:
        xml_body = xml_body[: end + len("</hierarchy>")]
    root = ET.fromstring(xml_body)
    found: list[str] = []
    for elem in root.iter():
        for attr in ("text", "content-desc"):
            val = elem.attrib.get(attr, "").strip()
            if val:
                found.append(val)
    return found


def contains_any_text(texts: list[str], needles: tuple[str, ...]) -> bool:
    haystack = "\n".join(texts).lower()
    return any(n.lower() in haystack for n in needles)


# ---------------------------------------------------------------------------
# Manifest Audit Oracle
# ---------------------------------------------------------------------------


def _audit_merged_report(report_text: str) -> list[str]:
    """Parses `manifest-merger-release-report.txt` for added forbidden permissions."""
    normalized = report_text.replace("\r\n", "\n")
    findings: list[str] = []
    for perm in FORBIDDEN_RELEASE_PERMISSIONS:
        block_match = re.search(
            rf"(^uses-permission#{re.escape(perm)}\b.*?)(?=^[a-z][a-zA-Z0-9_-]*(?:#|$)|\Z)",
            normalized,
            re.MULTILINE | re.DOTALL,
        )
        if not block_match:
            continue
        block = block_match.group(1)
        has_lib_addition = bool(
            re.search(r"^(?:ADDED|MERGED) from \[", block, re.MULTILINE)
        )
        # Skip self-declarations that exist solely as `tools:node="remove"` entries
        if "\ttools:node" in block and not has_lib_addition:
            continue
        if "ADDED" in block and "REJECTED" not in block and "REMOVED" not in block:
            findings.append(f"Merged release report adds forbidden permission: {perm}")
    return findings


def _audit_network_security_config(nsc_path: Path) -> tuple[bool, str]:
    """Parses `network_security_config.xml` and enforces Jio HTTPS + system-only CAs."""
    if not nsc_path.is_file():
        return False, f"Missing network security config: {nsc_path}"

    try:
        nsc_root = ET.fromstring(nsc_path.read_text(encoding="utf-8", errors="replace"))
    except ET.ParseError as exc:
        return False, f"Malformed network security config XML: {exc}"

    if nsc_root.tag != "network-security-config":
        return False, f"Unexpected root element <{nsc_root.tag}> in {nsc_path.name}"

    non_system_certs = [
        el.attrib.get("src", "").strip() or "<missing>"
        for el in nsc_root.findall(".//certificates")
        if el.attrib.get("src", "").strip().lower() != "system"
    ]

    has_jio_https = False
    jio_cleartext_conflicts: list[str] = []
    for dc in nsc_root.findall(".//domain-config"):
        cleartext_attr = dc.attrib.get("cleartextTrafficPermitted")
        domains = dc.findall("domain")
        has_jio_domain_ref = False
        has_jio_include_subdomains = False
        for d in domains:
            domain_text = (d.text or "").strip().lower()
            if domain_text == "jio.com" or domain_text.endswith(".jio.com"):
                has_jio_domain_ref = True
                if (
                    domain_text == "jio.com"
                    and d.attrib.get("includeSubdomains") == "true"
                ):
                    has_jio_include_subdomains = True

        if has_jio_domain_ref and cleartext_attr != "false":
            jio_cleartext_conflicts.append(
                f'cleartextTrafficPermitted="{cleartext_attr}"'
            )

        if cleartext_attr == "false" and has_jio_include_subdomains:
            trust_certs = dc.findall("trust-anchors/certificates")
            dc_system_only = bool(trust_certs) and all(
                c.attrib.get("src", "").strip().lower() == "system"
                for c in trust_certs
            )
            if dc_system_only:
                has_jio_https = True

    issues: list[str] = []
    if not has_jio_https:
        issues.append(
            'missing <domain-config cleartextTrafficPermitted="false"> with '
            '<domain includeSubdomains="true">jio.com</domain> and system-only <trust-anchors>'
        )
    if jio_cleartext_conflicts:
        issues.append(
            f"conflicting jio.com domain-config ({', '.join(jio_cleartext_conflicts)})"
        )
    if non_system_certs:
        issues.append(f"non-system certificates src={non_system_certs}")

    if issues:
        return False, "; ".join(issues)
    return True, "OK (jio.com HTTPS enforced, system-only trust anchors)"


def audit_manifest(
    manifest_path: Path = MANIFEST_PATH,
    merged_report_path: Path | None = MERGED_MANIFEST_REPORT_PATH,
) -> list[CheckResult]:
    """Audits source `AndroidManifest.xml` and optional merged release report."""
    results: list[CheckResult] = []
    if not manifest_path.is_file():
        return [
            CheckResult(
                phase=0,
                name="manifest-exists",
                passed=False,
                detail=f"Missing manifest: {manifest_path}",
            )
        ]

    root = ET.fromstring(manifest_path.read_text(encoding="utf-8"))
    perms = [
        el.attrib.get(f"{ANDROID_NS}name", "")
        for el in root.findall("uses-permission")
        if el.attrib.get(f"{TOOLS_NS}node", "") != "remove"
    ]
    results.append(
        CheckResult(
            phase=0,
            name="manifest-internet-permission",
            passed="android.permission.INTERNET" in perms,
            detail=f"Declared permissions: {perms}",
        )
    )
    results.append(
        CheckResult(
            phase=0,
            name="manifest-network-state-permission",
            passed="android.permission.ACCESS_NETWORK_STATE" in perms,
            detail="OK (ACCESS_NETWORK_STATE declared)"
            if "android.permission.ACCESS_NETWORK_STATE" in perms
            else "Missing android.permission.ACCESS_NETWORK_STATE",
        )
    )
    forbidden_found = [p for p in perms if p in FORBIDDEN_RELEASE_PERMISSIONS]
    results.append(
        CheckResult(
            phase=0,
            name="manifest-no-forbidden-permissions",
            passed=len(forbidden_found) == 0,
            detail="OK (only required permissions)"
            if not forbidden_found
            else f"Forbidden permissions present: {forbidden_found}",
        )
    )

    app_el = root.find("application")
    allow_backup = app_el.attrib.get(f"{ANDROID_NS}allowBackup") if app_el is not None else None
    banner = app_el.attrib.get(f"{ANDROID_NS}banner") if app_el is not None else None
    cleartext = (
        app_el.attrib.get(f"{ANDROID_NS}usesCleartextTraffic") if app_el is not None else None
    )
    net_sec_cfg = (
        app_el.attrib.get(f"{ANDROID_NS}networkSecurityConfig") if app_el is not None else None
    )

    results.append(
        CheckResult(
            phase=0,
            name="manifest-allow-backup-false",
            passed=allow_backup == "false",
            detail=f'android:allowBackup="{allow_backup}"',
        )
    )
    results.append(
        CheckResult(
            phase=0,
            name="manifest-network-security-config",
            passed=net_sec_cfg == "@xml/network_security_config",
            detail=f'android:networkSecurityConfig="{net_sec_cfg}"',
        )
    )
    if net_sec_cfg == "@xml/network_security_config":
        nsc_path = manifest_path.parent / "res" / "xml" / "network_security_config.xml"
        nsc_ok, nsc_detail = _audit_network_security_config(nsc_path)
        results.append(
            CheckResult(
                phase=0,
                name="network-security-config-policy",
                passed=nsc_ok,
                detail=nsc_detail,
            )
        )
    results.append(
        CheckResult(
            phase=0,
            name="manifest-tv-banner",
            passed=banner == "@drawable/tv_banner",
            detail=f'android:banner="{banner}"',
        )
    )
    results.append(
        CheckResult(
            phase=0,
            name="manifest-cleartext-documented",
            passed=True,
            warning=cleartext != "true",
            detail=f'android:usesCleartextTraffic="{cleartext}" (true expected for HTTP IPTV streams)',
        )
    )

    schemes = [
        el.attrib.get(f"{ANDROID_NS}scheme", "").lower()
        for el in root.findall(".//intent-filter/data")
        if el.attrib.get(f"{ANDROID_NS}scheme")
    ]
    results.append(
        CheckResult(
            phase=0,
            name="manifest-no-jiotv-scheme",
            passed="jiotv" not in schemes,
            detail=f"Registered schemes: {sorted(set(schemes))}",
        )
    )

    categories = [
        el.attrib.get(f"{ANDROID_NS}name", "")
        for el in root.findall(".//intent-filter/category")
    ]
    results.append(
        CheckResult(
            phase=0,
            name="manifest-leanback-launcher",
            passed="android.intent.category.LEANBACK_LAUNCHER" in categories,
            detail=f"Launcher categories: {sorted(set(categories))}",
        )
    )

    # Release Gradle config assertions when auditing a full Android project tree
    android_dir = manifest_path.parent.parent.parent.parent
    gradle_props = android_dir / "gradle.properties"
    if gradle_props.is_file():
        props_text = gradle_props.read_text(encoding="utf-8", errors="replace")
        inspector_disabled = bool(
            re.search(
                r"^EX_DEV_CLIENT_NETWORK_INSPECTOR\s*=\s*false\s*$",
                props_text,
                re.MULTILINE | re.IGNORECASE,
            )
        )
        results.append(
            CheckResult(
                phase=0,
                name="release-network-inspector-disabled",
                passed=inspector_disabled,
                detail="OK (EX_DEV_CLIENT_NETWORK_INSPECTOR=false)"
                if inspector_disabled
                else "EX_DEV_CLIENT_NETWORK_INSPECTOR must be false by default",
            )
        )
        proguard_enabled = bool(
            re.search(
                r"^android\.enableProguardInReleaseBuilds\s*=\s*true\s*$",
                props_text,
                re.MULTILINE | re.IGNORECASE,
            )
        )
        results.append(
            CheckResult(
                phase=0,
                name="release-proguard-enabled",
                passed=proguard_enabled,
                detail="OK (android.enableProguardInReleaseBuilds=true)"
                if proguard_enabled
                else "android.enableProguardInReleaseBuilds must be true in release builds",
            )
        )

    proguard_rules = manifest_path.parent.parent.parent / "proguard-rules.pro"
    if proguard_rules.is_file():
        rules_text = proguard_rules.read_text(encoding="utf-8", errors="replace")
        has_reanimated = "reanimated" in rules_text.lower()
        results.append(
            CheckResult(
                phase=0,
                name="release-proguard-no-reanimated",
                passed=not has_reanimated,
                detail="OK (stale reanimated keep rules removed)"
                if not has_reanimated
                else "android/app/proguard-rules.pro contains stale reanimated keep rules",
            )
        )

    app_gradle = manifest_path.parent.parent.parent / "build.gradle"
    if app_gradle.is_file():
        gradle_text = app_gradle.read_text(encoding="utf-8", errors="replace")
        rel_match = re.search(r"release\s*\{([^}]*)\}", gradle_text, re.DOTALL)
        rel_body = rel_match.group(1) if rel_match else ""
        screencap_safe = bool(
            re.search(
                r'buildConfigField\s+"boolean",\s*"ALLOW_E2E_SCREENCAP",\s*"false"',
                rel_body,
            )
        )
        results.append(
            CheckResult(
                phase=0,
                name="release-allow-e2e-screencap-false",
                passed=screencap_safe,
                detail='OK (release ALLOW_E2E_SCREENCAP="false")'
                if screencap_safe
                else 'release buildType must set ALLOW_E2E_SCREENCAP="false"',
            )
        )

    if merged_report_path is not None and merged_report_path.is_file():
        if merged_report_path.stat().st_mtime < manifest_path.stat().st_mtime:
            results.append(
                CheckResult(
                    phase=0,
                    name="manifest-merged-release-report",
                    passed=True,
                    warning=True,
                    detail=(
                        f"Stale merged release report ({merged_report_path}) is older than "
                        f"{manifest_path}; rebuild with --build to verify merged APK permissions"
                    ),
                )
            )
        else:
            report_text = merged_report_path.read_text(encoding="utf-8", errors="replace")
            merged_issues = _audit_merged_report(report_text)
            results.append(
                CheckResult(
                    phase=0,
                    name="manifest-merged-release-report",
                    passed=len(merged_issues) == 0,
                    detail="No forbidden permissions in merged release report"
                    if not merged_issues
                    else "; ".join(merged_issues),
                )
            )
    elif merged_report_path is not None:
        results.append(
            CheckResult(
                phase=0,
                name="manifest-merged-release-report",
                passed=True,
                warning=True,
                detail=f"Not yet generated ({merged_report_path}); run with --build to audit merged APK manifest",
            )
        )

    return results


# ---------------------------------------------------------------------------
# Logcat & Perf Oracles
# ---------------------------------------------------------------------------

LOGCAT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fatal-exception", re.compile(r"FATAL EXCEPTION", re.IGNORECASE)),
    ("android-runtime-fatal", re.compile(r"E/AndroidRuntime.*FATAL", re.IGNORECASE)),
    ("anr", re.compile(rf"ANR in {re.escape(APP_PACKAGE)}", re.IGNORECASE)),
    (
        "js-exception",
        re.compile(r"(ExceptionsManager|Unhandled JS Exception|ReactNativeJS.*TypeError|ReactNativeJS.*ReferenceError)"),
    ),
)


def analyze_logcat(text: str) -> list[str]:
    """Returns matched fatal/crash/ANR/uncaught-JS log lines.

    Skips `FATAL EXCEPTION` blocks that originate strictly from ADB's
    `com.android.commands.uiautomator` dump tool (e.g., transient
    `UiAutomationService already registered!` collisions on API 28 Fire TV).
    """
    issues: list[str] = []
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        matched_label: str | None = None
        for label, pattern in LOGCAT_PATTERNS:
            if pattern.search(line):
                matched_label = label
                break
        if not matched_label:
            i += 1
            continue

        if matched_label in ("fatal-exception", "android-runtime-fatal"):
            pid_match = re.search(r"AndroidRuntime\(\s*(\d+)\)", line)
            if pid_match:
                pid_tag = pid_match.group(0)
                j = i + 1
                while j < len(lines) and j < i + 40 and pid_tag in lines[j]:
                    j += 1
                block_text = "\n".join(lines[i:j])
                if (
                    "com.android.commands.uiautomator" in block_text
                    and "UiAutomationService" in block_text
                    and APP_PACKAGE not in block_text
                ):
                    i = j
                    continue

        issues.append(f"[{matched_label}] {line.strip()[:240]}")
        i += 1
    return issues


def parse_gfxinfo(text: str) -> dict[str, Any]:
    """Parses `dumpsys gfxinfo` total/janky frame summary and p95 frame latency."""
    total_match = re.search(r"Total frames rendered:\s*(\d+)", text)
    janky_match = re.search(r"Janky frames:\s*(\d+)\s*\(([\d.]+)%\)", text)
    total = int(total_match.group(1)) if total_match else None
    janky = int(janky_match.group(1)) if janky_match else None
    janky_pct = float(janky_match.group(2)) if janky_match else None

    p95_ms: float | None = None

    # Tier 1: Explicit 95th percentile output
    p95_match = re.search(r"95th percentile:\s*([\d.]+)ms", text, re.IGNORECASE)
    if p95_match:
        try:
            p95_ms = float(p95_match.group(1))
        except ValueError:
            p95_ms = None

    # Tier 2: HISTOGRAM section
    if p95_ms is None:
        hist_match = re.search(r"HISTOGRAM:\s*([^\n]+)", text)
        if hist_match:
            bins = re.findall(r"(\d+)ms=(\d+)", hist_match.group(1))
            if bins:
                total_hist_frames = sum(int(count) for _, count in bins)
                if total_hist_frames > 0:
                    target = 0.95 * total_hist_frames
                    acc = 0
                    for bin_ms_str, count_str in bins:
                        acc += int(count_str)
                        if acc >= target:
                            p95_ms = float(bin_ms_str)
                            break

    # Tier 3: ---PROFILEDATA--- CSV rows
    if p95_ms is None and "---PROFILEDATA---" in text:
        profile_section = text.split("---PROFILEDATA---")[1]
        lines = [line.strip() for line in profile_section.splitlines() if line.strip()]
        header_idx = -1
        for idx, line in enumerate(lines):
            if "IntendedVsync" in line and "FrameCompleted" in line:
                header_idx = idx
                break
        if header_idx != -1 and header_idx + 1 < len(lines):
            headers = [h.strip() for h in lines[header_idx].split(",")]
            try:
                flags_idx = headers.index("Flags") if "Flags" in headers else -1
                intended_idx = headers.index("IntendedVsync")
                completed_idx = headers.index("FrameCompleted")

                frame_times: list[float] = []
                for row_line in lines[header_idx + 1 :]:
                    if "---" in row_line:
                        break
                    cols = [c.strip() for c in row_line.split(",")]
                    if len(cols) <= max(intended_idx, completed_idx):
                        continue
                    if flags_idx != -1 and cols[flags_idx] != "0":
                        continue
                    try:
                        intended = int(cols[intended_idx])
                        completed = int(cols[completed_idx])
                        if completed > intended:
                            frame_times.append((completed - intended) / 1_000_000.0)
                    except ValueError:
                        continue
                if frame_times:
                    frame_times.sort()
                    p95_index = min(int(len(frame_times) * 0.95), len(frame_times) - 1)
                    p95_ms = round(frame_times[p95_index], 2)
            except (ValueError, IndexError):
                pass

    return {
        "total_frames": total,
        "janky_frames": janky,
        "janky_percent": janky_pct,
        "p95_ms": p95_ms,
    }


def parse_meminfo(text: str) -> dict[str, float]:
    """Parses `dumpsys meminfo` output, specifically the App Summary section.

    Calculates Total PSS, Anon+Swap (Java Heap + Native Heap + Private Other + Total Swap PSS),
    and Graphics memory ceilings in MB.
    """
    if not text:
        return {
            "total_pss_mb": 0.0,
            "anon_swap_mb": 0.0,
            "graphics_mb": 0.0,
            "java_heap_mb": 0.0,
            "native_heap_mb": 0.0,
            "code_mb": 0.0,
            "stack_mb": 0.0,
            "private_other_mb": 0.0,
            "system_mb": 0.0,
            "total_swap_pss_mb": 0.0,
        }

    summary_match = re.search(
        r"App Summary\s*\n(.*?)(?=\n\s*(?:Objects|SQL|DATABASES|Asset Allocations|MEMINFO)\b|\Z)",
        text,
        re.DOTALL | re.IGNORECASE,
    )
    search_text = summary_match.group(1) if summary_match else text

    def _extract_kb(pattern: str) -> float:
        m = re.search(pattern, search_text, re.MULTILINE | re.IGNORECASE)
        if not m:
            return 0.0
        try:
            return float(m.group(1).replace(",", "").strip())
        except ValueError:
            return 0.0

    java_heap = _extract_kb(r"^\s*Java Heap:\s*([-\d,]+)")
    native_heap = _extract_kb(r"^\s*Native Heap:\s*([-\d,]+)")
    code = _extract_kb(r"^\s*Code:\s*([-\d,]+)")
    stack = _extract_kb(r"^\s*Stack:\s*([-\d,]+)")
    graphics = _extract_kb(r"^\s*Graphics:\s*([-\d,]+)")
    private_other = _extract_kb(r"^\s*Private Other:\s*([-\d,]+)")
    system = _extract_kb(r"^\s*System:\s*([-\d,]+)")

    total_pss = _extract_kb(r"\bTOTAL(?:\s+PSS)?:\s*([-\d,]+)")
    if total_pss == 0.0 and not summary_match:
        fallback_m = re.search(r"\bTOTAL(?:\s+PSS)?:\s*([-\d,]+)", text, re.IGNORECASE)
        if fallback_m:
            try:
                total_pss = float(fallback_m.group(1).replace(",", "").strip())
            except ValueError:
                total_pss = 0.0

    swap = _extract_kb(r"TOTAL\s+SWAP(?:\s*(?:PSS|\(KB\)))?:\s*([-\d,]+)")

    anon_swap_kb = java_heap + native_heap + private_other + swap

    return {
        "total_pss_mb": round(total_pss / 1024.0, 2),
        "anon_swap_mb": round(anon_swap_kb / 1024.0, 2),
        "graphics_mb": round(graphics / 1024.0, 2),
        "java_heap_mb": round(java_heap / 1024.0, 2),
        "native_heap_mb": round(native_heap / 1024.0, 2),
        "code_mb": round(code / 1024.0, 2),
        "stack_mb": round(stack / 1024.0, 2),
        "private_other_mb": round(private_other / 1024.0, 2),
        "system_mb": round(system / 1024.0, 2),
        "total_swap_pss_mb": round(swap / 1024.0, 2),
    }


def detect_ram_tier(client: AdbClient, budget: dict[str, Any] | None = None) -> str:
    """Detects RAM tier ('lowRam' or 'standard') using environment, getprop, or meminfo."""
    env_tier = os.environ.get("DOGGYTV_RAM_TIER", "").strip()
    if env_tier in ("lowRam", "standard"):
        return env_tier

    if client.dry_run:
        return "lowRam"

    # Check ro.config.low_ram
    try:
        prop = client.shell("getprop", "ro.config.low_ram", timeout=5).strip()
        if prop.lower() == "true":
            return "lowRam"
    except Exception:
        pass

    # Check /proc/meminfo
    try:
        meminfo_out = client.shell("cat", "/proc/meminfo", timeout=5)
        m = re.search(r"MemTotal:\s*(\d+)\s*kB", meminfo_out, re.IGNORECASE)
        if m:
            mem_kb = int(m.group(1))
            ceiling_mb = 1600.0
            if isinstance(budget, dict) and isinstance(budget.get("thresholds"), dict):
                ceiling_mb = _positive_finite_number(
                    budget["thresholds"].get("lowRamTotalMemMbCeiling"),
                    1600.0,
                    label="thresholds.lowRamTotalMemMbCeiling",
                )
            if (mem_kb / 1024.0) <= ceiling_mb:
                return "lowRam"
            return "standard"
    except Exception:
        pass

    return "lowRam"


def run_dpad_burst(
    client: AdbClient,
    count: int = 50,
    keys: tuple[int, ...] = (KEY_RIGHT, KEY_DOWN, KEY_LEFT, KEY_UP),
    wait_s: float = 0.08,
) -> None:
    """Dispatches a rapid burst of D-pad keys to exercise navigation and layout cache."""
    for i in range(count):
        k = keys[i % len(keys)]
        client.key(k, wait_s=wait_s)


# ---------------------------------------------------------------------------
# Input validation & tool discovery
# ---------------------------------------------------------------------------


def validate_ip_and_port(raw_ip: str, default_port: int = DEFAULT_PORT) -> tuple[str, int]:
    """Validates host/IP (optionally `host:port` or `[ipv6]:port`) and port."""
    if not raw_ip or any(ch.isspace() for ch in raw_ip):
        raise ValueError(f"Invalid host/IP: {raw_ip!r}")
    value = raw_ip

    host = value
    port = default_port
    if value.startswith("["):
        end = value.find("]")
        if end == -1:
            raise ValueError(f"Unclosed IPv6 bracket in {raw_ip!r}")
        host = value[1:end]
        rest = value[end + 1 :]
        if rest.startswith(":"):
            port = int(rest[1:])
        elif rest:
            raise ValueError(f"Unexpected suffix after IPv6 host: {raw_ip!r}")
    elif value.count(":") == 1:
        host, port_str = value.rsplit(":", 1)
        port = int(port_str)

    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not SAFE_HOSTNAME_RE.fullmatch(host):
            raise ValueError(f"Invalid IP or hostname: {host!r}")

    if not (1 <= port <= 65535):
        raise ValueError(f"Port out of range (1..65535): {port}")
    return host, port


def format_adb_serial(host: str, port: int) -> str:
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


def sanitize_adb_input_text(text: str) -> str:
    """Encodes spaces as `%s` for `adb shell input text` and rejects unsafe chars."""
    if not text or text.startswith("-") or not SAFE_INPUT_TEXT_RE.fullmatch(text):
        raise ValueError(
            f"Unsafe or empty text for adb input text: {text!r}. "
            "Allowed characters: letters, digits, spaces, and _.,:@/+=- (no leading '-')"
        )
    return text.replace(" ", "%s")


def validate_int_range(name: str, val: int, low: int, high: int) -> int:
    """Validates an integer CLI parameter lies within [low, high]."""
    if not (low <= val <= high):
        raise ValueError(f"{name} out of range ({low}..{high}): {val}")
    return val


def parse_am_start_total_time_ms(output: str) -> int | None:
    """Extracts TotalTime (or WaitTime fallback) in ms from `am start -W` stdout."""
    if not output:
        return None
    for pattern in (r"TotalTime:\s*(\d+)", r"WaitTime:\s*(\d+)"):
        match = re.search(pattern, output, re.IGNORECASE)
        if match:
            return int(match.group(1))
    return None


def _positive_finite_number(value: Any, fallback: float, label: str = "") -> float:
    """Returns float(value) iff value is a finite positive non-bool number, else fallback."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        if value is not None and label:
            print(f"[WARN] Invalid numeric budget value for {label}: {value!r}; using {fallback}")
        return fallback
    val = float(value)
    if not math.isfinite(val) or val <= 0.0:
        if label:
            print(f"[WARN] Non-positive/non-finite budget value for {label}: {value!r}; using {fallback}")
        return fallback
    return val


def get_subsystem_max_mb(
    budget: dict[str, Any] | None,
    subsystem: str,
    tier: str,
    default_low: float,
    default_std: float,
) -> float:
    """Reads subsystems.<subsystem>.<tier>.maxMb safely with fail-closed fallback."""
    fallback = default_low if tier == "lowRam" else default_std
    if not isinstance(budget, dict):
        return fallback
    subsystems_cfg = budget.get("subsystems")
    if not isinstance(subsystems_cfg, dict):
        return fallback
    sub_cfg = subsystems_cfg.get(subsystem)
    if not isinstance(sub_cfg, dict):
        return fallback
    tier_cfg = sub_cfg.get(tier)
    if not isinstance(tier_cfg, dict):
        return fallback
    return _positive_finite_number(
        tier_cfg.get("maxMb"),
        fallback,
        label=f"subsystems.{subsystem}.{tier}.maxMb",
    )


def _get_async_storage_max_mb(budget: dict[str, Any] | None, tier: str) -> float:
    """Reads subsystems.asyncStorage.<tier>.maxBytes safely as rounded MB."""
    fallback_bytes = 524288.0 if tier == "lowRam" else 1048576.0
    max_bytes = fallback_bytes
    if isinstance(budget, dict):
        subsystems_cfg = budget.get("subsystems")
        async_cfg = subsystems_cfg.get("asyncStorage") if isinstance(subsystems_cfg, dict) else None
        tier_cfg = async_cfg.get(tier) if isinstance(async_cfg, dict) else None
        if isinstance(tier_cfg, dict):
            max_bytes = _positive_finite_number(
                tier_cfg.get("maxBytes"),
                fallback_bytes,
                label=f"subsystems.asyncStorage.{tier}.maxBytes",
            )
    return round(max_bytes / (1024.0 * 1024.0), 2)


def mask_url_for_display(raw_url: str) -> str:
    """Formats URL as scheme://host[:non-default-port]/<path<=64>, or '<invalid-url>'."""
    if not isinstance(raw_url, str):
        return "<invalid-url>"
    stripped = raw_url.strip()
    if (
        not stripped
        or "\\" in stripped
        or any(ord(ch) < 32 or 0x7F <= ord(ch) <= 0x9F or ch in ("\u2028", "\u2029") for ch in stripped)
    ):
        return "<invalid-url>"
    q_idx = stripped.find("?")
    h_idx = stripped.find("#")
    cut_candidates = [idx for idx in (q_idx, h_idx) if idx != -1]
    cut_idx = min(cut_candidates) if cut_candidates else -1
    at_idx = stripped.find("@")
    if at_idx != -1 and cut_idx != -1 and cut_idx < at_idx:
        return "<invalid-url>"
    try:
        parsed = urllib.parse.urlsplit(stripped)
        port = parsed.port
    except ValueError:
        return "<invalid-url>"
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return "<invalid-url>"
    host = parsed.hostname.lower()
    host_fmt = f"[{host}]" if ":" in host else host
    default_port = 80 if parsed.scheme == "http" else 443
    port_part = f":{port}" if port is not None and port != default_port else ""
    path = parsed.path or "/"
    if len(path) > 64:
        path = path[:64] + "..."
    return f"{parsed.scheme}://{host_fmt}{port_part}{path}"


def validate_epg_fixture_url(raw_url: str) -> tuple[str, bool]:
    """Validates an opt-in pre-provisioned XMLTV/GZ fixture URL and returns (url, is_lan)."""
    if not isinstance(raw_url, str):
        raise ValueError("EPG fixture URL must be a string")
    masked = mask_url_for_display(raw_url)
    if not (1 <= len(raw_url) <= MAX_EPG_FIXTURE_URL_LEN):
        raise ValueError(f"EPG fixture URL length out of range (1..{MAX_EPG_FIXTURE_URL_LEN}): {masked}")
    if raw_url.startswith("-") or not raw_url.startswith(("http://", "https://")):
        raise ValueError(f"EPG fixture URL must start with lowercase http:// or https://: {masked}")
    if not _SAFE_URL_RE.fullmatch(raw_url):
        raise ValueError(f"EPG fixture URL contains disallowed characters: {masked}")
    try:
        if sanitize_adb_input_text(raw_url) != raw_url:
            raise ValueError(f"EPG fixture URL failed ADB input safety check: {masked}")
    except ValueError as exc:
        raise ValueError(f"EPG fixture URL failed ADB input safety check: {masked}") from exc

    try:
        parsed = urllib.parse.urlsplit(raw_url)
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Malformed EPG fixture URL: {masked}") from exc

    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError(f"EPG fixture URL must not contain userinfo: {masked}")
    if parsed.netloc.endswith(":"):
        raise ValueError(f"EPG fixture URL has empty port: {masked}")
    if port is not None and (not (1 <= port <= 65535) or port == 5555):
        raise ValueError(f"EPG fixture URL port disallowed (1..65535, !=5555): {masked}")

    host = (parsed.hostname or "").lower()
    if not (1 <= len(host) <= 253) or host.endswith(".") or ":" in host:
        raise ValueError(f"Invalid host in EPG fixture URL: {masked}")
    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
        raise ValueError(f"Disallowed local hostname in EPG fixture URL: {masked}")

    segments = host.split(".")
    looks_numeric_ip = (
        host.isdigit()
        or host.startswith("0x")
        or all(_HEX_OR_DIGITS_RE.fullmatch(seg) for seg in segments)
    )
    if looks_numeric_ip:
        try:
            ipv4 = ipaddress.IPv4Address(host)
        except ValueError as exc:
            raise ValueError(f"Invalid or non-canonical IPv4 host in EPG fixture URL: {masked}") from exc
        if str(ipv4) != host:
            raise ValueError(f"Non-canonical IPv4 host in EPG fixture URL: {masked}")
        if any(ipv4 in net for net in _BLOCKED_IPV4_NETWORKS):
            raise ValueError(f"Blocked IPv4 range in EPG fixture URL: {masked}")
        return raw_url, any(ipv4 in net for net in _LAN_IPV4_NETWORKS)

    if not all(_RFC1035_LABEL_RE.fullmatch(seg) for seg in segments):
        raise ValueError(f"Invalid hostname in EPG fixture URL: {masked}")
    return raw_url, False


def count_settings_playlists(texts: list[str]) -> int:
    """Counts rendered playlist summary rows in Settings screen text dumps.

    Precondition: Settings ScrollView is scrolled to y=0 and fits the playlist rows
    within the 960x540dp TV viewport.
    """
    count = 0
    for text in texts:
        low = text.lower()
        if "channels" in low and "last updated:" in low:
            count += 1
    return count


_EPG_SOURCES_COUNT_RE = re.compile(r"Configured XMLTV Sources\s*\((\d+)\)", re.IGNORECASE)
# Subscreen-exclusive labels (bare "EPG Sources" / "Memory & Cache Inspector" appear on Settings).
_EPG_SOURCES_OPENED_MARKERS: tuple[str, ...] = (
    "Configured XMLTV Sources",
    "Add XMLTV Guide",
    "Refresh All Guides",
)
_NON_SETTINGS_MARKERS: tuple[str, ...] = (
    "Configured XMLTV Sources",
    "Sync Mode",
    "Add XMLTV Guide",
    "Refresh All Guides",
    "Budget vs. Live Usage",
    "TvMemoryGovernor Mode",
    "Reading memory snapshot",
)
_PHASE_10_CHECKS: tuple[str, ...] = (
    "inspector-opened",
    "inspector-sqlite-catalog-budget",
    "inspector-asyncstorage-budget",
    "inspector-glide-disk-budget",
    "inspector-epg-sqlite-budget",
    "inspector-governor-mode-toggle",
    "inspector-purge-all-caches",
    "inspector-epg-sqlite-post-purge",
    "inspector-back-to-settings",
    "inspector-post-purge-playlists-retained",
    "inspector-post-purge-epg-sources-retained",
)


def _is_settings_screen(texts: list[str]) -> bool:
    """Returns True only when UI dump belongs to the main Settings tab."""
    if not texts or contains_any_text(texts, _NON_SETTINGS_MARKERS):
        return False
    has_appearance = contains_any_text(texts, ("Appearance",))
    has_playlists_heading = any(t.strip().lower() == "playlists" for t in texts)
    has_dark_mode = contains_any_text(texts, ("Dark Mode",))
    return has_appearance and (has_playlists_heading or has_dark_mode)


def parse_epg_source_count(texts: list[str]) -> int | None:
    """Parses 'Configured XMLTV Sources (N)'; distinguishes loading (0) from settled empty."""
    for text in texts:
        match = _EPG_SOURCES_COUNT_RE.search(text)
        if match:
            count = int(match.group(1))
            if count >= 1:
                return count
            if contains_any_text(texts, ("No XMLTV Sources Configured",)):
                return 0
            return None
    return None


_INSPECTOR_SUBSYSTEM_LABELS: tuple[str, ...] = (
    "Process PSS",
    "Anon + Swap",
    "Graphics Memory",
    "Glide Disk Cache",
    "IPTV SQLite Catalog",
    "JioTV SQLite Catalog",
    "AsyncStorage Preferences",
    "IPTV EPG SQLite",
)

_INSPECTOR_USAGE_RE = re.compile(
    r"(?<![.\d])(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)\s*MB\s*\((\d+)%\)"
)
_INSPECTOR_EVENTS_RE = re.compile(r"Telemetry Ring\s*\((\d+)\s*Events?\)", re.IGNORECASE)
_INSPECTOR_PURGE_RE = re.compile(
    r"Purged successfully\s*\(Freed\s+(\d+(?:\.\d+)?)(?!\.\d)\s*MB\)", re.IGNORECASE
)


def parse_memory_inspector_texts(texts: list[str]) -> dict[str, Any]:
    """Parses Memory & Cache Inspector UI text nodes into structured usage metrics."""
    subsystems: dict[str, dict[str, Any]] = {}
    pressure_tier: str | None = None
    telemetry_events: int | None = None
    purge_freed_mb: float | None = None

    label_lookup = {label.lower(): label for label in _INSPECTOR_SUBSYSTEM_LABELS}

    for idx, raw in enumerate(texts):
        item = raw.strip()
        low = item.lower()

        if pressure_tier is None and item.upper() in ("NORMAL", "TIGHT", "CRITICAL"):
            pressure_tier = item.upper()

        if telemetry_events is None:
            ev_match = _INSPECTOR_EVENTS_RE.search(item)
            if ev_match:
                telemetry_events = int(ev_match.group(1))

        if purge_freed_mb is None:
            purge_match = _INSPECTOR_PURGE_RE.search(item)
            if purge_match:
                try:
                    purge_freed_mb = float(purge_match.group(1))
                except ValueError:
                    pass

        canonical = label_lookup.get(low)
        if canonical and canonical not in subsystems:
            for offset in (1, 2):
                if idx + offset < len(texts):
                    usage_match = _INSPECTOR_USAGE_RE.search(texts[idx + offset])
                    if usage_match:
                        try:
                            subsystems[canonical] = {
                                "used_mb": float(usage_match.group(1)),
                                "budget_mb": float(usage_match.group(2)),
                                "percent": int(usage_match.group(3)),
                            }
                        except ValueError:
                            pass
                        break

    return {
        "subsystems": subsystems,
        "pressure_tier": pressure_tier,
        "telemetry_events": telemetry_events,
        "purge_freed_mb": purge_freed_mb,
    }


def parse_phases(raw: str) -> list[int]:
    phases: list[int] = []
    for part in raw.split(","):
        token = part.strip()
        if not token:
            continue
        num = int(token)
        if not (0 <= num <= MAX_PHASE):
            raise ValueError(f"Phase out of range (0..{MAX_PHASE}): {num}")
        if num not in phases:
            phases.append(num)
    if not phases:
        raise ValueError("At least one phase must be specified")
    return sorted(phases)


def find_adb(explicit: str | None = None) -> str | None:
    if explicit:
        return explicit if Path(explicit).is_file() or shutil.which(explicit) else None
    on_path = shutil.which("adb")
    if on_path:
        return on_path
    candidates: list[Path] = []
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        candidates.append(Path(local_app) / "Android" / "Sdk" / "platform-tools" / "adb.exe")
    for env_key in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        root = os.environ.get(env_key)
        if root:
            exe = "adb.exe" if platform.system() == "Windows" else "adb"
            candidates.append(Path(root) / "platform-tools" / exe)
    home = Path.home()
    candidates.extend(
        [
            home / "Android" / "Sdk" / "platform-tools" / "adb",
            home / "Library" / "Android" / "sdk" / "platform-tools" / "adb",
        ]
    )
    for cand in candidates:
        if cand.is_file():
            return str(cand)
    return None


def find_android_cli(explicit: str | None = None) -> str | None:
    if explicit:
        return explicit if Path(explicit).is_file() or shutil.which(explicit) else None
    return shutil.which("android")


# ---------------------------------------------------------------------------
# ADB Client wrapper (shell=False always)
# ---------------------------------------------------------------------------


class AdbClient:
    def __init__(
        self,
        adb_bin: str,
        serial: str,
        out_dir: Path,
        android_cli: str | None = None,
        dry_run: bool = False,
    ) -> None:
        self.adb_bin = adb_bin
        self.serial = serial
        self.out_dir = out_dir
        self.android_cli = android_cli
        self.dry_run = dry_run
        self.commands_log: list[str] = []

    def _run(
        self,
        cmd: list[str],
        timeout: int = 30,
        binary: bool = False,
    ) -> subprocess.CompletedProcess[Any]:
        self.commands_log.append(" ".join(cmd))
        if self.dry_run:
            return subprocess.CompletedProcess(
                args=cmd, returncode=0, stdout=b"" if binary else "", stderr=b"" if binary else ""
            )
        try:
            return subprocess.run(
                cmd,
                shell=False,
                capture_output=True,
                text=not binary,
                timeout=timeout,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=124,
                stdout=b"" if binary else "",
                stderr=b"timeout" if binary else "timeout",
            )

    def adb(
        self,
        *args: str,
        with_serial: bool = True,
        timeout: int = 30,
        binary: bool = False,
    ) -> subprocess.CompletedProcess[Any]:
        cmd = [self.adb_bin]
        if with_serial:
            cmd.extend(["-s", self.serial])
        cmd.extend(args)
        return self._run(cmd, timeout=timeout, binary=binary)

    def connect(self) -> tuple[bool, str]:
        res = self.adb("connect", self.serial, with_serial=False, timeout=20)
        out = f"{res.stdout or ''}{res.stderr or ''}".strip()
        if self.dry_run:
            return True, f"[dry-run] adb connect {self.serial}"
        ok = res.returncode == 0 and (
            "connected to" in out.lower() or "already connected" in out.lower()
        )
        return ok, out

    def shell(self, *args: str, timeout: int = 20) -> str:
        res = self.adb("shell", *args, timeout=timeout)
        return (res.stdout or "").strip() if not self.dry_run else ""

    def key(self, keycode: int, wait_s: float = 0.45) -> None:
        self.adb("shell", "input", "keyevent", str(keycode), timeout=25)
        if not self.dry_run and wait_s > 0:
            time.sleep(wait_s)

    def input_text(self, text: str, wait_s: float = 0.35) -> None:
        encoded = sanitize_adb_input_text(text)
        self.adb("shell", "input", "text", encoded, timeout=15)
        if not self.dry_run and wait_s > 0:
            time.sleep(wait_s)

    def dismiss_ime(self, wait_s: float = 0.45) -> bool:
        """Closes Fire TV / Android soft keyboard only if currently shown (max 2 attempts)."""
        if self.dry_run:
            return False
        dismissed = False
        for _ in range(2):
            ime_out = self.shell("dumpsys", "input_method", timeout=15)
            if "mInputShown=true" not in ime_out:
                break
            self.key(KEY_BACK, wait_s=wait_s)
            dismissed = True
        return dismissed

    def capture_screen(
        self, name: str, decode: bool = True
    ) -> tuple[Path | None, PngImage | None]:
        out_path = self.out_dir / f"{name}.png"
        if self.dry_run:
            self.adb("exec-out", "screencap", "-p", binary=True)
            return out_path, None
        res = self.adb("exec-out", "screencap", "-p", timeout=25, binary=True)
        if res.returncode != 0 or not res.stdout:
            return None, None
        self.out_dir.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(res.stdout)
        if not decode:
            return out_path, None
        try:
            return out_path, decode_png(res.stdout)
        except (ValueError, zlib.error):
            return out_path, None

    def dump_texts(self) -> list[str]:
        if self.dry_run:
            self.commands_log.append(f"layout/uiautomator dump ({self.serial})")
            return []
        if self.android_cli:
            res = self._run(
                [self.android_cli, "layout", "--device", self.serial, "--full"],
                timeout=25,
            )
            if res.returncode == 0 and res.stdout:
                try:
                    return extract_texts_from_layout_json(res.stdout)
                except (ValueError, json.JSONDecodeError):
                    pass
            # Disable failing/incompatible android CLI so subsequent calls avoid UiAutomation collisions
            self.android_cli = None
        try:
            for attempt in range(2):
                self.adb("shell", "rm", "-f", REMOTE_UI_DUMP, timeout=10)
                dump_res = self.adb("shell", "uiautomator", "dump", REMOTE_UI_DUMP, timeout=20)
                dump_out = f"{dump_res.stdout or ''}{dump_res.stderr or ''}".lower()
                if dump_res.returncode != 0 or "error" in dump_out or "killed" in dump_out:
                    if attempt == 0 and ("already registered" in dump_out or "killed" in dump_out):
                        time.sleep(0.6)
                        continue
                    return []
                res = self.adb("exec-out", "cat", REMOTE_UI_DUMP, timeout=20)
                if res.returncode == 0 and res.stdout:
                    try:
                        return extract_texts_from_uiautomator_xml(res.stdout)
                    except ET.ParseError:
                        return []
                return []
            return []
        finally:
            self.adb("shell", "rm", "-f", REMOTE_UI_DUMP, timeout=10)

    def foreground_is_app(self) -> bool:
        if self.dry_run:
            return True
        win_out = self.shell("dumpsys", "window", "windows", timeout=15)
        for line in win_out.splitlines():
            if "mCurrentFocus" in line or "mFocusedApp" in line:
                if APP_PACKAGE in line:
                    return True
        act_out = self.shell("dumpsys", "activity", "activities", timeout=15)
        for line in act_out.splitlines():
            if ("mResumedActivity" in line or "topResumedActivity" in line) and APP_PACKAGE in line:
                return True
        return False


# ---------------------------------------------------------------------------
# E2E Phases (0 .. 10)
# ---------------------------------------------------------------------------


def build_release_apk(repo_root: Path, dry_run: bool = False) -> tuple[bool, str]:
    android_dir = repo_root / "android"
    gradlew = android_dir / ("gradlew.bat" if platform.system() == "Windows" else "gradlew")
    if dry_run:
        return True, f"[dry-run] {gradlew} assembleRelease"
    if not gradlew.is_file():
        return False, f"Gradle wrapper not found: {gradlew}"
    res = subprocess.run(
        [str(gradlew), "assembleRelease"],
        cwd=str(android_dir),
        shell=False,
        capture_output=True,
        text=True,
        timeout=900,
        check=False,
    )
    tail = "\n".join(((res.stdout or "") + "\n" + (res.stderr or "")).splitlines()[-15:])
    return res.returncode == 0, tail


def _record(
    results: list[CheckResult],
    phase: int,
    name: str,
    passed: bool,
    detail: str,
    warning: bool = False,
    artifact: Path | None = None,
) -> None:
    results.append(
        CheckResult(
            phase=phase,
            name=name,
            passed=passed,
            detail=detail,
            warning=warning,
            artifact=str(artifact) if artifact else None,
        )
    )
    tag = "WARN" if warning else ("PASS" if passed else "FAIL")
    print(f"[P{phase}][{tag}] {name}: {detail}")


def _check_focus_diff(
    results: list[CheckResult],
    phase: int,
    name: str,
    img_a: PngImage | None,
    img_b: PngImage | None,
    artifact: Path | None,
    dry_run: bool,
) -> None:
    if dry_run:
        _record(results, phase, name, True, "[dry-run] skipped pixel comparison", artifact=artifact)
        return
    if img_a is None or img_b is None:
        _record(
            results,
            phase,
            name,
            False,
            "Failed to decode before/after PNG screenshots",
            artifact=artifact,
        )
        return
    moved, stats = compare_focus_movement(img_a, img_b)
    _record(results, phase, name, moved, json.dumps(stats), artifact=artifact)


def run_phase_0(
    client: AdbClient,
    args: argparse.Namespace,
    repo_root: Path,
    results: list[CheckResult],
) -> bool:
    """Manifest audit, optional release build, ADB connect, optional clean/install."""
    manifest_res = audit_manifest(
        manifest_path=repo_root / MANIFEST_PATH,
        merged_report_path=repo_root / MERGED_MANIFEST_REPORT_PATH,
    )
    for item in manifest_res:
        results.append(item)
        tag = "WARN" if item.warning else ("PASS" if item.passed else "FAIL")
        print(f"[P0][{tag}] {item.name}: {item.detail}")

    if args.build:
        ok, detail = build_release_apk(repo_root, dry_run=args.dry_run)
        _record(results, 0, "gradle-assemble-release", ok, detail)
        if not ok:
            return False

    ok, conn_detail = client.connect()
    _record(results, 0, "adb-connect", ok, conn_detail)
    if not ok:
        return False

    if not args.dry_run:
        model = client.shell("getprop", "ro.product.model")
        api = client.shell("getprop", "ro.build.version.sdk")
        wm_size = client.shell("wm", "size")
        wm_density = client.shell("wm", "density")
        _record(
            results,
            0,
            "device-baseline",
            True,
            f"model={model} api={api} {wm_size} {wm_density}",
        )

    if args.install:
        apk_path = Path(args.apk)
        if not apk_path.is_absolute():
            apk_path = repo_root / apk_path
        if not args.dry_run and not apk_path.is_file():
            _record(results, 0, "apk-install", False, f"APK not found: {apk_path}")
            return False
        res = client.adb("install", "-r", str(apk_path), timeout=180)
        out = f"{res.stdout or ''}{res.stderr or ''}".strip()
        ok_install = args.dry_run or (res.returncode == 0 and "Success" in out)
        _record(results, 0, "apk-install", ok_install, out or "[dry-run] install")
        if not ok_install:
            return False

    if args.clean:
        clear_res = client.adb("shell", "pm", "clear", APP_PACKAGE, timeout=20)
        clear_out = f"{clear_res.stdout or ''}{clear_res.stderr or ''}".strip()
        clear_ok = args.dry_run or (clear_res.returncode == 0 and "error" not in clear_out.lower())
        _record(results, 0, "pm-clear", clear_ok, clear_out or "[dry-run] pm clear")
        if not clear_ok:
            return False

    client.adb("logcat", "-c", timeout=10)
    client.key(KEY_WAKEUP, wait_s=0.6)
    return True


def run_phase_1(client: AdbClient, results: list[CheckResult]) -> None:
    """Leanback launcher resolution, cold start, dark theme & instant splash skip."""
    resolved = client.shell(
        "cmd",
        "package",
        "resolve-activity",
        "--brief",
        "-c",
        "android.intent.category.LEANBACK_LAUNCHER",
        APP_PACKAGE,
    )
    ok_resolve = client.dry_run or (APP_PACKAGE in resolved)
    _record(
        results,
        1,
        "leanback-launcher-resolve",
        ok_resolve,
        resolved or "[dry-run] resolve-activity",
    )

    client.shell("am", "force-stop", APP_PACKAGE)
    start_res = client.adb("shell", "am", "start", "-n", MAIN_ACTIVITY, timeout=20)
    start_out = f"{start_res.stdout or ''}{start_res.stderr or ''}".strip()
    start_ok = client.dry_run or (
        start_res.returncode == 0 and "error:" not in start_out.lower()
    )
    _record(
        results,
        1,
        "app-launch",
        start_ok,
        start_out or "[dry-run] am start",
    )
    if not client.dry_run:
        time.sleep(1.2)
    splash_path, splash_img = client.capture_screen("p1_splash")
    if client.dry_run:
        _record(results, 1, "splash-dark-background", True, "[dry-run]", artifact=splash_path)
    elif splash_img is not None:
        lum = splash_img.average_luminance()
        _record(
            results,
            1,
            "splash-dark-background",
            splash_img.is_mostly_dark(),
            f"avg_luminance={lum:.1f} (<=60.0 expected)",
            artifact=splash_path,
        )
    else:
        _record(results, 1, "splash-dark-background", False, "Unable to decode splash PNG")

    splash_texts = client.dump_texts()
    splash_texts_ok = client.dry_run or contains_any_text(
        splash_texts, ("Press any button to skip", "doggytv", "DoggyTV", "skip")
    )
    _record(
        results,
        1,
        "splash-dump-texts",
        splash_texts_ok,
        f"texts={splash_texts}" if not client.dry_run else "[dry-run]",
        artifact=splash_path,
    )

    # Instant skip on DPAD_CENTER only if Home is not already visible (prevents hitting Watch Now)
    home_markers = ("Featured", "Continue", "Recently Watched", "My Groups", "Add Playlist")
    already_home = (not client.dry_run) and contains_any_text(splash_texts, home_markers)
    if not already_home:
        client.key(KEY_CENTER, wait_s=1.0)
    home_path, _ = client.capture_screen("p1_after_skip", decode=False)
    texts = splash_texts if already_home else client.dump_texts()
    home_ok = client.dry_run or contains_any_text(
        texts, ("Featured", "Continue", "Home", "Channels", "Settings", "Add Playlist")
    )
    _record(
        results,
        1,
        "splash-instant-skip-to-home",
        home_ok,
        f"texts_count={len(texts)}" if not client.dry_run else "[dry-run]",
        artifact=home_path,
    )


def run_phase_2(
    client: AdbClient,
    results: list[CheckResult],
    budget: dict[str, Any] | None = None,
) -> None:
    """Home D-pad navigation, visual focus movement, sidebar expand/collapse & jank burst."""
    if budget is None:
        budget = load_memory_budget()

    before_path, img_before = client.capture_screen("p2_home_before")
    client.key(KEY_RIGHT)
    client.key(KEY_RIGHT)
    client.key(KEY_DOWN)
    client.key(KEY_DOWN)
    client.key(KEY_UP)
    after_path, img_after = client.capture_screen("p2_home_after")
    _check_focus_diff(
        results, 2, "home-dpad-focus-movement", img_before, img_after, after_path, client.dry_run
    )

    # Return to column 0 and expand TVTabSidebar
    for _ in range(4):
        client.key(KEY_LEFT, wait_s=0.3)
    sb_path, sb_img = client.capture_screen("p2_sidebar_expanded")
    sb_texts = client.dump_texts()
    sb_ok = client.dry_run or contains_any_text(
        sb_texts, ("Home", "Channels", "Search", "Favorites", "Settings")
    )
    _record(
        results,
        2,
        "sidebar-expand-labels",
        sb_ok,
        f"texts_count={len(sb_texts)}" if not client.dry_run else "[dry-run]",
        artifact=sb_path,
    )

    client.key(KEY_BACK, wait_s=0.6)
    closed_path, closed_img = client.capture_screen("p2_sidebar_collapsed")
    in_app = client.foreground_is_app()
    _record(
        results,
        2,
        "sidebar-back-collapses-in-app",
        in_app,
        f"foreground_is_app={in_app}",
        artifact=closed_path or before_path,
    )
    _check_focus_diff(
        results,
        2,
        "sidebar-collapse-visual-change",
        sb_img,
        closed_img,
        closed_path,
        client.dry_run,
    )

    # 50-key D-pad navigation burst and frame budget gates
    tier = detect_ram_tier(client, budget)
    perf_cfg = (
        budget.get("subsystems", {}).get("performanceTargets", {}).get(tier, {})
        if budget
        else {}
    )
    max_jank_pct = perf_cfg.get("maxJankPercent", 15.0 if tier == "lowRam" else 10.0)
    max_p95_ms = perf_cfg.get("p95FrameTimeMs", 24.0 if tier == "lowRam" else 16.6)

    if client.dry_run:
        _record(results, 2, "home-dpad-burst-jank", True, "[dry-run]")
        _record(results, 2, "home-dpad-burst-p95", True, "[dry-run]")
    else:
        client.shell("dumpsys", "gfxinfo", APP_PACKAGE, "reset", timeout=15)
        run_dpad_burst(client, count=50)
        burst_gfx_text = client.shell("dumpsys", "gfxinfo", APP_PACKAGE, timeout=20)
        burst_stats = parse_gfxinfo(burst_gfx_text)
        janky_pct = burst_stats.get("janky_percent")
        p95 = burst_stats.get("p95_ms")

        jank_pass = janky_pct is not None and janky_pct <= max_jank_pct
        _record(
            results,
            2,
            "home-dpad-burst-jank",
            jank_pass,
            f"janky_percent={janky_pct}% (max {max_jank_pct}%) [{tier}]"
            if janky_pct is not None
            else "Failed to parse janky_percent",
        )

        p95_pass = p95 is not None and p95 <= max_p95_ms
        _record(
            results,
            2,
            "home-dpad-burst-p95",
            p95_pass,
            f"p95_ms={p95}ms (max {max_p95_ms}ms) [{tier}]"
            if p95 is not None
            else "Failed to parse p95_ms",
        )


def _open_sidebar_tab(client: AdbClient, steps_down: int) -> None:
    for _ in range(3):
        client.key(KEY_LEFT, wait_s=0.25)
    for _ in range(4):
        client.key(KEY_UP, wait_s=0.2)
    for _ in range(steps_down):
        client.key(KEY_DOWN, wait_s=0.25)
    client.key(KEY_CENTER, wait_s=0.8)


def run_phase_3(client: AdbClient, results: list[CheckResult]) -> None:
    """Channels 3-pane split, rapid Column 0 scroll + 600ms debounce, Column 1 nav."""
    _open_sidebar_tab(client, steps_down=1)
    ch_path, img_start = client.capture_screen("p3_channels_initial")
    texts = client.dump_texts()
    _record(
        results,
        3,
        "channels-tab-opened",
        client.dry_run or contains_any_text(texts, ("All Channels", "Channels", "Live")),
        f"texts_count={len(texts)}" if not client.dry_run else "[dry-run]",
        artifact=ch_path,
    )

    # Rapid Column 0 scrolling followed by debounce settle (>600ms)
    for _ in range(3):
        client.key(KEY_DOWN, wait_s=0.15)
    if not client.dry_run:
        time.sleep(0.8)
    col0_path, img_col0 = client.capture_screen("p3_channels_col0_debounced")
    _check_focus_diff(
        results,
        3,
        "channels-col0-debounce-movement",
        img_start,
        img_col0,
        col0_path,
        client.dry_run,
    )

    # Column 1 navigation
    client.key(KEY_RIGHT, wait_s=0.45)
    client.key(KEY_DOWN, wait_s=0.45)
    col1_path, img_col1 = client.capture_screen("p3_channels_col1")
    _check_focus_diff(
        results,
        3,
        "channels-col1-focus-movement",
        img_col0,
        img_col1,
        col1_path,
        client.dry_run,
    )


def run_phase_4(client: AdbClient, results: list[CheckResult]) -> None:
    """In-window modals (TVModalContainer), EditText IME escape, and Custom Groups CRUD."""
    client.key(KEY_MENU, wait_s=1.0)
    ctx_path, _ = client.capture_screen("p4_context_menu", decode=False)
    ctx_texts = client.dump_texts()
    ctx_ok = client.dry_run or contains_any_text(
        ctx_texts, ("CHANNEL OPTIONS", "Add to Custom Group", "Manage Custom Groups")
    )
    _record(
        results,
        4,
        "context-menu-modal-open",
        ctx_ok,
        f"texts_count={len(ctx_texts)}" if not client.dry_run else "[dry-run]",
        artifact=ctx_path,
    )

    # Move down to "Add to Custom Group" (index 2: Watch, Favorite, Groups)
    client.key(KEY_DOWN, wait_s=0.3)
    client.key(KEY_DOWN, wait_s=0.3)
    client.key(KEY_CENTER, wait_s=0.8)

    grp_path, _ = client.capture_screen("p4_add_to_group_modal", decode=False)
    grp_texts = client.dump_texts()
    grp_ok = client.dry_run or contains_any_text(grp_texts, ("CUSTOM GROUPS", "EXISTING GROUPS"))
    _record(
        results,
        4,
        "add-to-group-modal-open",
        grp_ok,
        f"texts_count={len(grp_texts)}" if not client.dry_run else "[dry-run]",
        artifact=grp_path,
    )

    # Focus input, type name, dismiss OS IME, then escape EditText via DPAD_DOWN -> DPAD_UP
    # (ensures MainActivity.kt parks focus on decorView before KEY_RIGHT advances to Create)
    client.key(KEY_CENTER, wait_s=0.4)
    client.input_text("E2EGroup")
    client.dismiss_ime()
    client.key(KEY_DOWN, wait_s=0.35)
    client.key(KEY_UP, wait_s=0.3)
    client.key(KEY_RIGHT, wait_s=0.35)
    client.key(KEY_CENTER, wait_s=0.7)  # Create

    created_path, _ = client.capture_screen("p4_group_created", decode=False)
    created_texts = client.dump_texts()
    _record(
        results,
        4,
        "custom-group-create-and-ime-escape",
        client.dry_run or contains_any_text(created_texts, ("E2EGroup",)),
        "Checked E2EGroup in UI hierarchy" if not client.dry_run else "[dry-run]",
        artifact=created_path,
    )

    # Back closes modal while staying inside app
    client.dismiss_ime()
    client.key(KEY_BACK, wait_s=0.6)
    in_app = client.foreground_is_app()
    _record(
        results,
        4,
        "modal-back-dismiss-stays-in-app",
        in_app,
        f"foreground_is_app={in_app}",
    )


def run_phase_5(client: AdbClient, results: list[CheckResult]) -> None:
    """Search tab: IME escape, trimmed padded query, and empty-clear slot."""
    _open_sidebar_tab(client, steps_down=2)
    s_init, _ = client.capture_screen("p5_search_open", decode=False)
    client.key(KEY_CENTER, wait_s=0.4)
    client.input_text("  news  ")
    client.dismiss_ime()
    if not client.dry_run:
        time.sleep(0.85)
    client.key(KEY_DOWN, wait_s=0.45)  # Focus first search result
    s_res, _ = client.capture_screen("p5_search_results", decode=False)
    res_texts = client.dump_texts()
    _record(
        results,
        5,
        "search-padded-query-and-ime-escape",
        client.dry_run or contains_any_text(res_texts, ("news",)),
        f"texts_count={len(res_texts)}" if not client.dry_run else "[dry-run]",
        artifact=s_res or s_init,
    )

    # Non-matching query -> dismiss IME -> Down -> Select clears back to empty prompt
    client.key(KEY_UP, wait_s=0.3)
    client.key(KEY_RIGHT, wait_s=0.3)
    client.key(KEY_CENTER, wait_s=0.4)  # Clear header button
    client.key(KEY_LEFT, wait_s=0.3)
    client.key(KEY_CENTER, wait_s=0.3)
    client.input_text("zzzznomatch999")
    client.dismiss_ime()
    if not client.dry_run:
        time.sleep(0.85)
    client.key(KEY_DOWN, wait_s=0.35)
    client.key(KEY_CENTER, wait_s=0.5)
    empty_path, _ = client.capture_screen("p5_search_cleared", decode=False)
    empty_texts = client.dump_texts()
    _record(
        results,
        5,
        "search-empty-clear-slot",
        client.dry_run or contains_any_text(empty_texts, ("Find your favorite channels",)),
        f"texts_count={len(empty_texts)}" if not client.dry_run else "[dry-run]",
        artifact=empty_path,
    )
    # Ensure Search's soft keyboard cannot linger into Phase 6
    client.dismiss_ime()


def run_phase_6(client: AdbClient, results: list[CheckResult]) -> None:
    """Fullscreen player HUD nav, Favorite toggle, Guide, zapping, and two-step Back."""
    _open_sidebar_tab(client, steps_down=1)  # Channels
    client.key(KEY_RIGHT, wait_s=0.4)
    client.key(KEY_CENTER, wait_s=1.8)

    p_path, p_before = client.capture_screen("p6_player_hud")
    # Navigate HUD: Play/Pause(1) -> Mute(2) -> Guide(3) -> Favorite(4)
    client.key(KEY_RIGHT, wait_s=0.3)
    client.key(KEY_RIGHT, wait_s=0.3)
    client.key(KEY_RIGHT, wait_s=0.3)
    client.key(KEY_CENTER, wait_s=0.5)  # Toggle Favorite
    p_after_path, p_after = client.capture_screen("p6_player_fav")
    _check_focus_diff(
        results, 6, "player-hud-navigation", p_before, p_after, p_after_path or p_path, client.dry_run
    )

    # Open Guide (Left to index 3 -> Select)
    client.key(KEY_LEFT, wait_s=0.3)
    client.key(KEY_CENTER, wait_s=0.6)
    g_path, _ = client.capture_screen("p6_player_guide", decode=False)
    g_texts = client.dump_texts()
    _record(
        results,
        6,
        "player-guide-open",
        client.dry_run or contains_any_text(g_texts, ("Channel Guide",)),
        f"texts_count={len(g_texts)}" if not client.dry_run else "[dry-run]",
        artifact=g_path,
    )
    client.key(KEY_BACK, wait_s=0.4)  # Close Guide

    # Two-step Back: 1st hides HUD (stays in player/app), 2nd exits player (stays in app)
    client.key(KEY_BACK, wait_s=0.45)
    still_in_app_1 = client.foreground_is_app()
    client.key(KEY_BACK, wait_s=0.6)
    still_in_app_2 = client.foreground_is_app()
    _record(
        results,
        6,
        "player-two-step-back",
        still_in_app_1 and still_in_app_2,
        f"after_first_back={still_in_app_1}, after_second_back={still_in_app_2}",
    )


def run_phase_7(
    client: AdbClient,
    results: list[CheckResult],
    budget: dict[str, Any] | None = None,
) -> None:
    """Favorites, Settings, meminfo ceilings, trim-memory dual-gate, and logcat audit."""
    if budget is None:
        budget = load_memory_budget()

    _open_sidebar_tab(client, steps_down=3)  # Favorites
    fav_path, _ = client.capture_screen("p7_favorites", decode=False)
    fav_texts = client.dump_texts()
    _record(
        results,
        7,
        "favorites-tab-opened",
        client.dry_run or contains_any_text(fav_texts, ("Favorites", "Favorite", "No favorites")),
        f"texts_count={len(fav_texts)}" if not client.dry_run else "[dry-run]",
        artifact=fav_path,
    )

    _open_sidebar_tab(client, steps_down=4)  # Settings
    set_path, _ = client.capture_screen("p7_settings", decode=False)
    set_texts = client.dump_texts()
    _record(
        results,
        7,
        "settings-tab-opened",
        client.dry_run or contains_any_text(set_texts, ("Appearance", "Playlists", "Dark Mode")),
        f"texts_count={len(set_texts)}" if not client.dry_run else "[dry-run]",
        artifact=set_path,
    )

    # Toggle theme and back
    client.key(KEY_CENTER, wait_s=0.5)
    client.key(KEY_CENTER, wait_s=0.4)

    tier = detect_ram_tier(client, budget)
    subsystems = budget.get("subsystems", {}) if budget else {}
    pss_cfg = subsystems.get("processPss", {}).get(tier, {})
    anon_cfg = subsystems.get("anonSwap", {}).get(tier, {})
    gfx_cfg = subsystems.get("graphicsMemory", {}).get(tier, {})

    max_pss_ceiling = pss_cfg.get("maxCeilingMb", 260.0 if tier == "lowRam" else 360.0)
    target_pss_mb = pss_cfg.get("targetMb", 210.0 if tier == "lowRam" else 300.0)
    max_anon_ceiling = anon_cfg.get("maxCeilingMb", 160.0 if tier == "lowRam" else 220.0)
    max_gfx_ceiling = gfx_cfg.get("maxCeilingMb", 40.0 if tier == "lowRam" else 64.0)

    if client.dry_run:
        _record(results, 7, "meminfo-total-pss-ceiling", True, "[dry-run]")
        _record(results, 7, "meminfo-anon-swap-ceiling", True, "[dry-run]")
        _record(results, 7, "meminfo-graphics-ceiling", True, "[dry-run]")
        _record(results, 7, "trim-memory-target", True, "[dry-run]")
        _record(results, 7, "trim-memory-reclaim", True, "[dry-run]")
        _record(results, 7, "trim-memory-governor-logcat", True, "[dry-run]")
        _record(results, 7, "logcat-no-crashes-or-js-errors", True, "[dry-run]")
        _record(results, 7, "gfxinfo-frame-stats", True, "[dry-run]")
        return

    client.out_dir.mkdir(parents=True, exist_ok=True)

    # Pre-trim meminfo check
    pre_mem_text = client.shell("dumpsys", "meminfo", APP_PACKAGE, timeout=20)
    pre_stats = parse_meminfo(pre_mem_text)
    pre_pss = pre_stats["total_pss_mb"]
    pre_anon = pre_stats["anon_swap_mb"]
    pre_gfx = pre_stats["graphics_mb"]

    pre_pss_pass = pre_pss > 0.0 and pre_pss <= max_pss_ceiling
    _record(
        results,
        7,
        "meminfo-total-pss-ceiling",
        pre_pss_pass,
        f"total_pss={pre_pss}MB <= ceiling={max_pss_ceiling}MB [{tier}]"
        if pre_pss > 0.0
        else f"Failed to parse positive total_pss (got {pre_pss}MB) [{tier}]",
    )
    pre_anon_pass = pre_anon > 0.0 and pre_anon <= max_anon_ceiling
    _record(
        results,
        7,
        "meminfo-anon-swap-ceiling",
        pre_anon_pass,
        f"anon_swap={pre_anon}MB <= ceiling={max_anon_ceiling}MB [{tier}]"
        if pre_anon > 0.0
        else f"Failed to parse positive anon_swap (got {pre_anon}MB) [{tier}]",
    )
    pre_gfx_pass = pre_gfx >= 0.0 and pre_gfx <= max_gfx_ceiling
    _record(
        results,
        7,
        "meminfo-graphics-ceiling",
        pre_gfx_pass,
        f"graphics={pre_gfx}MB <= ceiling={max_gfx_ceiling}MB [{tier}]",
    )

    # am send-trim-memory RUNNING_CRITICAL
    client.shell("am", "send-trim-memory", APP_PACKAGE, "RUNNING_CRITICAL", timeout=15)
    time.sleep(1.8)

    # Post-trim meminfo check (Dual-gate contract)
    post_mem_text = client.shell("dumpsys", "meminfo", APP_PACKAGE, timeout=20)
    post_stats = parse_meminfo(post_mem_text)
    post_pss = post_stats["total_pss_mb"]

    target_pass = post_pss > 0.0 and post_pss <= target_pss_mb
    reclaimed_mb = round(pre_pss - post_pss, 2)
    reclaim_pass = pre_pss > 0.0 and post_pss > 0.0 and post_pss <= pre_pss

    _record(
        results,
        7,
        "trim-memory-target",
        target_pass,
        f"post_trim_pss={post_pss}MB <= target={target_pss_mb}MB [{tier}]"
        if post_pss > 0.0
        else f"Failed to parse positive post_trim_pss (got {post_pss}MB) [{tier}]",
    )
    _record(
        results,
        7,
        "trim-memory-reclaim",
        reclaim_pass,
        f"reclaimed={reclaimed_mb}MB (pre={pre_pss}MB -> post={post_pss}MB) [{tier}]"
        if (pre_pss > 0.0 and post_pss > 0.0)
        else f"Invalid PSS values for reclaim calculation (pre={pre_pss}MB, post={post_pss}MB) [{tier}]",
    )

    # Logcat collection & TvMemoryGovernor check
    log_res = client.adb("logcat", "-d", "-v", "time", timeout=25)
    log_text = log_res.stdout or ""
    log_file = client.out_dir / "logcat.txt"
    log_file.write_text(log_text, encoding="utf-8", errors="replace")

    gov_logged = "TvMemoryGovernor" in log_text and "onTrimMemory" in log_text
    _record(
        results,
        7,
        "trim-memory-governor-logcat",
        gov_logged,
        "TvMemoryGovernor onTrimMemory observed in logcat"
        if gov_logged
        else "TvMemoryGovernor onTrimMemory not found in logcat",
        artifact=log_file,
    )

    issues = analyze_logcat(log_text)
    _record(
        results,
        7,
        "logcat-no-crashes-or-js-errors",
        len(issues) == 0,
        "0 crashes/ANRs/JS errors" if not issues else f"{len(issues)} issue(s): {issues[0]}",
        artifact=log_file,
    )

    # Existing gfxinfo frame stats
    gfx_text = client.shell("dumpsys", "gfxinfo", APP_PACKAGE, timeout=20)
    gfx_file = client.out_dir / "gfxinfo.txt"
    gfx_file.write_text(gfx_text, encoding="utf-8", errors="replace")
    stats = parse_gfxinfo(gfx_text)
    janky_pct = stats["janky_percent"]
    warn = janky_pct is not None and janky_pct > 25.0
    _record(
        results,
        7,
        "gfxinfo-frame-stats",
        True,
        json.dumps(stats),
        warning=warn,
        artifact=gfx_file,
    )


def run_phase_8(
    client: AdbClient,
    results: list[CheckResult],
    budget: dict[str, Any] | None = None,
    upgrade_mode: bool = False,
) -> None:
    """Cold-restart SQLite hydration & upgrade state persistence verification."""
    if budget is None:
        budget = load_memory_budget()

    tier = detect_ram_tier(client, budget)
    subsystems = budget.get("subsystems", {}) if budget else {}
    pss_cfg = subsystems.get("processPss", {}).get(tier, {})
    max_pss_ceiling = pss_cfg.get("maxCeilingMb", 260.0 if tier == "lowRam" else 360.0)

    if client.dry_run:
        _record(results, 8, "cold-restart-launch-ok", True, "[dry-run]")
        _record(results, 8, "cold-restart-sqlite-hydration", True, "[dry-run]")
        _record(results, 8, "cold-restart-pss-ceiling", True, "[dry-run]")
        _record(results, 8, "cold-restart-user-state-preserved", True, "[dry-run]")
        if upgrade_mode:
            _record(results, 8, "upgrade-migration-state-preserved", True, "[dry-run]")
        _record(results, 8, "cold-restart-no-errors", True, "[dry-run]")
        return

    client.out_dir.mkdir(parents=True, exist_ok=True)
    client.adb("logcat", "-c", timeout=10)
    client.shell("am", "force-stop", APP_PACKAGE)
    time.sleep(1.0)

    start_res = client.adb("shell", "am", "start", "-W", "-n", MAIN_ACTIVITY, timeout=25)
    start_out = f"{start_res.stdout or ''}{start_res.stderr or ''}".strip()
    total_time_ms = parse_am_start_total_time_ms(start_out)
    in_app = client.foreground_is_app()
    launch_ok = (
        start_res.returncode == 0 and "error:" not in start_out.lower() and in_app
    )
    time_detail = f"TotalTime={total_time_ms}ms" if total_time_ms is not None else "TotalTime=n/a"
    _record(
        results,
        8,
        "cold-restart-launch-ok",
        launch_ok,
        f"{time_detail}, foreground={in_app}",
    )

    time.sleep(1.2)

    hydrated = False
    skipped_splash = False
    elapsed_s = 0.0
    poll_start = time.monotonic()
    last_texts: list[str] = []
    # Require non-sidebar Home content markers (bare "Home"/"Channels" exist in TVTabSidebar)
    hydration_markers = (
        "Featured",
        "Continue Watching",
        "Recently Watched",
        "My Groups",
        "Custom Groups",
    )
    empty_playlist_markers = ("No playlists found", "No playlists added")
    while True:
        last_texts = client.dump_texts()
        has_home = contains_any_text(last_texts, hydration_markers)
        no_playlists = contains_any_text(last_texts, empty_playlist_markers)
        elapsed_s = round(time.monotonic() - poll_start, 2)
        if has_home and not no_playlists:
            hydrated = True
            break
        if not skipped_splash and contains_any_text(
            last_texts, ("Press any button to skip", "skip")
        ):
            client.key(KEY_CENTER, wait_s=0.6)
            skipped_splash = True
            continue
        if elapsed_s >= 10.0:
            break
        time.sleep(1.0)

    home_path, _ = client.capture_screen("p8_cold_restart_home", decode=False)
    _record(
        results,
        8,
        "cold-restart-sqlite-hydration",
        hydrated,
        f"hydrated={hydrated} in {elapsed_s}s (texts_count={len(last_texts)})",
        artifact=home_path,
    )

    mem_text = client.shell("dumpsys", "meminfo", APP_PACKAGE, timeout=20)
    mem_stats = parse_meminfo(mem_text)
    total_pss = mem_stats["total_pss_mb"]
    pss_ok = total_pss > 0.0 and total_pss <= max_pss_ceiling
    _record(
        results,
        8,
        "cold-restart-pss-ceiling",
        pss_ok,
        f"total_pss={total_pss}MB <= ceiling={max_pss_ceiling}MB [{tier}]"
        if total_pss > 0.0
        else f"Failed to parse positive total_pss (got {total_pss}MB) [{tier}]",
    )

    _open_sidebar_tab(client, steps_down=1)  # Channels
    ch_texts = client.dump_texts()
    ch_empty = contains_any_text(
        ch_texts,
        (
            "No playlists found",
            "No playlists added",
            "No channels available",
            "No channels match",
        ),
    )
    ch_ok = contains_any_text(ch_texts, ("All Channels",)) and not ch_empty

    _open_sidebar_tab(client, steps_down=3)  # Favorites
    fav_texts = client.dump_texts()
    fav_populated = contains_any_text(fav_texts, ("OK Play", "Menu Options"))
    fav_empty = contains_any_text(fav_texts, ("No favorites saved yet",))
    fav_ok = fav_populated if upgrade_mode else (fav_populated or fav_empty)
    state_ok = ch_ok and fav_ok
    _record(
        results,
        8,
        "cold-restart-user-state-preserved",
        state_ok,
        f"channels_ok={ch_ok} (texts={len(ch_texts)}), "
        f"favorites_ok={fav_ok} (populated={fav_populated}, texts={len(fav_texts)})",
    )
    if upgrade_mode:
        _record(
            results,
            8,
            "upgrade-migration-state-preserved",
            state_ok,
            f"in-place upgrade preserved state: channels_ok={ch_ok}, favorites_populated={fav_populated}",
        )

    log_res = client.adb("logcat", "-d", "-v", "time", timeout=25)
    log_text = log_res.stdout or ""
    log_file = client.out_dir / "logcat_restart.txt"
    log_file.write_text(log_text, encoding="utf-8", errors="replace")
    issues = analyze_logcat(log_text)
    _record(
        results,
        8,
        "cold-restart-no-errors",
        len(issues) == 0,
        "0 crashes/ANRs/JS errors" if not issues else f"{len(issues)} issue(s): {issues[0]}",
        artifact=log_file,
    )


def run_phase_9(
    client: AdbClient,
    results: list[CheckResult],
    budget: dict[str, Any] | None = None,
    scroll_steps: int = DEFAULT_SCROLL_STEPS,
    zap_count: int = DEFAULT_ZAP_COUNT,
) -> None:
    """Large-list scroll (Glide memory-disk) and channel-zap memory soak verification."""
    if budget is None:
        budget = load_memory_budget()

    tier = detect_ram_tier(client, budget)
    subsystems = budget.get("subsystems", {}) if budget else {}
    pss_cfg = subsystems.get("processPss", {}).get(tier, {})
    gfx_cfg = subsystems.get("graphicsMemory", {}).get(tier, {})
    perf_cfg = subsystems.get("performanceTargets", {}).get(tier, {})

    max_pss_ceiling = pss_cfg.get("maxCeilingMb", 260.0 if tier == "lowRam" else 360.0)
    max_gfx_ceiling = gfx_cfg.get("maxCeilingMb", 40.0 if tier == "lowRam" else 64.0)
    max_jank_pct = perf_cfg.get("maxJankPercent", 15.0 if tier == "lowRam" else 10.0)
    max_p95_ms = perf_cfg.get("p95FrameTimeMs", 24.0 if tier == "lowRam" else 16.6)
    # Proxy cap: config/memory-budget.json has no dedicated nativeHeapGrowth key yet,
    # so reuse graphicsMemory.<tier>.maxCeilingMb (40 MB lowRam / 64 MB standard).
    max_native_growth = float(
        gfx_cfg.get("maxCeilingMb", 40.0 if tier == "lowRam" else 64.0)
    )

    # Part A: Large-list scroll & Glide cache
    _open_sidebar_tab(client, steps_down=1)  # Channels
    client.key(KEY_RIGHT, wait_s=0.45)  # Enter Column 1

    if client.dry_run:
        _record(results, 9, "channels-large-scroll-movement", True, "[dry-run]")
        _record(results, 9, "channels-large-scroll-jank", True, "[dry-run]")
        _record(results, 9, "channels-large-scroll-p95", True, "[dry-run]")
        _record(results, 9, "channels-large-scroll-graphics-ceiling", True, "[dry-run]")
        _record(results, 9, "zap-soak-foreground-stable", True, "[dry-run]")
        _record(results, 9, "zap-soak-pss-ceiling", True, "[dry-run]")
        _record(results, 9, "zap-soak-graphics-ceiling", True, "[dry-run]")
        _record(results, 9, "zap-soak-native-heap-growth", True, "[dry-run]")
        _record(results, 9, "zap-soak-no-crashes", True, "[dry-run]")
        return

    client.out_dir.mkdir(parents=True, exist_ok=True)
    # Clear logcat once at start of Phase 9 so both Part A (scroll) and Part B (zap) crashes are captured
    client.adb("logcat", "-c", timeout=10)
    before_path, img_before = client.capture_screen("p9_scroll_before")
    client.shell("dumpsys", "gfxinfo", APP_PACKAGE, "reset", timeout=15)

    for _ in range(scroll_steps):
        client.key(KEY_DOWN, wait_s=0.08)
    for _ in range(max(1, scroll_steps // 2)):
        client.key(KEY_UP, wait_s=0.08)

    after_path, img_after = client.capture_screen("p9_scroll_after")
    _check_focus_diff(
        results,
        9,
        "channels-large-scroll-movement",
        img_before,
        img_after,
        after_path or before_path,
        client.dry_run,
    )

    scroll_gfx_text = client.shell("dumpsys", "gfxinfo", APP_PACKAGE, timeout=20)
    scroll_stats = parse_gfxinfo(scroll_gfx_text)
    janky_pct = scroll_stats.get("janky_percent")
    p95 = scroll_stats.get("p95_ms")

    jank_pass = janky_pct is not None and janky_pct <= max_jank_pct
    _record(
        results,
        9,
        "channels-large-scroll-jank",
        jank_pass,
        f"janky_percent={janky_pct}% (max {max_jank_pct}%) [{tier}]"
        if janky_pct is not None
        else "Failed to parse janky_percent",
    )

    p95_pass = p95 is not None and p95 <= max_p95_ms
    _record(
        results,
        9,
        "channels-large-scroll-p95",
        p95_pass,
        f"p95_ms={p95}ms (max {max_p95_ms}ms) [{tier}]"
        if p95 is not None
        else "Failed to parse p95_ms",
    )

    scroll_mem = parse_meminfo(client.shell("dumpsys", "meminfo", APP_PACKAGE, timeout=20))
    scroll_pss = scroll_mem["total_pss_mb"]
    scroll_gfx = scroll_mem["graphics_mb"]
    scroll_gfx_ok = scroll_pss > 0.0 and 0.0 <= scroll_gfx <= max_gfx_ceiling
    _record(
        results,
        9,
        "channels-large-scroll-graphics-ceiling",
        scroll_gfx_ok,
        f"graphics={scroll_gfx}MB <= ceiling={max_gfx_ceiling}MB (total_pss={scroll_pss}MB) [{tier}]"
        if scroll_pss > 0.0
        else f"Failed to parse positive total_pss (got {scroll_pss}MB) [{tier}]",
    )

    # Part B: Channel-zap memory soak (logcat already cleared before Part A)
    pre_soak = parse_meminfo(client.shell("dumpsys", "meminfo", APP_PACKAGE, timeout=20))
    pre_pss = pre_soak["total_pss_mb"]

    client.key(KEY_CENTER, wait_s=2.0)  # Launch Player
    fg_stable = True
    for _ in range(zap_count):
        client.key(KEY_CHANNEL_UP, wait_s=1.5)
        if not client.foreground_is_app():
            fg_stable = False
            break

    # Exit Player (two-step Back + settle for unload/GC)
    client.key(KEY_BACK, wait_s=0.45)
    client.key(KEY_BACK, wait_s=0.6)
    time.sleep(2.0)
    if fg_stable:
        fg_stable = client.foreground_is_app()

    _record(
        results,
        9,
        "zap-soak-foreground-stable",
        fg_stable,
        f"zaps={zap_count}, foreground_stable={fg_stable}",
    )

    post_soak = parse_meminfo(client.shell("dumpsys", "meminfo", APP_PACKAGE, timeout=20))
    post_pss = post_soak["total_pss_mb"]
    post_gfx = post_soak["graphics_mb"]
    native_delta = round(post_soak["native_heap_mb"] - pre_soak["native_heap_mb"], 2)

    _record(
        results,
        9,
        "zap-soak-pss-ceiling",
        post_pss > 0.0 and post_pss <= max_pss_ceiling,
        f"post_pss={post_pss}MB <= ceiling={max_pss_ceiling}MB [{tier}]"
        if post_pss > 0.0
        else f"Failed to parse positive post_pss (got {post_pss}MB) [{tier}]",
    )
    _record(
        results,
        9,
        "zap-soak-graphics-ceiling",
        post_pss > 0.0 and 0.0 <= post_gfx <= max_gfx_ceiling,
        f"post_graphics={post_gfx}MB <= ceiling={max_gfx_ceiling}MB (post_pss={post_pss}MB) [{tier}]"
        if post_pss > 0.0
        else f"Failed to parse positive post_pss (got {post_pss}MB) [{tier}]",
    )
    native_ok = pre_pss > 0.0 and post_pss > 0.0 and native_delta <= max_native_growth
    _record(
        results,
        9,
        "zap-soak-native-heap-growth",
        native_ok,
        f"native_delta={native_delta}MB <= max={max_native_growth}MB "
        f"(pre={pre_soak['native_heap_mb']}MB -> post={post_soak['native_heap_mb']}MB) [{tier}]"
        if (pre_pss > 0.0 and post_pss > 0.0)
        else f"Invalid PSS for native delta (pre_pss={pre_pss}MB, post_pss={post_pss}MB) [{tier}]",
    )

    log_res = client.adb("logcat", "-d", "-v", "time", timeout=25)
    log_text = log_res.stdout or ""
    log_file = client.out_dir / "logcat_soak.txt"
    log_file.write_text(log_text, encoding="utf-8", errors="replace")
    issues = analyze_logcat(log_text)
    _record(
        results,
        9,
        "zap-soak-no-crashes",
        len(issues) == 0,
        "0 crashes/ANRs/JS errors" if not issues else f"{len(issues)} issue(s): {issues[0]}",
        artifact=log_file,
    )


def _poll_epg_sources_loaded(client: AdbClient, max_wait_s: float = 5.0) -> list[str]:
    """Polls until EPG Sources finishes loading, leaves the screen, or times out."""
    poll_start = time.monotonic()
    while True:
        texts_now = client.dump_texts()
        if parse_epg_source_count(texts_now) is not None:
            return texts_now
        if texts_now and not contains_any_text(texts_now, _EPG_SOURCES_OPENED_MARKERS):
            return texts_now
        if time.monotonic() - poll_start >= max_wait_s:
            return texts_now
        time.sleep(0.5)


def _poll_purge_completed(client: AdbClient, max_wait_s: float = 4.0) -> list[str]:
    """Polls while 'Purging...' or transient empty dumps occur until refreshed stats appear."""
    poll_start = time.monotonic()
    while True:
        texts_now = client.dump_texts()
        if texts_now and not contains_any_text(texts_now, ("Purging...",)):
            return texts_now
        if time.monotonic() - poll_start >= max_wait_s:
            return texts_now
        time.sleep(0.5)


def _evaluate_budget_bar(
    entry: dict[str, Any] | None,
    label: str,
    expected_ui_budget_mb: float,
    tier: str,
    ceiling_mb: float | None = None,
) -> tuple[bool, str]:
    """Evaluates an Inspector usage bar against ceiling_mb and expected UI budget."""
    limit_mb = expected_ui_budget_mb if ceiling_mb is None else ceiling_mb
    if entry is None:
        return False, f"Missing '{label}' bar in Inspector UI [{tier}]"
    used_raw = entry.get("used_mb")
    ui_budget_raw = entry.get("budget_mb")
    if (
        isinstance(used_raw, bool)
        or not isinstance(used_raw, (int, float))
        or isinstance(ui_budget_raw, bool)
        or not isinstance(ui_budget_raw, (int, float))
    ):
        return False, f"Invalid numeric values for '{label}' bar [{tier}]"
    used_mb = float(used_raw)
    ui_budget_mb = float(ui_budget_raw)
    if not math.isfinite(used_mb) or not math.isfinite(ui_budget_mb):
        return False, f"Non-finite values for '{label}' bar [{tier}]"
    budget_match = math.isclose(ui_budget_mb, expected_ui_budget_mb, abs_tol=0.1)
    passed = (0.0 <= used_mb <= limit_mb) and budget_match
    limit_label = "post_purge_max" if ceiling_mb is not None else "budget"
    detail = (
        f"{label}: {used_mb}MB <= {limit_label}={limit_mb}MB "
        f"(ui_budget={ui_budget_mb}MB) [{tier}]"
    )
    if not budget_match:
        detail += " [BUDGET MISMATCH]"
    return passed, detail


def _fail_phase_10_checks(
    results: list[CheckResult],
    check_names: tuple[str, ...],
    reason: str,
    artifact: Path | None = None,
) -> None:
    for check_name in check_names:
        _record(results, 10, check_name, False, reason, artifact=artifact)


def run_phase_10(
    client: AdbClient,
    results: list[CheckResult],
    budget: dict[str, Any] | None = None,
    epg_fixture_url: str | None = None,
) -> None:
    """Settings Memory & Cache Inspector: budgets, governor toggle, purge & retention."""
    safe_fixture_url: str | None = None
    fixture_is_lan = False
    masked_fixture_url: str | None = None
    if epg_fixture_url is not None:
        try:
            safe_fixture_url, fixture_is_lan = validate_epg_fixture_url(epg_fixture_url)
            masked_fixture_url = mask_url_for_display(safe_fixture_url)
        except ValueError as exc:
            _fail_phase_10_checks(results, _PHASE_10_CHECKS, str(exc))
            return

    if budget is None:
        budget = load_memory_budget()

    tier = detect_ram_tier(client, budget)
    sqlite_max_mb = get_subsystem_max_mb(budget, "iptvSqliteCatalog", tier, 15.0, 25.0)
    async_max_mb = _get_async_storage_max_mb(budget, tier)
    glide_disk_max_mb = get_subsystem_max_mb(budget, "glideDiskCache", tier, 40.0, 80.0)
    epg_sqlite_max_mb = get_subsystem_max_mb(
        budget,
        "iptvEpgSqlite",
        tier,
        DEFAULT_EPG_SQLITE_MAX_MB["lowRam"],
        DEFAULT_EPG_SQLITE_MAX_MB["standard"],
    )

    _open_sidebar_tab(client, steps_down=4)  # Settings
    for _ in range(12):
        client.key(KEY_UP, wait_s=0.12)

    if client.dry_run:
        for check_name in _PHASE_10_CHECKS:
            _record(results, 10, check_name, True, "[dry-run]")
        return

    client.out_dir.mkdir(parents=True, exist_ok=True)
    set_texts = client.dump_texts()
    if not _is_settings_screen(set_texts):
        _fail_phase_10_checks(
            results,
            _PHASE_10_CHECKS,
            "Skipped: Settings screen unconfirmed (refusing to send blind navigation keys)",
        )
        return

    pre_playlists = count_settings_playlists(set_texts)
    playlist_rows = max(1, pre_playlists)

    # Row 0: theme, Row 1: add-playlist, Rows 2..2+playlist_rows-1: playlists (or restore-demo),
    # next: update-settings, about, memory-inspector (4+playlist_rows), epg-sources (5+playlist_rows).
    for _ in range(5 + playlist_rows):
        client.key(KEY_DOWN, wait_s=0.2)
    client.key(KEY_CENTER, wait_s=0.8)
    epg_pre_texts = _poll_epg_sources_loaded(client)
    epg_pre_opened = contains_any_text(epg_pre_texts, _EPG_SOURCES_OPENED_MARKERS)
    pre_epg_sources = parse_epg_source_count(epg_pre_texts) if epg_pre_opened else None

    if epg_pre_opened:
        client.key(KEY_BACK, wait_s=0.45)
        if not client.foreground_is_app():
            _fail_phase_10_checks(
                results,
                _PHASE_10_CHECKS,
                "Skipped: app left foreground returning from EPG Sources",
            )
            return
        client.key(KEY_UP, wait_s=0.2)
        client.key(KEY_CENTER, wait_s=0.8)
    elif _is_settings_screen(epg_pre_texts):
        client.key(KEY_UP, wait_s=0.2)
        client.key(KEY_CENTER, wait_s=0.8)
    else:
        _fail_phase_10_checks(
            results,
            _PHASE_10_CHECKS,
            "Skipped: EPG Sources screen unconfirmed (refusing to send blind navigation keys)",
        )
        return

    def _poll_inspector_loaded(max_wait_s: float = 6.0) -> list[str]:
        poll_start = time.monotonic()
        texts_now: list[str] = []
        while True:
            texts_now = client.dump_texts()
            if contains_any_text(texts_now, ("Budget vs. Live Usage",)):
                return texts_now
            still_loading = contains_any_text(texts_now, ("Reading memory snapshot",))
            if not still_loading and not contains_any_text(
                texts_now, ("Memory & Cache Inspector",)
            ):
                return texts_now
            if time.monotonic() - poll_start >= max_wait_s:
                return texts_now
            time.sleep(0.6)

    insp_texts = _poll_inspector_loaded()
    if not contains_any_text(insp_texts, ("Memory & Cache Inspector",)):
        # 1-row recovery in case Settings row count differed by 1
        client.key(KEY_BACK, wait_s=0.45)
        client.key(KEY_DOWN, wait_s=0.25)
        client.key(KEY_CENTER, wait_s=0.8)
        insp_texts = _poll_inspector_loaded()

    insp_path, img_enforce = client.capture_screen("p10_memory_inspector")
    opened = contains_any_text(
        insp_texts, ("Memory & Cache Inspector",)
    ) and contains_any_text(insp_texts, ("Budget vs. Live Usage",))
    parsed_top = parse_memory_inspector_texts(insp_texts)
    _record(
        results,
        10,
        "inspector-opened",
        opened,
        f"opened={opened}, tier={parsed_top['pressure_tier']}, "
        f"events={parsed_top['telemetry_events']}, parsed_bars={len(parsed_top['subsystems'])}",
        artifact=insp_path,
    )

    budget_checks = (
        ("inspector-sqlite-catalog-budget", "IPTV SQLite Catalog", sqlite_max_mb),
        ("inspector-asyncstorage-budget", "AsyncStorage Preferences", async_max_mb),
        ("inspector-glide-disk-budget", "Glide Disk Cache", glide_disk_max_mb),
        ("inspector-epg-sqlite-budget", "IPTV EPG SQLite", epg_sqlite_max_mb),
    )

    # Fail closed before dispatching any mutating D-pad sequences if Inspector did not open
    if not opened:
        skip_reason = "Skipped: Memory & Cache Inspector did not open (refusing to send mutating keys)"
        _fail_phase_10_checks(results, _PHASE_10_CHECKS[1:], skip_reason, artifact=insp_path)
        return

    # Governor mode toggle on Row 0 (top): ENFORCE(0) -> OBSERVE(1) -> OFF(2) -> restore ENFORCE(0)
    client.key(KEY_RIGHT, wait_s=0.25)
    client.key(KEY_CENTER, wait_s=0.5)  # OBSERVE
    obs_path, img_observe = client.capture_screen("p10_gov_observe")
    client.key(KEY_RIGHT, wait_s=0.25)
    client.key(KEY_CENTER, wait_s=0.5)  # OFF
    off_path, img_off = client.capture_screen("p10_gov_off")
    client.key(KEY_LEFT, wait_s=0.25)
    client.key(KEY_LEFT, wait_s=0.25)
    client.key(KEY_CENTER, wait_s=0.45)  # Restore ENFORCE
    gov_texts = client.dump_texts()
    in_app_gov = client.foreground_is_app()
    heading_ok = contains_any_text(gov_texts, ("TvMemoryGovernor Mode",))
    if img_enforce is not None and img_observe is not None and img_off is not None:
        moved_obs, stats_obs = compare_focus_movement(img_enforce, img_observe)
        moved_off, stats_off = compare_focus_movement(img_observe, img_off)
        visual_ok = moved_obs and moved_off
        gov_detail = (
            f"in_app={in_app_gov}, heading={heading_ok}, "
            f"obs_diff={stats_obs['diff_ratio']}, off_diff={stats_off['diff_ratio']}"
        )
    else:
        visual_ok = False
        gov_detail = (
            f"in_app={in_app_gov}, heading={heading_ok}, "
            "failed to decode governor mode screenshots"
        )
    gov_ok = in_app_gov and heading_ok and visual_ok
    _record(
        results,
        10,
        "inspector-governor-mode-toggle",
        gov_ok,
        gov_detail,
        artifact=off_path or obs_path or insp_path,
    )

    # Fail closed before dispatching Row 1 scroll or Purge All Caches if app left foreground
    if not in_app_gov:
        skip_reason = "Skipped: app no longer in foreground after governor toggle (refusing to send mutating keys)"
        remaining_after_gov = tuple(
            name for name in _PHASE_10_CHECKS if name not in ("inspector-opened", "inspector-governor-mode-toggle")
        )
        _fail_phase_10_checks(results, remaining_after_gov, skip_reason, artifact=insp_path)
        return

    # Move down to Row 1 (scrolls bottom bars & Action row into view on 960x540dp TV)
    client.key(KEY_DOWN, wait_s=0.5)
    scrolled_texts = client.dump_texts()
    # Parse each UI dump separately to prevent cross-dump lookahead misattribution
    parsed_scrolled = parse_memory_inspector_texts(scrolled_texts)
    parsed_sub = {**parsed_top["subsystems"], **parsed_scrolled["subsystems"]}
    for check_name, label, max_mb in budget_checks:
        passed, detail = _evaluate_budget_bar(parsed_sub.get(label), label, max_mb, tier)
        _record(results, 10, check_name, passed, detail, artifact=insp_path)

    # Purge All Caches: already on Row 1, Col 0 -> TVConfirmModal defaults Cancel(0) -> Right(1) -> Confirm
    client.key(KEY_CENTER, wait_s=0.5)
    client.key(KEY_RIGHT, wait_s=0.25)
    client.key(KEY_CENTER, wait_s=1.8)
    post_purge_texts = _poll_purge_completed(client)
    purge_path, _ = client.capture_screen("p10_after_purge", decode=False)
    post_parsed = parse_memory_inspector_texts(post_purge_texts)
    still_purging = contains_any_text(post_purge_texts, ("Purging...",))
    purge_ok = contains_any_text(post_purge_texts, ("Purged successfully",)) and not still_purging
    freed = post_parsed["purge_freed_mb"]
    _record(
        results,
        10,
        "inspector-purge-all-caches",
        purge_ok,
        f"purged={purge_ok}, still_purging={still_purging}, freed_mb={freed}",
        artifact=purge_path,
    )

    if still_purging:
        _record(
            results,
            10,
            "inspector-epg-sqlite-post-purge",
            False,
            f"Purge still in progress after polling timeout [{tier}]",
            artifact=purge_path,
        )
    else:
        epg_post_ok, epg_post_detail = _evaluate_budget_bar(
            post_parsed["subsystems"].get("IPTV EPG SQLite"),
            "IPTV EPG SQLite",
            epg_sqlite_max_mb,
            tier,
            ceiling_mb=POST_PURGE_EPG_MAX_MB,
        )
        _record(
            results,
            10,
            "inspector-epg-sqlite-post-purge",
            epg_post_ok,
            epg_post_detail,
            artifact=purge_path,
        )

    # Return to Settings
    client.key(KEY_BACK, wait_s=0.6)
    back_ok = client.foreground_is_app()
    _record(
        results,
        10,
        "inspector-back-to-settings",
        back_ok,
        f"foreground_is_app={back_ok}",
    )
    if not back_ok:
        _fail_phase_10_checks(
            results,
            ("inspector-post-purge-playlists-retained", "inspector-post-purge-epg-sources-retained"),
            "Skipped: app no longer in foreground after leaving Inspector",
        )
        return

    # Post-purge EPG Sources retention check (1 row below memory-inspector)
    client.key(KEY_DOWN, wait_s=0.25)
    client.key(KEY_CENTER, wait_s=0.8)
    epg_post_texts = _poll_epg_sources_loaded(client)
    epg_post_opened = contains_any_text(epg_post_texts, _EPG_SOURCES_OPENED_MARKERS)
    post_epg_sources = parse_epg_source_count(epg_post_texts) if epg_post_opened else None
    epg_retained = (
        pre_epg_sources is not None
        and post_epg_sources is not None
        and post_epg_sources >= pre_epg_sources
    )
    epg_detail = f"epg_sources pre={pre_epg_sources} -> post={post_epg_sources}"
    if safe_fixture_url is not None:
        fixture_ok = (
            pre_epg_sources is not None
            and pre_epg_sources >= 1
            and post_epg_sources is not None
            and post_epg_sources >= 1
        )
        epg_retained = epg_retained and fixture_ok
        epg_detail += f", fixture={masked_fixture_url}, lan={fixture_is_lan}, fixture_ok={fixture_ok}"
    _record(
        results,
        10,
        "inspector-post-purge-epg-sources-retained",
        epg_retained,
        epg_detail,
    )

    # Return to Settings top before counting playlists (Settings ScrollView stays scrolled down)
    if epg_post_opened:
        client.key(KEY_BACK, wait_s=0.45)
        if not client.foreground_is_app():
            _record(
                results,
                10,
                "inspector-post-purge-playlists-retained",
                False,
                "Skipped: app left foreground returning from post-purge EPG Sources",
            )
            return
    elif not _is_settings_screen(epg_post_texts):
        _record(
            results,
            10,
            "inspector-post-purge-playlists-retained",
            False,
            "Skipped: post-purge screen unconfirmed (refusing to send scroll keys)",
        )
        return

    for _ in range(12):
        client.key(KEY_UP, wait_s=0.12)
    post_set_texts = client.dump_texts()
    post_settings_ok = _is_settings_screen(post_set_texts)
    post_playlists = count_settings_playlists(post_set_texts) if post_settings_ok else None
    playlists_retained = post_playlists is not None and post_playlists >= pre_playlists
    _record(
        results,
        10,
        "inspector-post-purge-playlists-retained",
        playlists_retained,
        f"playlists pre={pre_playlists} -> post={post_playlists}, settings_ok={post_settings_ok}",
    )


# ---------------------------------------------------------------------------
# Report writer & CLI entry point
# ---------------------------------------------------------------------------


def write_reports(
    out_dir: Path,
    serial: str,
    phases: list[int],
    results: list[CheckResult],
    dry_run: bool,
) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    passed = sum(1 for r in results if r.passed and not r.warning)
    warnings = sum(1 for r in results if r.warning)
    failed = sum(1 for r in results if not r.passed)
    payload = {
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
        "serial": serial,
        "dry_run": dry_run,
        "phases": phases,
        "summary": {
            "total": len(results),
            "passed": passed,
            "warnings": warnings,
            "failed": failed,
        },
        "checks": [dataclasses.asdict(r) for r in results],
    }
    json_path = out_dir / "report.json"
    json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    lines = [
        "# DoggyTV Fire TV E2E Report",
        "",
        f"- **Device:** `{serial}`",
        f"- **Mode:** `{'dry-run' if dry_run else 'live'}`",
        f"- **Phases:** `{','.join(str(p) for p in phases)}`",
        f"- **Summary:** **{passed} passed**, **{warnings} warnings**, **{failed} failed** (of {len(results)})",
        "",
        "| Phase | Check | Status | Detail |",
        "| :---: | :--- | :---: | :--- |",
    ]
    for r in results:
        status = "WARN" if r.warning else ("PASS" if r.passed else "FAIL")
        detail = r.detail.replace("|", "\\|").replace("\n", " ")[:180]
        lines.append(f"| {r.phase} | `{r.name}` | **{status}** | {detail} |")
    md_path = out_dir / "report.md"
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return json_path, md_path


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="DoggyTV Amazon Fire TV E2E Verification Harness (pure Python stdlib)."
    )
    parser.add_argument("--ip", help="Fire TV IP or host (optionally host:port).")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="ADB TCP port (default: 5555).")
    parser.add_argument("--apk", default=str(DEFAULT_APK), help="Path to release APK.")
    parser.add_argument("--build", action="store_true", help="Build release APK via Gradle before testing.")
    parser.add_argument("--install", action="store_true", help="Install APK via adb install -r.")
    parser.add_argument("--clean", action="store_true", help="Run pm clear before launching Phase 1.")
    parser.add_argument(
        "--manifest-only",
        action="store_true",
        help="Run offline AndroidManifest/merger-report audit only.",
    )
    parser.add_argument(
        "--phases",
        default="0,1,2,3,4,5,6,7,8,9,10",
        help="Comma-separated phase numbers 0..10 (default: 0,1,2,3,4,5,6,7,8,9,10).",
    )
    parser.add_argument(
        "--zap-count",
        type=int,
        default=DEFAULT_ZAP_COUNT,
        help=f"Number of channel zaps in Phase 9 soak test (1..30, default: {DEFAULT_ZAP_COUNT}).",
    )
    parser.add_argument(
        "--scroll-steps",
        type=int,
        default=DEFAULT_SCROLL_STEPS,
        help=f"Number of scroll-down steps in Phase 9 large-list test (5..100, default: {DEFAULT_SCROLL_STEPS}).",
    )
    parser.add_argument("--out-dir", help="Directory for screenshots, logs, and reports.")
    parser.add_argument("--adb", help="Explicit path to adb binary.")
    parser.add_argument(
        "--android-cli",
        help="Opt-in path to android CLI binary for layout dumps (default uses adb uiautomator dump to avoid API 28 UiAutomationService collisions).",
    )
    parser.add_argument(
        "--epg-fixture-url",
        help=(
            "Opt-in pre-provisioned XMLTV/GZ fixture URL verified to retain >= 1 EPG source "
            "across Phase 10 Purge All Caches (validated and masked in reports)."
        ),
    )
    parser.add_argument("--dry-run", action="store_true", help="Plan checks without touching a device.")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    repo_root = Path(__file__).resolve().parent.parent

    if args.manifest_only:
        results = audit_manifest(
            manifest_path=repo_root / MANIFEST_PATH,
            merged_report_path=repo_root / MERGED_MANIFEST_REPORT_PATH,
        )
        for item in results:
            tag = "WARN" if item.warning else ("PASS" if item.passed else "FAIL")
            print(f"[P0][{tag}] {item.name}: {item.detail}")
        failed = sum(1 for r in results if not r.passed)
        print(f"Manifest audit complete: {len(results) - failed}/{len(results)} passed, {failed} failed.")
        return 1 if failed else 0

    if not args.ip:
        parser.error("--ip is required unless --manifest-only is specified")

    epg_fixture_url: str | None = None
    try:
        host, port = validate_ip_and_port(args.ip, args.port)
        phases = parse_phases(args.phases)
        zap_count = validate_int_range("--zap-count", args.zap_count, 1, 30)
        scroll_steps = validate_int_range("--scroll-steps", args.scroll_steps, 5, 100)
        if args.epg_fixture_url is not None:
            epg_fixture_url, _fixture_is_lan = validate_epg_fixture_url(args.epg_fixture_url)
    except ValueError as exc:
        parser.error(str(exc))
    serial = format_adb_serial(host, port)

    adb_bin = find_adb(args.adb)
    if not adb_bin:
        if args.dry_run:
            adb_bin = "adb"
        else:
            print("ERROR: adb not found. Pass --adb <path> or install Android platform-tools.", file=sys.stderr)
            return 2

    android_cli = find_android_cli(args.android_cli) if args.android_cli else None
    ts = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    out_dir = Path(args.out_dir) if args.out_dir else (repo_root / "e2e-artifacts" / ts)

    client = AdbClient(
        adb_bin=adb_bin,
        serial=serial,
        out_dir=out_dir,
        android_cli=android_cli,
        dry_run=args.dry_run,
    )
    results: list[CheckResult] = []

    if 0 in phases:
        if not run_phase_0(client, args, repo_root, results):
            json_path, md_path = write_reports(out_dir, serial, phases, results, args.dry_run)
            print(f"Reports written: {json_path} | {md_path}")
            return 1

    budget = load_memory_budget()

    phase_runners = {
        1: run_phase_1,
        2: lambda c, r: run_phase_2(c, r, budget=budget),
        3: run_phase_3,
        4: run_phase_4,
        5: run_phase_5,
        6: run_phase_6,
        7: lambda c, r: run_phase_7(c, r, budget=budget),
        8: lambda c, r: run_phase_8(
            c, r, budget=budget, upgrade_mode=(not args.clean and args.install)
        ),
        9: lambda c, r: run_phase_9(
            c, r, budget=budget, scroll_steps=scroll_steps, zap_count=zap_count
        ),
        10: lambda c, r: run_phase_10(c, r, budget=budget, epg_fixture_url=epg_fixture_url),
    }
    for phase in phases:
        if phase in phase_runners:
            phase_runners[phase](client, results)

    json_path, md_path = write_reports(out_dir, serial, phases, results, args.dry_run)
    failed = sum(1 for r in results if not r.passed)
    print(f"\nReports written:\n  - {json_path}\n  - {md_path}")
    print(f"Overall: {len(results) - failed}/{len(results)} passed, {failed} failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
