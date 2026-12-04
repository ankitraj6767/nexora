"""Loopback-only regression checks for the real curl-based deployment smoke script."""
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import socket
import subprocess
from threading import Thread
import unittest
from collections import Counter

SCRIPT = Path(__file__).with_name("smoke.sh")


class DeploySmokeTest(unittest.TestCase):
    def setUp(self):
        self.counts = Counter()
        self.responses = {
            "/actuator/health/readiness": [200],
            "/favicon.ico": [404],
            "/": [200],
        }
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                index = fixture.counts[self.path]
                fixture.counts[self.path] += 1
                codes = fixture.responses[self.path]
                code = codes[min(index, len(codes) - 1)]
                self.send_response(code or 200)
                if code is None:
                    # Send real headers advertising a body that the server does not send.
                    self.send_header("Content-Length", "17")
                self.end_headers()

            def log_message(self, *_):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{server.server_port}"
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def smoke(self, web=None, attempts=1):
        env = {**os.environ, "SMOKE_ATTEMPTS": str(attempts), "SMOKE_DELAY_SECONDS": "0",
               "NO_PROXY": "*", "no_proxy": "*"}
        return subprocess.run(
            ["bash", str(SCRIPT), self.url, web or self.url],
            env=env, text=True, capture_output=True, timeout=15, check=False,
        )

    def test_healthy_front_door_with_expected_missing_favicon(self):
        result = self.smoke()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(dict(self.counts), {key: 1 for key in self.responses})

    def test_unreachable_web_tier_cannot_pass_while_api_is_healthy(self):
        # Bound but not listening: connection refused, and no port-reuse race.
        with socket.socket() as endpoint:
            endpoint.bind(("127.0.0.1", 0))
            result = self.smoke(web=f"http://127.0.0.1:{endpoint.getsockname()[1]}")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("api readiness: 200", result.stdout)
        self.assertIn("web server up: 000", result.stderr)
        self.assertIn("web renders: 000", result.stderr)

    def test_truncated_success_status_is_a_failed_transfer(self):
        self.responses["/"] = [None]
        result = self.smoke()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("web renders: 000", result.stderr)

    def test_web_http_failure_remains_a_failure(self):
        self.responses["/"] = [404]
        self.responses["/favicon.ico"] = [503]
        result = self.smoke()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("web renders: 404", result.stderr)
        self.assertIn("web server up: 503", result.stderr)

    def test_readiness_requires_http_200(self):
        self.responses["/actuator/health/readiness"] = [302]
        result = self.smoke()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("api readiness: 302", result.stderr)

    def test_transient_transport_failure_retries(self):
        self.responses["/"] = [None, 200]
        result = self.smoke(attempts=2)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.counts["/"], 2)


if __name__ == "__main__":
    unittest.main()
