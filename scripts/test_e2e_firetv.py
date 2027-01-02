#!/usr/bin/env python3
"""Unit tests for scripts/e2e_firetv.py (pure Python stdlib unittest)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import e2e_firetv as e2e


def _chunk(ctype: bytes, payload: bytes) -> bytes:
    crc = zlib.crc32(ctype + payload) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + ctype + payload + struct.pack(">I", crc)


def _make_png(
    width: int,
    height: int,
    rows: list[list[tuple[int, ...]]],
    color_type: int = 6,
    filters: list[int] | None = None,
) -> bytes:
    """Encodes a synthetic 8-bit RGB (2) or RGBA (6) PNG using requested filter per row."""
    bpp = 4 if color_type == 6 else 3
    raw_rows: list[bytes] = []
    prev_row = bytearray(width * bpp)
    for y in range(height):
        flt = filters[y] if filters else 0
        cur = bytearray()
        for px in rows[y]:
            cur.extend(px[:bpp])
        filtered = bytearray([flt])
        for x in range(width * bpp):
            val = cur[x]
            left = cur[x - bpp] if x >= bpp else 0
            up = prev_row[x]
            up_left = prev_row[x - bpp] if x >= bpp else 0
            if flt == 0:
                filtered.append(val)
            elif flt == 1:
                filtered.append((val - left) & 0xFF)
            elif flt == 2:
                filtered.append((val - up) & 0xFF)
            elif flt == 3:
                filtered.append((val - ((left + up) >> 1)) & 0xFF)
            elif flt == 4:
                filtered.append((val - e2e._paeth_predictor(left, up, up_left)) & 0xFF)
        raw_rows.append(bytes(filtered))
        prev_row = cur

    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    idat = zlib.compress(b"".join(raw_rows))
    return e2e.PNG_SIGNATURE + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


def _solid_rows(
    width: int, height: int, color: tuple[int, ...]
) -> list[list[tuple[int, ...]]]:
    return [[color for _ in range(width)] for _ in range(height)]


def _gold_box_png(width: int, height: int, x0: int, y0: int) -> bytes:
    rows = _solid_rows(width, height, (18, 19, 28, 255))
    for y in range(y0, y0 + 3):
        for x in range(x0, x0 + 3):
            rows[y][x] = (255, 179, 56, 255)
    return _make_png(width, height, rows)


class PngVisualOracleTests(unittest.TestCase):
    def test_decode_png_all_filter_types_rgba_and_rgb(self) -> None:
        rows_rgba = [
            [(18, 19, 28, 255), (255, 179, 56, 255), (100, 120, 140, 255)],
            [(10, 20, 30, 255), (200, 100, 50, 255), (15, 25, 35, 255)],
            [(240, 240, 240, 255), (20, 30, 40, 255), (255, 179, 56, 255)],
            [(0, 0, 0, 255), (128, 64, 32, 255), (60, 70, 80, 255)],
            [(11, 22, 33, 255), (44, 55, 66, 255), (77, 88, 99, 255)],
        ]
        # Test starting with each filter type on row 0 as well as subsequent rows
        for row0_flt in (0, 1, 2, 3, 4):
            png_bytes = _make_png(
                3, 5, rows_rgba, color_type=6, filters=[row0_flt, 1, 2, 3, 4]
            )
            img = e2e.decode_png(png_bytes)
            self.assertEqual((img.width, img.height, img.channels), (3, 5, 4))
            for y in range(5):
                for x in range(3):
                    idx = (y * 3 + x) * 4
                    self.assertEqual(tuple(img.pixels[idx : idx + 4]), rows_rgba[y][x])

        rows_rgb = [[(18, 19, 28), (255, 179, 56)], [(25, 30, 40), (10, 20, 30)]]
        rgb_img = e2e.decode_png(_make_png(2, 2, rows_rgb, color_type=2, filters=[1, 4]))
        self.assertEqual(rgb_img.channels, 3)
        self.assertEqual(tuple(rgb_img.pixels[3:6]), (255, 179, 56))

    def test_decode_png_error_paths(self) -> None:
        with self.assertRaisesRegex(ValueError, "signature"):
            e2e.decode_png(b"not-a-png")

        # 0x0 dimensions rejected
        zero_ihdr = struct.pack(">IIBBBBB", 0, 0, 8, 6, 0, 0, 0)
        zero_png = e2e.PNG_SIGNATURE + _chunk(b"IHDR", zero_ihdr) + _chunk(b"IEND", b"")
        with self.assertRaisesRegex(ValueError, "dimensions"):
            e2e.decode_png(zero_png)

        # IDAT before IHDR rejected
        idat_first = e2e.PNG_SIGNATURE + _chunk(b"IDAT", zlib.compress(b"x")) + _chunk(b"IEND", b"")
        with self.assertRaisesRegex(ValueError, "before IHDR"):
            e2e.decode_png(idat_first)

        # Corrupt IDAT raises ValueError (not raw zlib.error)
        ihdr = struct.pack(">IIBBBBB", 2, 2, 8, 6, 0, 0, 0)
        bad_idat = (
            e2e.PNG_SIGNATURE
            + _chunk(b"IHDR", ihdr)
            + _chunk(b"IDAT", b"not-valid-zlib")
            + _chunk(b"IEND", b"")
        )
        with self.assertRaisesRegex(ValueError, "Corrupt PNG"):
            e2e.decode_png(bad_idat)

        # Missing IEND rejected
        no_iend = e2e.PNG_SIGNATURE + _chunk(b"IHDR", ihdr)
        with self.assertRaisesRegex(ValueError, "Missing IEND"):
            e2e.decode_png(no_iend)

        # Bad CRC rejected
        good = _gold_box_png(10, 10, 1, 1)
        bad_crc = good[:-1] + bytes([good[-1] ^ 0xFF])
        with self.assertRaisesRegex(ValueError, "CRC"):
            e2e.decode_png(bad_crc)

        # Unsupported bit depth / interlace / color type / filter
        bad_depth = (
            e2e.PNG_SIGNATURE
            + _chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 16, 6, 0, 0, 0))
            + _chunk(b"IEND", b"")
        )
        with self.assertRaisesRegex(ValueError, "bit depth"):
            e2e.decode_png(bad_depth)

        bad_interlace = (
            e2e.PNG_SIGNATURE
            + _chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 6, 0, 0, 1))
            + _chunk(b"IEND", b"")
        )
        with self.assertRaisesRegex(ValueError, "Interlaced"):
            e2e.decode_png(bad_interlace)

        bad_color = (
            e2e.PNG_SIGNATURE
            + _chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 0, 0, 0, 0))
            + _chunk(b"IEND", b"")
        )
        with self.assertRaisesRegex(ValueError, "color type"):
            e2e.decode_png(bad_color)

        bad_flt = (
            e2e.PNG_SIGNATURE
            + _chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
            + _chunk(b"IDAT", zlib.compress(bytes([9, 0, 0, 0, 255])))
            + _chunk(b"IEND", b"")
        )
        with self.assertRaisesRegex(ValueError, "filter type"):
            e2e.decode_png(bad_flt)

    def test_luminance_gold_stats_and_focus_movement(self) -> None:
        dark = e2e.decode_png(_make_png(40, 20, _solid_rows(40, 20, (18, 19, 28, 255))))
        bright = e2e.decode_png(_make_png(40, 20, _solid_rows(40, 20, (245, 245, 245, 255))))
        self.assertTrue(dark.is_mostly_dark())
        self.assertFalse(bright.is_mostly_dark())

        img_a = e2e.decode_png(_gold_box_png(40, 20, 2, 2))
        img_b = e2e.decode_png(_gold_box_png(40, 20, 25, 10))
        cnt_a, cent_a = img_a.gold_pixel_stats()
        self.assertEqual(cnt_a, 9)
        self.assertIsNotNone(cent_a)

        moved, stats = e2e.compare_focus_movement(img_a, img_b)
        self.assertTrue(moved)
        self.assertGreater(stats["centroid_shift_px"], 20.0)

        same, same_stats = e2e.compare_focus_movement(img_a, img_a)
        self.assertFalse(same)
        self.assertEqual(same_stats["diff_ratio"], 0.0)
        self.assertEqual(img_a.diff_ratio(e2e.decode_png(_gold_box_png(20, 20, 2, 2))), 1.0)


class LayoutAndLogOracleTests(unittest.TestCase):
    def test_extract_texts_from_layout_json(self) -> None:
        raw = json.dumps(
            {
                "root": {
                    "text": "Home",
                    "children": [
                        {"contentDescription": "Add Playlist"},
                        {"text": "Featured Channels", "nodes": [{"hint": "Search channels..."}]},
                    ],
                }
            }
        )
        texts = e2e.extract_texts_from_layout_json(raw)
        self.assertEqual(texts, ["Home", "Add Playlist", "Featured Channels", "Search channels..."])

    def test_extract_texts_from_uiautomator_xml(self) -> None:
        raw = (
            "UI hierchary dumped to: /sdcard/doggytv_e2e.xml\n"
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<hierarchy rotation="0">'
            '<node text="Channels" content-desc="" />'
            '<node text="" content-desc="Rename Sports" />'
            "</hierarchy>"
        )
        texts = e2e.extract_texts_from_uiautomator_xml(raw)
        self.assertEqual(texts, ["Channels", "Rename Sports"])
        self.assertTrue(e2e.contains_any_text(texts, ("rename sports",)))
        self.assertFalse(e2e.contains_any_text(texts, ("missing",)))
        self.assertEqual(e2e.extract_texts_from_uiautomator_xml("no xml here"), [])

    def test_analyze_logcat_and_parse_gfxinfo(self) -> None:
        clean = "12-26 10:00:00.000 I/ActivityManager: Start proc com.ashuchan.doggytv\n"
        self.assertEqual(e2e.analyze_logcat(clean), [])

        dirty = "\n".join(
            [
                "E/AndroidRuntime: FATAL EXCEPTION: main",
                "E/ActivityManager: ANR in com.ashuchan.doggytv",
                "E/ReactNativeJS: Unhandled JS Exception: boom",
            ]
        )
        self.assertEqual(len(e2e.analyze_logcat(dirty)), 3)

        gfx = "Total frames rendered: 240\nJanky frames: 12 (5.00%)\n"
        self.assertEqual(
            e2e.parse_gfxinfo(gfx),
            {"total_frames": 240, "janky_frames": 12, "janky_percent": 5.0, "p95_ms": None},
        )
        self.assertEqual(
            e2e.parse_gfxinfo("no frame data"),
            {"total_frames": None, "janky_frames": None, "janky_percent": None, "p95_ms": None},
        )


class ManifestAndValidationTests(unittest.TestCase):
    def test_audit_manifest_repo_and_failures(self) -> None:
        repo_root = Path(__file__).resolve().parent.parent
        repo_res = e2e.audit_manifest(
            manifest_path=repo_root / e2e.MANIFEST_PATH,
            merged_report_path=None,
        )
        self.assertTrue(all(r.passed for r in repo_res), msg=str(repo_res))

        missing_res = e2e.audit_manifest(Path(repo_root / "does-not-exist.xml"), None)
        self.assertFalse(missing_res[0].passed)

        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "AndroidManifest.xml"
            bad.write_text(
                """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
                  <uses-permission android:name="android.permission.RECORD_AUDIO"/>
                  <application android:allowBackup="true" android:usesCleartextTraffic="true">
                    <activity android:name=".MainActivity"/>
                  </application>
                </manifest>""",
                encoding="utf-8",
            )
            # Genuine ADDED forbidden permission fails
            report = Path(tmp) / "manifest-merger-release-report.txt"
            report.write_text(
                "uses-permission#android.permission.ACCESS_FINE_LOCATION\nADDED from [lib]\n",
                encoding="utf-8",
            )
            res_map = {r.name: r for r in e2e.audit_manifest(bad, report)}
            self.assertFalse(res_map["manifest-internet-permission"].passed)
            self.assertFalse(res_map["manifest-network-state-permission"].passed)
            self.assertFalse(res_map["manifest-no-forbidden-permissions"].passed)
            self.assertFalse(res_map["manifest-allow-backup-false"].passed)
            self.assertFalse(res_map["manifest-network-security-config"].passed)
            self.assertFalse(res_map["manifest-tv-banner"].passed)
            self.assertFalse(res_map["manifest-leanback-launcher"].passed)
            self.assertTrue(res_map["manifest-no-jiotv-scheme"].passed)
            self.assertFalse(res_map["manifest-merged-release-report"].passed)

            # Reject jiotv intent-filter scheme and user trust anchors in network_security_config
            jiotv_scheme = Path(tmp) / "jiotv-scheme.xml"
            jiotv_scheme.write_text(
                """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
                  <uses-permission android:name="android.permission.INTERNET"/>
                  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
                  <application android:allowBackup="false" android:banner="@drawable/tv_banner"
                               android:networkSecurityConfig="@xml/network_security_config">
                    <activity android:name=".MainActivity">
                      <intent-filter>
                        <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>
                        <data android:scheme="jiotv"/>
                      </intent-filter>
                    </activity>
                  </application>
                </manifest>""",
                encoding="utf-8",
            )
            nsc_dir = Path(tmp) / "res" / "xml"
            nsc_dir.mkdir(parents=True, exist_ok=True)
            (nsc_dir / "network_security_config.xml").write_text(
                '<network-security-config><base-config><trust-anchors><certificates src="user"/></trust-anchors></base-config></network-security-config>',
                encoding="utf-8",
            )
            js_map = {r.name: r for r in e2e.audit_manifest(jiotv_scheme, None)}
            self.assertTrue(js_map["manifest-network-state-permission"].passed)
            self.assertTrue(js_map["manifest-network-security-config"].passed)
            self.assertFalse(js_map["network-security-config-policy"].passed)
            self.assertFalse(js_map["manifest-no-jiotv-scheme"].passed)

            # Missing network_security_config.xml must fail closed
            missing_nsc_dir = Path(tmp) / "missing_nsc"
            missing_nsc_dir.mkdir(parents=True, exist_ok=True)
            missing_nsc_manifest = missing_nsc_dir / "AndroidManifest.xml"
            missing_nsc_manifest.write_text(
                jiotv_scheme.read_text(encoding="utf-8"), encoding="utf-8"
            )
            mn_map = {r.name: r for r in e2e.audit_manifest(missing_nsc_manifest, None)}
            self.assertFalse(mn_map["network-security-config-policy"].passed)
            self.assertIn("Missing network security config", mn_map["network-security-config-policy"].detail)

            # Malformed XML must fail closed
            (nsc_dir / "network_security_config.xml").write_text(
                "<network-security-config><broken>", encoding="utf-8"
            )
            bad_xml_map = {r.name: r for r in e2e.audit_manifest(jiotv_scheme, None)}
            self.assertFalse(bad_xml_map["network-security-config-policy"].passed)
            self.assertIn("Malformed", bad_xml_map["network-security-config-policy"].detail)

            # Misleading comment + separate domain-config with cleartextTrafficPermitted="true" for jio.com MUST fail
            (nsc_dir / "network_security_config.xml").write_text(
                """<network-security-config>
                  <!-- cleartextTrafficPermitted="false" jio.com -->
                  <domain-config cleartextTrafficPermitted="false">
                    <domain includeSubdomains="true">other.example</domain>
                    <trust-anchors><certificates src="system"/></trust-anchors>
                  </domain-config>
                  <domain-config cleartextTrafficPermitted="true">
                    <domain includeSubdomains="true">jio.com</domain>
                    <trust-anchors><certificates src="system"/></trust-anchors>
                  </domain-config>
                </network-security-config>""",
                encoding="utf-8",
            )
            bypass_map = {r.name: r for r in e2e.audit_manifest(jiotv_scheme, None)}
            self.assertFalse(bypass_map["network-security-config-policy"].passed)
            self.assertIn("conflicting jio.com", bypass_map["network-security-config-policy"].detail)

            # Missing includeSubdomains="true" or single-quoted src='user' MUST fail
            (nsc_dir / "network_security_config.xml").write_text(
                """<network-security-config>
                  <domain-config cleartextTrafficPermitted="false">
                    <domain>jio.com</domain>
                    <trust-anchors><certificates src="system"/></trust-anchors>
                  </domain-config>
                </network-security-config>""",
                encoding="utf-8",
            )
            no_sub_map = {r.name: r for r in e2e.audit_manifest(jiotv_scheme, None)}
            self.assertFalse(no_sub_map["network-security-config-policy"].passed)

            (nsc_dir / "network_security_config.xml").write_text(
                """<network-security-config>
                  <base-config cleartextTrafficPermitted="true">
                    <trust-anchors><certificates src='user'/></trust-anchors>
                  </base-config>
                  <domain-config cleartextTrafficPermitted="false">
                    <domain includeSubdomains="true">jio.com</domain>
                    <trust-anchors><certificates src="system"/></trust-anchors>
                  </domain-config>
                </network-security-config>""",
                encoding="utf-8",
            )
            single_quote_map = {r.name: r for r in e2e.audit_manifest(jiotv_scheme, None)}
            self.assertFalse(single_quote_map["network-security-config-policy"].passed)
            self.assertIn("non-system certificates", single_quote_map["network-security-config-policy"].detail)

            # Valid XML with comment containing src="user" MUST pass (comments ignored by ElementTree)
            (nsc_dir / "network_security_config.xml").write_text(
                """<network-security-config>
                  <!-- Never allow src="user" trust anchors -->
                  <base-config cleartextTrafficPermitted="true">
                    <trust-anchors><certificates src="system"/></trust-anchors>
                  </base-config>
                  <domain-config cleartextTrafficPermitted="false">
                    <domain includeSubdomains="true">jio.com</domain>
                    <trust-anchors><certificates src="system"/></trust-anchors>
                  </domain-config>
                </network-security-config>""",
                encoding="utf-8",
            )
            valid_nsc_map = {r.name: r for r in e2e.audit_manifest(jiotv_scheme, None)}
            self.assertTrue(valid_nsc_map["network-security-config-policy"].passed)

            # Self tools:node="remove" entry followed by un-keyed `queries` block MUST NOT bleed
            bleed_check = Path(tmp) / "queries-bleed.txt"
            bleed_check.write_text(
                "uses-permission#android.permission.WRITE_EXTERNAL_STORAGE\r\n"
                "ADDED from C:\\app\\src\\main\\AndroidManifest.xml:10:3-95\r\n"
                "\ttools:node\r\n"
                "\t\tADDED from C:\\app\\src\\main\\AndroidManifest.xml:10:74-93\r\n"
                "queries\r\n"
                "MERGED from [:expo-web-browser] C:\\expo-web-browser\\AndroidManifest.xml:1:1\r\n",
                encoding="utf-8",
            )
            bc_map = {r.name: r for r in e2e.audit_manifest(bad, bleed_check)}
            self.assertTrue(bc_map["manifest-merged-release-report"].passed)

            # Maven AAR addition with tools:node MUST still fail
            maven_aar = Path(tmp) / "maven-aar.txt"
            maven_aar.write_text(
                "uses-permission#android.permission.CAMERA\n"
                "ADDED from [com.example:lib:1.0] lib/AndroidManifest.xml:5:1\n"
                "\ttools:node\n"
                "\t\tADDED from C:\\app\\src\\main\\AndroidManifest.xml:5:1\n",
                encoding="utf-8",
            )
            ma_map = {r.name: r for r in e2e.audit_manifest(bad, maven_aar)}
            self.assertFalse(ma_map["manifest-merged-release-report"].passed)

            # Self tools:node="remove" entry with no library addition MUST pass
            self_remove = Path(tmp) / "self-remove.txt"
            self_remove.write_text(
                "uses-permission#android.permission.RECORD_AUDIO\n"
                "ADDED from C:\\app\\src\\main\\AndroidManifest.xml:8:3-88\n"
                "\ttools:node\n"
                "\t\tADDED from C:\\app\\src\\main\\AndroidManifest.xml:8:67-86\n",
                encoding="utf-8",
            )
            sr_map = {r.name: r for r in e2e.audit_manifest(bad, self_remove)}
            self.assertTrue(sr_map["manifest-merged-release-report"].passed)

            # ADDED followed by REJECTED in the same block MUST pass (not false-positive!)
            added_then_rejected = Path(tmp) / "added-rejected.txt"
            added_then_rejected.write_text(
                "uses-permission#android.permission.ACCESS_FINE_LOCATION\n"
                "ADDED from [expo-location]\n"
                "REJECTED from [app]\n",
                encoding="utf-8",
            )
            ok_map = {r.name: r for r in e2e.audit_manifest(bad, added_then_rejected)}
            self.assertTrue(ok_map["manifest-merged-release-report"].passed)

            # Stale report (older mtime than manifest) emits WARN instead of false failure
            stale_mtime = bad.stat().st_mtime - 3600
            os.utime(report, (stale_mtime, stale_mtime))
            stale_map = {r.name: r for r in e2e.audit_manifest(bad, report)}
            self.assertTrue(stale_map["manifest-merged-release-report"].passed)
            self.assertTrue(stale_map["manifest-merged-release-report"].warning)

            # Missing merger report emits WARN
            absent_map = {r.name: r for r in e2e.audit_manifest(bad, Path(tmp) / "absent.txt")}
            self.assertTrue(absent_map["manifest-merged-release-report"].warning)

            # tools:node="remove" passes manifest-no-forbidden-permissions
            removed = Path(tmp) / "removed-perms.xml"
            removed.write_text(
                """<manifest xmlns:android="http://schemas.android.com/apk/res/android"
                             xmlns:tools="http://schemas.android.com/tools">
                  <uses-permission android:name="android.permission.INTERNET"/>
                  <uses-permission android:name="android.permission.CAMERA" tools:node="remove"/>
                  <application android:allowBackup="false" android:banner="@drawable/tv_banner">
                    <activity android:name=".MainActivity">
                      <intent-filter>
                        <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>
                      </intent-filter>
                    </activity>
                  </application>
                </manifest>""",
                encoding="utf-8",
            )
            rem_res = {r.name: r for r in e2e.audit_manifest(removed, None)}
            self.assertTrue(rem_res["manifest-no-forbidden-permissions"].passed)

            # Plain CAMERA permission (without tools:node="remove") MUST fail
            plain_cam = Path(tmp) / "plain-cam.xml"
            plain_cam.write_text(
                """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
                  <uses-permission android:name="android.permission.INTERNET"/>
                  <uses-permission android:name="android.permission.CAMERA"/>
                  <application android:allowBackup="false" android:banner="@drawable/tv_banner"/>
                </manifest>""",
                encoding="utf-8",
            )
            cam_res = {r.name: r for r in e2e.audit_manifest(plain_cam, None)}
            self.assertFalse(cam_res["manifest-no-forbidden-permissions"].passed)

    def test_validate_ip_port_serial_phases_and_input_text(self) -> None:
        self.assertEqual(e2e.validate_ip_and_port("192.168.1.50"), ("192.168.1.50", 5555))
        self.assertEqual(e2e.validate_ip_and_port("192.168.1.50:5556"), ("192.168.1.50", 5556))
        self.assertEqual(e2e.validate_ip_and_port("[::1]:5555"), ("::1", 5555))
        self.assertEqual(e2e.format_adb_serial("192.168.1.50", 5555), "192.168.1.50:5555")
        self.assertEqual(e2e.format_adb_serial("::1", 5555), "[::1]:5555")

        for bad_ip in ("", "bad host;rm", "192.168.1.50:99999", "host\n", "[::1", "[::1]extra"):
            with self.assertRaises(ValueError):
                e2e.validate_ip_and_port(bad_ip)

        self.assertEqual(e2e.sanitize_adb_input_text("  news  "), "%s%snews%s%s")
        for bad_text in ("", "bad$(whoami)", "news\n", "-flag"):
            with self.assertRaises(ValueError):
                e2e.sanitize_adb_input_text(bad_text)

        self.assertEqual(e2e.parse_phases("10,2,0,2,8"), [0, 2, 8, 10])
        for bad_phase in ("", "-1", "11", "abc"):
            with self.assertRaises(ValueError):
                e2e.parse_phases(bad_phase)

        self.assertEqual(e2e.validate_int_range("--zap-count", 10, 1, 30), 10)
        for bad_val in (0, 31, -5):
            with self.assertRaises(ValueError):
                e2e.validate_int_range("--zap-count", bad_val, 1, 30)

    def test_tool_discovery_and_build_helper(self) -> None:
        self.assertEqual(e2e.find_adb(sys.executable), sys.executable)
        self.assertIsNone(e2e.find_adb("/definitely/missing/adb-binary"))
        self.assertEqual(e2e.find_android_cli(sys.executable), sys.executable)
        self.assertIsNone(e2e.find_android_cli("/definitely/missing/android-binary"))

        with tempfile.TemporaryDirectory() as tmp:
            ok_dry, _ = e2e.build_release_apk(Path(tmp), dry_run=True)
            self.assertTrue(ok_dry)
            ok_missing, msg = e2e.build_release_apk(Path(tmp), dry_run=False)
            self.assertFalse(ok_missing)
            self.assertIn("not found", msg)


class AdbClientTests(unittest.TestCase):
    def test_capture_screen_skip_decode_and_corrupt_png(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            client = e2e.AdbClient("adb", "192.168.1.50:5555", Path(tmp))
            with mock.patch.object(
                e2e.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(["adb"], 0, stdout=b"corrupt", stderr=b""),
            ):
                p_no_decode, img_none = client.capture_screen("raw", decode=False)
                self.assertIsNotNone(p_no_decode)
                self.assertIsNone(img_none)

                p_corrupt, img_corrupt = client.capture_screen("bad", decode=True)
                self.assertIsNotNone(p_corrupt)
                self.assertIsNone(img_corrupt)

    def test_dump_texts_json_xml_failure_and_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # 1. Android CLI JSON path
            client_cli = e2e.AdbClient("adb", "192.168.1.50:5555", Path(tmp), android_cli="android")
            with mock.patch.object(
                e2e.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(
                    ["android"], 0, stdout='{"root":{"text":"FromCLI"}}', stderr=""
                ),
            ):
                self.assertEqual(client_cli.dump_texts(), ["FromCLI"])

            # 2. Failed uiautomator dump must NOT read stale REMOTE_UI_DUMP and must clean up
            client = e2e.AdbClient("adb", "192.168.1.50:5555", Path(tmp))
            cmds: list[list[str]] = []

            def fail_dump(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                cmds.append(cmd)
                if "dump" in cmd:
                    return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="ERROR: could not get idle state")
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            with mock.patch.object(e2e.subprocess, "run", side_effect=fail_dump):
                self.assertEqual(client.dump_texts(), [])
            self.assertFalse(any("cat" in c for c in cmds))
            self.assertEqual(sum(1 for c in cmds if "rm" in c), 2)

    def test_foreground_is_app_window_and_activity_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            client = e2e.AdbClient("adb", "192.168.1.50:5555", Path(tmp))

            def act_fallback(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                if "window" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout="mCurrentFocus=null", stderr="")
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=f"topResumedActivity=ActivityRecord{{{e2e.MAIN_ACTIVITY}}}", stderr=""
                )

            with mock.patch.object(e2e.subprocess, "run", side_effect=act_fallback):
                self.assertTrue(client.foreground_is_app())

            with mock.patch.object(
                e2e.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(["adb"], 0, stdout="other.app", stderr=""),
            ):
                self.assertFalse(client.foreground_is_app())

    def test_dismiss_ime_checks_input_shown(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            client = e2e.AdbClient("adb", "192.168.1.50:5555", Path(tmp))
            sent_keys: list[list[str]] = []
            ime_checks = {"n": 0}

            def ime_shown_then_hidden(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                if "keyevent" in cmd:
                    sent_keys.append(cmd)
                    return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
                ime_checks["n"] += 1
                shown = "true" if ime_checks["n"] == 1 else "false"
                return subprocess.CompletedProcess(cmd, 0, stdout=f"mInputShown={shown}\n", stderr="")

            with (
                mock.patch.object(e2e.subprocess, "run", side_effect=ime_shown_then_hidden),
                mock.patch.object(e2e.time, "sleep", return_value=None),
            ):
                self.assertTrue(client.dismiss_ime())
            self.assertEqual(len(sent_keys), 1)
            self.assertIn(str(e2e.KEY_BACK), sent_keys[0])

            # Persistent IME retries Back at most twice
            sent_keys.clear()
            def ime_always_shown(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                if "keyevent" in cmd:
                    sent_keys.append(cmd)
                    return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
                return subprocess.CompletedProcess(cmd, 0, stdout="mInputShown=true\n", stderr="")

            with (
                mock.patch.object(e2e.subprocess, "run", side_effect=ime_always_shown),
                mock.patch.object(e2e.time, "sleep", return_value=None),
            ):
                self.assertTrue(client.dismiss_ime())
            self.assertEqual(len(sent_keys), 2)

            sent_keys.clear()
            with mock.patch.object(
                e2e.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(["adb"], 0, stdout="mInputShown=false\n", stderr=""),
            ):
                self.assertFalse(client.dismiss_ime())
            self.assertEqual(sent_keys, [])

    def test_dump_texts_disables_failing_android_cli_and_retries_uiautomator(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            client = e2e.AdbClient("adb", "192.168.1.50:5555", Path(tmp), android_cli="android")
            dump_calls = {"n": 0}
            cli_calls = {"n": 0}

            def fake_run(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                if cmd[0] == "android":
                    cli_calls["n"] += 1
                    return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="Device not found")
                if "uiautomator" in cmd:
                    dump_calls["n"] += 1
                    if dump_calls["n"] == 1:
                        return subprocess.CompletedProcess(
                            cmd, 1, stdout="", stderr="UiAutomationService already registered!"
                        )
                    return subprocess.CompletedProcess(cmd, 0, stdout="UI hierchary dumped", stderr="")
                if "cat" in cmd:
                    return subprocess.CompletedProcess(
                        cmd, 0, stdout='<hierarchy><node text="Home"/></hierarchy>', stderr=""
                    )
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            with (
                mock.patch.object(e2e.subprocess, "run", side_effect=fake_run),
                mock.patch.object(e2e.time, "sleep", return_value=None),
            ):
                self.assertEqual(client.dump_texts(), ["Home"])
                self.assertIsNone(client.android_cli)
                self.assertEqual(cli_calls["n"], 1)
                self.assertEqual(dump_calls["n"], 2)
                # Second call skips disabled android_cli
                self.assertEqual(client.dump_texts(), ["Home"])
                self.assertEqual(cli_calls["n"], 1)

            # Retry on "killed" succeeds; unrelated error does not retry
            killed_calls = {"n": 0}
            def fake_killed(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                if "uiautomator" in cmd:
                    killed_calls["n"] += 1
                    if killed_calls["n"] == 1:
                        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="Killed")
                    return subprocess.CompletedProcess(cmd, 0, stdout="UI hierchary dumped", stderr="")
                if "cat" in cmd:
                    return subprocess.CompletedProcess(
                        cmd, 0, stdout='<hierarchy><node text="Channels"/></hierarchy>', stderr=""
                    )
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            with (
                mock.patch.object(e2e.subprocess, "run", side_effect=fake_killed),
                mock.patch.object(e2e.time, "sleep", return_value=None),
            ):
                self.assertEqual(client.dump_texts(), ["Channels"])
                self.assertEqual(killed_calls["n"], 2)

            other_calls = {"n": 0}
            def fake_other_err(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
                if "uiautomator" in cmd:
                    other_calls["n"] += 1
                    return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="ERROR: could not get idle state")
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            with mock.patch.object(e2e.subprocess, "run", side_effect=fake_other_err):
                self.assertEqual(client.dump_texts(), [])
                self.assertEqual(other_calls["n"], 1)

    def test_analyze_logcat_skips_uiautomator_collision_but_flags_app_crashes(self) -> None:
        uiautomator_crash = "\n".join([
            "12-28 04:36:01.390 E/AndroidRuntime(20361): FATAL EXCEPTION: main",
            "12-28 04:36:01.390 E/AndroidRuntime(20361): java.lang.IllegalStateException: UiAutomationService already registered!",
            "12-28 04:36:01.390 E/AndroidRuntime(20361):     at com.android.commands.uiautomator.DumpCommand.run(DumpCommand.java:74)",
        ])
        self.assertEqual(e2e.analyze_logcat(uiautomator_crash), [])

        # Padded 4-digit PID from `logcat -v time` is also skipped
        padded_pid_crash = "\n".join([
            "12-28 04:36:01.390 E/AndroidRuntime( 1234): FATAL EXCEPTION: main",
            "12-28 04:36:01.390 E/AndroidRuntime( 1234): java.lang.IllegalStateException: UiAutomationService already registered!",
            "12-28 04:36:01.390 E/AndroidRuntime( 1234):     at com.android.commands.uiautomator.DumpCommand.run(DumpCommand.java:74)",
        ])
        self.assertEqual(e2e.analyze_logcat(padded_pid_crash), [])

        # Same-PID block referencing APP_PACKAGE must NOT be skipped
        app_same_pid = "\n".join([
            "12-28 04:36:01.390 E/AndroidRuntime( 4321): FATAL EXCEPTION: main",
            f"12-28 04:36:01.390 E/AndroidRuntime( 4321): Process: {e2e.APP_PACKAGE}",
            "12-28 04:36:01.390 E/AndroidRuntime( 4321): UiAutomationService com.android.commands.uiautomator",
        ])
        self.assertEqual(len(e2e.analyze_logcat(app_same_pid)), 1)

        # Non-PID fatal line fails open and does not swallow adjacent JS exception
        non_pid_adjacent = "\n".join([
            "FATAL EXCEPTION: main",
            "E/ReactNativeJS: TypeError: boom",
            "java.lang.IllegalStateException: UiAutomationService already registered!",
            "at com.android.commands.uiautomator.DumpCommand.run(DumpCommand.java:74)",
        ])
        non_pid_issues = e2e.analyze_logcat(non_pid_adjacent)
        self.assertEqual(len(non_pid_issues), 2)

        mixed = "\n".join([
            uiautomator_crash,
            "12-28 04:37:00.001 E/AndroidRuntime(999): FATAL EXCEPTION: main",
            f"12-28 04:37:00.001 E/AndroidRuntime(999): Process: {e2e.APP_PACKAGE}",
            "12-28 04:37:01.000 E/ReactNativeJS: TypeError: undefined is not a function",
        ])
        issues = e2e.analyze_logcat(mixed)
        self.assertEqual(len(issues), 2)
        self.assertIn("fatal-exception", issues[0])
        self.assertIn("js-exception", issues[1])

    def test_main_does_not_autodetect_android_cli(self) -> None:
        buf = io.StringIO()
        captured_cli: list[object] = []
        orig_init = e2e.AdbClient.__init__

        def spy_init(self_client: e2e.AdbClient, *args: object, **kwargs: object) -> None:
            captured_cli.append(kwargs.get("android_cli"))
            orig_init(self_client, *args, **kwargs)  # type: ignore[arg-type]

        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(e2e, "find_android_cli", return_value="/usr/bin/android"),
                mock.patch.object(e2e.AdbClient, "__init__", spy_init),
                contextlib.redirect_stdout(buf),
            ):
                code = e2e.main(["--ip", "192.168.1.50", "--dry-run", "--out-dir", tmp])
        self.assertEqual(code, 0)
        self.assertEqual(captured_cli, [None])


class EndToEndRunnerTests(unittest.TestCase):
    def test_cli_manifest_only_dry_run_and_bad_args(self) -> None:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(e2e.main(["--manifest-only"]), 0)
        with tempfile.TemporaryDirectory() as tmp:
            with contextlib.redirect_stdout(buf):
                code = e2e.main(["--ip", "192.168.1.50", "--dry-run", "--out-dir", tmp])
            self.assertEqual(code, 0)
            data = json.loads((Path(tmp) / "report.json").read_text(encoding="utf-8"))
            self.assertEqual(data["summary"]["failed"], 0)
            self.assertTrue(data["dry_run"])

        err_buf = io.StringIO()
        with contextlib.redirect_stderr(err_buf):
            with self.assertRaises(SystemExit) as ctx:
                e2e.main(["--ip", "192.168.1.50:abc"])
            self.assertEqual(ctx.exception.code, 2)
            with self.assertRaises(SystemExit) as ctx2:
                e2e.main(["--ip", "192.168.1.50", "--phases", "11"])
            self.assertEqual(ctx2.exception.code, 2)
            with self.assertRaises(SystemExit) as ctx3:
                e2e.main(["--ip", "192.168.1.50", "--zap-count", "99"])
            self.assertEqual(ctx3.exception.code, 2)
            with self.assertRaises(SystemExit) as ctx4:
                e2e.main(["--ip", "192.168.1.50", "--scroll-steps", "2"])
            self.assertEqual(ctx4.exception.code, 2)

    def test_mocked_full_live_run_with_distinct_phase_dumps_and_centroid_shift(self) -> None:
        img_pos_a = _gold_box_png(40, 20, 2, 2)
        img_pos_b = _gold_box_png(40, 20, 36, 2)
        img_pos_c = _gold_box_png(40, 20, 19, 16)
        capture_toggle = {"n": 0}
        cat_idx = {"n": 0}
        phase_dumps = [
            '<node text="Press any button to skip"/><node text="DoggyTV"/>',
            '<node text="Featured Channels"/>',
            '<node text="Home"/><node text="Channels"/><node text="Search"/><node text="Favorites"/><node text="Settings"/>',
            '<node text="All Channels"/>',
            '<node text="CHANNEL OPTIONS"/><node text="Add to Custom Group"/>',
            '<node text="CUSTOM GROUPS"/><node text="EXISTING GROUPS"/>',
            '<node text="E2EGroup"/>',
            '<node text="Alpha News"/>',  # does NOT contain "Search"
            '<node text="Find your favorite channels"/>',  # does NOT contain "Search"
            '<node text="Channel Guide"/>',
            '<node text="Favorites"/>',
            '<node text="Appearance"/><node text="Dark Mode"/><node text="Playlists"/>',
            # Phase 8: cold-restart Home, Channels, Favorites
            '<node text="Featured"/><node text="Continue Watching"/>',
            '<node text="All Channels"/><node text="Live"/>',
            '<node text="OK Play  •  Menu Options  •  ◀ Sidebar"/>',
            # Phase 10: Settings, pre-EPG, Inspector, post-governor, scrolled bars, post-purge, post-EPG, post-Settings
            '<node text="Appearance"/><node text="Playlists"/><node text="EPG Sources"/><node text="Memory &amp; Cache Inspector"/><node text="50 channels • Last updated: Today"/>',
            '<node text="Configured XMLTV Sources (1)"/>',
            (
                '<node text="Memory &amp; Cache Inspector"/>'
                '<node text="NORMAL"/>'
                '<node text="TvMemoryGovernor Mode"/>'
                '<node text="Budget vs. Live Usage"/>'
            ),
            '<node text="TvMemoryGovernor Mode"/>',
            (
                '<node text="Glide Disk Cache"/><node text="10.0 / 40.0 MB (25%)"/>'
                '<node text="IPTV SQLite Catalog"/><node text="4.2 / 15.0 MB (28%)"/>'
                '<node text="AsyncStorage Preferences"/><node text="0.2 / 0.5 MB (40%)"/>'
                '<node text="IPTV EPG SQLite"/><node text="3.4 / 12.0 MB (28%)"/>'
            ),
            (
                '<node text="Purged successfully (Freed 10.0 MB)"/>'
                '<node text="IPTV EPG SQLite"/><node text="0.0 / 12.0 MB (0%)"/>'
            ),
            '<node text="Configured XMLTV Sources (1)"/>',
            '<node text="Appearance"/><node text="Playlists"/><node text="50 channels • Last updated: Today"/>',
        ]

        meminfo_calls = {"n": 0}

        def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[object]:
            joined = " ".join(cmd)
            if "connect" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout="connected to 192.168.1.50:5555", stderr="")
            if "screencap" in cmd:
                capture_toggle["n"] += 1
                imgs = (img_pos_a, img_pos_b, img_pos_c)
                img = imgs[(capture_toggle["n"] - 1) % len(imgs)]
                return subprocess.CompletedProcess(cmd, 0, stdout=img, stderr=b"")
            if "uiautomator" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout="UI hierchary dumped to: /sdcard/doggytv_e2e.xml", stderr="")
            if "/proc/meminfo" in joined:
                return subprocess.CompletedProcess(cmd, 0, stdout="MemTotal:        1014588 kB\n", stderr="")
            if "cat" in cmd:
                body = phase_dumps[min(cat_idx["n"], len(phase_dumps) - 1)]
                cat_idx["n"] += 1
                return subprocess.CompletedProcess(cmd, 0, stdout=f'<?xml version="1.0"?><hierarchy>{body}</hierarchy>', stderr="")
            if "resolve-activity" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout=e2e.MAIN_ACTIVITY, stderr="")
            if "dumpsys window" in joined:
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=f"mCurrentFocus=Window{{{e2e.MAIN_ACTIVITY}}}", stderr=""
                )
            if "dumpsys meminfo" in joined:
                meminfo_calls["n"] += 1
                pss_kb = 120000 if meminfo_calls["n"] == 1 else 95000
                dump = (
                    "** MEMINFO in pid 1234 [com.ashuchan.doggytv] **\n"
                    " App Summary\n"
                    "                       Pss(KB)\n"
                    "                        ------\n"
                    "           Java Heap:    30000\n"
                    "         Native Heap:    25000\n"
                    "                Code:    12000\n"
                    "               Stack:     1024\n"
                    "            Graphics:    20000\n"
                    "       Private Other:    15000\n"
                    "              System:     5000\n"
                    f"             TOTAL PSS: {pss_kb}\n"
                    "       TOTAL SWAP PSS:     500\n"
                )
                return subprocess.CompletedProcess(cmd, 0, stdout=dump, stderr="")
            if "gfxinfo" in cmd:
                return subprocess.CompletedProcess(
                    cmd, 0, stdout="Total frames rendered: 100\nJanky frames: 4 (4.00%)\n95th percentile: 14ms\n", stderr=""
                )
            if "logcat" in cmd:
                return subprocess.CompletedProcess(
                    cmd, 0, stdout="I/App: ok\nI/TvMemoryGovernor: onTrimMemory: level=15 summary=Enforced trim\n", stderr=""
                )
            if "install" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout="Success", stderr="")
            return subprocess.CompletedProcess(cmd, 0, stdout="Success", stderr="")

        buf = io.StringIO()
        with tempfile.TemporaryDirectory() as tmp:
            fake_apk = Path(tmp) / "app-release.apk"
            fake_apk.write_bytes(b"apk")
            with (
                mock.patch.object(e2e.subprocess, "run", side_effect=fake_run),
                mock.patch.object(e2e.time, "sleep", return_value=None),
                contextlib.redirect_stdout(buf),
            ):
                code = e2e.main(
                    [
                        "--ip",
                        "192.168.1.50",
                        "--adb",
                        sys.executable,
                        "--apk",
                        str(fake_apk),
                        "--install",
                        "--clean",
                        "--out-dir",
                        tmp,
                    ]
                )
            self.assertEqual(code, 0)
            payload = json.loads((Path(tmp) / "report.json").read_text(encoding="utf-8"))
            self.assertEqual(payload["summary"]["failed"], 0)
            self.assertTrue((Path(tmp) / "logcat.txt").is_file())
            self.assertTrue((Path(tmp) / "gfxinfo.txt").is_file())
            home_diff = next(c for c in payload["checks"] if c["name"] == "home-dpad-focus-movement")
            self.assertGreater(json.loads(home_diff["detail"])["centroid_shift_px"], 20.0)

    def test_run_phase_1_splash_dump_texts_check(self) -> None:
        client = mock.MagicMock()
        client.dry_run = False
        client.start_app.return_value = (True, "OK")
        dark_img = e2e.decode_png(_make_png(2, 2, [[(10, 10, 10), (10, 10, 10)], [(10, 10, 10), (10, 10, 10)]], color_type=2))
        client.capture_screen.side_effect = [
            ("p1_splash.png", dark_img),
            ("p1_after_skip.png", None),
        ]
        client.dump_texts.side_effect = [
            ["Press any button to skip", "DoggyTV"],
            ["Featured Channels", "Home"],
        ]
        results: list[e2e.CheckResult] = []
        e2e.run_phase_1(client, results)
        check_names = [r.name for r in results]
        self.assertIn("splash-dark-background", check_names)
        self.assertIn("splash-dump-texts", check_names)
        self.assertIn("splash-instant-skip-to-home", check_names)
        splash_text_check = next(r for r in results if r.name == "splash-dump-texts")
        self.assertTrue(splash_text_check.passed)

        # If Home is already visible during splash dump, do NOT press KEY_CENTER (avoids hitting Watch Now)
        home_client = mock.MagicMock()
        home_client.dry_run = False
        home_client.capture_screen.side_effect = [
            ("p1_splash.png", dark_img),
            ("p1_after_skip.png", None),
        ]
        home_client.dump_texts.return_value = ["Featured Channels", "Watch Now"]
        home_results: list[e2e.CheckResult] = []
        e2e.run_phase_1(home_client, home_results)
        home_client.key.assert_not_called()
        home_check = next(r for r in home_results if r.name == "splash-instant-skip-to-home")
        self.assertTrue(home_check.passed)

    def test_adb_client_run_handles_timeout(self) -> None:
        client = e2e.AdbClient("adb", "192.168.1.100:5555", Path("."))
        with mock.patch.object(
            e2e.subprocess,
            "run",
            side_effect=subprocess.TimeoutExpired(cmd=["adb"], timeout=5),
        ):
            res_text = client.adb("shell", "input", "keyevent", "22", timeout=5)
            res_bin = client.adb("exec-out", "screencap", "-p", timeout=5, binary=True)
        self.assertEqual(res_text.returncode, 124)
        self.assertEqual(res_text.stderr, "timeout")
        self.assertEqual(res_bin.returncode, 124)
        self.assertEqual(res_bin.stderr, b"timeout")

    def test_load_memory_budget(self) -> None:
        budget = e2e.load_memory_budget()
        self.assertIsNotNone(budget)
        assert budget is not None
        self.assertIn("subsystems", budget)
        self.assertIn("processPss", budget["subsystems"])
        self.assertEqual(budget["subsystems"]["processPss"]["lowRam"]["targetMb"], 210)
        self.assertEqual(budget["subsystems"]["processPss"]["standard"]["targetMb"], 300)

        # Missing path fallback
        missing = e2e.load_memory_budget(Path("/nonexistent/budget.json"))
        self.assertIsNone(missing)

    def test_parse_meminfo_standard_and_variations(self) -> None:
        raw_app_summary = """
** MEMINFO in pid 2841 [com.ashuchan.doggytv] **
                   Pss  Private  Private  SwapPss     Heap     Heap     Heap
                 Total    Dirty    Clean    Dirty     Size    Alloc     Free
                ------   ------   ------   ------   ------   ------   ------
  Native Heap    25600    25400        0        0    40960    30000    10960
  Dalvik Heap    30720    30100        0        0    45000    35000    10000

 App Summary
                       Pss(KB)
                        ------
           Java Heap:    30,720
         Native Heap:    25,600
                Code:    10,240
               Stack:     1,024
            Graphics:    20,480
       Private Other:    15,360
              System:    -1,024
             TOTAL PSS: 102,400
       TOTAL SWAP PSS:    2,048
"""
        res = e2e.parse_meminfo(raw_app_summary)
        # 102400 / 1024 = 100.0 MB
        self.assertEqual(res["total_pss_mb"], 100.0)
        # anonSwap = (30720 + 25600 + 15360 + 2048) = 73728 KB / 1024 = 72.0 MB
        self.assertEqual(res["anon_swap_mb"], 72.0)
        # Graphics = 20480 / 1024 = 20.0 MB
        self.assertEqual(res["graphics_mb"], 20.0)
        self.assertEqual(res["java_heap_mb"], 30.0)
        self.assertEqual(res["native_heap_mb"], 25.0)
        self.assertEqual(res["code_mb"], 10.0)
        self.assertEqual(res["stack_mb"], 1.0)
        self.assertEqual(res["private_other_mb"], 15.0)
        self.assertEqual(res["system_mb"], -1.0)
        self.assertEqual(res["total_swap_pss_mb"], 2.0)

        # Fallback when App Summary is missing
        raw_no_summary = "TOTAL PSS: 51200\n"
        res_fallback = e2e.parse_meminfo(raw_no_summary)
        self.assertEqual(res_fallback["total_pss_mb"], 50.0)

        # Fire OS 7 (API 28) format with blank line before TOTAL and same-line TOTAL SWAP (KB):
        fireos7_format = """
** MEMINFO in pid 2841 [com.ashuchan.doggytv] **
 App Summary
                       Pss(KB)
                        ------
           Java Heap:    30,720
         Native Heap:    25,600
                Code:    10,240
               Stack:     1,024
            Graphics:    20,480
       Private Other:    15,360
              System:     5,120

              TOTAL:    108,544    TOTAL SWAP (KB):      2,048

 Objects
               Views:        28
"""
        res_fos7 = e2e.parse_meminfo(fireos7_format)
        self.assertEqual(res_fos7["total_pss_mb"], 106.0)
        self.assertEqual(res_fos7["total_swap_pss_mb"], 2.0)
        self.assertEqual(res_fos7["anon_swap_mb"], 72.0)
        self.assertEqual(res_fos7["graphics_mb"], 20.0)

        # Android 10+ format with multiple summary columns
        android10_format = """
 App Summary
                       Pss(KB)
           Java Heap:    30,720
         Native Heap:    25,600
                Code:    10,240
               Stack:     1,024
            Graphics:    20,480
       Private Other:    15,360
              System:     5,120

           TOTAL PSS:   108,544            TOTAL RSS:   123,456      TOTAL SWAP PSS:    2,048

 SQL
"""
        res_a10 = e2e.parse_meminfo(android10_format)
        self.assertEqual(res_a10["total_pss_mb"], 106.0)
        self.assertEqual(res_a10["total_swap_pss_mb"], 2.0)
        self.assertEqual(res_a10["anon_swap_mb"], 72.0)

    def test_parse_meminfo_empty_or_malformed(self) -> None:
        res_empty = e2e.parse_meminfo("")
        self.assertEqual(res_empty["total_pss_mb"], 0.0)
        self.assertEqual(res_empty["anon_swap_mb"], 0.0)

        res_garbage = e2e.parse_meminfo("some non-numeric garbage data")
        self.assertEqual(res_garbage["total_pss_mb"], 0.0)
        self.assertEqual(res_garbage["anon_swap_mb"], 0.0)

    def test_parse_gfxinfo_p95_tiers(self) -> None:
        # Tier 1: 95th percentile line
        t1_text = "Total frames rendered: 100\nJanky frames: 2 (2.0%)\n95th percentile: 14.5ms\n"
        res1 = e2e.parse_gfxinfo(t1_text)
        self.assertEqual(res1["p95_ms"], 14.5)
        self.assertEqual(res1["total_frames"], 100)
        self.assertEqual(res1["janky_percent"], 2.0)

        # Tier 2: HISTOGRAM line
        # 100 frames total: 5ms=50, 10ms=40 (accumulates to 90), 16ms=6 (accumulates to 96 >= 95)
        t2_text = "Total frames rendered: 100\nJanky frames: 5 (5.0%)\nHISTOGRAM: 5ms=50 10ms=40 16ms=6 20ms=4\n"
        res2 = e2e.parse_gfxinfo(t2_text)
        self.assertEqual(res2["p95_ms"], 16.0)

        # Tier 3: PROFILEDATA CSV rows
        profile_data = """
---PROFILEDATA---
Flags,IntendedVsync,Vsync,OldestInputEvent,NewestInputEvent,HandleInputStart,AnimationStart,PerformTraversalsStart,DrawStart,SyncQueued,SyncStart,IssueDrawCommandsStart,SwapBuffers,FrameCompleted
0,1000000000,1000000000,0,0,0,0,0,0,0,0,0,0,1010000000
0,1020000000,1020000000,0,0,0,0,0,0,0,0,0,0,1032000000
0,1040000000,1040000000,0,0,0,0,0,0,0,0,0,0,1055000000
0,1060000000,1060000000,0,0,0,0,0,0,0,0,0,0,1080000000
---PROFILEDATA---
"""
        res3 = e2e.parse_gfxinfo(profile_data)
        self.assertIsNotNone(res3["p95_ms"])
        self.assertEqual(res3["p95_ms"], 20.0)

        # Tier 4: Fallback
        res4 = e2e.parse_gfxinfo("Total frames rendered: 50\n")
        self.assertIsNone(res4["p95_ms"])

    def test_detect_ram_tier(self) -> None:
        client = mock.MagicMock()
        client.dry_run = False

        # Environment override
        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "standard"}):
            self.assertEqual(e2e.detect_ram_tier(client), "standard")
        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
            self.assertEqual(e2e.detect_ram_tier(client), "lowRam")

        # ro.config.low_ram
        with mock.patch.dict(os.environ, {}, clear=True):
            client.shell.side_effect = lambda *cmd, **_kw: "true" if cmd[1] == "ro.config.low_ram" else ""
            self.assertEqual(e2e.detect_ram_tier(client), "lowRam")

            # MemTotal <= 1600 MB (1014588 kB = 990.8 MB) -> lowRam
            def mem_low(*cmd: str, **_kw: object) -> str:
                if cmd[1] == "ro.config.low_ram":
                    return "false"
                if cmd[1] == "/proc/meminfo":
                    return "MemTotal:        1014588 kB\n"
                return ""
            client.shell.side_effect = mem_low
            self.assertEqual(e2e.detect_ram_tier(client), "lowRam")

            # MemTotal > 1600 MB (2048000 kB = 2000 MB) -> standard
            def mem_std(*cmd: str, **_kw: object) -> str:
                if cmd[1] == "ro.config.low_ram":
                    return "false"
                if cmd[1] == "/proc/meminfo":
                    return "MemTotal:        2048000 kB\n"
                return ""
            client.shell.side_effect = mem_std
            self.assertEqual(e2e.detect_ram_tier(client), "standard")

            # Dry run returns lowRam
            client.dry_run = True
            self.assertEqual(e2e.detect_ram_tier(client), "lowRam")

    def test_run_dpad_burst(self) -> None:
        client = mock.MagicMock()
        e2e.run_dpad_burst(client, count=50, wait_s=0.01)
        self.assertEqual(client.key.call_count, 50)
        calls = [c.args[0] for c in client.key.call_args_list]
        expected_pattern = [e2e.KEY_RIGHT, e2e.KEY_DOWN, e2e.KEY_LEFT, e2e.KEY_UP]
        for i in range(50):
            self.assertEqual(calls[i], expected_pattern[i % 4])

    def test_audit_manifest_release_proguard_checks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            manifest_file = tmp_path / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
            manifest_file.parent.mkdir(parents=True, exist_ok=True)
            manifest_file.write_text(
                """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
                  <uses-permission android:name="android.permission.INTERNET"/>
                  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
                  <application android:allowBackup="false" android:banner="@drawable/tv_banner"
                               android:usesCleartextTraffic="true"
                               android:networkSecurityConfig="@xml/network_security_config">
                    <activity android:name=".MainActivity">
                      <intent-filter>
                        <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>
                        <data android:scheme="doggytv"/>
                      </intent-filter>
                    </activity>
                  </application>
                </manifest>""",
                encoding="utf-8",
            )
            nsc_file = tmp_path / "android" / "app" / "src" / "main" / "res" / "xml" / "network_security_config.xml"
            nsc_file.parent.mkdir(parents=True, exist_ok=True)
            nsc_file.write_text(
                '<network-security-config><domain-config><domain includeSubdomains="true">jio.com</domain><trust-anchors><certificates src="system"/></trust-anchors></domain-config></network-security-config>',
                encoding="utf-8",
            )
            gradle_props = tmp_path / "android" / "gradle.properties"
            gradle_props.write_text("android.enableProguardInReleaseBuilds=true\nEX_DEV_CLIENT_NETWORK_INSPECTOR=false\n", encoding="utf-8")

            proguard_rules = tmp_path / "android" / "app" / "proguard-rules.pro"
            proguard_rules.write_text("-keep class com.ashuchan.** { *; }\n", encoding="utf-8")

            results = e2e.audit_manifest(manifest_file, None)
            res_map = {r.name: r for r in results}
            self.assertTrue(res_map["release-proguard-enabled"].passed)
            self.assertTrue(res_map["release-proguard-no-reanimated"].passed)

            gradle_props.write_text("android.enableProguardInReleaseBuilds=false\nEX_DEV_CLIENT_NETWORK_INSPECTOR=false\n", encoding="utf-8")
            proguard_rules.write_text("-keep class com.swmansion.reanimated.** { *; }\n", encoding="utf-8")

            results_fail = e2e.audit_manifest(manifest_file, None)
            res_map_fail = {r.name: r for r in results_fail}
            self.assertFalse(res_map_fail["release-proguard-enabled"].passed)
            self.assertFalse(res_map_fail["release-proguard-no-reanimated"].passed)

    def test_phase_2_frame_budget_gates(self) -> None:
        client = mock.MagicMock()
        client.dry_run = False
        client.capture_screen.return_value = ("p2.png", None)
        client.foreground_is_app.return_value = True

        budget = e2e.load_memory_budget()

        # Pass condition: jank=5.0% (<=15.0%), p95=16.0ms (<=24.0ms)
        client.shell.side_effect = lambda *cmd, **_kw: (
            "Total frames rendered: 100\nJanky frames: 5 (5.00%)\n95th percentile: 16ms\n"
            if "gfxinfo" in cmd
            else ""
        )
        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
            results: list[e2e.CheckResult] = []
            e2e.run_phase_2(client, results, budget=budget)
            res_map = {r.name: r for r in results}
            self.assertTrue(res_map["home-dpad-burst-jank"].passed)
            self.assertTrue(res_map["home-dpad-burst-p95"].passed)

        # Fail condition: jank=20.0% (>15.0%), p95=30.0ms (>24.0ms)
        client.shell.side_effect = lambda *cmd, **_kw: (
            "Total frames rendered: 100\nJanky frames: 20 (20.00%)\n95th percentile: 30ms\n"
            if "gfxinfo" in cmd
            else ""
        )
        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
            results_fail: list[e2e.CheckResult] = []
            e2e.run_phase_2(client, results_fail, budget=budget)
            res_fail_map = {r.name: r for r in results_fail}
            self.assertFalse(res_fail_map["home-dpad-burst-jank"].passed)
            self.assertFalse(res_fail_map["home-dpad-burst-p95"].passed)

    def test_phase_7_memory_and_trim_gates(self) -> None:
        client = mock.MagicMock()
        client.dry_run = False
        client.capture_screen.return_value = ("p7.png", None)
        client.out_dir = Path("/tmp/e2e_test_out")

        budget = e2e.load_memory_budget()

        mem_pre = """
 App Summary
                       Pss(KB)
           Java Heap:    30000
         Native Heap:    25000
                Code:    10000
               Stack:     1024
            Graphics:    25000
       Private Other:    15000
              System:     5000
             TOTAL PSS: 150000
       TOTAL SWAP PSS:     500
"""
        mem_post = """
 App Summary
                       Pss(KB)
           Java Heap:    20000
         Native Heap:    20000
                Code:    10000
               Stack:     1024
            Graphics:    20000
       Private Other:    10000
              System:     5000
             TOTAL PSS: 110000
       TOTAL SWAP PSS:     500
"""
        call_count = {"mem": 0}
        def shell_handler(*cmd: str, **_kw: object) -> str:
            if "dumpsys" in cmd and "meminfo" in cmd:
                call_count["mem"] += 1
                return mem_pre if call_count["mem"] == 1 else mem_post
            if "gfxinfo" in cmd:
                return "Total frames rendered: 50\nJanky frames: 2 (4.00%)\n95th percentile: 12ms\n"
            return ""

        client.shell.side_effect = shell_handler
        client.adb.return_value = mock.MagicMock(
            stdout="I/TvMemoryGovernor: onTrimMemory: level=15 summary=Enforced trim\n"
        )

        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
            results: list[e2e.CheckResult] = []
            e2e.run_phase_7(client, results, budget=budget)
            res_map = {r.name: r for r in results}
            self.assertTrue(res_map["meminfo-total-pss-ceiling"].passed)
            self.assertTrue(res_map["meminfo-anon-swap-ceiling"].passed)
            self.assertTrue(res_map["meminfo-graphics-ceiling"].passed)
            self.assertTrue(res_map["trim-memory-target"].passed)
            self.assertTrue(res_map["trim-memory-reclaim"].passed)
            self.assertTrue(res_map["trim-memory-governor-logcat"].passed)
            self.assertTrue(res_map["logcat-no-crashes-or-js-errors"].passed)

        # Negative reclaim failure (post > pre)
        mem_post_bloated = """
 App Summary
                       Pss(KB)
           Java Heap:    60000
         Native Heap:    50000
                Code:    10000
               Stack:     1024
            Graphics:    25000
       Private Other:    15000
              System:     5000
             TOTAL PSS: 200000
       TOTAL SWAP PSS:     500
"""
        call_count["mem"] = 0
        def shell_handler_bloat(*cmd: str, **_kw: object) -> str:
            if "dumpsys" in cmd and "meminfo" in cmd:
                call_count["mem"] += 1
                return mem_pre if call_count["mem"] == 1 else mem_post_bloated
            if "gfxinfo" in cmd:
                return "Total frames rendered: 50\nJanky frames: 2 (4.00%)\n"
            return ""

        client.shell.side_effect = shell_handler_bloat
        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
            results_bloat: list[e2e.CheckResult] = []
            e2e.run_phase_7(client, results_bloat, budget=budget)
            res_bloat_map = {r.name: r for r in results_bloat}
            self.assertFalse(res_bloat_map["trim-memory-reclaim"].passed)

        # Fail-closed when total_pss is 0.0 MB or unparseable
        call_count["mem"] = 0
        def shell_handler_corrupt(*cmd: str, **_kw: object) -> str:
            if "dumpsys" in cmd and "meminfo" in cmd:
                return "corrupted unparseable meminfo output\n"
            if "gfxinfo" in cmd:
                return "Total frames rendered: 50\nJanky frames: 2 (4.00%)\n"
            return ""

        client.shell.side_effect = shell_handler_corrupt
        with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
            results_corrupt: list[e2e.CheckResult] = []
            e2e.run_phase_7(client, results_corrupt, budget=budget)
            res_corrupt_map = {r.name: r for r in results_corrupt}
            self.assertFalse(res_corrupt_map["meminfo-total-pss-ceiling"].passed)
            self.assertFalse(res_corrupt_map["trim-memory-target"].passed)
            self.assertFalse(res_corrupt_map["trim-memory-reclaim"].passed)


class MemoryPhases8To10Tests(unittest.TestCase):
    def _mem(self, pss_kb: int, native_kb: int = 25000, gfx_kb: int = 20000) -> str:
        return (
            " App Summary\n"
            "                       Pss(KB)\n"
            "           Java Heap:    30000\n"
            f"         Native Heap:    {native_kb}\n"
            "                Code:    10000\n"
            "               Stack:     1024\n"
            f"            Graphics:    {gfx_kb}\n"
            "       Private Other:    15000\n"
            "              System:     5000\n"
            f"             TOTAL PSS: {pss_kb}\n"
            "       TOTAL SWAP PSS:     500\n"
        )

    def test_new_parsing_helpers(self) -> None:
        self.assertEqual(
            e2e.parse_am_start_total_time_ms("Status: ok\nTotalTime: 842\nWaitTime: 850\n"),
            842,
        )
        self.assertEqual(e2e.parse_am_start_total_time_ms("WaitTime: 910\n"), 910)
        self.assertIsNone(e2e.parse_am_start_total_time_ms(""))
        self.assertIsNone(e2e.parse_am_start_total_time_ms("Status: ok\n"))

        self.assertEqual(e2e.count_settings_playlists([]), 0)
        self.assertEqual(
            e2e.count_settings_playlists(
                [
                    "Appearance",
                    "1200 channels • Last updated: 12/31/2026",
                    "My List",
                    "55 CHANNELS • last updated: Never",
                ]
            ),
            2,
        )

        parsed = e2e.parse_memory_inspector_texts(
            [
                "Memory & Cache Inspector",
                "NORMAL",
                "Process PSS",
                "120.5 / 210.0 MB (57%)",
                "Anon + Swap",
                "80.0 / 120.0 MB (67%)",
                "Graphics Memory",
                "18.2 / 35.0 MB (52%)",
                "Glide Disk Cache",
                "12.4 / 40.0 MB (31%)",
                "IPTV SQLite Catalog",
                "4.8 / 15.0 MB (32%)",
                "JioTV SQLite Catalog",
                "0.0 / 25.0 MB (0%)",
                "AsyncStorage Preferences",
                "0.1 / 0.5 MB (20%)",
                "IPTV EPG SQLite",
                "1.5 / 12.0 MB (12%)",
                "Purged successfully (Freed 12.4 MB)",
                "Telemetry Ring (3 Events)",
            ]
        )
        self.assertEqual(parsed["pressure_tier"], "NORMAL")
        self.assertEqual(parsed["telemetry_events"], 3)
        self.assertEqual(parsed["purge_freed_mb"], 12.4)
        self.assertEqual(parsed["subsystems"]["IPTV SQLite Catalog"]["used_mb"], 4.8)
        self.assertEqual(parsed["subsystems"]["AsyncStorage Preferences"]["used_mb"], 0.1)
        self.assertEqual(parsed["subsystems"]["Glide Disk Cache"]["used_mb"], 12.4)
        self.assertEqual(parsed["subsystems"]["IPTV EPG SQLite"]["used_mb"], 1.5)
        self.assertEqual(len(parsed["subsystems"]), 8)

        empty = e2e.parse_memory_inspector_texts(["Unrelated", "Text"])
        self.assertEqual(empty["subsystems"], {})
        self.assertIsNone(empty["pressure_tier"])
        self.assertIsNone(empty["telemetry_events"])
        self.assertIsNone(empty["purge_freed_mb"])

        # Tightened float regex rejects malformed multi-dot numbers
        bad_float = e2e.parse_memory_inspector_texts(
            [
                "IPTV SQLite Catalog",
                "1.2.3 / 15.0 MB (10%)",
                "Purged successfully (Freed 1.2.3 MB)",
            ]
        )
        self.assertEqual(bad_float["subsystems"], {})
        self.assertIsNone(bad_float["purge_freed_mb"])

    def test_phase_8_dry_run_pass_and_failures(self) -> None:
        budget = e2e.load_memory_budget()
        with tempfile.TemporaryDirectory() as tmp:
            # Dry run (upgrade_mode=True)
            dry_client = mock.MagicMock()
            dry_client.dry_run = True
            dry_res: list[e2e.CheckResult] = []
            e2e.run_phase_8(dry_client, dry_res, budget=budget, upgrade_mode=True)
            self.assertTrue(all(r.passed for r in dry_res))
            self.assertIn("upgrade-migration-state-preserved", {r.name for r in dry_res})

            # Live pass (upgrade_mode=True)
            client = mock.MagicMock()
            client.dry_run = False
            client.out_dir = Path(tmp)
            client.foreground_is_app.return_value = True
            client.capture_screen.return_value = (Path(tmp) / "p8.png", None)
            client.shell.side_effect = lambda *cmd, **_kw: (
                self._mem(140000) if "meminfo" in cmd else ""
            )

            def adb_ok(*args: str, **_kw: object) -> mock.MagicMock:
                if "start" in args:
                    return mock.MagicMock(returncode=0, stdout="TotalTime: 650\n", stderr="")
                if "logcat" in args and "-d" in args:
                    return mock.MagicMock(returncode=0, stdout="I/TvMemory: ready\n", stderr="")
                return mock.MagicMock(returncode=0, stdout="", stderr="")

            client.adb.side_effect = adb_ok
            client.dump_texts.side_effect = [
                ["Featured", "Continue Watching"],              # Home hydrated
                ["All Channels", "News"],                       # Channels
                ["OK Play  •  Menu Options  •  ◀ Sidebar"],     # Favorites (populated)
            ]
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                results: list[e2e.CheckResult] = []
                e2e.run_phase_8(client, results, budget=budget, upgrade_mode=True)
            res_map = {r.name: r for r in results}
            self.assertTrue(all(r.passed for r in results), msg=str(results))
            self.assertIn("TotalTime=650ms", res_map["cold-restart-launch-ok"].detail)
            self.assertTrue((Path(tmp) / "logcat_restart.txt").is_file())

            # Failure paths: unhydrated timeout, bloated PSS, missing channels, crash logcat
            bad_client = mock.MagicMock()
            bad_client.dry_run = False
            bad_client.out_dir = Path(tmp)
            bad_client.foreground_is_app.return_value = True
            bad_client.capture_screen.return_value = (Path(tmp) / "p8_bad.png", None)
            bad_client.shell.side_effect = lambda *cmd, **_kw: (
                self._mem(300000) if "meminfo" in cmd else ""
            )

            def adb_crash(*args: str, **_kw: object) -> mock.MagicMock:
                if "start" in args:
                    return mock.MagicMock(returncode=0, stdout="Error: boom\n", stderr="")
                if "logcat" in args and "-d" in args:
                    return mock.MagicMock(
                        returncode=0,
                        stdout="E/AndroidRuntime: FATAL EXCEPTION: main\n",
                        stderr="",
                    )
                return mock.MagicMock(returncode=0, stdout="", stderr="")

            bad_client.adb.side_effect = adb_crash
            bad_client.dump_texts.return_value = ["Home", "Channels", "No playlists found"]
            mono_vals = iter([0.0, 1.0, 11.0])
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
                mock.patch.object(e2e.time, "monotonic", side_effect=lambda: next(mono_vals, 12.0)),
            ):
                bad_res: list[e2e.CheckResult] = []
                e2e.run_phase_8(bad_client, bad_res, budget=budget, upgrade_mode=False)
            bad_map = {r.name: r for r in bad_res}
            self.assertFalse(bad_map["cold-restart-launch-ok"].passed)
            self.assertFalse(bad_map["cold-restart-sqlite-hydration"].passed)
            self.assertFalse(bad_map["cold-restart-pss-ceiling"].passed)
            self.assertFalse(bad_map["cold-restart-user-state-preserved"].passed)
            self.assertNotIn("upgrade-migration-state-preserved", bad_map)
            self.assertFalse(bad_map["cold-restart-no-errors"].passed)

            # Empty favorites must fail in upgrade_mode even when Channels loaded
            wiped_client = mock.MagicMock()
            wiped_client.dry_run = False
            wiped_client.out_dir = Path(tmp)
            wiped_client.foreground_is_app.return_value = True
            wiped_client.capture_screen.return_value = (Path(tmp) / "p8_wiped.png", None)
            wiped_client.shell.side_effect = lambda *cmd, **_kw: (
                self._mem(140000) if "meminfo" in cmd else ""
            )
            wiped_client.adb.return_value = mock.MagicMock(returncode=0, stdout="", stderr="")
            wiped_client.dump_texts.side_effect = [
                ["Featured"],
                ["All Channels"],
                ["No favorites saved yet!"],
            ]
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                wiped_res: list[e2e.CheckResult] = []
                e2e.run_phase_8(wiped_client, wiped_res, budget=budget, upgrade_mode=True)
            wiped_map = {r.name: r for r in wiped_res}
            self.assertFalse(wiped_map["cold-restart-user-state-preserved"].passed)
            self.assertFalse(wiped_map["upgrade-migration-state-preserved"].passed)

            # Fail-closed when meminfo is unparseable (total_pss == 0.0)
            zero_client = mock.MagicMock()
            zero_client.dry_run = False
            zero_client.out_dir = Path(tmp)
            zero_client.foreground_is_app.return_value = True
            zero_client.capture_screen.return_value = (Path(tmp) / "p8_zero.png", None)
            zero_client.shell.return_value = "corrupt meminfo"
            zero_client.adb.return_value = mock.MagicMock(returncode=0, stdout="", stderr="")
            zero_client.dump_texts.side_effect = [
                ["Featured"],
                ["All Channels"],
                ["Favorites"],
            ]
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                zero_res: list[e2e.CheckResult] = []
                e2e.run_phase_8(zero_client, zero_res, budget=budget, upgrade_mode=False)
            self.assertFalse({r.name: r for r in zero_res}["cold-restart-pss-ceiling"].passed)

    def test_phase_9_dry_run_pass_and_failures(self) -> None:
        budget = e2e.load_memory_budget()
        img_a = e2e.decode_png(_gold_box_png(40, 20, 2, 2))
        img_b = e2e.decode_png(_gold_box_png(40, 20, 24, 12))

        with tempfile.TemporaryDirectory() as tmp:
            dry_client = mock.MagicMock()
            dry_client.dry_run = True
            dry_res: list[e2e.CheckResult] = []
            e2e.run_phase_9(dry_client, dry_res, budget=budget, scroll_steps=6, zap_count=2)
            self.assertTrue(all(r.passed for r in dry_res))

            # Live pass
            client = mock.MagicMock()
            client.dry_run = False
            client.out_dir = Path(tmp)
            client.foreground_is_app.return_value = True
            client.capture_screen.side_effect = [(Path(tmp) / "a.png", img_a), (Path(tmp) / "b.png", img_b)]
            mem_seq = iter([
                self._mem(150000, native_kb=25000, gfx_kb=20000),  # scroll mem
                self._mem(150000, native_kb=25000, gfx_kb=20000),  # pre soak
                self._mem(170000, native_kb=35000, gfx_kb=25000),  # post soak (+10MB native <= 40MB)
            ])
            client.shell.side_effect = lambda *cmd, **_kw: (
                "Total frames rendered: 120\nJanky frames: 6 (5.00%)\n95th percentile: 16ms\n"
                if "gfxinfo" in cmd
                else (next(mem_seq) if "meminfo" in cmd else "")
            )
            client.adb.return_value = mock.MagicMock(returncode=0, stdout="I/Player: ok\n", stderr="")

            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                results: list[e2e.CheckResult] = []
                e2e.run_phase_9(client, results, budget=budget, scroll_steps=6, zap_count=3)
            self.assertTrue(all(r.passed for r in results), msg=str(results))
            self.assertTrue((Path(tmp) / "logcat_soak.txt").is_file())
            clear_calls = [
                c for c in client.adb.call_args_list if c.args[:2] == ("logcat", "-c")
            ]
            self.assertEqual(len(clear_calls), 1)
            zap_keys = [
                c.args[0] for c in client.key.call_args_list if c.args[0] == e2e.KEY_CHANNEL_UP
            ]
            self.assertEqual(len(zap_keys), 3)

            # Live failures: bad jank/p95, foreground drop, native leak, bloated PSS/gfx, crash
            bad_client = mock.MagicMock()
            bad_client.dry_run = False
            bad_client.out_dir = Path(tmp)
            bad_client.foreground_is_app.side_effect = [True, False]
            bad_client.capture_screen.side_effect = [(Path(tmp) / "a.png", img_a), (Path(tmp) / "b.png", img_b)]
            bad_mem = iter([
                self._mem(150000, native_kb=25000, gfx_kb=50000),  # scroll gfx > 40MB
                self._mem(150000, native_kb=25000, gfx_kb=20000),  # pre soak
                self._mem(300000, native_kb=90000, gfx_kb=55000),  # post soak: pss>260, gfx>40, native +65MB
            ])
            bad_client.shell.side_effect = lambda *cmd, **_kw: (
                "Total frames rendered: 100\nJanky frames: 25 (25.00%)\n95th percentile: 32ms\n"
                if "gfxinfo" in cmd
                else (next(bad_mem) if "meminfo" in cmd else "")
            )
            bad_client.adb.return_value = mock.MagicMock(
                returncode=0, stdout="E/ReactNativeJS: Unhandled JS Exception: leak\n", stderr=""
            )
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                bad_res: list[e2e.CheckResult] = []
                e2e.run_phase_9(bad_client, bad_res, budget=budget, scroll_steps=6, zap_count=4)
            bad_map = {r.name: r for r in bad_res}
            self.assertFalse(bad_map["channels-large-scroll-jank"].passed)
            self.assertFalse(bad_map["channels-large-scroll-p95"].passed)
            self.assertFalse(bad_map["channels-large-scroll-graphics-ceiling"].passed)
            self.assertFalse(bad_map["zap-soak-foreground-stable"].passed)
            self.assertFalse(bad_map["zap-soak-pss-ceiling"].passed)
            self.assertFalse(bad_map["zap-soak-graphics-ceiling"].passed)
            self.assertFalse(bad_map["zap-soak-native-heap-growth"].passed)
            self.assertFalse(bad_map["zap-soak-no-crashes"].passed)

            # Fail-closed when meminfo is unparseable
            zero_client = mock.MagicMock()
            zero_client.dry_run = False
            zero_client.out_dir = Path(tmp)
            zero_client.foreground_is_app.return_value = True
            zero_client.capture_screen.side_effect = [(Path(tmp) / "a.png", img_a), (Path(tmp) / "b.png", img_b)]
            zero_client.shell.side_effect = lambda *cmd, **_kw: (
                "Total frames rendered: 10\n" if "gfxinfo" in cmd else "garbage meminfo"
            )
            zero_client.adb.return_value = mock.MagicMock(returncode=0, stdout="", stderr="")
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                zero_res: list[e2e.CheckResult] = []
                e2e.run_phase_9(zero_client, zero_res, budget=budget, scroll_steps=5, zap_count=1)
            zero_map = {r.name: r for r in zero_res}
            self.assertFalse(zero_map["channels-large-scroll-graphics-ceiling"].passed)
            self.assertFalse(zero_map["zap-soak-pss-ceiling"].passed)
            self.assertFalse(zero_map["zap-soak-graphics-ceiling"].passed)
            self.assertFalse(zero_map["zap-soak-native-heap-growth"].passed)

    def test_phase_10_dry_run_pass_recovery_and_failures(self) -> None:
        budget = e2e.load_memory_budget()
        settings_ok = [
            "Appearance",
            "Playlists",
            "EPG Sources",
            "Memory & Cache Inspector",
            "50 channels • Last updated: Today",
        ]
        epg_ok = ["EPG Sources", "Configured XMLTV Sources (1)"]
        inspector_ok = [
            "Memory & Cache Inspector",
            "NORMAL",
            "TvMemoryGovernor Mode",
            "Budget vs. Live Usage",
            "Glide Disk Cache",
            "10.0 / 40.0 MB (25%)",
            "IPTV SQLite Catalog",
            "4.2 / 15.0 MB (28%)",
            "AsyncStorage Preferences",
            "0.2 / 0.5 MB (40%)",
            "IPTV EPG SQLite",
            "3.4 / 12.0 MB (28%)",
            "Telemetry Ring (2 Events)",
        ]
        purge_ok = [
            "Memory & Cache Inspector",
            "Budget vs. Live Usage",
            "IPTV EPG SQLite",
            "0.1 / 12.0 MB (1%)",
            "Purged successfully (Freed 10.0 MB)",
        ]

        with tempfile.TemporaryDirectory() as tmp:
            dry_client = mock.MagicMock()
            dry_client.dry_run = True
            dry_res: list[e2e.CheckResult] = []
            e2e.run_phase_10(dry_client, dry_res, budget=budget)
            self.assertEqual([r.name for r in dry_res], list(e2e._PHASE_10_CHECKS))
            self.assertTrue(all(r.passed for r in dry_res))

            # Live pass using async loading poll + 1-row recovery path + visual governor transitions
            img_enforce = e2e.decode_png(_gold_box_png(40, 20, 2, 2))
            img_observe = e2e.decode_png(_gold_box_png(40, 20, 16, 2))
            img_off = e2e.decode_png(_gold_box_png(40, 20, 30, 2))
            client = mock.MagicMock()
            client.dry_run = False
            client.out_dir = Path(tmp)
            client.foreground_is_app.return_value = True
            client.capture_screen.side_effect = [
                (Path(tmp) / "p10_enf.png", img_enforce),
                (Path(tmp) / "p10_obs.png", img_observe),
                (Path(tmp) / "p10_off.png", img_off),
                (Path(tmp) / "p10_purge.png", None),
            ]
            client.dump_texts.side_effect = [
                settings_ok,                                                   # Settings (pre)
                epg_ok,                                                        # EPG Sources (pre)
                ["About doggyTv"],                                             # First attempt missed by 1 row
                ["Memory & Cache Inspector", "Reading memory snapshot..."],    # Recovery hit loading state
                inspector_ok,                                                  # Recovery finished loading
                inspector_ok,                                                  # After governor toggle
                inspector_ok,                                                  # Scrolled bottom bars
                purge_ok,                                                      # After purge
                epg_ok,                                                        # EPG Sources (post)
                settings_ok,                                                   # Settings (post)
            ]
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "sleep"),
            ):
                results: list[e2e.CheckResult] = []
                e2e.run_phase_10(client, results, budget=budget)
            res_map = {r.name: r for r in results}
            self.assertTrue(all(r.passed for r in results), msg=str(results))
            self.assertIn("freed_mb=10.0", res_map["inspector-purge-all-caches"].detail)
            self.assertIn("post_purge_max=0.5MB", res_map["inspector-epg-sqlite-post-purge"].detail)

            # Budget overrun + UI budget mismatch + purge fail + post-purge EPG overrun + back fail
            over_texts = [
                "Memory & Cache Inspector",
                "CRITICAL",
                "Budget vs. Live Usage",
                "Glide Disk Cache",
                "55.0 / 80.0 MB (69%)",
                "IPTV SQLite Catalog",
                "20.0 / 15.0 MB (100%)",
                "AsyncStorage Preferences",
                "0.9 / 0.5 MB (100%)",
                "IPTV EPG SQLite",
                "14.0 / 24.0 MB (58%)",
            ]
            over_purge_texts = [
                "No toast",
                "IPTV EPG SQLite",
                "0.6 / 12.0 MB (5%)",
            ]
            over_client = mock.MagicMock()
            over_client.dry_run = False
            over_client.out_dir = Path(tmp)
            # Foregrounds: pre-EPG back(True), post-gov(True), Inspector back(False)
            over_client.foreground_is_app.side_effect = [True, True, False]
            over_client.capture_screen.return_value = (Path(tmp) / "p10_over.png", None)
            over_client.dump_texts.side_effect = [
                ["Appearance", "Playlists"],  # Settings (0 playlists -> defaults to 1 row)
                epg_ok,                       # EPG Sources (pre)
                over_texts,                   # Inspector opened
                ["Other"],                    # Governor check fails
                over_texts,                   # Scrolled bars
                over_purge_texts,             # Purge failed & post-purge EPG > 0.5 MB
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
                over_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(over_client, over_res, budget=budget)
            over_map = {r.name: r for r in over_res}
            self.assertTrue(over_map["inspector-opened"].passed)
            self.assertFalse(over_map["inspector-sqlite-catalog-budget"].passed)
            self.assertFalse(over_map["inspector-asyncstorage-budget"].passed)
            self.assertFalse(over_map["inspector-glide-disk-budget"].passed)
            self.assertIn("BUDGET MISMATCH", over_map["inspector-glide-disk-budget"].detail)
            self.assertFalse(over_map["inspector-epg-sqlite-budget"].passed)
            self.assertIn("BUDGET MISMATCH", over_map["inspector-epg-sqlite-budget"].detail)
            self.assertFalse(over_map["inspector-governor-mode-toggle"].passed)
            self.assertFalse(over_map["inspector-purge-all-caches"].passed)
            self.assertFalse(over_map["inspector-epg-sqlite-post-purge"].passed)
            self.assertFalse(over_map["inspector-back-to-settings"].passed)
            self.assertFalse(over_map["inspector-post-purge-playlists-retained"].passed)
            self.assertFalse(over_map["inspector-post-purge-epg-sources-retained"].passed)

            # Fail-closed when app backgrounds/crashes during governor toggle: ZERO purge keys sent
            gov_bg_client = mock.MagicMock()
            gov_bg_client.dry_run = False
            gov_bg_client.out_dir = Path(tmp)
            gov_bg_client.foreground_is_app.side_effect = [True, False]
            gov_bg_client.capture_screen.return_value = (Path(tmp) / "p10_bg.png", None)
            gov_bg_client.dump_texts.side_effect = [
                ["Appearance", "Playlists"],
                epg_ok,
                inspector_ok,
                ["TvMemoryGovernor Mode"],
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
                gov_bg_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(gov_bg_client, gov_bg_res, budget=budget)
            gov_bg_map = {r.name: r for r in gov_bg_res}
            self.assertEqual(len(gov_bg_res), len(e2e._PHASE_10_CHECKS))
            self.assertFalse(gov_bg_map["inspector-governor-mode-toggle"].passed)
            self.assertFalse(gov_bg_map["inspector-epg-sqlite-budget"].passed)
            self.assertFalse(gov_bg_map["inspector-epg-sqlite-post-purge"].passed)
            self.assertFalse(gov_bg_map["inspector-post-purge-playlists-retained"].passed)
            self.assertFalse(gov_bg_map["inspector-post-purge-epg-sources-retained"].passed)
            self.assertFalse(gov_bg_map["inspector-purge-all-caches"].passed)
            self.assertIn("no longer in foreground", gov_bg_map["inspector-purge-all-caches"].detail)
            gov_bg_keys = [c.args[0] for c in gov_bg_client.key.call_args_list]
            # Last key sent must be the final restore KEY_CENTER — no KEY_DOWN/purge sequence
            self.assertEqual(gov_bg_keys[-3:], [e2e.KEY_LEFT, e2e.KEY_LEFT, e2e.KEY_CENTER])

            # Cross-dump boundary regression: trailing label in dump 1 must NOT steal dump 2's usage value
            split_client = mock.MagicMock()
            split_client.dry_run = False
            split_client.out_dir = Path(tmp)
            split_client.foreground_is_app.return_value = True
            split_client.capture_screen.side_effect = [
                (Path(tmp) / "p10_s1.png", img_enforce),
                (Path(tmp) / "p10_s2.png", img_observe),
                (Path(tmp) / "p10_s3.png", img_off),
                (Path(tmp) / "p10_s4.png", None),
            ]
            split_client.dump_texts.side_effect = [
                ["Appearance", "Playlists"],
                epg_ok,
                ["Memory & Cache Inspector", "Budget vs. Live Usage", "IPTV SQLite Catalog"],
                ["TvMemoryGovernor Mode"],
                ["5.0 / 40.0 MB (13%)", "Glide Disk Cache", "5.0 / 40.0 MB (13%)"],
                purge_ok,
                epg_ok,
                ["Appearance", "Playlists"],
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
                split_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(split_client, split_res, budget=budget)
            split_map = {r.name: r for r in split_res}
            self.assertFalse(split_map["inspector-sqlite-catalog-budget"].passed)
            self.assertIn("Missing 'IPTV SQLite Catalog'", split_map["inspector-sqlite-catalog-budget"].detail)

            # Fail-closed when Inspector fails to open: ZERO mutating keys after open/recovery
            miss_client = mock.MagicMock()
            miss_client.dry_run = False
            miss_client.out_dir = Path(tmp)
            miss_client.foreground_is_app.return_value = True
            miss_client.capture_screen.return_value = (Path(tmp) / "p10_miss.png", None)
            miss_client.dump_texts.side_effect = [
                ["Appearance", "Playlists"],
                epg_ok,
                ["Nothing here"],
                ["Nothing here"],
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
                miss_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(miss_client, miss_res, budget=budget)
            miss_map = {r.name: r for r in miss_res}
            self.assertEqual(len(miss_res), len(e2e._PHASE_10_CHECKS))
            self.assertFalse(miss_map["inspector-opened"].passed)
            self.assertFalse(miss_map["inspector-sqlite-catalog-budget"].passed)
            self.assertFalse(miss_map["inspector-asyncstorage-budget"].passed)
            self.assertFalse(miss_map["inspector-glide-disk-budget"].passed)
            self.assertFalse(miss_map["inspector-epg-sqlite-budget"].passed)
            self.assertFalse(miss_map["inspector-governor-mode-toggle"].passed)
            self.assertFalse(miss_map["inspector-purge-all-caches"].passed)
            self.assertFalse(miss_map["inspector-epg-sqlite-post-purge"].passed)
            self.assertFalse(miss_map["inspector-back-to-settings"].passed)
            self.assertFalse(miss_map["inspector-post-purge-playlists-retained"].passed)
            self.assertFalse(miss_map["inspector-post-purge-epg-sources-retained"].passed)
            self.assertIn("refusing to send mutating keys", miss_map["inspector-purge-all-caches"].detail)
            # Last key sent must be the recovery KEY_CENTER — no subsequent KEY_RIGHT/KEY_DOWN/KEY_CENTER purge sequence
            dispatched = [c.args[0] for c in miss_client.key.call_args_list]
            self.assertEqual(dispatched[-3:], [e2e.KEY_BACK, e2e.KEY_DOWN, e2e.KEY_CENTER])


class EpgStage2BTests(unittest.TestCase):
    def test_budget_loader_and_numeric_guards(self) -> None:
        budget = e2e.load_memory_budget()
        assert budget is not None
        self.assertEqual(budget["subsystems"]["iptvEpgSqlite"]["lowRam"]["maxMb"], 12)
        self.assertEqual(budget["subsystems"]["iptvEpgSqlite"]["standard"]["maxMb"], 24)
        self.assertEqual(e2e.get_subsystem_max_mb(budget, "iptvEpgSqlite", "lowRam", 12.0, 24.0), 12.0)
        self.assertEqual(e2e.get_subsystem_max_mb(budget, "iptvEpgSqlite", "standard", 12.0, 24.0), 24.0)

        with tempfile.TemporaryDirectory() as tmp:
            bad_json = Path(tmp) / "bad.json"
            bad_json.write_text('["not", "a", "dict"]', encoding="utf-8")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                self.assertIsNone(e2e.load_memory_budget(bad_json))
            self.assertIn("expected JSON object", buf.getvalue())

        # Non-dict / missing / invalid / bool / non-finite / negative fallbacks
        self.assertEqual(e2e.get_subsystem_max_mb(None, "iptvEpgSqlite", "lowRam", 12.0, 24.0), 12.0)
        self.assertEqual(e2e.get_subsystem_max_mb({"subsystems": []}, "x", "lowRam", 12.0, 24.0), 12.0)
        self.assertEqual(e2e.get_subsystem_max_mb({"subsystems": {"x": []}}, "x", "lowRam", 12.0, 24.0), 12.0)
        self.assertEqual(e2e.get_subsystem_max_mb({"subsystems": {"x": {"lowRam": []}}}, "x", "lowRam", 12.0, 24.0), 12.0)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            for bad_val in (True, "12", -1, 0, float("nan"), float("inf")):
                cfg = {"subsystems": {"iptvEpgSqlite": {"standard": {"maxMb": bad_val}}}}
                self.assertEqual(e2e.get_subsystem_max_mb(cfg, "iptvEpgSqlite", "standard", 12.0, 24.0), 24.0)
            self.assertEqual(
                e2e._get_async_storage_max_mb({"subsystems": {"asyncStorage": {"lowRam": {"maxBytes": False}}}}, "lowRam"),
                0.5,
            )
        self.assertEqual(e2e._get_async_storage_max_mb(None, "standard"), 1.0)

        # detect_ram_tier guards against non-dict budget and invalid threshold
        client = mock.MagicMock()
        client.dry_run = False
        client.shell.side_effect = lambda *cmd, **_kw: "MemTotal:        2048000 kB\n" if "/proc/meminfo" in cmd else "false"
        tbuf = io.StringIO()
        with (
            mock.patch.dict(os.environ, {}, clear=True),
            contextlib.redirect_stdout(tbuf),
        ):
            self.assertEqual(e2e.detect_ram_tier(client, budget="not-a-dict"), "standard")  # type: ignore[arg-type]
            self.assertEqual(e2e.detect_ram_tier(client, budget={"thresholds": {"lowRamTotalMemMbCeiling": True}}), "standard")
            self.assertEqual(e2e.detect_ram_tier(client, budget={"thresholds": {"lowRamTotalMemMbCeiling": float("nan")}}), "standard")
        self.assertIn("thresholds.lowRamTotalMemMbCeiling", tbuf.getvalue())

    def test_mask_url_for_display(self) -> None:
        self.assertEqual(e2e.mask_url_for_display("https://example.com/epg.xml.gz"), "https://example.com/epg.xml.gz")
        self.assertEqual(e2e.mask_url_for_display("http://example.com:80"), "http://example.com/")
        self.assertEqual(e2e.mask_url_for_display("https://example.com:443/g.xml?tok=secret#frag"), "https://example.com/g.xml")
        self.assertEqual(e2e.mask_url_for_display("http://user:pw@192.168.1.50:8080/guide.xml?a=1"), "http://192.168.1.50:8080/guide.xml")
        self.assertEqual(e2e.mask_url_for_display("http://[::1]:8080/epg.xml"), "http://[::1]:8080/epg.xml")
        long_path = "/" + "a" * 80
        self.assertEqual(e2e.mask_url_for_display(f"https://example.com{long_path}"), f"https://example.com/{'a' * 63}...")
        for bad in (
            123,
            "",
            "ftp://example.com/epg.xml",
            "http://user:secret?x@evil.com/epg.xml",
            "http://example.com/\n[P10][PASS] fake",
            "http://example.com/\x9b31mfake",
            "http://example.com/\x85fake",
            "http://example.com/\u2028fake",
            "http://example.com/a\\b",
            "http://evil.com\\@victim.com/",
            "http://example.com:99999/epg.xml",
            "http:///epg.xml",
        ):
            self.assertEqual(e2e.mask_url_for_display(bad), "<invalid-url>", msg=repr(bad))  # type: ignore[arg-type]

    def test_validate_epg_fixture_url_and_cli(self) -> None:
        self.assertEqual(e2e.validate_epg_fixture_url("https://epg.example.com/guide.xml.gz"), ("https://epg.example.com/guide.xml.gz", False))
        self.assertEqual(e2e.validate_epg_fixture_url("http://192.168.1.50:8080/epg.xml"), ("http://192.168.1.50:8080/epg.xml", True))
        self.assertEqual(e2e.validate_epg_fixture_url("http://10.0.0.5/epg.xml"), ("http://10.0.0.5/epg.xml", True))
        self.assertEqual(e2e.validate_epg_fixture_url("http://172.16.4.2:9000/epg.xml"), ("http://172.16.4.2:9000/epg.xml", True))
        self.assertEqual(e2e.validate_epg_fixture_url("http://172.32.0.1/epg.xml"), ("http://172.32.0.1/epg.xml", False))
        self.assertEqual(e2e.validate_epg_fixture_url("https://123.example.com/a.xml"), ("https://123.example.com/a.xml", False))

        invalid_urls = [
            123,
            "",
            "-http://example.com/epg.xml",
            "HTTP://example.com/epg.xml",
            "ftp://example.com/epg.xml",
            "file:///sdcard/epg.xml",
            "javascript:alert(1)",
            "https://example.com/" + "a" * 520,
            "https://example.com/epg.xml?token=1&b=2",
            "https://example.com/epg.xml#frag",
            "https://example.com/a%20b.xml",
            "https://example.com/epg.xml;id",
            "https://user:pass@example.com/epg.xml",
            "https://example.com:/epg.xml",
            "http://example.com:5555/epg.xml",
            "http://example.com:99999/epg.xml",
            "http:///epg.xml",
            "http://example.com./epg.xml",
            "http://localhost/epg.xml",
            "http://sub.localhost/epg.xml",
            "http://nas.local/epg.xml",
            "http://[::1]:8080/epg.xml",
            "http://2130706433/epg.xml",
            "http://0x7f000001/epg.xml",
            "http://127.1/epg.xml",
            "http://0177.0.0.1/epg.xml",
            "http://0x7f.0.0.1/epg.xml",
            "http://999.0.0.1/epg.xml",
            "http://0.0.0.0/epg.xml",
            "http://127.0.0.1/epg.xml",
            "http://169.254.169.254/latest/meta-data",
            "http://100.64.0.1/epg.xml",
            "http://224.0.0.1/epg.xml",
            "http://240.0.0.1/epg.xml",
            "http://192.0.2.1/epg.xml",
            "http://198.51.100.1/epg.xml",
            "http://203.0.113.1/epg.xml",
            "http://a..b.com/epg.xml",
            "http://-bad.example.com/epg.xml",
        ]
        for bad in invalid_urls:
            with self.assertRaises(ValueError, msg=repr(bad)):
                e2e.validate_epg_fixture_url(bad)  # type: ignore[arg-type]

        # Default --phases preserved and CLI rejects empty/invalid --epg-fixture-url with exit 2
        parser = e2e.build_parser()
        default_args = parser.parse_args(["--ip", "192.168.1.50"])
        self.assertEqual(default_args.phases, "0,1,2,3,4,5,6,7,8,9,10")
        err_buf = io.StringIO()
        with contextlib.redirect_stderr(err_buf):
            for bad_cli in ("", "http://127.0.0.1/epg.xml", "http://user:pw@example.com/a.xml?tok=1"):
                with self.assertRaises(SystemExit) as ctx:
                    e2e.main(["--ip", "192.168.1.50", "--epg-fixture-url", bad_cli])
                self.assertEqual(ctx.exception.code, 2)
        self.assertNotIn("pw", err_buf.getvalue())
        self.assertNotIn("tok=1", err_buf.getvalue())

        with tempfile.TemporaryDirectory() as tmp:
            out_buf = io.StringIO()
            with contextlib.redirect_stdout(out_buf):
                code = e2e.main([
                    "--ip",
                    "192.168.1.50",
                    "--phases",
                    "0,10",
                    "--epg-fixture-url",
                    "http://192.168.1.50:8080/epg.xml",
                    "--dry-run",
                    "--out-dir",
                    tmp,
                ])
            self.assertEqual(code, 0)
            payload = json.loads((Path(tmp) / "report.json").read_text(encoding="utf-8"))
            names = {c["name"] for c in payload["checks"]}
            self.assertIn("manifest-no-jiotv-scheme", names)
            self.assertIn("inspector-epg-sqlite-budget", names)
            self.assertIn("inspector-epg-sqlite-post-purge", names)
            self.assertIn("inspector-post-purge-playlists-retained", names)
            self.assertIn("inspector-post-purge-epg-sources-retained", names)

    def test_screen_matchers_counters_polls_and_budget_evaluator(self) -> None:
        # Real Fire TV Settings screen contains EPG Sources & Memory & Cache Inspector labels simultaneously
        self.assertTrue(e2e._is_settings_screen(["Appearance", "Dark Mode: On", "Playlists", "Memory & Cache Inspector", "EPG Sources"]))
        self.assertTrue(e2e._is_settings_screen(["Appearance", "Dark Mode: Off"]))
        self.assertFalse(e2e._is_settings_screen([]))
        self.assertFalse(e2e._is_settings_screen(["Appearance", "M3U playlists with x-tvg-url automatically appear here"]))
        self.assertFalse(e2e._is_settings_screen(["Appearance", "Playlists", "Configured XMLTV Sources (1)"]))
        self.assertFalse(e2e._is_settings_screen(["Appearance", "Playlists", "Budget vs. Live Usage"]))

        self.assertEqual(e2e.parse_epg_source_count(["Configured XMLTV Sources (3)"]), 3)
        self.assertEqual(e2e.parse_epg_source_count(["Configured XMLTV Sources (0)", "No XMLTV Sources Configured"]), 0)
        self.assertIsNone(e2e.parse_epg_source_count(["Configured XMLTV Sources (0)"]))  # still loading
        self.assertIsNone(e2e.parse_epg_source_count(["Unrelated"]))

        # _poll_epg_sources_loaded waits past loading (0), exits early on wrong screen, and times out
        c1 = mock.MagicMock()
        c1.dump_texts.side_effect = [
            ["Configured XMLTV Sources (0)"],
            ["Configured XMLTV Sources (2)"],
        ]
        with mock.patch.object(e2e.time, "sleep"):
            self.assertEqual(e2e._poll_epg_sources_loaded(c1), ["Configured XMLTV Sources (2)"])

        c2 = mock.MagicMock()
        c2.dump_texts.return_value = ["About doggyTv"]
        self.assertEqual(e2e._poll_epg_sources_loaded(c2), ["About doggyTv"])

        c3 = mock.MagicMock()
        c3.dump_texts.return_value = ["Configured XMLTV Sources (0)"]
        mono = iter([0.0, 6.0])
        with mock.patch.object(e2e.time, "monotonic", side_effect=lambda: next(mono, 7.0)):
            self.assertEqual(e2e._poll_epg_sources_loaded(c3), ["Configured XMLTV Sources (0)"])

        # _poll_purge_completed retries transient empty dumps and waits while Purging... is visible
        p1 = mock.MagicMock()
        p1.dump_texts.side_effect = [[], ["Purging..."], ["Purged successfully (Freed 2.0 MB)"]]
        with mock.patch.object(e2e.time, "sleep"):
            self.assertEqual(e2e._poll_purge_completed(p1), ["Purged successfully (Freed 2.0 MB)"])

        p2 = mock.MagicMock()
        p2.dump_texts.return_value = ["Purging..."]
        pmono = iter([0.0, 5.0])
        with mock.patch.object(e2e.time, "monotonic", side_effect=lambda: next(pmono, 6.0)):
            self.assertEqual(e2e._poll_purge_completed(p2), ["Purging..."])

        # _evaluate_budget_bar edge cases
        ok, detail = e2e._evaluate_budget_bar({"used_mb": 0.5, "budget_mb": 12.0}, "IPTV EPG SQLite", 12.0, "lowRam", ceiling_mb=0.5)
        self.assertTrue(ok)
        self.assertIn("post_purge_max=0.5MB", detail)
        self.assertFalse(e2e._evaluate_budget_bar(None, "IPTV EPG SQLite", 12.0, "lowRam")[0])
        self.assertFalse(e2e._evaluate_budget_bar({"used_mb": True, "budget_mb": 12.0}, "IPTV EPG SQLite", 12.0, "lowRam")[0])
        self.assertFalse(e2e._evaluate_budget_bar({"used_mb": float("inf"), "budget_mb": 12.0}, "IPTV EPG SQLite", 12.0, "lowRam")[0])

    def test_phase_10_epg_fail_closed_standard_tier_and_retention(self) -> None:
        budget = e2e.load_memory_budget()
        img_a = e2e.decode_png(_gold_box_png(40, 20, 2, 2))
        img_b = e2e.decode_png(_gold_box_png(40, 20, 16, 2))
        img_c = e2e.decode_png(_gold_box_png(40, 20, 30, 2))

        with tempfile.TemporaryDirectory() as tmp:
            # 1. Invalid fixture URL passed directly fails closed with 0 keys even in dry-run
            bad_url_client = mock.MagicMock()
            bad_url_client.dry_run = True
            bad_url_res: list[e2e.CheckResult] = []
            e2e.run_phase_10(bad_url_client, bad_url_res, budget=budget, epg_fixture_url="http://127.0.0.1/epg.xml")
            self.assertEqual(len(bad_url_res), len(e2e._PHASE_10_CHECKS))
            self.assertTrue(all(not r.passed for r in bad_url_res))
            bad_url_client.key.assert_not_called()

            # 2. Unconfirmed Settings fails closed with 0 KEY_DOWN/KEY_CENTER keys
            no_set = mock.MagicMock()
            no_set.dry_run = False
            no_set.out_dir = Path(tmp)
            no_set.dump_texts.return_value = ["M3U playlists with x-tvg-url automatically appear here"]
            no_set_res: list[e2e.CheckResult] = []
            e2e.run_phase_10(no_set, no_set_res, budget=budget)
            self.assertEqual(len(no_set_res), len(e2e._PHASE_10_CHECKS))
            self.assertTrue(all(not r.passed for r in no_set_res))
            no_set_keys = [c.args[0] for c in no_set.key.call_args_list]
            # Only _open_sidebar_tab(4) (12 keys) + scroll-to-top (12 KEY_UP) — 0 post-Settings keys
            self.assertEqual(len(no_set_keys), 24)
            self.assertEqual(no_set_keys[-12:], [e2e.KEY_UP] * 12)

            # 3. Unconfirmed pre-EPG Sources (not Settings) fails closed with 0 UP/BACK keys
            bad_epg = mock.MagicMock()
            bad_epg.dry_run = False
            bad_epg.out_dir = Path(tmp)
            bad_epg.dump_texts.side_effect = [["Appearance", "Playlists"], ["Unknown screen"]]
            bad_epg_res: list[e2e.CheckResult] = []
            e2e.run_phase_10(bad_epg, bad_epg_res, budget=budget)
            self.assertTrue(all(not r.passed for r in bad_epg_res))
            self.assertIn("EPG Sources screen unconfirmed", bad_epg_res[0].detail)

            # 4. Foreground loss returning from pre-EPG Sources fails closed
            bg_pre = mock.MagicMock()
            bg_pre.dry_run = False
            bg_pre.out_dir = Path(tmp)
            bg_pre.foreground_is_app.return_value = False
            bg_pre.dump_texts.side_effect = [["Appearance", "Playlists"], ["Configured XMLTV Sources (1)"]]
            bg_pre_res: list[e2e.CheckResult] = []
            e2e.run_phase_10(bg_pre, bg_pre_res, budget=budget)
            self.assertTrue(all(not r.passed for r in bg_pre_res))
            self.assertIn("left foreground", bg_pre_res[0].detail)

            # 5. Pre-EPG stayed on Settings recovers via UP+CENTER; standard tier 24 MB + fixture retention pass
            std_client = mock.MagicMock()
            std_client.dry_run = False
            std_client.out_dir = Path(tmp)
            std_client.foreground_is_app.return_value = True
            std_client.capture_screen.side_effect = [
                (Path(tmp) / "a.png", img_a),
                (Path(tmp) / "b.png", img_b),
                (Path(tmp) / "c.png", img_c),
                (Path(tmp) / "p.png", None),
            ]
            std_insp = [
                "Memory & Cache Inspector",
                "NORMAL",
                "TvMemoryGovernor Mode",
                "Budget vs. Live Usage",
                "Glide Disk Cache",
                "20.0 / 80.0 MB (25%)",
                "IPTV SQLite Catalog",
                "8.0 / 25.0 MB (32%)",
                "AsyncStorage Preferences",
                "0.3 / 1.0 MB (30%)",
                "IPTV EPG SQLite",
                "18.0 / 24.0 MB (75%)",
            ]
            std_client.dump_texts.side_effect = [
                ["Appearance", "Playlists", "10 channels • Last updated: Today"],
                ["Appearance", "Playlists"],  # pre-EPG stayed on Settings
                std_insp,
                std_insp,
                std_insp,
                ["Purged successfully (Freed 18.0 MB)", "IPTV EPG SQLite", "0.5 / 24.0 MB (2%)"],
                ["Configured XMLTV Sources (1)"],
                ["Appearance", "Playlists", "10 channels • Last updated: Today"],
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "standard"}):
                std_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(
                    std_client,
                    std_res,
                    budget=budget,
                    epg_fixture_url="http://192.168.1.50:8080/epg.xml",
                )
            std_map = {r.name: r for r in std_res}
            self.assertTrue(std_map["inspector-epg-sqlite-budget"].passed)
            self.assertTrue(std_map["inspector-epg-sqlite-post-purge"].passed)
            self.assertFalse(std_map["inspector-post-purge-epg-sources-retained"].passed)  # pre_epg_sources was None
            self.assertIn("lan=True", std_map["inspector-post-purge-epg-sources-retained"].detail)
            self.assertTrue(std_map["inspector-post-purge-playlists-retained"].passed)

            # 6. Pre+post EPG retention with fixture (pass & fail when 0) + dropped playlist + missing post-purge bar
            ret_client = mock.MagicMock()
            ret_client.dry_run = False
            ret_client.out_dir = Path(tmp)
            ret_client.foreground_is_app.return_value = True
            ret_client.capture_screen.side_effect = [
                (Path(tmp) / "a2.png", img_a),
                (Path(tmp) / "b2.png", img_b),
                (Path(tmp) / "c2.png", img_c),
                (Path(tmp) / "p2.png", None),
            ]
            low_insp = [
                "Memory & Cache Inspector",
                "Budget vs. Live Usage",
                "TvMemoryGovernor Mode",
                "Glide Disk Cache",
                "10.0 / 40.0 MB (25%)",
                "IPTV SQLite Catalog",
                "4.0 / 15.0 MB (27%)",
                "AsyncStorage Preferences",
                "0.2 / 0.5 MB (40%)",
                "IPTV EPG SQLite",
                "3.0 / 12.0 MB (25%)",
            ]
            ret_client.dump_texts.side_effect = [
                ["Appearance", "Playlists", "10 channels • Last updated: Today", "20 channels • Last updated: Today"],
                ["Configured XMLTV Sources (0)", "No XMLTV Sources Configured"],
                low_insp,
                low_insp,
                low_insp,
                ["Purged successfully (Freed 3.0 MB)"],  # missing bar #8 post-purge
                ["Configured XMLTV Sources (0)", "No XMLTV Sources Configured"],
                ["Appearance", "Playlists", "10 channels • Last updated: Today"],  # dropped 2 -> 1
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
                ret_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(
                    ret_client,
                    ret_res,
                    budget=budget,
                    epg_fixture_url="https://example.com/guide.xml.gz",
                )
            ret_map = {r.name: r for r in ret_res}
            self.assertFalse(ret_map["inspector-epg-sqlite-post-purge"].passed)
            self.assertIn("Missing 'IPTV EPG SQLite'", ret_map["inspector-epg-sqlite-post-purge"].detail)
            self.assertFalse(ret_map["inspector-post-purge-epg-sources-retained"].passed)
            self.assertIn("fixture_ok=False", ret_map["inspector-post-purge-epg-sources-retained"].detail)
            self.assertFalse(ret_map["inspector-post-purge-playlists-retained"].passed)

            # 7. Still-purging timeout + unconfirmed post-EPG screen skips scroll keys
            tp_client = mock.MagicMock()
            tp_client.dry_run = False
            tp_client.out_dir = Path(tmp)
            tp_client.foreground_is_app.return_value = True
            tp_client.capture_screen.side_effect = [
                (Path(tmp) / "a3.png", img_a),
                (Path(tmp) / "b3.png", img_b),
                (Path(tmp) / "c3.png", img_c),
                (Path(tmp) / "p3.png", None),
            ]
            tp_client.dump_texts.side_effect = [
                ["Appearance", "Playlists"],
                ["Configured XMLTV Sources (1)"],
                low_insp,
                low_insp,
                low_insp,
                ["Purging..."],
                ["Unknown screen"],
            ]
            pmono = iter([0.0, 0.0, 0.0, 5.0])
            with (
                mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}),
                mock.patch.object(e2e.time, "monotonic", side_effect=lambda: next(pmono, 6.0)),
                mock.patch.object(e2e.time, "sleep"),
            ):
                tp_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(tp_client, tp_res, budget=budget)
            tp_map = {r.name: r for r in tp_res}
            self.assertFalse(tp_map["inspector-purge-all-caches"].passed)
            self.assertFalse(tp_map["inspector-epg-sqlite-post-purge"].passed)
            self.assertIn("still in progress", tp_map["inspector-epg-sqlite-post-purge"].detail)
            self.assertFalse(tp_map["inspector-post-purge-playlists-retained"].passed)
            self.assertIn("post-purge screen unconfirmed", tp_map["inspector-post-purge-playlists-retained"].detail)

            # 8. Foreground loss returning from post-EPG Sources skips scroll keys
            fg_post = mock.MagicMock()
            fg_post.dry_run = False
            fg_post.out_dir = Path(tmp)
            fg_post.foreground_is_app.side_effect = [True, True, True, False]
            fg_post.capture_screen.side_effect = [
                (Path(tmp) / "a4.png", img_a),
                (Path(tmp) / "b4.png", img_b),
                (Path(tmp) / "c4.png", img_c),
                (Path(tmp) / "p4.png", None),
            ]
            fg_post.dump_texts.side_effect = [
                ["Appearance", "Playlists"],
                ["Configured XMLTV Sources (1)"],
                low_insp,
                low_insp,
                low_insp,
                ["Purged successfully (Freed 3.0 MB)", "IPTV EPG SQLite", "0.0 / 12.0 MB (0%)"],
                ["Configured XMLTV Sources (1)"],
            ]
            with mock.patch.dict(os.environ, {"DOGGYTV_RAM_TIER": "lowRam"}):
                fg_post_res: list[e2e.CheckResult] = []
                e2e.run_phase_10(fg_post, fg_post_res, budget=budget)
            fg_post_map = {r.name: r for r in fg_post_res}
            self.assertTrue(fg_post_map["inspector-post-purge-epg-sources-retained"].passed)
            self.assertFalse(fg_post_map["inspector-post-purge-playlists-retained"].passed)
            self.assertIn("left foreground", fg_post_map["inspector-post-purge-playlists-retained"].detail)


if __name__ == "__main__":
    unittest.main()
