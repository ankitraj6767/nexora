"""Print aggregate on-disk bytes for a universal APK without opening ZIP entries."""

import re
import sys
from collections import defaultdict
from pathlib import Path
from zipfile import BadZipFile, LargeZipFile, ZIP_STORED, ZipFile


ABIS = frozenset(("armeabi-v7a", "arm64-v8a", "x86", "x86_64", "riscv64"))


def bucket(name):
    if name.startswith("lib/"):
        parts = name.split("/")
        if len(parts) != 3:
            return "native/other-abi/other"
        abi = parts[1] if parts[1] in ABIS else "other-abi"
        kind = {
            "libflutter.so": "flutter-engine",
            "libapp.so": "dart-aot",
        }.get(parts[2], "other")
        return f"native/{abi}/{kind}"
    if name.startswith("assets/flutter_assets/"):
        return "flutter-assets"
    if name.startswith("assets/"):
        return "other-assets"
    if re.fullmatch(r"classes[0-9]*\.dex", name):
        return "dex"
    if name == "resources.arsc" or name.startswith("res/"):
        return "android-resources"
    if name == "AndroidManifest.xml" or name.startswith("META-INF/"):
        return "manifest-and-metadata"
    return "other"


def footprint(path):
    # ZIP metadata only; never decompress, extract or emit entry names.
    totals = defaultdict(lambda: [0, 0])
    with ZipFile(path) as apk:
        for entry in apk.infolist():
            group = totals[bucket(entry.filename)]
            group[0] += entry.compress_size
            if entry.compress_type == ZIP_STORED:
                group[1] += entry.compress_size
    size = path.stat().st_size
    overhead = size - sum(amount for amount, _ in totals.values())
    if overhead < 0:
        raise ValueError("inconsistent archive lengths")
    return size, overhead, totals


def main():
    if len(sys.argv) != 2:
        return 2
    try:
        size, overhead, totals = footprint(Path(sys.argv[1]))
    except (OSError, ValueError, BadZipFile, LargeZipFile, NotImplementedError):
        return 2
    print("Universal APK ZIP footprint (bytes in this file; not download or installed size):")
    print("category\tentry-bytes\tstored-uncompressed-bytes")
    for name, (amount, stored) in sorted(totals.items(), key=lambda row: (-row[1][0], row[0])):
        print(f"{name}\t{amount}\t{stored}")
    print(f"zip-headers-signing-padding\t{overhead}\t-")
    print(f"total\t{size}\t-")
    return 0


if __name__ == "__main__":
    sys.exit(main())
