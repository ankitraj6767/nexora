"""Verify the application identity and version in the iOS release archive."""
import plistlib
import sys
from pathlib import Path
from xml.parsers.expat import ExpatError


def main() -> int:
    if len(sys.argv) != 5:
        print(
            "::error::Expected iOS archive Info.plist path, bundle ID, version, and build number",
            file=sys.stderr,
        )
        return 1
    plist_path, expected_bundle_id, expected_version, expected_build = sys.argv[1:]
    try:
        with Path(plist_path).open("rb") as metadata_file:
            metadata = plistlib.load(metadata_file)
    except (OSError, plistlib.InvalidFileException, ValueError, TypeError, OverflowError, ExpatError):
        print("::error::Cannot read the archived iOS app Info.plist", file=sys.stderr)
        return 1
    if not isinstance(metadata, dict) or (
        metadata.get("CFBundleIdentifier") != expected_bundle_id
        or metadata.get("CFBundlePackageType") != "APPL"
    ):
        print("::error::Archived iOS app identity differs from the release target", file=sys.stderr)
        return 1
    if (
        metadata.get("CFBundleShortVersionString") != expected_version
        or metadata.get("CFBundleVersion") != expected_build
    ):
        print("::error::Archived iOS app version/build differs from the requested release", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
