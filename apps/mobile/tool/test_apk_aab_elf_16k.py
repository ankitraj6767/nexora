import contextlib
import io
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

from check_aab_elf_16k import BASE_FILES, FLUTTER_LIBS, main, validate
from check_apk_16k import ELF64, MACHINE, PAGE, PROGRAM64, InvalidNativeLayout


def elf(abi="arm64-v8a", align=PAGE, segment_type=1, address=0):
    ident = b"\x7fELF\x02\x01\x01" + bytes(9)
    header = ELF64.pack(
        ident, 3, MACHINE[abi], 1, 0, ELF64.size, 0, 0, ELF64.size, PROGRAM64.size, 1, 0, 0, 0
    )
    return header + PROGRAM64.pack(segment_type, 0, 0, address, 0, len(header), len(header), align)


def rows(abis=("arm64-v8a",)):
    return [(name, b"fixture") for name in BASE_FILES] + [
        (f"base/lib/{abi}/{name}", elf(abi)) for abi in abis for name in sorted(FLUTTER_LIBS)
    ]


def archive(entries):
    out = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # deliberate duplicate fixtures
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as bundle:
            for name, data in entries:
                bundle.writestr(name, data)
    return out.getvalue()


def check(entries, require_x86_64=False):
    with zipfile.ZipFile(io.BytesIO(archive(entries))) as bundle:
        return validate(bundle, require_x86_64)


class AppBundleElfTests(unittest.TestCase):
    def test_arm_bundle(self):
        self.assertEqual(check(rows()), {"arm64-v8a": 2})

    def test_two_abis(self):
        self.assertEqual(check(rows(tuple(MACHINE)), True), {"arm64-v8a": 2, "x86_64": 2})

    def test_x86_is_required_when_requested(self):
        with self.assertRaisesRegex(InvalidNativeLayout, "missing base Flutter libraries for x86_64"):
            check(rows(), True)

    def test_x86_is_complete_if_advertised(self):
        with self.assertRaisesRegex(InvalidNativeLayout, "missing base Flutter libraries for x86_64"):
            check(rows() + [("feature/lib/x86_64/libplugin.so", elf("x86_64"))])

    def test_feature_is_checked(self):
        with self.assertRaisesRegex(InvalidNativeLayout, "feature/lib/arm64-v8a/libplugin.so"):
            check(rows() + [("feature/lib/arm64-v8a/libplugin.so", elf(align=4096))])

    def test_larger_declared_elf_alignment_matches_the_address(self):
        path = "feature/lib/arm64-v8a/libplugin.so"
        self.assertEqual(
            check(rows() + [(path, elf(align=4 * PAGE, address=4 * PAGE))]),
            {"arm64-v8a": 3},
        )
        # Matching the 16 KiB page alone is insufficient when the segment declares 64 KiB.
        with self.assertRaisesRegex(InvalidNativeLayout, "PT_LOAD is not valid"):
            check(rows() + [(path, elf(align=4 * PAGE, address=PAGE))])

    def test_permissions_or_alignment_of_aab_zip_not_asserted(self):
        self.assertEqual(check(rows() + [("feature/lib/arm64-v8a/libfeature.so", elf())]), {"arm64-v8a": 3})

    def test_duplicate_library(self):
        with self.assertRaisesRegex(InvalidNativeLayout, "ambiguous or unreadable"):
            check(rows() + [rows()[-1]])

    def test_manifests_and_config_must_exist(self):
        for required in BASE_FILES:
            with self.subTest(required=required), self.assertRaisesRegex(InvalidNativeLayout, "expected one"):
                check([(name, data) for name, data in rows() if name != required])

    def test_wrong_architecture_and_no_load_segments(self):
        bad_libraries = [(elf("x86_64"), "architecture"), (elf(segment_type=0), "load segment")]
        for data, reason in bad_libraries:
            with self.subTest(reason=reason), self.assertRaisesRegex(InvalidNativeLayout, reason):
                check(rows() + [("base/lib/arm64-v8a/libbad.so", data)])

    def test_32_bit_content_is_not_claimed(self):
        self.assertEqual(check(rows() + [("base/lib/armeabi-v7a/lib32.so", b"32-bit")]), {"arm64-v8a": 2})

    def test_cli_has_explicit_boundaries(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "fixture.aab")
            path.write_bytes(archive(rows()))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(main([str(path)]), 0)
            self.assertIn("generated APK alignment, signing, and device behavior", out.getvalue())
            self.assertIn("arm64-v8a=2", out.getvalue())

    def test_cli_invalid_archive_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "invalid.aab")
            path.write_bytes(b"not a ZIP")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(main([str(path)]), 1)
            self.assertIn("AAB ELF preflight failed", err.getvalue())


if __name__ == "__main__":
    unittest.main()
