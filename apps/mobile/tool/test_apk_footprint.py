"""Offline diagnostic and gate tests: python3 -B apps/mobile/tool/test_apk_footprint.py."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from apk_footprint import footprint


CHECK = Path(__file__).resolve().with_name("check_apk_size.sh")


class ApkFootprintTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.apk = self.root / "fixture.apk"
        self.budget = self.root / "budget.json"
        with ZipFile(self.apk, "w") as build:
            build.writestr("lib/arm64-v8a/libflutter.so", b"a" * 101, ZIP_STORED)
            build.writestr("lib/arm64-v8a/libapp.so", b"b" * 137, ZIP_DEFLATED)
            build.writestr("lib/armeabi-v7a/private-name.so", b"c" * 83, ZIP_STORED)
            build.writestr("lib/private-abi/private-name.so", b"d" * 71, ZIP_STORED)
            build.writestr("assets/flutter_assets/private-name", b"e" * 63, ZIP_STORED)
            build.writestr("classes2.dex", b"f" * 47, ZIP_DEFLATED)
            build.writestr("res/private-name", b"g" * 31, ZIP_STORED)

    def gate(self, maximum):
        self.budget.write_text(json.dumps({"maxBytes": maximum}), encoding="utf-8")
        return subprocess.run(
            ["bash", str(CHECK), "--apk", str(self.apk), "--budget", str(self.budget)],
            capture_output=True,
            text=True,
            check=False,
        )

    def test_entry_totals_and_overhead_reconcile_to_exact_file_length(self):
        size, overhead, groups = footprint(self.apk)
        with ZipFile(self.apk) as archive:
            dart_compressed = archive.getinfo("lib/arm64-v8a/libapp.so").compress_size
        self.assertEqual(size, self.apk.stat().st_size)
        self.assertEqual(groups["native/arm64-v8a/flutter-engine"], [101, 101])
        self.assertEqual(groups["native/arm64-v8a/dart-aot"], [dart_compressed, 0])
        self.assertEqual(groups["native/armeabi-v7a/other"], [83, 83])
        self.assertEqual(groups["native/other-abi/other"], [71, 71])
        self.assertEqual(groups["flutter-assets"], [63, 63])
        self.assertEqual(groups["android-resources"], [31, 31])
        self.assertGreater(overhead, 0)
        self.assertEqual(overhead + sum(group[0] for group in groups.values()), size)

    def test_over_budget_stays_red_and_reports_only_named_categories(self):
        result = self.gate(self.apk.stat().st_size - 1)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Universal APK ZIP footprint", result.stdout)
        self.assertIn("native/arm64-v8a/flutter-engine\t101\t101", result.stdout)
        self.assertIn("::error::release APK", result.stdout)
        for private in ("private-name", "private-abi", "libflutter.so", "classes2.dex"):
            self.assertNotIn(private, result.stdout + result.stderr)

    def test_at_budget_stays_green_without_a_diagnostic(self):
        result = self.gate(self.apk.stat().st_size)
        self.assertEqual(result.returncode, 0)
        self.assertIn("within budget", result.stdout)
        self.assertNotIn("Universal APK ZIP footprint", result.stdout)

    def test_invalid_zip_does_not_mask_over_budget_failure(self):
        self.apk.write_bytes(b"not a zip")
        result = self.gate(1)
        self.assertEqual(result.returncode, 1)
        self.assertIn("APK footprint unavailable", result.stderr)
        self.assertIn("::error::release APK", result.stdout)


if __name__ == "__main__":
    unittest.main()
