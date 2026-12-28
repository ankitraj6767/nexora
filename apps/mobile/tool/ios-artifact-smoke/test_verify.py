"""Offline guards for the installed-artifact smoke. All simulator commands are local mocks."""

import contextlib
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

import verify as verifier

HERE = Path(__file__).resolve().parent
DEVICE = "12345678-1234-1234-1234-123456789abc"
SHA = "1" * 40

TOOL = r'''#!/usr/bin/env python3
import json
import os
from pathlib import Path
import plistlib
import shutil
import sys

args = sys.argv[1:]
tool = Path(sys.argv[0]).name
repo = Path(os.environ["MOCK_REPO"])
scenario = os.environ["MOCK_SCENARIO"]
device = os.environ["MOCK_DEVICE"]
with Path(os.environ["MOCK_LOG"]).open("a") as handle:
    handle.write(json.dumps([tool, *args]) + "\n")

def info(path, bundle):
    path.mkdir(parents=True, exist_ok=True)
    (path / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": bundle}))

if tool == "git":
    if args == ["rev-parse", "--show-toplevel"]:
        print(repo)
    elif args == ["rev-parse", "HEAD"]:
        print("2" * 40 if scenario == "wrong-commit" else os.environ["GITHUB_SHA"])
    else:
        sys.exit(90)
elif tool == "xcrun":
    if args[:3] == ["simctl", "list", "-j"]:
        runtime = "com.apple.CoreSimulator.SimRuntime.iOS-26-0"
        kind = "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro"
        print(json.dumps({"runtimes": [{"identifier": runtime, "isAvailable": True}],
                          "devices": {runtime: [{"deviceTypeIdentifier": kind, "isAvailable": True,
                                                "udid": device, "state": "Booting"}]}}))
    elif args[:2] == ["simctl", "create"]:
        print(device)
    elif args[:2] == ["simctl", "boot"]:
        assert args[2] == device
    elif args[:2] == ["simctl", "bootstatus"]:
        assert args[2:] == [device, "-b"]
        if scenario == "boot-fail":
            print("Waiting on BackBoard")
            sys.exit(1)
        if scenario in ("migration-preferences", "migration-other"):
            print("Waiting on Data Migration")
            print("Reason: Running plugin " + ("com.apple.PreferencesMigrator" if scenario == "migration-preferences" else "private synthetic detail"))
            sys.exit(1)
    elif args[:2] == ["simctl", "install"]:
        assert args[2] == device
        src = repo / "apps/mobile/build/ios/Debug-iphonesimulator/Runner.app"
        assert Path(args[3]) == src
        installed = repo / "installed/Runner.app"
        shutil.copytree(src, installed)
        if scenario == "installed-mismatch":
            (installed / "Runner").write_bytes(b"mismatch")
    elif args[:2] == ["simctl", "get_app_container"]:
        assert args[2:] == [device, "com.nexora.nexoraMobile", "app"]
        print(repo / "installed/Runner.app")
    elif args[:2] in (["simctl", "shutdown"], ["simctl", "delete"]):
        assert args[2:] == [device]
    elif args[:4] == ["xcresulttool", "get", "test-results", "summary"]:
        if scenario == "native-bad-result":
            print(json.dumps({"passedTests": "private synthetic invalid value", "failedTests": 0,
                              "skippedTests": 0, "expectedFailures": 0, "totalTestCount": 1}))
            sys.exit(0)
        print(json.dumps({"passedTests": 0 if scenario in ("summary-fail", "native-started-fail") else 1,
                          "failedTests": 1 if scenario in ("summary-fail", "native-started-fail") else 0,
                          "skippedTests": 0, "expectedFailures": 0, "totalTestCount": 1}))
    else:
        sys.exit(91)
elif tool == "xcodebuild":
    if "build-for-testing" in args:
        if scenario == "build-fail":
            print("SwiftCompile secret fixture content", file=sys.stderr)
            sys.exit(1)
        assert "CODE_SIGNING_ALLOWED=NO" in args and "CODE_SIGNING_REQUIRED=NO" in args
        products = Path(args[args.index("-derivedDataPath") + 1]) / "Build/Products"
        runner = products / "ArtifactSmokeUITests-Runner.app"
        host = products / "ArtifactSmokeHost.app"
        tests = runner / "PlugIns/ArtifactSmokeUITests.xctest"
        info(runner, "com.nexora.ci.ArtifactSmokeUITests.xctrunner")
        info(host, "com.nexora.ci.ArtifactSmokeHost")
        info(tests, "com.nexora.ci.ArtifactSmokeUITests")
        if scenario == "plan-extra-app":
            info(products / "Runner.app", "com.nexora.nexoraMobile")
        target = {"IsUITestBundle": True, "TestHostPath": "__TESTROOT__/ArtifactSmokeUITests-Runner.app",
                  "UITargetAppPath": "__TESTROOT__/ArtifactSmokeHost.app",
                  "TestBundlePath": "__TESTHOST__/PlugIns/ArtifactSmokeUITests.xctest"}
        plan = {"TestConfigurations": [{"TestTargets": [target]}]}
        (products / "ArtifactSmoke.xctestrun").write_bytes(plistlib.dumps(plan))
    elif "test-without-building" in args:
        assert "-only-testing:ArtifactSmokeUITests/FirstScreenSmoke/testFirstScreen" in args
        assert "platform=iOS Simulator,id=" + device in args
        assert args[args.index("-collect-test-diagnostics") + 1] == "never"
        if scenario == "test-fail":
            sys.exit(1)
        if scenario in ("native-started-fail", "native-bad-result"):
            print("Test Case '-[ArtifactSmokeUITests.FirstScreenSmoke testFirstScreen]' started.")
            print("private synthetic failure detail", file=sys.stderr)
            Path(args[args.index("-resultBundlePath") + 1]).mkdir()
            sys.exit(1)
        if scenario == "native-no-result":
            print("Testing started")
            sys.exit(1)
    else:
        sys.exit(92)
else:
    sys.exit(93)
'''


class SmokeGuard(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="nexora-ios-guard-")
        self.addCleanup(self.temp.cleanup)
        self.repo = Path(self.temp.name)
        self.tools = self.repo / "apps/mobile/tool/ios-artifact-smoke"
        self.tools.mkdir(parents=True)
        for name in ("run.sh", "verify.py"):
            dest = self.tools / name
            shutil.copyfile(HERE / name, dest)
            dest.chmod(0o755)
        self.app = self.repo / "apps/mobile/build/ios/Debug-iphonesimulator/Runner.app"
        (self.app / "Frameworks/App.framework").mkdir(parents=True)
        (self.app / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": "com.nexora.nexoraMobile", "CFBundleExecutable": "Runner"
        }))
        (self.app / "Runner").write_bytes(b"synthetic runner")
        (self.app / "Frameworks/App.framework/App").write_bytes(b"synthetic framework")
        self.bin = self.repo / "bin"
        self.bin.mkdir()
        for name in ("git", "xcrun", "xcodebuild"):
            p = self.bin / name
            p.write_text(TOOL)
            p.chmod(0o755)
        self.runner_temp = self.repo / "runner"
        self.runner_temp.mkdir()
        self.log = self.repo / "calls"
        self.env = dict(os.environ, PATH=str(self.bin) + ":" + os.environ["PATH"],
                        GITHUB_ACTIONS="true", CI="true", RUNNER_OS="macOS",
                        RUNNER_TEMP=str(self.runner_temp), GITHUB_SHA=SHA,
                        MOCK_REPO=str(self.repo), MOCK_DEVICE=DEVICE,
                        MOCK_LOG=str(self.log))

    def execute(self, scenario="success", **env):
        result = subprocess.run(["bash", str(self.tools / "run.sh")], cwd=self.repo,
                                env=dict(self.env, MOCK_SCENARIO=scenario, **env),
                                capture_output=True, text=True, timeout=40)
        calls = [json.loads(l) for l in self.log.read_text().splitlines()] if self.log.exists() else []
        self.assertEqual(list(self.runner_temp.iterdir()), [])
        return result, calls

    @staticmethod
    def index(calls, prefix):
        return next(i for i, row in enumerate(calls) if row[:len(prefix)] == prefix)

    def test_exact_app_and_isolated_test_order(self):
        result, calls = self.execute()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("opened the signed-out welcome and sign-in screens", result.stdout)
        boot = self.index(calls, ["xcrun", "simctl", "boot"])
        build = self.index(calls, ["xcodebuild"])
        ready = self.index(calls, ["xcrun", "simctl", "bootstatus"])
        install = self.index(calls, ["xcrun", "simctl", "install"])
        self.assertLess(build, self.index(calls, ["xcrun", "simctl", "create"]))
        self.assertLess(build, boot)
        self.assertLess(boot, ready)
        self.assertLess(ready, install)
        self.assertEqual(sum(c[:3] == ["xcrun", "simctl", "get_app_container"] for c in calls), 2)
        self.assertEqual(calls[-2:], [["xcrun", "simctl", "shutdown", DEVICE],
                                      ["xcrun", "simctl", "delete", DEVICE]])

    def test_no_actions_outside_hosted_ci(self):
        result, calls = self.execute(GITHUB_ACTIONS="false")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(calls, [])

    def test_wrong_checkout_refused_before_simulator(self):
        result, calls = self.execute("wrong-commit")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c[0] == "xcrun" for c in calls))

    def test_failed_host_build_does_not_boot_simulator(self):
        result, calls = self.execute("build-fail")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("last recognized isolated build phase: swift-compile", result.stderr)
        self.assertNotIn("secret fixture content", result.stderr)
        self.assertFalse(any(c[0] == "xcrun" for c in calls))

    def test_no_extra_app_in_isolated_plan(self):
        result, calls = self.execute("plan-extra-app")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c[:3] == ["xcrun", "simctl", "install"] for c in calls))

    def test_boot_state_is_not_readiness(self):
        result, calls = self.execute("boot-fail")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("booting", result.stderr)
        self.assertFalse(any(c[:3] == ["xcrun", "simctl", "install"] for c in calls))

    def test_recognized_migration_plugin_is_a_fixed_diagnostic_not_readiness(self):
        result, calls = self.execute("migration-preferences")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("last recognized simulator boot phase: data-migration", result.stderr)
        self.assertIn("last recognized migration plugin: preferences-migrator", result.stderr)
        self.assertNotIn("com.apple.PreferencesMigrator", result.stderr)
        self.assertFalse(any(c[:3] == ["xcrun", "simctl", "install"] for c in calls))

    def test_unknown_migration_plugin_is_redacted_and_never_installs(self):
        result, calls = self.execute("migration-other")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("last recognized migration plugin: other-plugin", result.stderr)
        self.assertNotIn("private synthetic detail", result.stderr)
        self.assertFalse(any(c[:3] == ["xcrun", "simctl", "install"] for c in calls))

    def test_wrong_installed_artifact_stops_ui_test(self):
        result, calls = self.execute("installed-mismatch")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any("test-without-building" in c for c in calls))

    def test_xctest_failure_is_not_success(self):
        result, calls = self.execute("test-fail")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(c[:2] == ["xcrun", "xcresulttool"] for c in calls))

    def test_native_failure_reports_only_fixed_phase_and_partial_counts(self):
        result, calls = self.execute("native-started-fail")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("last recognized native test phase: required-case-started", result.stderr)
        self.assertNotIn("private synthetic failure detail", result.stderr)
        self.assertIn("partial result summary (not a pass): passedTests=0 failedTests=1", result.stdout)
        self.assertTrue(any(c[:2] == ["xcrun", "xcresulttool"] for c in calls))
        self.assertNotIn("opened the signed-out welcome", result.stdout)

    def test_native_failure_without_result_still_fails_closed(self):
        result, calls = self.execute("native-no-result")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("last recognized native test phase: testing-started", result.stderr)
        self.assertIn("partial result summary: unavailable", result.stderr)
        self.assertFalse(any(c[:2] == ["xcrun", "xcresulttool"] for c in calls))

    def test_invalid_partial_result_is_not_displayed_or_treated_as_success(self):
        result, _ = self.execute("native-bad-result")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("partial result summary: unavailable", result.stderr)
        self.assertNotIn("private synthetic invalid value", result.stdout + result.stderr)
        self.assertNotIn("opened the signed-out welcome", result.stdout)

    def test_partial_assertion_label_is_exact_and_never_displays_raw_failure(self):
        base = {"passedTests": 0, "failedTests": 1, "skippedTests": 0,
                "expectedFailures": 0, "totalTestCount": 1}
        label = "signin-password-exists"
        marker = f"NEXORA_IOS_WITNESS:{label}"
        def diagnostic(failure):
            return subprocess.run(
                ["python3", str(HERE / "verify.py"), "diagnostic-summary"],
                input=json.dumps({**base, "testFailures": failure}), text=True,
                capture_output=True, check=True,
            ).stdout
        for message in (marker, f"XCTAssertTrue failed - {marker}"):
            with self.subTest(message=message):
                output = diagnostic([{"failureText": message, "private": "secret fixture"}])
                self.assertIn(f"failed assertion (not a pass): {label}", output)
                self.assertNotIn("secret fixture", output)
                self.assertNotIn(marker, output)
        for failure in (
            [{"failureText": f"{marker} private synthetic detail"}],
            [{"failureText": "private synthetic detail"}],
            [{"failureText": marker}, {"failureText": marker}],
            [{"failureText": {"private": "synthetic detail"}}],
            "private synthetic detail",
        ):
            with self.subTest(failure=failure):
                output = diagnostic(failure)
                self.assertNotIn("failed assertion", output)
                self.assertNotIn("private", output)
                self.assertNotIn("synthetic detail", output)

    def test_first_screen_failure_classification_is_allowlisted_and_never_success(self):
        base = {"passedTests": 0, "failedTests": 1, "skippedTests": 0,
                "expectedFailures": 0, "totalTestCount": 1}
        marker = "NEXORA_IOS_WITNESS:welcome-create-exists NEXORA_IOS_DIAGNOSTIC:"
        flags = ("foreground=1 create-label=0 signin-button=0 welcome-tagline=0 "
                 "progress=1 unreachable=0 storage-title=1 update-title=0 "
                 "brand-label=1 localized-welcome=0 storage-plugin=0 "
                 "storage-entitlement=0 storage-interaction=0 storage-other=0")
        def diagnostic(message):
            return subprocess.run(
                ["python3", str(HERE / "verify.py"), "diagnostic-summary"],
                input=json.dumps({**base, "testFailures": [{"failureText": message}]}),
                text=True, capture_output=True, check=True,
            ).stdout
        for message in (marker + flags, "XCTAssertTrue failed - " + marker + flags):
            with self.subTest(message=message):
                output = diagnostic(message)
                self.assertIn("failed assertion (not a pass): welcome-create-exists", output)
                self.assertIn("first-screen classification (not a pass): " + flags, output)
                self.assertNotIn(marker, output)
                self.assertNotIn("opened the signed-out welcome", output)
        for kind in ("storage-plugin", "storage-entitlement",
                     "storage-interaction", "storage-other"):
            with self.subTest(kind=kind):
                classified = flags.replace(f"{kind}=0", f"{kind}=1")
                output = diagnostic(marker + classified)
                self.assertIn("first-screen classification (not a pass): " + classified, output)
                self.assertNotIn("opened the signed-out welcome", output)
        for message in (
            marker + flags + " private synthetic detail",
            marker + flags.replace("storage-other=0", "storage-other=2"),
            marker + flags.replace("storage-other=0", "storage-other=private synthetic detail"),
            marker + flags.replace(" storage-other=0", ""),
            marker + flags.replace("storage-title=1", "storage-title=0")
                          .replace("storage-entitlement=0", "storage-entitlement=1"),
            marker + flags.replace("storage-entitlement=0", "storage-entitlement=1")
                          .replace("storage-plugin=0", "storage-plugin=1"),
            "private synthetic detail " + marker + flags,
            marker + flags.replace("progress=1", "progress=2"),
            marker + flags.replace("storage-title=1", "storage-title=private synthetic detail"),
            marker + flags.replace("update-title=0", "update-title=2"),
            marker + flags.replace(" brand-label=1", ""),
            marker + flags.replace(" localized-welcome=0", ""),
            marker + flags.replace(" storage-title=1 update-title=0 brand-label=1 localized-welcome=0", ""),
            marker.replace("welcome-create-exists", "signin-password-exists") + flags,
            marker + flags.replace("create-label=0", "create-label=private synthetic detail"),
        ):
            with self.subTest(message=message):
                output = diagnostic(message)
                self.assertNotIn("first-screen classification", output)
                self.assertNotIn("failed assertion", output)
                self.assertNotIn("private synthetic detail", output)

    def test_simulator_signature_requires_exact_owned_identity_and_group(self):
        app_id = "NXSIMULATR.com.nexora.nexoraMobile"
        bundle = "com.nexora.nexoraMobile"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            app = root / "Runner.app"
            app.mkdir()
            (app / "Runner").write_bytes(b"synthetic executable")
            info = app / "Info.plist"
            details = root / "details.txt"
            entitlements = root / "entitlements.plist"
            exact_info = {"CFBundleIdentifier": bundle, "CFBundleExecutable": "Runner",
                          "CFBundleSupportedPlatforms": ["iPhoneSimulator"]}
            exact_details = f"Identifier={bundle}\nSignature=adhoc\nTeamIdentifier=not set\n"
            exact_entitlements = {"application-identifier": app_id,
                                  "keychain-access-groups": [app_id]}
            def run(metadata=exact_info, signature=exact_details, rights=exact_entitlements,
                    profile=False, evidence=None):
                info.write_bytes(plistlib.dumps(metadata))
                details.write_text(signature)
                entitlements.write_bytes(plistlib.dumps(rights))
                embedded = app / "embedded.mobileprovision"
                if profile:
                    embedded.write_text("synthetic profile")
                elif embedded.exists():
                    embedded.unlink()
                if evidence is None:
                    evidence = dict.fromkeys(
                        (*verifier.SIMULATED_SECTION_FLAGS, "signed-slices-exact"), True)
                out, err = io.StringIO(), io.StringIO()
                status = 0
                with mock.patch.object(verifier, "inspect_simulated_entitlements",
                                       return_value=evidence), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    try:
                        verifier.verify_simulator_signature(app, details, entitlements)
                    except ValueError:
                        status = 1
                return subprocess.CompletedProcess([], status, out.getvalue(), err.getvalue())
            valid = run()
            self.assertEqual(valid.returncode, 0)
            self.assertIn("Exact ad-hoc simulator identity", valid.stdout)
            marker = "Simulator entitlement mismatch (not a pass): "
            self.assertNotIn(marker, valid.stderr)
            self.assertEqual(run(rights={}).returncode, 0)
            all_exact = dict.fromkeys(
                (*verifier.SIMULATED_SECTION_FLAGS, "signed-slices-exact"), True)
            for rights in ({}, exact_entitlements):
                for key in all_exact:
                    for failure in ({**all_exact, key: False},
                                    {k: v for k, v in all_exact.items() if k != key}):
                        with self.subTest(rights=rights, key=key):
                            self.assertNotEqual(run(rights=rights, evidence=failure).returncode, 0)
                for failure in ({**all_exact, "unrecognized": True},
                                {**all_exact, "der-equivalent": 1}):
                    self.assertNotEqual(run(rights=rights, evidence=failure).returncode, 0)
            for rights, expected in (
                ({"application-identifier": app_id}, "1 1 1 0 0 0 0 0 0"),
                ({**exact_entitlements, "keychain-access-groups": [app_id, "private.synthetic.group"]},
                 "1 1 1 1 0 1 0 0 0"),
                ({**exact_entitlements, "application-identifier": "private.synthetic.identifier"},
                 "1 1 0 1 1 1 0 0 0"),
                ({**exact_entitlements, "private.synthetic.key": "private.synthetic.value"},
                 "1 1 1 1 1 0 0 0 0"),
                ({**exact_entitlements, "get-task-allow": True}, "1 1 1 1 1 0 1 1 0"),
                ({**exact_entitlements, "get-task-allow": False}, "1 1 1 1 1 0 1 0 0"),
                ({"com.apple.application-identifier": app_id, "keychain-access-groups": [app_id]},
                 "1 0 0 1 1 0 0 0 1"),
                ([], "0 0 0 0 0 0 0 0 0"),
            ):
                result = run(rights=rights)
                self.assertNotEqual(result.returncode, 0)
                labels = ("dictionary", "application-id-present", "application-id-exact",
                          "keychain-groups-present", "own-single-group-exact", "exact-keyset",
                          "debug-get-task-allow-present", "debug-get-task-allow-true",
                          "alternate-app-id-exact")
                expected_line = marker + " ".join(
                    f"{label}={value}" for label, value in zip(labels, expected.split())
                )
                self.assertEqual([line for line in result.stderr.splitlines()
                                  if line.startswith(marker)], [expected_line])
                self.assertNotIn("private.synthetic", result.stdout + result.stderr)
                self.assertNotIn("Exact ad-hoc simulator identity", result.stdout)
            for result in (
                run({**exact_info, "CFBundleSupportedPlatforms": ["iPhoneOS"]}),
                run({**exact_info, "CFBundleIdentifier": "wrong.bundle"}),
                run(signature=exact_details.replace("Signature=adhoc", "Signature=CMS")),
                run(signature=exact_details.replace("TeamIdentifier=not set", "TeamIdentifier=wrong")),
                run(signature=exact_details + "Authority=synthetic certificate\n"),
                run(signature=exact_details + f"Identifier={bundle}\n"),
                run(rights={"application-identifier": app_id}),
                run(rights={**exact_entitlements, "keychain-access-groups": [app_id, "wrong.group"]}),
                run(rights={**exact_entitlements, "application-identifier": "wrong.app"}),
                run(rights={**exact_entitlements, "aps-environment": "development"}),
                run(profile=True),
            ):
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("Exact ad-hoc simulator identity", result.stdout)

    def test_simulated_entitlement_section_diagnostics(self):
        app_id = verifier.SIMULATOR_APP_ID
        exact = {"application-identifier": app_id, "keychain-access-groups": [app_id]}
        private_wrong = {"application-identifier": "private.synthetic.id",
                         "keychain-access-groups": ["private.synthetic.group"],
                         "private.synthetic.key": "private.synthetic.value"}

        with tempfile.TemporaryDirectory() as directory:
            binary = Path(directory) / "Runner"
            original = b"immutable synthetic executable"
            binary.write_bytes(original)

            def inspect(archs, rights, der_values, malformed=False, unavailable=False,
                        oversized=False, thin_failure=False, signed_rights=None,
                        signed_by_arch=None):
                calls = []
                private_outputs = []

                def result(command, stdout=b""):
                    return subprocess.CompletedProcess(command, 0, stdout)

                def fake_run(command, **kwargs):
                    calls.append(command)
                    self.assertEqual(kwargs, {
                        "stdout": subprocess.PIPE, "stderr": subprocess.DEVNULL,
                        "check": True, "timeout": 8,
                    })
                    if unavailable:
                        raise FileNotFoundError("private.synthetic.tool")
                    if command[:3] == ["/usr/bin/xcrun", "lipo", "-archs"]:
                        self.assertEqual(command[3:], [str(binary)])
                        return result(command, archs.encode("ascii"))
                    if command[:3] == ["/usr/bin/xcrun", "lipo", str(binary)]:
                        self.assertEqual(command[3], "-thin")
                        self.assertEqual(command[5], "-output")
                        arch, target = command[4], Path(command[6])
                        self.assertEqual(target.name, "analysis-slice")
                        self.assertEqual(target.parent.name, arch)
                        self.assertNotEqual(target.parent, binary.parent)
                        private_outputs.append(target)
                        if thin_failure:
                            raise subprocess.CalledProcessError(1, command)
                        target.write_bytes(original)
                        return result(command)
                    if command[:2] == ["/usr/bin/codesign", "-a"]:
                        arch = command[2]
                        self.assertEqual(command[3:], ["-d", "--entitlements", ":-", str(binary)])
                        value = signed_by_arch.get(arch)
                        return result(command, plistlib.dumps(value) if value is not None else b"")
                    if command[:2] == ["/usr/bin/xcrun", "segedit"]:
                        self.assertEqual(command[3:5], ["-extract", "__TEXT"])
                        slice_path, section, output = Path(command[2]), command[5], Path(command[6])
                        self.assertNotEqual(output.parent, binary.parent)
                        private_outputs.append(output)
                        if len(archs.split()) == 1:
                            self.assertEqual(slice_path, binary)
                            arch = archs
                        else:
                            self.assertEqual(slice_path.name, "analysis-slice")
                            self.assertEqual(slice_path.parent, output.parent)
                            self.assertEqual(slice_path.read_bytes(), original)
                            arch = slice_path.parent.name
                        if section == "__entitlements":
                            value = rights.get(arch)
                            raw = None if value is None else plistlib.dumps(value)
                            if malformed:
                                raw = b"private.synthetic.raw-output"
                            if oversized:
                                raw = b"x" * 65537
                        else:
                            self.assertEqual(section, "__ents_der")
                            raw = (b"der:" + arch.encode("ascii")
                                   if arch in der_values else None)
                        if raw is not None:
                            output.write_bytes(raw)
                        return result(command)
                    if command[:3] == ["/usr/bin/derq", "query", "-i"]:
                        self.assertEqual(command[4], "-o")
                        self.assertEqual(command[6:], ["--xml"])
                        source, target = Path(command[3]), Path(command[5])
                        self.assertEqual(source.parent, target.parent)
                        self.assertNotEqual(source.parent, binary.parent)
                        private_outputs.extend([source, target])
                        value = der_values[source.read_bytes()[4:].decode("ascii")]
                        if value is None:
                            raise subprocess.CalledProcessError(1, command)
                        target.write_bytes(plistlib.dumps(value))
                        return result(command)
                    self.fail("Unexpected native diagnostic tool")

                with mock.patch.object(verifier.subprocess, "run", side_effect=fake_run):
                    flags = verifier.inspect_simulated_entitlements(binary, signed_rights)
                self.assertEqual(binary.read_bytes(), original)
                self.assertFalse(any(path.exists() for path in private_outputs))
                self.assertTrue(calls)
                self.assertTrue(all(isinstance(value, bool) for value in flags.values()))
                return flags

            positive = inspect("arm64 x86_64", {"arm64": exact, "x86_64": exact},
                               {"arm64": exact, "x86_64": exact})
            self.assertEqual(set(positive), {
                "supported-slices", "plist-section", "plist-dictionary",
                "application-id-exact", "own-single-group-exact", "exact-keyset",
                "der-section", "der-dictionary", "der-equivalent",
            })
            self.assertTrue(all(positive.values()))
            self.assertTrue(all(inspect("arm64", {"arm64": exact},
                                        {"arm64": exact}).values()))
            for signed in ({}, exact):
                self.assertTrue(all(inspect("arm64", {"arm64": exact}, {"arm64": exact},
                                            signed_rights=signed).values()))
                for other in (signed, private_wrong, None, []):
                    proof = inspect("arm64 x86_64", {"arm64": exact, "x86_64": exact},
                                    {"arm64": exact, "x86_64": exact}, signed_rights=signed,
                                    signed_by_arch={"arm64": signed, "x86_64": other})
                    self.assertEqual(proof["signed-slices-exact"], other == signed)
                    self.assertTrue(all(v for k, v in proof.items() if k != "signed-slices-exact"))
                alternate = exact if not signed else {}
                proof = inspect("arm64 x86_64", {"arm64": exact, "x86_64": exact},
                                {"arm64": exact, "x86_64": exact}, signed_rights=signed,
                                signed_by_arch={"arm64": signed, "x86_64": alternate})
                self.assertFalse(proof["signed-slices-exact"])
            absent = inspect("arm64", {}, {})
            self.assertTrue(absent["supported-slices"])
            self.assertFalse(any(value for key, value in absent.items()
                                 if key != "supported-slices"))
            wrong = inspect("arm64", {"arm64": private_wrong}, {"arm64": private_wrong})
            self.assertTrue(wrong["plist-dictionary"] and wrong["der-equivalent"])
            self.assertFalse(wrong["application-id-exact"])
            self.assertFalse(wrong["own-single-group-exact"])
            self.assertFalse(wrong["exact-keyset"])
            mixed = inspect("arm64 x86_64", {"arm64": exact, "x86_64": private_wrong},
                            {"arm64": exact, "x86_64": private_wrong})
            self.assertFalse(mixed["application-id-exact"])
            self.assertFalse(mixed["own-single-group-exact"])
            self.assertFalse(mixed["exact-keyset"])
            self.assertTrue(mixed["der-equivalent"])
            wrong_der = inspect("arm64", {"arm64": exact}, {"arm64": private_wrong})
            self.assertTrue(wrong_der["application-id-exact"])
            self.assertTrue(wrong_der["der-dictionary"])
            self.assertFalse(wrong_der["der-equivalent"])
            unavailable_der = inspect("arm64", {"arm64": exact}, {"arm64": None})
            self.assertTrue(unavailable_der["der-section"])
            self.assertFalse(unavailable_der["der-dictionary"])
            self.assertFalse(unavailable_der["der-equivalent"])
            malformed = inspect("arm64", {"arm64": exact}, {"arm64": exact},
                                malformed=True)
            self.assertTrue(malformed["plist-section"])
            self.assertFalse(malformed["plist-dictionary"])
            self.assertFalse(malformed["der-equivalent"])
            oversized = inspect("arm64", {"arm64": exact}, {"arm64": exact},
                                oversized=True)
            self.assertFalse(oversized["plist-section"])
            self.assertFalse(oversized["der-equivalent"])
            thin_failure = inspect("arm64 x86_64", {"arm64": exact, "x86_64": exact},
                                   {"arm64": exact, "x86_64": exact}, thin_failure=True)
            self.assertTrue(thin_failure["supported-slices"])
            self.assertFalse(any(value for key, value in thin_failure.items()
                                 if key != "supported-slices"))
            for archs in ("", "arm64 arm64", "private.synthetic.arch"):
                self.assertFalse(any(inspect(archs, {}, {}).values()))
            self.assertFalse(any(inspect("arm64", {}, {}, unavailable=True).values()))

    def test_failed_summary_is_not_success(self):
        result, _ = self.execute("summary-fail")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("opened the signed-out welcome", result.stdout)


if __name__ == "__main__":
    unittest.main()
