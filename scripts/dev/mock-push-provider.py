#!/usr/bin/env python3
"""A local stand-in for FCM, APNs and Twilio, for exercising push and SMS without credentials.

Accepts the FCM OAuth token exchange, FCM HTTP v1 sends, APNs sends and Twilio Messages API sends, records every
request, and serves the record at GET /requests so a smoke suite can assert on what the API actually sent. Push
tokens containing "dead" are answered as unregistered, and Twilio destinations containing "0000000" as invalid
numbers, so the failure paths can be tested too.

    python3 scripts/dev/mock-push-provider.py 18090

Point the API at it with NEXORA_FCM_ENDPOINT / NEXORA_FCM_TOKEN_ENDPOINT / NEXORA_APNS_ENDPOINT /
NEXORA_TWILIO_ENDPOINT (scripts/run-api-providers.sh does). Development only; it validates nothing and must never
be reachable from anywhere else.
"""
import json
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RECORDED = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _reply(self, status, body, headers=None):
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/requests":
            self._reply(200, RECORDED)
        else:
            self._reply(404, {})

    def do_DELETE(self):
        RECORDED.clear()
        self._reply(200, {})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace")
        entry = {"path": self.path, "authorization": self.headers.get("Authorization")
                 or self.headers.get("authorization"), "topic": self.headers.get("apns-topic"), "body": raw}
        RECORDED.append(entry)
        if self.path == "/token":
            self._reply(200, {"access_token": "mock-access-token", "expires_in": 3600})
        elif self.path.startswith("/v1/projects/"):
            token = json.loads(raw or "{}").get("message", {}).get("token", "")
            if "dead" in token:
                self._reply(404, {"error": {"status": "NOT_FOUND", "details": [{"errorCode": "UNREGISTERED"}]}})
            else:
                self._reply(200, {"name": "projects/mock/messages/%d" % len(RECORDED)})
        elif self.path.startswith("/3/device/"):
            self._reply(200, {}, {"apns-id": "mock-apns-%d" % len(RECORDED)})
        elif self.path.startswith("/2010-04-01/Accounts/") and self.path.endswith("/Messages.json"):
            # Twilio Messages API. The form is decoded into the record so a suite can read the texted code.
            form = {key: values[0] for key, values in urllib.parse.parse_qs(raw).items()}
            entry["form"] = form
            if "0000000" in form.get("To", ""):
                self._reply(400, {"code": 21211, "message": "The 'To' number is not a valid phone number."})
            else:
                self._reply(201, {"sid": "SMmock%d" % len(RECORDED), "status": "queued"})
        else:
            self._reply(404, {})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 18090
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
