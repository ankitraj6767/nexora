"""Run the real ECS rollback entry point with a local, fail-closed AWS shim."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("ecs-deploy.sh")
SHIM = """import json, os, sys
from pathlib import Path

args = sys.argv[1:]
if len(args) < 3 or args[0] != "ecs" or args[args.index("--cluster") + 1] != "synthetic":
    sys.exit(97)
service = args[args.index("--service" if args[1] == "update-service" else "--services") + 1]
root = Path(os.environ["ROLLBACK_FIXTURE"])
data = json.loads((root / "fixture").read_text())
entry = data[service]
if args[1] == "update-service":
    revision = args[args.index("--task-definition") + 1]
    event = [args[1], service, revision]
elif args[1] == "describe-services":
    event = [args[1], service]
else:
    sys.exit(98)
with (root / "trace").open("a") as trace:
    trace.write(json.dumps(event) + "\\n")
if args[1] == "update-service":
    if revision != entry["revision"]:
        sys.exit(99)
    sys.exit(41 if entry.get("reject") else 0)
print(json.dumps({"services": [{"runningCount": 1, "desiredCount": 1, "deployments": [
    {"status": "PRIMARY", "rolloutState": "COMPLETED",
     "taskDefinition": entry.get("actual", entry["revision"])}
]}]}))
"""


class RollbackTest(unittest.TestCase):
    def rollback(self, fixture, state, *, check_cleanup=True, timeout_args=("--timeout", "1"),
                 timeout_env=None, command="rollback"):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            (root / "aws").write_text(f"#!{sys.executable}\n" + SHIM)
            (root / "aws").chmod(0o700)
            (root / "fixture").write_text(json.dumps(fixture))
            (root / "state").write_text(state)
            (root / "trace").touch()
            # Never expose any real AWS configuration, provider credentials or profile.
            env = {"PATH": str(root) + os.pathsep + os.defpath, "HOME": str(root),
                   "ROLLBACK_FIXTURE": str(root), "TMPDIR": str(root)}
            self.assertTrue(shutil.which("jq", path=env["PATH"]))
            if timeout_env is not None:
                env["ECS_DEPLOY_TIMEOUT"] = timeout_env
            extra = (["--registry", "local.test", "--namespace", "fixture", "--tag", "abc123",
                      "--services", "api"] if command == "deploy" else [])
            result = subprocess.run(
                ["bash", str(SCRIPT), command, "--cluster", "synthetic",
                 "--state", str(root / "state"), *extra, *timeout_args],
                env=env, text=True, capture_output=True, timeout=10, check=False,
            )
            self.assertEqual((root / "state").read_text(), state)
            if check_cleanup:
                self.assertEqual(sorted(p.name for p in root.iterdir()), ["aws", "fixture", "state", "trace"])
            return result, [json.loads(line) for line in (root / "trace").read_text().splitlines()]

    def test_first_unconfirmed_does_not_skip_other_services(self):
        result, trace = self.rollback(
            {"api": {"revision": "api:1", "reject": True}, "web": {"revision": "web:1"}},
            "api api:1\nweb web:1\n", check_cleanup=False,
        )
        self.assertEqual(trace, [
            ["update-service", "api", "api:1"], ["update-service", "web", "web:1"],
            ["describe-services", "web"],
        ])
        self.assertEqual(result.returncode, 1)
        self.assertIn("api: rollback request not confirmed", result.stderr)
        self.assertNotIn("\nrolled back\n", result.stdout)

    def test_all_unconfirmed_are_attempted_without_polling_or_retry(self):
        result, trace = self.rollback(
            {"api": {"revision": "api:1", "reject": True}, "web": {"revision": "web:1", "reject": True}},
            "api api:1\nweb web:1\n",
        )
        self.assertEqual(trace, [["update-service", "api", "api:1"], ["update-service", "web", "web:1"]])
        self.assertEqual(result.returncode, 1)
        self.assertIn("2 request(s) not confirmed", result.stderr)

    def test_all_accepted_use_first_snapshot_and_wait_for_convergence(self):
        result, trace = self.rollback(
            {"api": {"revision": "api:1"}, "web": {"revision": "web:1"}},
            "api api:1\nweb web:1\napi api:2\n",
        )
        self.assertEqual(trace, [
            ["update-service", "api", "api:1"], ["update-service", "web", "web:1"],
            ["describe-services", "api"], ["describe-services", "web"],
        ])
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("\nrolled back\n", result.stdout)

    def test_accepted_request_still_requires_the_original_revision(self):
        result, trace = self.rollback(
            {"api": {"revision": "api:1", "actual": "api:2"}}, "api api:1\n",
        )
        self.assertEqual(trace, [["update-service", "api", "api:1"], ["describe-services", "api"]])
        self.assertEqual(result.returncode, 1)
        self.assertIn("not api:1", result.stderr)

    def test_invalid_timeout_stops_before_aws_and_keeps_state(self):
        for command in ("deploy", "rollback"):
            for supplied in ("0", "86401", "-1", "1+1", "9.5", " 9", "9\n", "9" * 80):
                with self.subTest(command=command, supplied=supplied):
                    result, trace = self.rollback(
                        {"api": {"revision": "api:1"}}, "api api:1\n", command=command,
                        timeout_args=("--timeout", supplied),
                    )
                    self.assertEqual((result.returncode, trace), (1, []))
                    self.assertIn("timeout must be 1 to 86400 whole seconds", result.stderr)

    def test_invalid_environment_and_missing_value_fail_before_aws(self):
        for kwargs in ({"timeout_args": (), "timeout_env": "3h"},
                       {"timeout_args": ("--timeout",)}):
            with self.subTest(kwargs=kwargs):
                result, trace = self.rollback(
                    {"api": {"revision": "api:1"}}, "api api:1\n", **kwargs,
                )
                self.assertEqual((result.returncode, trace), (1, []))
                self.assertIn("timeout", result.stderr)

    def test_uses_padded_decimal_and_explicit_value_over_environment(self):
        for timeout in ("00008", "86400"):
            with self.subTest(timeout=timeout):
                result, trace = self.rollback(
                    {"api": {"revision": "api:1"}}, "api api:1\n",
                    timeout_args=("--timeout", timeout), timeout_env="invalid",
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(trace, [["update-service", "api", "api:1"],
                                         ["describe-services", "api"]])

    def test_empty_state_performs_no_aws_call(self):
        result, trace = self.rollback({}, "")
        self.assertEqual(trace, [])
        self.assertEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
