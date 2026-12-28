#!/usr/bin/env python3
"""Data-only evidence checks for the signed-out simulator smoke."""
import hashlib
import json
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile

BUNDLE_ID = "com.nexora.nexoraMobile"
SIMULATOR_APP_ID = "NXSIMULATR." + BUNDLE_ID
IOS = "com.apple.CoreSimulator.SimRuntime.iOS-"
TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-"


def choose_device(data):
    available = {}
    for runtime in data["runtimes"]:
        match = re.fullmatch(re.escape(IOS) + r"([0-9]+(?:-[0-9]+)*)", runtime["identifier"])
        if match and runtime.get("isAvailable") is True:
            version = tuple(map(int, match[1].split("-")))
            if version >= (15,):
                available[runtime["identifier"]] = version

    candidates = []
    for runtime, version in available.items():
        for device in data["devices"].get(runtime, []):
            kind = device.get("deviceTypeIdentifier", "")
            if (
                device.get("isAvailable") is True
                and kind.startswith(TYPE)
                and re.fullmatch(r"[A-Za-z0-9.-]+", kind)
            ):
                candidates.append((version, kind.endswith("-Pro"), kind, runtime))
    if not candidates:
        raise ValueError("No compatible installed iPhone simulator")
    _, _, kind, runtime = max(candidates)
    return kind, runtime


def manifest(root):
    root = Path(root).resolve(strict=True)
    info = plistlib.loads((root / "Info.plist").read_bytes())
    if (
        info.get("CFBundleIdentifier") != BUNDLE_ID
        or info.get("CFBundleExecutable") != "Runner"
        or not (root / "Runner").is_file()
        or not (root / "Frameworks/App.framework/App").is_file()
    ):
        raise ValueError("Unexpected iOS simulator application")
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        rel = path.relative_to(root).as_posix()
        if path.is_symlink():
            resolved = path.resolve(strict=True)
            resolved.relative_to(root)
            entry = ("symlink", rel, resolved.relative_to(root).as_posix())
        elif path.is_file():
            with path.open("rb") as stream:
                payload = hashlib.sha256()
                for chunk in iter(lambda: stream.read(1 << 20), b""):
                    payload.update(chunk)
                entry = ("file", rel, payload.hexdigest())
        elif path.is_dir():
            entry = ("directory", rel)
        else:
            raise ValueError("Unexpected application entry")
        digest.update(json.dumps(entry, ensure_ascii=True).encode() + b"\n")
    return digest.hexdigest()


SIMULATED_SECTION_FLAGS = (
        "supported-slices", "plist-section", "plist-dictionary",
        "application-id-exact", "own-single-group-exact", "exact-keyset",
        "der-section", "der-dictionary", "der-equivalent",
    )


def inspect_simulated_entitlements(binary, signed_rights=None):
    """Read-only exact simulator entitlement evidence for every supported slice."""
    flags = dict.fromkeys(SIMULATED_SECTION_FLAGS, False)
    if signed_rights is not None:
        flags["signed-slices-exact"] = False
    limit = 65536
    expected_keys = {"application-identifier", "keychain-access-groups"}

    def capture(command):
        try:
            result = subprocess.run(
                command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                check=True, timeout=8,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if len(result.stdout) > limit * 3:
            return None
        return result.stdout

    def read_private_section(slice_path, name, directory):
        # Native extraction gives the exact bytes. Text dumps may contain addresses
        # or architecture-dependent word ordering, so never reconstruct from them.
        output = Path(directory) / name
        if capture(["/usr/bin/xcrun", "segedit", str(slice_path),
                    "-extract", "__TEXT", name, str(output)]) is None:
            return None
        try:
            if (not output.is_file() or output.is_symlink()
                    or not 0 < output.stat().st_size <= limit):
                return None
            return output.read_bytes()
        except OSError:
            return None

    def dictionary(raw):
        if not raw or len(raw) > limit:
            return None
        try:
            value = plistlib.loads(raw)
            return value if isinstance(value, dict) else None
        except Exception:
            # Parsing errors must never expose arbitrary plist content.
            return None

    def decode_der(raw):
        if not raw:
            return None
        try:
            with tempfile.TemporaryDirectory(prefix="nexora-sim-entitlement-") as directory:
                source = Path(directory) / "input.der"
                target = Path(directory) / "output.xml"
                source.write_bytes(raw)
                # Same native conversion used in Apple's Swift Build tests.
                if capture(["/usr/bin/derq", "query", "-i", str(source),
                            "-o", str(target), "--xml"]) is None:
                    return None
                if not target.is_file() or target.stat().st_size > limit:
                    return None
                return dictionary(target.read_bytes())
        except (OSError, ValueError):
            return None

    # Only the already verified app's exact main executable is inspected.
    # Universal slices can be copied privately for extraction; the original is
    # never replaced, re-signed, or used from the private analysis directory.
    binary_limit = 256 * 1024 * 1024
    try:
        if not binary.is_file() or not 0 < binary.stat().st_size <= binary_limit:
            return flags
    except OSError:
        return flags
    raw_archs = capture(["/usr/bin/xcrun", "lipo", "-archs", str(binary)])
    try:
        archs = raw_archs.decode("ascii").split() if raw_archs else []
    except UnicodeDecodeError:
        return flags
    if (not archs or len(archs) > 2 or len(set(archs)) != len(archs)
            or not set(archs) <= {"arm64", "x86_64"}):
        return flags
    flags["supported-slices"] = True
    if signed_rights is not None:
        # The workflow already reads the native signed dictionary for the app.
        # For a universal executable, verify each architecture independently;
        # the default-architecture display cannot attest other signed slices.
        flags["signed-slices-exact"] = len(archs) == 1 or all(
            dictionary(capture(["/usr/bin/codesign", "-a", arch, "-d",
                                "--entitlements", ":-", str(binary)])) == signed_rights
            for arch in archs
        )
    xml_sections, der_sections = [], []
    try:
        with tempfile.TemporaryDirectory(prefix="nexora-sim-sections-") as directory:
            for arch in archs:
                slice_dir = Path(directory) / arch
                slice_dir.mkdir()
                slice_path = binary
                if len(archs) > 1:
                    slice_path = slice_dir / "analysis-slice"
                    if capture(["/usr/bin/xcrun", "lipo", str(binary), "-thin",
                                arch, "-output", str(slice_path)]) is None:
                        return flags
                    if (not slice_path.is_file() or slice_path.is_symlink()
                            or not 0 < slice_path.stat().st_size <= binary_limit):
                        return flags
                xml_sections.append(read_private_section(
                    slice_path, "__entitlements", slice_dir))
                der_sections.append(read_private_section(
                    slice_path, "__ents_der", slice_dir))
    except OSError:
        return flags
    plists = [dictionary(raw) for raw in xml_sections]
    ders = [decode_der(raw) for raw in der_sections]
    flags["plist-section"] = all(raw is not None for raw in xml_sections)
    flags["der-section"] = all(raw is not None for raw in der_sections)
    flags["plist-dictionary"] = all(rights is not None for rights in plists)
    flags["der-dictionary"] = all(rights is not None for rights in ders)
    if flags["plist-dictionary"]:
        flags["application-id-exact"] = all(
            rights.get("application-identifier") == SIMULATOR_APP_ID for rights in plists)
        flags["own-single-group-exact"] = all(
            rights.get("keychain-access-groups") == [SIMULATOR_APP_ID] for rights in plists)
        flags["exact-keyset"] = all(set(rights) == expected_keys for rights in plists)
    flags["der-equivalent"] = (
        flags["plist-dictionary"] and flags["der-dictionary"] and plists == ders
    )
    return flags


def verify_simulator_signature(app_path, details_path, entitlements_path):
    """Require the exact disposable simulator identity, never an Apple profile/certificate."""
    app = Path(app_path).resolve(strict=True)
    info = plistlib.loads((app / "Info.plist").read_bytes())
    if (info.get("CFBundleIdentifier") != BUNDLE_ID
            or info.get("CFBundleSupportedPlatforms") != ["iPhoneSimulator"]
            or info.get("CFBundleExecutable") != "Runner"
            or not (app / "Runner").is_file()
            or (app / "embedded.mobileprovision").exists()
            or (app / "embedded.provisionprofile").exists()):
        raise ValueError("Unexpected simulator signature target")
    details = Path(details_path).read_text(encoding="utf-8").splitlines()
    for key, expected in (("Identifier", BUNDLE_ID), ("Signature", "adhoc"),
                          ("TeamIdentifier", "not set")):
        if [line for line in details if line.startswith(key + "=")] != [key + "=" + expected]:
            raise ValueError("Unexpected simulator signature identity")
    if any(line.startswith("Authority=") for line in details):
        raise ValueError("Unexpected certificate in simulator signature")
    entitlements = plistlib.loads(Path(entitlements_path).read_bytes())
    exact = {"application-identifier": SIMULATOR_APP_ID,
             "keychain-access-groups": [SIMULATOR_APP_ID]}
    allowed_signed = type(entitlements) is dict and entitlements in ({}, exact)
    simulated = inspect_simulated_entitlements(
        app / "Runner", entitlements if allowed_signed else None)
    required = set(SIMULATED_SECTION_FLAGS) | {"signed-slices-exact"}
    if (not allowed_signed or set(simulated) != required
            or not all(value is True for value in simulated.values())):
        # Failure-only fixed booleans; never print entitlement keys or values.
        rights = entitlements if isinstance(entitlements, dict) else {}
        flags = (
            ("dictionary", isinstance(entitlements, dict)),
            ("application-id-present", "application-identifier" in rights),
            ("application-id-exact", rights.get("application-identifier") == SIMULATOR_APP_ID),
            ("keychain-groups-present", "keychain-access-groups" in rights),
            ("own-single-group-exact", rights.get("keychain-access-groups") == [SIMULATOR_APP_ID]),
            ("exact-keyset", set(rights) == {"application-identifier", "keychain-access-groups"}),
            ("debug-get-task-allow-present", "get-task-allow" in rights),
            ("debug-get-task-allow-true", rights.get("get-task-allow") is True),
            ("alternate-app-id-exact", rights.get("com.apple.application-identifier") == SIMULATOR_APP_ID),
        )
        print("Simulator entitlement mismatch (not a pass): " +
              " ".join(f"{label}={int(value)}" for label, value in flags),
              file=sys.stderr, flush=True)
        print("Simulated entitlement sections (not a pass): " +
              " ".join(f"{label}={int(value)}" for label, value in simulated.items()),
              file=sys.stderr, flush=True)
        raise ValueError("Unexpected simulator Keychain entitlement")
    print("Exact ad-hoc simulator identity and own Keychain entitlement verified in every supported simulator section")


def resolve_product(raw, root, runner=None):
    if not isinstance(raw, str) or not raw:
        raise ValueError("Missing XCTest product path")
    if raw.startswith("__TESTROOT__/"):
        candidate = root / raw[len("__TESTROOT__/"):]
    elif runner is not None and raw.startswith("__TESTHOST__/"):
        candidate = runner / raw[len("__TESTHOST__/"):]
    elif Path(raw).is_absolute():
        candidate = Path(raw)
    else:
        raise ValueError("Unknown XCTest product reference")
    exact = candidate.resolve(strict=True)
    exact.relative_to(root)
    if candidate != exact:
        raise ValueError("Ambiguous XCTest product path")
    return exact


def require_bundle(path, bundle_id):
    info = plistlib.loads((path / "Info.plist").read_bytes())
    if info.get("CFBundleIdentifier") != bundle_id:
        raise ValueError("Unexpected XCTest product bundle identifier")


def configure_test_run(products_path):
    products = Path(products_path).resolve(strict=True)
    configs = list(products.glob("*.xctestrun"))
    if len(configs) != 1 or configs[0].is_symlink():
        raise ValueError("Expected one generated XCTest run")
    path = configs[0]
    plan = plistlib.loads(path.read_bytes())
    configurations = plan.get("TestConfigurations")
    if configurations is None:
        targets = [value for key, value in plan.items() if not key.startswith("__")]
    elif isinstance(configurations, list) and len(configurations) == 1:
        if configurations[0].get("IsEnabled") is False:
            raise ValueError("The XCUI configuration is disabled")
        targets = configurations[0]["TestTargets"]
    else:
        raise ValueError("Expected a single XCUI test configuration")
    if not isinstance(targets, list) or len(targets) != 1:
        raise ValueError("Expected a single XCUI test target")
    target = targets[0]
    if target.get("IsUITestBundle") is not True or target.get("UseDestinationArtifacts"):
        raise ValueError("Expected an isolated XCUI runner")
    if target.get("SkipTestIdentifiers"):
        raise ValueError("The XCUI configuration skips tests")

    runner = resolve_product(target.get("TestHostPath"), products)
    host = resolve_product(target.get("UITargetAppPath"), products)
    tests = resolve_product(target.get("TestBundlePath"), products, runner)
    if (
        runner.name != "ArtifactSmokeUITests-Runner.app"
        or host.name != "ArtifactSmokeHost.app"
        or tests != runner / "PlugIns/ArtifactSmokeUITests.xctest"
    ):
        raise ValueError("Unexpected XCUI runner, host or test paths")
    require_bundle(runner, "com.nexora.ci.ArtifactSmokeUITests.xctrunner")
    require_bundle(host, "com.nexora.ci.ArtifactSmokeHost")
    require_bundle(tests, "com.nexora.ci.ArtifactSmokeUITests")
    if target.get("UITargetAppBundleIdentifier", "com.nexora.ci.ArtifactSmokeHost") != (
        "com.nexora.ci.ArtifactSmokeHost"
    ):
        raise ValueError("The XCUI runner targets an unexpected application")
    if set(products.rglob("*.app")) != {runner, host}:
        raise ValueError("An unexpected application could replace the preinstalled build")
    for dependency in target.get("DependentProductPaths", []):
        if resolve_product(dependency, products, runner) not in {runner, host, tests}:
            raise ValueError("Unexpected XCUI application dependency")

    # These documented xctestrun fields control retention, not which tests run.
    target["SystemAttachmentLifetime"] = "keepNever"
    target["UserAttachmentLifetime"] = "keepNever"
    target["PreferredScreenCaptureFormat"] = "screenshots"
    path.write_bytes(plistlib.dumps(plan, fmt=plistlib.FMT_BINARY, sort_keys=False))
    return path


def boot_state(inventory, udid):
    """Coarse failure evidence only, never used as a readiness predicate."""
    devices = inventory.get("devices") if isinstance(inventory, dict) else None
    if not isinstance(devices, dict) or not all(isinstance(rows, list) for rows in devices.values()):
        return "inventory-invalid"
    matches = [
        device for entries in devices.values() if isinstance(entries, list)
        for device in entries
        if isinstance(device, dict) and isinstance(device.get("udid"), str)
        and device["udid"].lower() == udid.lower()
    ]
    if not matches:
        return "device-absent"
    if len(matches) != 1:
        return "device-ambiguous"
    state = matches[0].get("state")
    if state not in ("Booted", "Booting", "Shutdown"):
        return "device-state-unrecognized"
    return {"Booted": "booted", "Booting": "booting", "Shutdown": "shutdown"}[state]


def verify_summary(summary):
    expected = {"passedTests": 1, "failedTests": 0, "skippedTests": 0,
                "expectedFailures": 0, "totalTestCount": 1}
    if any(type(summary.get(key)) is not int or summary[key] != value
           for key, value in expected.items()):
        raise ValueError("The one required first-screen test did not pass")


def diagnostic_summary(summary):
    keys = ("passedTests", "failedTests", "skippedTests", "expectedFailures", "totalTestCount")
    if not isinstance(summary, dict) or any(type(summary.get(key)) is not int or
                                           not 0 <= summary[key] <= 1 for key in keys):
        raise ValueError("Partial result counts are unavailable")
    # Counts and fixed, exact assertion labels only. Do not print failure text,
    # test names, attachments, paths or call stacks, even if the result is malformed.
    print("iOS smoke partial result summary (not a pass): " +
          " ".join(f"{key}={summary[key]}" for key in keys))

    failures = summary.get("testFailures")
    if summary["failedTests"] == 1 and isinstance(failures, list) and len(failures) == 1:
        item = failures[0]
        message = item.get("failureText") if isinstance(item, dict) else None
        labels = (
            "welcome-create-exists", "welcome-create-hittable", "welcome-signin-hittable",
            "signin-title-exists", "signin-identifier-exists", "signin-password-exists",
            "signin-identifier-empty", "signin-password-empty",
        )
        # The create-button failure alone may carry fourteen bounded booleans. Match
        # the entire known diagnostic format; never print the source message.
        screen = re.fullmatch(
            r"(?:XCTAssertTrue failed - )?NEXORA_IOS_WITNESS:welcome-create-exists "
            r"NEXORA_IOS_DIAGNOSTIC:foreground=([01]) create-label=([01]) "
            r"signin-button=([01]) welcome-tagline=([01]) progress=([01]) unreachable=([01]) "
            r"storage-title=([01]) update-title=([01]) brand-label=([01]) localized-welcome=([01]) "
            r"storage-plugin=([01]) storage-entitlement=([01]) storage-interaction=([01]) storage-other=([01])",
            message,
        ) if isinstance(message, str) else None
        if screen:
            flags = screen.groups()
            # A storage classification cannot be inferred from an absent title or
            # multiple conflicting identifiers. Unknown (all four zero) is valid.
            storage_kinds = sum(map(int, flags[10:]))
            if storage_kinds > 1 or (storage_kinds and flags[6] != "1"):
                return
            fields = ("foreground", "create-label", "signin-button", "welcome-tagline",
                      "progress", "unreachable", "storage-title", "update-title",
                      "brand-label", "localized-welcome", "storage-plugin",
                      "storage-entitlement", "storage-interaction", "storage-other")
            print("iOS smoke failed assertion (not a pass): welcome-create-exists")
            print("iOS smoke first-screen classification (not a pass): " +
                  " ".join(f"{key}={value}" for key, value in zip(fields, flags)))
            return
        for label in labels:
            marker = f"NEXORA_IOS_WITNESS:{label}"
            if message in (marker, f"XCTAssertTrue failed - {marker}"):
                print(f"iOS smoke failed assertion (not a pass): {label}")
                break


def main():
    command = sys.argv[1]
    if command == "select":
        print(*choose_device(json.load(sys.stdin)))
    elif command == "manifest":
        print(manifest(sys.argv[2]))
    elif command == "simulator-signature":
        verify_simulator_signature(*sys.argv[2:])
    elif command == "boot-state":
        print(boot_state(json.load(sys.stdin), sys.argv[2]))
    elif command == "summary":
        verify_summary(json.load(sys.stdin))
    elif command == "diagnostic-summary":
        diagnostic_summary(json.load(sys.stdin))
    elif command == "test-config":
        print(configure_test_run(sys.argv[2]))
    else:
        raise ValueError("Unknown smoke verification command")


if __name__ == "__main__":
    main()
