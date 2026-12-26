"""Fake runner regressions; never starts a browser, service or external provider."""

import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest


HERE = pathlib.Path(__file__).resolve().parent
RUNNER = r'''#!/usr/bin/env python3
import json
import os
import pathlib
import sys

args = sys.argv[1:]
log = pathlib.Path(os.environ["CALL_LOG"])
with log.open("a") as handle:
    handle.write(json.dumps(args) + "\n")
discovery = "--list" in args
project = "mobile" if "--project=mobile" in args else "chromium"
report_path = pathlib.Path(os.environ["PLAYWRIGHT_JSON_OUTPUT_FILE"])
assert report_path.parent.stat().st_mode & 0o777 == 0o700
scenario = os.environ["SCENARIO"]
status = "skipped" if discovery else "expected"
attempts = [] if discovery else [{"status": "passed", "retry": 0}]
if scenario == "suite-fail" and not discovery:
    status, attempts = "unexpected", [{"status": "failed", "retry": 0}]
spec = {"id": "case", "file": "sample.spec.ts", "title": "case", "line": 1,
        "ok": status != "unexpected", "tests": [{"projectName": project, "projectId": project,
        "expectedStatus": "passed", "status": status, "annotations": [], "results": attempts}]}
stats = {k: int(k == status) for k in ("expected", "skipped", "flaky", "unexpected")}
report = {"suites": [{"specs": [spec]}], "stats": stats, "errors": []}
if scenario == "mismatch" and not discovery:
    spec["id"] = "other"
if scenario == "raw-global-error" and not discovery:
    report["errors"] = [{"message": "SYNTHETIC_PRIVATE_REPORT_MARKER"}]
if scenario == "missing-run" and not discovery:
    sys.exit(0)
report_path.write_text(json.dumps(report))
if scenario == "discovery-fail" and discovery:
    sys.exit(7)
if scenario == "suite-fail" and not discovery:
    sys.exit(9)
'''


class WrapperTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="nexora-browser-wrapper-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        scripts = self.root / "scripts"
        scripts.mkdir()
        for file in ("ci_playwright_evidence.py", "ci-playwright-evidence.sh"):
            shutil.copyfile(HERE / file, scripts / file)
        self.runner_temp = self.root / "runner"
        self.runner_temp.mkdir()
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        pnpm = bin_dir / "pnpm"
        pnpm.write_text(RUNNER)
        pnpm.chmod(0o755)
        self.log = self.root / "calls.jsonl"
        self.env = dict(os.environ, PATH=str(bin_dir) + ":" + os.environ["PATH"],
                        RUNNER_TEMP=str(self.runner_temp), GITHUB_ACTIONS="true", CI="true",
                        CALL_LOG=str(self.log), SCENARIO="success")

    def run_wrapper(self, *args, scenario="success", **env):
        result = subprocess.run(["bash", str(self.root / "scripts/ci-playwright-evidence.sh"), *args],
                                cwd=self.root, env=dict(self.env, SCENARIO=scenario, **env),
                                text=True, capture_output=True, timeout=15)
        self.assertEqual(list(self.runner_temp.iterdir()), [], "private reports must be cleaned")
        calls = [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []
        return result, calls

    def test_web_mobile_unchanged_project_and_reporters(self):
        result, calls = self.run_wrapper("web", "mobile")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, [
            ["--filter", "@nexora/web", "test:e2e", "--project=mobile", "--list", "--reporter=json"],
            ["--filter", "@nexora/web", "test:e2e", "--project=mobile", "--reporter=github,list,json"],
        ])
        self.assertIn("passed=1", result.stdout)

    def test_staff_keeps_all_projects(self):
        result, calls = self.run_wrapper("staff")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, [
            ["--filter", "@nexora/admin", "test:e2e", "--list", "--reporter=json"],
            ["--filter", "@nexora/admin", "test:e2e", "--reporter=github,list,json"],
        ])

    def test_creator_keeps_all_projects(self):
        result, calls = self.run_wrapper("creator")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls[-1], ["--filter", "@nexora/creator-studio", "test:e2e", "--reporter=github,list,json"])

    def test_original_nonzero_wins(self):
        result, calls = self.run_wrapper("web", "chromium", scenario="suite-fail")
        self.assertEqual(result.returncode, 9)
        self.assertEqual(len(calls), 2)

    def test_discovery_failure_preserves_actual_execution(self):
        result, calls = self.run_wrapper("web", "chromium", scenario="discovery-fail")
        self.assertEqual(result.returncode, 7)
        self.assertEqual(len(calls), 2)

    def test_successful_runner_cannot_hide_missing_case(self):
        result, calls = self.run_wrapper("web", "chromium", scenario="mismatch")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(len(calls), 2)
        self.assertIn("case-inventory-mismatch", result.stderr)

    def test_missing_report_rejected(self):
        result, _ = self.run_wrapper("web", "chromium", scenario="missing-run")
        self.assertEqual(result.returncode, 1)
        self.assertIn("unreadable-or-malformed-report", result.stderr)

    def test_global_error_redacted(self):
        result, _ = self.run_wrapper("web", "chromium", scenario="raw-global-error")
        self.assertEqual(result.returncode, 1)
        self.assertNotIn("SYNTHETIC_PRIVATE_REPORT_MARKER", result.stdout + result.stderr)

    def test_guard_refuses_non_ci(self):
        result, calls = self.run_wrapper("web", "chromium", GITHUB_ACTIONS="false")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(calls, [])

    def test_guard_refuses_bad_project(self):
        result, calls = self.run_wrapper("staff", "mobile")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
