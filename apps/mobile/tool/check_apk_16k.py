"""Read-only 16 KiB ELF/ZIP preflight for a built Nexora APK, not a device test."""

import argparse
import collections
import struct
import sys
import zipfile

PAGE = 16 * 1024
MACHINE = {"arm64-v8a": 183, "x86_64": 62}
ELF64 = struct.Struct("<16sHHIQQQIHHHHHH")
PROGRAM64 = struct.Struct("<IIQQQQQQ")
ZIP_LOCAL = struct.Struct("<IHHHHHIIIHH")


class InvalidNativeLayout(ValueError):
    pass


def check_load_segments(stream, size, machine):
    prefix = stream.read(ELF64.size)
    if len(prefix) != ELF64.size:
        raise InvalidNativeLayout("truncated ELF header")
    ident, kind, em, version, _, phoff, _, _, ehsize, phsize, phnum, *_ = ELF64.unpack(prefix)
    if ident[:7] != b"\x7fELF\x02\x01\x01" or kind != 3 or version != 1 or em != machine:
        raise InvalidNativeLayout("unexpected ELF type or architecture")
    if (
        ehsize != ELF64.size
        or phsize != PROGRAM64.size
        or not 1 <= phnum <= 128
        or not ehsize <= phoff <= 1024 * 1024
        or phoff + phnum * phsize > size
    ):
        raise InvalidNativeLayout("invalid ELF program table")
    stream.seek(phoff)
    found = False
    for _ in range(phnum):
        entry = stream.read(phsize)
        if len(entry) != phsize:
            raise InvalidNativeLayout("truncated ELF program table")
        typ, _, offset, addr, _, filesz, memsz, align = PROGRAM64.unpack(entry)
        if typ != 1:  # PT_LOAD
            continue
        found = True
        if (
            align < PAGE
            or align & (align - 1)
            or addr % PAGE != offset % PAGE
            or filesz > memsz
            or offset + filesz > size
        ):
            raise InvalidNativeLayout("PT_LOAD is not valid for a 16 KiB page")
    if not found:
        raise InvalidNativeLayout("no ELF load segment")


def check_stored_offset(apk, info):
    apk.seek(info.header_offset)
    header = apk.read(ZIP_LOCAL.size)
    if len(header) != ZIP_LOCAL.size:
        raise InvalidNativeLayout("truncated ZIP header")
    magic, _, flags, method, *_, name_len, extra_len = ZIP_LOCAL.unpack(header)
    if magic != 0x04034B50 or flags & 1 or method != zipfile.ZIP_STORED:
        raise InvalidNativeLayout("invalid stored ZIP header")
    if (info.header_offset + ZIP_LOCAL.size + name_len + extra_len) % PAGE:
        raise InvalidNativeLayout("uncompressed native library is not 16 KiB ZIP aligned")


def inspect(path):
    totals = collections.Counter()
    seen = set()
    errors = []
    with open(path, "rb") as source, zipfile.ZipFile(source) as apk:
        for entry in apk.infolist():
            parts = entry.filename.split("/")
            if len(parts) != 3 or parts[0] != "lib" or parts[1] not in MACHINE or not parts[2].endswith(".so"):
                continue
            abi = parts[1]
            totals[abi] += 1
            try:
                if entry.filename in seen:
                    raise InvalidNativeLayout("duplicate native library entry")
                seen.add(entry.filename)
                if entry.compress_type == zipfile.ZIP_STORED:
                    check_stored_offset(source, entry)
                elif entry.compress_type != zipfile.ZIP_DEFLATED:
                    raise InvalidNativeLayout("unexpected native library compression")
                with apk.open(entry) as stream:
                    check_load_segments(stream, entry.file_size, MACHINE[abi])
            except (InvalidNativeLayout, OSError, RuntimeError, zipfile.BadZipFile) as error:
                reason = str(error) if isinstance(error, InvalidNativeLayout) else "unreadable native library"
                errors.append(f"{abi} entry {totals[abi]}: {reason}")
    if not totals["arm64-v8a"]:
        errors.append("APK does not contain any arm64-v8a native library")
    return totals, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", help="Path to an existing APK (no build or signing is performed)")
    parser.add_argument(
        "--require-x86-64", action="store_true",
        help="Require x86_64 in addition to the default ARM64 check for universal APKs",
    )
    args = parser.parse_args()
    try:
        totals, errors = inspect(args.apk)
    except (OSError, RuntimeError, zipfile.BadZipFile):
        print("Unable to read APK for native layout checks.", file=sys.stderr)
        return 1
    for abi, count in sorted(totals.items()):
        print(f"{abi}: checked {count} native libraries")
    if args.require_x86_64 and not totals["x86_64"]:
        errors.append("Universal APK does not contain any x86_64 native library")
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1
    print("Static APK 16 KiB native layout passed; device behavior and AAB splits are not checked.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
