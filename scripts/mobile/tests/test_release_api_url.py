from pathlib import Path
import os
import subprocess
import sys
import unittest

HELPER = Path(__file__).resolve().parents[1] / "verify-release-api-url.py"


def validation(url, realtime=None, web=None):
    env = dict(os.environ)
    env.pop("MOBILE_API_URL", None)
    env.pop("MOBILE_REALTIME_URL", None)
    env.pop("MOBILE_WEB_URL", None)
    if web is not None:
        env["MOBILE_WEB_URL"] = web
    if realtime is not None:
        env["MOBILE_REALTIME_URL"] = realtime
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

    def test_realtime_override_is_optional_and_must_use_secure_transport(self):
        for good in (None, "", "wss://realtime.example.test/ws", "WSS://realtime.example.test:8443/gateway/ws/", "wss://[2001:db8::1]/ws"):
            with self.subTest(good=good):
                result = validation("https://api.example.test", good)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b"", b""))
        for bad in (
            "ws://realtime.example.test/ws", "https://realtime.example.test/ws",
            "wss:realtime.example.test/ws", "wss://localhost/ws", "wss://[::1]/ws",
            "wss://10.0.2.2/ws", "wss://realtime.example.test:0/ws",
            "wss://private_fixture@realtime.example.test/ws",
            "wss://realtime.example.test/ws?value=private_fixture",
            "wss://realtime.example.test/ws#private_fixture",
            "wss://realtime.example.test/ws\\private_fixture",
        ):
            with self.subTest(bad=bad):
                result = validation("https://api.example.test", bad)
                self.assertEqual((result.returncode, result.stdout), (1, b""))
                self.assertIn(b"MOBILE_REALTIME_URL must be", result.stderr)
                self.assertNotIn(b"private_fixture", result.stderr)
        invalid_api = validation("http://api.example.test", "wss://realtime.example.test/ws")
        self.assertEqual(invalid_api.returncode, 1)
        self.assertIn(b"MOBILE_API_URL must be", invalid_api.stderr)

    def test_web_override_is_optional_but_must_be_an_https_origin(self):
        for good in (
            None, "", "https://www.example.test", "HTTPS://staging.example.test:8443",
        ):
            with self.subTest(good=good):
                result = validation("https://api.example.test/backend", "wss://realtime.example.test/ws", good)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b"", b""))
        for bad in (
            "http://www.example.test", "https:www.example.test", "https://www.example.test/",
            "https://www.example.test/site", "https://localhost", "https://127.0.0.1",
            "https://[::1]", "https://10.0.2.2", "https://www.example.test:0",
            "https://private_fixture@www.example.test", "https://www.example.test?private_fixture",
            "https://www.example.test#private_fixture", "https://www.example.test/private_fixture",
        ):
            with self.subTest(bad=bad):
                result = validation("https://api.example.test", web=bad)
                self.assertEqual((result.returncode, result.stdout), (1, b""))
                self.assertIn(b"MOBILE_WEB_URL must be", result.stderr)
                self.assertNotIn(b"private_fixture", result.stderr)
