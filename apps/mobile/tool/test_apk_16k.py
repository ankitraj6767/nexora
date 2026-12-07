from pathlib import Path
import subprocess
import sys
import struct
import tempfile
import unittest
import warnings
import zipfile

from check_apk_16k import ELF64, PAGE, PROGRAM64, ZIP_LOCAL, inspect


def elf(machine=183, align=PAGE, offset=0, addr=0):
    ident = b"\x7fELF\x02\x01\x01".ljust(16, b"\0")
    return (
        ELF64.pack(ident, 3, machine, 1, 0, ELF64.size, 0, 0, ELF64.size, PROGRAM64.size, 1, 0, 0, 0)
        + PROGRAM64.pack(1, 5, offset, addr, 0, 1, 1, align)
    )


class ApkNativeLayoutTest(unittest.TestCase):
    def test_compression_does_not_exempt_elf_layout_and_present_abis_are_checked(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "app.apk")
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("lib/arm64-v8a/libapp.so", elf())
                z.writestr("lib/x86_64/libapp.so", elf(62))
                z.writestr("lib/armeabi-v7a/libapp.so", b"ignored 32-bit entry")
            totals, errors = inspect(path)
            self.assertEqual(dict(totals), {"arm64-v8a": 1, "x86_64": 1})
            self.assertEqual(errors, [])
            with zipfile.ZipFile(path, "a", zipfile.ZIP_DEFLATED) as z:
                z.writestr("lib/x86_64/libsmall.so", elf(62, align=4096))
                z.writestr("lib/arm64-v8a/libwrong.so", elf(62))
                z.writestr("lib/arm64-v8a/libremainder.so", elf(offset=1))
                z.writestr("lib/arm64-v8a/libshort.so", b"ELF")
            _, errors = inspect(path)
            self.assertEqual(len(errors), 4)
            self.assertTrue(all("lib" not in e.replace("library", "") for e in errors))

    def test_uncompressed_native_entry_must_have_16k_data_offset(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "app.apk")
            name = "lib/arm64-v8a/libapp.so"
            with zipfile.ZipFile(path, "w") as z:
                z.writestr(name, elf())
            self.assertIn("ZIP aligned", inspect(path)[1][0])
            with zipfile.ZipFile(path, "w") as z:
                info = zipfile.ZipInfo(name)
                padding = PAGE - ZIP_LOCAL.size - len(name.encode()) - 4
                info.extra = struct.pack("<HH", 0xFEEE, padding) + b"\0" * padding
                z.writestr(info, elf())
            self.assertEqual(inspect(path)[1], [])

    def test_universal_check_requires_x86_64_without_breaking_arm64_split(self):
        checker = Path(__file__).with_name("check_apk_16k.py")
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "app.apk")
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("lib/arm64-v8a/libapp.so", elf())
            command = [sys.executable, str(checker), str(path)]
            split = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(split.returncode, 0, split.stderr)
            universal = subprocess.run(command + ["--require-x86-64"], capture_output=True, text=True)
            self.assertEqual(universal.returncode, 1)
            self.assertIn("does not contain any x86_64", universal.stderr)
            with zipfile.ZipFile(path, "a", zipfile.ZIP_DEFLATED) as z:
                z.writestr("lib/x86_64/libapp.so", elf(62))
            universal = subprocess.run(command + ["--require-x86-64"], capture_output=True, text=True)
            self.assertEqual(universal.returncode, 0, universal.stderr)

    def test_each_split_requires_exact_abi_and_both_flutter_libraries(self):
        checker = Path(__file__).with_name("check_apk_16k.py")
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "split.apk")
            for abi, machine, other in (("arm64-v8a", 183, "x86_64"), ("x86_64", 62, "arm64-v8a")):
                with self.subTest(abi=abi):
                    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
                        z.writestr(f"lib/{abi}/libflutter.so", elf(machine))
                    command = [sys.executable, str(checker), str(path), "--split-abi", abi]
                    incomplete = subprocess.run(command, capture_output=True, text=True)
                    self.assertEqual(incomplete.returncode, 1)
                    self.assertIn("missing required libapp.so", incomplete.stderr)
                    with zipfile.ZipFile(path, "a", zipfile.ZIP_DEFLATED) as z:
                        z.writestr(f"lib/{abi}/libapp.so", elf(machine))
                    valid = subprocess.run(command, capture_output=True, text=True)
                    self.assertEqual(valid.returncode, 0, valid.stderr)
                    wrong = subprocess.run(command[:-1] + [other], capture_output=True, text=True)
                    self.assertEqual(wrong.returncode, 1)
                    with zipfile.ZipFile(path, "a", zipfile.ZIP_DEFLATED) as z:
                        z.writestr("lib/armeabi-v7a/libunexpected.so", elf(machine))
                    mixed = subprocess.run(command, capture_output=True, text=True)
                    self.assertEqual(mixed.returncode, 1)
                    self.assertIn("outside the chosen ABI", mixed.stderr)
                    incompatible = subprocess.run(command + ["--require-x86-64"], capture_output=True, text=True)
                    self.assertEqual(incompatible.returncode, 2)

    def test_missing_arm64_and_duplicate_entry_do_not_pass(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "app.apk")
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("lib/x86_64/libapp.so", elf(62))
            self.assertIn("arm64-v8a native library", inspect(path)[1][-1])
            with zipfile.ZipFile(path, "a", zipfile.ZIP_DEFLATED) as z, warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                z.writestr("lib/x86_64/libapp.so", elf(62))
            self.assertTrue(any("duplicate" in e for e in inspect(path)[1]))


if __name__ == "__main__":
    unittest.main()
