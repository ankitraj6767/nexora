#!/usr/bin/env python3
"""A local stand-in for Google and Apple sign-in, for exercising the OAuth flows without credentials.

Serves, under /google and /apple:
  GET  /authorize  a consent page with an email field (what Playwright fills in); submitting it issues a code
                   and returns to redirect_uri - a 302 for Google, an auto-submitting form_post for Apple
  POST /token      exchanges a code for an RS256 ID token carrying the nonce from /authorize. Google codes
                   require the PKCE verifier that matches the challenge
  GET  /jwks       the public key
and at the root:
  POST /mint       {"provider","aud","nonce","email","email_verified","name"} -> {"id_token"} for native-app
                   style tests that skip the browser

The subject is derived from the email, so the same email is the same provider account on every run.
Tokens are signed with a throwaway RSA key generated at start-up (via the openssl CLI, so nothing needs pip).

    python3 scripts/dev/mock-oauth-provider.py 18091

Point the API at it with NEXORA_GOOGLE_* / NEXORA_APPLE_* endpoint and issuer overrides
(scripts/run-api-providers.sh does). Development only; never expose it.
"""
import base64
import hashlib
import html
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18091
BASE = "http://127.0.0.1:%d" % PORT
KEY_DIR = tempfile.mkdtemp(prefix="nexora-mock-oauth-")
KEY = os.path.join(KEY_DIR, "key.pem")
subprocess.run(["openssl", "genrsa", "-out", KEY, "2048"], check=True, capture_output=True)
MODULUS = subprocess.run(["openssl", "rsa", "-in", KEY, "-noout", "-modulus"], check=True,
                         capture_output=True, text=True).stdout.strip().split("=", 1)[1]
KID = "mock-" + MODULUS[:8].lower()
CODES = {}


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def jwks():
    n = bytes.fromhex(MODULUS)
    return {"keys": [{"kty": "RSA", "kid": KID, "use": "sig", "alg": "RS256", "n": b64url(n), "e": "AQAB"}]}


def sign(claims):
    header = b64url(json.dumps({"alg": "RS256", "kid": KID, "typ": "JWT"}).encode())
    payload = b64url(json.dumps(claims).encode())
    signing_input = ("%s.%s" % (header, payload)).encode()
    signature = subprocess.run(["openssl", "dgst", "-sha256", "-sign", KEY], input=signing_input,
                               check=True, capture_output=True).stdout
    return "%s.%s.%s" % (header, payload, b64url(signature))


def id_token(provider, aud, nonce, email, email_verified=True, name=None):
    now = int(time.time())
    claims = {"iss": "%s/%s" % (BASE, provider), "aud": aud,
              "sub": hashlib.sha256(("%s:%s" % (provider, email)).encode()).hexdigest()[:21],
              "iat": now, "exp": now + 600, "email": email,
              "email_verified": email_verified if provider == "google" else str(email_verified).lower()}
    if nonce:
        claims["nonce"] = nonce
    if name and provider == "google":
        claims["name"] = name
    return sign(claims)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, status, body, content_type="application/json", headers=None):
        payload = body if isinstance(body, bytes) else body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _json(self, status, value):
        self._send(status, json.dumps(value))

    def _form(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode()
        if "json" in (self.headers.get("Content-Type") or ""):
            return json.loads(raw or "{}")
        return {k: v[0] for k, v in urllib.parse.parse_qs(raw).items()}

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        parts = url.path.strip("/").split("/")
        if len(parts) == 2 and parts[0] in ("google", "apple") and parts[1] == "jwks":
            return self._json(200, jwks())
        if len(parts) == 2 and parts[0] in ("google", "apple") and parts[1] == "authorize":
            query = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
            hidden = "".join('<input type="hidden" name="%s" value="%s">' % (html.escape(k), html.escape(v))
                             for k, v in query.items())
            title = "Google" if parts[0] == "google" else "Apple"
            page = """<!doctype html><html><head><title>Mock %s sign-in</title></head><body>
<h1>Mock %s sign-in</h1><form method="post" action="/%s/consent">%s
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="name">Name</label><input id="name" name="name">
<button type="submit">Continue</button></form></body></html>""" % (title, title, parts[0], hidden)
            return self._send(200, page, "text/html; charset=utf-8")
        self._json(404, {})

    def do_POST(self):
        parts = urllib.parse.urlparse(self.path).path.strip("/").split("/")
        if parts == ["mint"]:
            body = self._form()
            return self._json(200, {"id_token": id_token(body["provider"], body["aud"], body.get("nonce"),
                                                         body["email"], body.get("email_verified", True),
                                                         body.get("name"))})
        if len(parts) != 2 or parts[0] not in ("google", "apple"):
            return self._json(404, {})
        provider, action = parts
        form = self._form()
        if action == "consent":
            code = secrets.token_urlsafe(24)
            CODES[code] = {"provider": provider, "aud": form.get("client_id"), "nonce": form.get("nonce"),
                           "email": form.get("email"), "name": form.get("name") or None,
                           "challenge": form.get("code_challenge"), "redirect_uri": form.get("redirect_uri")}
            redirect = form.get("redirect_uri", "")
            if provider == "google":
                target = redirect + "?" + urllib.parse.urlencode({"code": code, "state": form.get("state", "")})
                return self._send(302, "", "text/plain", {"Location": target})
            fields = {"code": code, "state": form.get("state", "")}
            if form.get("name"):
                first, _, last = form["name"].partition(" ")
                fields["user"] = json.dumps({"name": {"firstName": first, "lastName": last},
                                             "email": form.get("email")})
            inputs = "".join('<input type="hidden" name="%s" value="%s">' % (html.escape(k), html.escape(v))
                             for k, v in fields.items())
            page = ('<!doctype html><html><body onload="document.forms[0].submit()">'
                    '<form method="post" action="%s">%s<noscript><button>Continue</button></noscript>'
                    '</form></body></html>') % (html.escape(redirect), inputs)
            return self._send(200, page, "text/html; charset=utf-8")
        if action == "token":
            grant = CODES.pop(form.get("code", ""), None)
            if (not grant or grant["provider"] != provider or grant["redirect_uri"] != form.get("redirect_uri")
                    or not form.get("client_secret")):
                return self._json(400, {"error": "invalid_grant"})
            if provider == "google":
                verifier = form.get("code_verifier", "")
                expected = b64url(hashlib.sha256(verifier.encode()).digest())
                if not grant["challenge"] or expected != grant["challenge"]:
                    return self._json(400, {"error": "invalid_grant", "error_description": "PKCE"})
            token = id_token(provider, grant["aud"], grant["nonce"], grant["email"], True, grant["name"])
            return self._json(200, {"access_token": "mock", "token_type": "Bearer", "expires_in": 3600,
                                    "id_token": token})
        self._json(404, {})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
