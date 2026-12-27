import copy
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from ci_gif_positive_evidence import verify_inventory, verify_positive
from ci_playwright_evidence import EvidenceError, GIF_OPT_IN, GIF_OPT_IN_REASON
from test_ci_playwright_evidence import reports, spec


HERE = pathlib.Path(__file__).resolve().parent
FILE, TITLE = GIF_OPT_IN


def positive_reports(**kwargs):
    return reports([spec(1, TITLE, FILE, **kwargs)])


class PositiveEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {"NEXORA_GIF_COMMENTS_E2E": "1"})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_exact_single_first_pass(self):
        verify_positive(*positive_reports())

    def test_required_flag(self):
        with patch.dict(os.environ, {"NEXORA_GIF_COMMENTS_E2E": "0"}):
            with self.assertRaisesRegex(EvidenceError, "gif-opt-in-not-explicit"):
                verify_positive(*positive_reports())

    def test_wrong_inventory_file_title_and_additional_case(self):
        for cases in ([spec(1, TITLE, "other.spec.ts")], [spec(1, "other", FILE)],
                      [spec(1, TITLE, FILE), spec(2, "ordinary")]):
            with self.subTest(cases=len(cases)):
                with self.assertRaises(EvidenceError):
                    verify_inventory(reports(cases)[0])

    def test_disabled_discovery_refused(self):
        inventory, _ = positive_reports(status="skipped", attempts=["skipped"], reason=GIF_OPT_IN_REASON)
        with self.assertRaisesRegex(EvidenceError, "gif-positive-case-not-enabled"):
            verify_inventory(inventory)

    def test_actual_opt_in_skip_refused(self):
        inventory, _ = positive_reports()
        _, execution = positive_reports(status="skipped", attempts=["skipped"], reason=GIF_OPT_IN_REASON)
        with self.assertRaises(EvidenceError):
            verify_positive(inventory, execution)

    def test_flake_retry_failure_refused(self):
        for status, attempts in (("flaky", ["failed", "passed"]), ("expected", ["skipped", "passed"]),
                                 ("unexpected", ["failed"])):
            with self.subTest(status=status):
                with self.assertRaises(EvidenceError):
                    verify_positive(*positive_reports(status=status, attempts=attempts))

    def test_wrong_project_and_rewritten_identity_refused(self):
        for modifier in (lambda c: c.update(id="other"),
                         lambda c: c["tests"][0].update(projectName="mobile", projectId="mobile")):
            inventory, execution = positive_reports()
            modifier(execution["suites"][0]["suites"][0]["specs"][0])
            with self.assertRaises(EvidenceError):
                verify_positive(inventory, execution)


RUNNER = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
with open(os.environ["CALL_LOG"], "a") as f: f.write(json.dumps(args) + "\n")
discovery = "--list" in args
scenario = os.environ["SCENARIO"]
status = "skipped" if discovery else "expected"
attempts = [] if discovery else [{"status":"passed","retry":0}]
case = {"id":"gif-case", "file":"comment-gif-opt-in.spec.ts", "title":"explicit synthetic GIF opt-in enables real upload, exact GIF-only comment and manual original playback", "line":1, "ok": True, "tests":[{"projectName":"chromium","projectId":"chromium","status":status,"expectedStatus":"passed","annotations":[],"results":attempts}]}
if discovery and scenario == "wrong-case": case["file"] = "wrong.spec.ts"
if not discovery and scenario == "skip":
    status = "skipped"; case["tests"][0].update(status=status,expectedStatus="skipped",results=[{"status":"skipped","retry":0}],annotations=[{"type":"skip","description":"Explicit opt-in disposable loopback GIF-storage fixture only; never enables the capability"}])
report = {"suites":[{"specs":[case]}],"errors":[],"stats":{k:int(k == status) for k in ("expected","flaky","unexpected","skipped")}}
print("SYNTHETIC_PRIVATE_REPORT_MARKER", file=sys.stderr)
if not discovery and scenario == "raw-error": report["errors"] = [{"message":"SYNTHETIC_PRIVATE_REPORT_MARKER"}]
if not discovery and scenario == "missing": sys.exit(0)
pathlib.Path(os.environ["PLAYWRIGHT_JSON_OUTPUT_FILE"]).write_text(json.dumps(report))
if discovery and scenario == "discovery-failure": sys.exit(7)
if not discovery and scenario.startswith("stage-"):
    stage = pathlib.Path(os.environ["NEXORA_GIF_POSITIVE_SCRATCH"]) / "gif-positive-stage"
    if scenario == "stage-valid": stage.write_text("NATIVE_RECEIPT\n")
    if scenario == "stage-complete": stage.write_text("COMPLETE\n")
    if scenario == "stage-malicious": stage.write_text("SYNTHETIC_PRIVATE_REPORT_MARKER\n")
    if scenario == "stage-multiline": stage.write_text("PLAY\nPAUSE\n")
    if scenario == "stage-no-newline": stage.write_text("PLAY")
    if scenario == "stage-large": stage.write_text("PLAY\n" + "x"*100)
    if scenario == "stage-symlink": stage.symlink_to(os.environ["PLAYWRIGHT_JSON_OUTPUT_FILE"])
    sys.exit(9)
if not discovery and scenario == "suite-failure": sys.exit(9)
'''


class PositiveWrapperTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="nexora-gif-positive-wrapper-")
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        scripts = self.root / "scripts"
        scripts.mkdir()
        for file in ("ci_playwright_evidence.py", "ci_gif_positive_evidence.py", "ci-gif-positive-evidence.sh"):
            shutil.copyfile(HERE / file, scripts / file)
        self.runner_temp = self.root / "runner"
        self.runner_temp.mkdir()
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        runner = bin_dir / "pnpm"
        runner.write_text(RUNNER)
        runner.chmod(0o755)
        self.log = self.root / "calls"
        self.env = dict(os.environ, PATH=str(bin_dir) + ":" + os.environ["PATH"],
                        RUNNER_TEMP=str(self.runner_temp), GITHUB_ACTIONS="true", CI="true",
                        GITHUB_JOB="browser-projects", NEXORA_GIF_COMMENTS_E2E="1", PLAYWRIGHT_BASE_URL="",
                        NEXORA_API_URL="http://localhost:8080", NEXORA_WEB_BASE_URL="http://localhost:3100",
                        SPRING_DATASOURCE_URL="jdbc:postgresql://localhost:5432/nexora",
                        SPRING_DATASOURCE_USERNAME="nexora", SPRING_DATASOURCE_PASSWORD="nexora_ci_only",
                        NEXORA_REDIS_HOST="localhost", NEXORA_REDIS_PORT="6379", NEXORA_PG_CONTAINER="a"*64,
                        NEXORA_REDIS_CONTAINER="b"*64, NEXORA_STORAGE_PROVIDER="s3",
                        NEXORA_S3_ENDPOINT="http://127.0.0.1:9000", CALL_LOG=str(self.log), SCENARIO="success")

    def run_wrapper(self, scenario="success", **env):
        result = subprocess.run(["bash", str(self.root / "scripts/ci-gif-positive-evidence.sh")],
                                cwd=self.root, env=dict(self.env, SCENARIO=scenario, **env),
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(list(self.runner_temp.iterdir()), [])
        self.assertNotIn("SYNTHETIC_PRIVATE_REPORT_MARKER", result.stdout + result.stderr)
        calls = [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []
        self.log.unlink(missing_ok=True)
        return result, calls

    def test_exact_positive_only_and_no_retries(self):
        result, calls = self.run_wrapper()
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = ["--filter", "@nexora/web", "test:e2e", "e2e/comment-gif-opt-in.spec.ts",
                    "--project=chromium", "--retries=0", "--reporter=json"]
        self.assertEqual(calls[0], expected + ["--list"])
        self.assertEqual(calls[1][:-1], expected)
        self.assertTrue(calls[1][-1].startswith("--output=" + str(self.runner_temp)))
        self.assertIn("passed=1 flaky=0 retried=0 skipped=0 failed=0", result.stdout)

    def test_discovery_failure_or_wrong_case_prevents_execution(self):
        for scenario, code in (("wrong-case", 1), ("discovery-failure", 7)):
            result, calls = self.run_wrapper(scenario)
            self.assertEqual(result.returncode, code)
            self.assertEqual(len(calls), 1)

    def test_failed_skip_or_missing_execution_never_passes(self):
        for scenario, code in (("skip", 1), ("raw-error", 1), ("missing", 1), ("suite-failure", 9)):
            result, calls = self.run_wrapper(scenario)
            self.assertEqual(result.returncode, code)
            self.assertEqual(len(calls), 2)

    def test_failure_stage_is_closed_bounded_and_never_changes_exit(self):
        for scenario, expected in (
            ("stage-valid", "NATIVE_RECEIPT"), ("stage-complete", "COMPLETE"),
            ("suite-failure", "RUNNER_BOOTSTRAP"), ("stage-malicious", "RUNNER_BOOTSTRAP"),
            ("stage-multiline", "RUNNER_BOOTSTRAP"), ("stage-no-newline", "RUNNER_BOOTSTRAP"),
            ("stage-large", "RUNNER_BOOTSTRAP"), ("stage-symlink", "RUNNER_BOOTSTRAP"),
        ):
            with self.subTest(scenario=scenario):
                result, calls = self.run_wrapper(scenario)
                self.assertEqual(result.returncode, 9)
                self.assertEqual(len(calls), 2)
                self.assertIn("positive GIF browser execution failed (" + expected + ").", result.stderr)

    def test_fixture_guard_refuses_non_ci_external_or_shared_service(self):
        for env in ({"GITHUB_ACTIONS":"false"}, {"NEXORA_GIF_COMMENTS_E2E":"0"},
                    {"PLAYWRIGHT_BASE_URL":"https://example.invalid"}, {"NEXORA_STORAGE_PROVIDER":"local"},
                    {"NEXORA_REDIS_CONTAINER":"a"*64}, {"NEXORA_API_URL":"https://example.invalid"}):
            result, calls = self.run_wrapper(**env)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
