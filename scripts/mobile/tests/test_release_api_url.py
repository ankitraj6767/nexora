from pathlib import Path
import os
import subprocess
import sys
import unittest

HELPER = Path(__file__).resolve().parents[1] / "verify-release-api-url.py"


def validation(url):
    env = dict(os.environ)
    env.pop("MOBILE_API_URL", None)
    if url is not None:
        env["MOBILE_API_URL"] = url
    return subprocess.run([sys.executable, "-I", str(HELPER)], env=env, capture_output=True)


class ReleaseApiUrl(unittest.TestCase):
    def test_valid_urls_remain_unchanged(self):
        for good in (
            "https://api.example.test", "HTTPS://api.example.test:443",
            "https://api.example.test/backend", "https://api.example.test:8443",
            "https://192.0.2.10", "https://[2001:db8::1]",
        ):
            with self.subTest(good=good):
                result = validation(good)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b"", b""))

    def test_invalid_configuration_fails_without_logging_input(self):
        for bad in (
            None, "", "api.example.test", "https:api.example.test", "http://api.example.test",
            "https://api.example.test/", "https://api.example.test/backend/", "https://",
            "https://localhost", "https://dev.LOCALHOST.", "https://127.0.0.17", "https://[::1]",
            "https://0.0.0.0", "https://[::]", "https://[::ffff:127.0.0.7]", "https://169.254.1.2",
            "https://[fe80::1%25eth0]", "https://[2001:db8::1]extra", "https://[2001:db8::1]:", "https://[v1.example]", "https://10.0.2.2", "https://127.1", "https://2130706433", "https://127.0.0.0x1",
            "https://api.example.test:", "https://api.example.test:0",
            "https://api.example.test:65536", "https://api.example.test:bad",
            "https://api..example.test", "https://bad_foo.example.test",
            "https://api.example.test?private_test=value", "https://api.example.test?",
            "https://api.example.test#private_test", "https://private_test@api.example.test",
            "https://api.example.test\\private_test", "https://api.example.test\nprivate_test",
        ):
            with self.subTest(bad=bad):
                result = validation(bad)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"MOBILE_API_URL must be", result.stderr)
                self.assertNotIn(b"private_test", result.stderr)
