"""Read-only ELF preflight for a Nexora AAB, not an installed APK or device test."""

import argparse
import collections
import re
import sys
import zipfile

from check_apk_16k import InvalidNativeLayout, MACHINE, check_load_segments

NATIVE_PATH = re.compile(r"([A-Za-z][A-Za-z0-9_]*)/lib/([^/]+)/([^/]+\.so)")
MAX_LIBRARY_BYTES = 256 * 1024 * 1024
BASE_FILES = ("BundleConfig.pb", "base/manifest/AndroidManifest.xml")
FLUTTER_LIBS = {"libapp.so", "libflutter.so"}


def validate(bundle, require_x86_64=False):
    """Check native members' load segments without interpreting BundleConfig.pb."""
    counts = collections.Counter(bundle.namelist())
    for name in BASE_FILES:
        if counts[name] != 1 or bundle.getinfo(name).file_size == 0:
            raise InvalidNativeLayout(f"expected one nonempty {name}")

    base_libs = collections.defaultdict(set)
    checked = collections.Counter()
    for info in bundle.infolist():
        match = NATIVE_PATH.fullmatch(info.filename)
        if not match:
            continue
        module, abi, name = match.groups()
        if abi not in MACHINE:
            continue
        if (
            counts[info.filename] != 1
            or info.flag_bits & 1
            or not 0 < info.file_size <= MAX_LIBRARY_BYTES
        ):
            raise InvalidNativeLayout(f"ambiguous or unreadable library: {info.filename!r}")
        try:
            with bundle.open(info) as stream:
                check_load_segments(stream, info.file_size, MACHINE[abi])
        except InvalidNativeLayout as error:
            raise InvalidNativeLayout(f"{info.filename!r}: {error}") from error
        checked[abi] += 1
        if module == "base":
            base_libs[abi].add(name)

    required = {"arm64-v8a"}
    if require_x86_64 or checked["x86_64"]:
        required.add("x86_64")
    for abi in sorted(required):
        if not FLUTTER_LIBS <= base_libs[abi]:
            raise InvalidNativeLayout(f"missing base Flutter libraries for {abi}")
    return {abi: count for abi, count in sorted(checked.items()) if count}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("aab")
    parser.add_argument("--require-x86-64", action="store_true")
    options = parser.parse_args(argv)
    try:
        with zipfile.ZipFile(options.aab) as bundle:
            counts = validate(bundle, options.require_x86_64)
    except (
        OSError,
        RuntimeError,
        zipfile.BadZipFile,
        ValueError,
    ) as error:
        print(f"AAB ELF preflight failed: {error}", file=sys.stderr)
        return 1
    print("AAB ELF preflight passed: " + ", ".join(f"{abi}={count}" for abi, count in counts.items()))
    print("Not checked: bundle alignment policy, generated APK alignment, signing, and device behavior.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
