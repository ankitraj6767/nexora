# ADR 0012 — Web auth is a cookie session in a Next.js BFF; the API is bearer-only

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Cybersecurity Architect, Staff Frontend Engineer

## Context

The mobile app can hold a bearer token safely: it lives in the Keychain or Keystore, and there is no
injected-script threat model. The browser cannot. Any token reachable from JavaScript is reachable
from an XSS payload, and `localStorage` is the canonical example.

At the same time, we want public profiles and posts to be server-rendered for SEO and for fast
first paint on a slow connection (brief §83, §84), which means the server needs to make
authenticated-or-not API calls during rendering.

## Decision

**The browser holds an `HttpOnly` cookie. The Next.js server holds the tokens. The Spring API accepts
bearer tokens only.**

```
Browser ──cookie(HttpOnly,Secure,SameSite)──► Next.js route handler / server component
                                                    │
                                          decrypt session → access token
                                                    │
                                          Authorization: Bearer <jwt>
                                                    ▼
                                            Spring API /api/v1/**
```

| Element                           | Detail                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cookie                            | `nexora_session` (web) / `nexora_admin_session` (admin, different name and host). `HttpOnly; Secure; Path=/; SameSite=Lax` on web, `SameSite=Strict` on admin                                           |
| Cookie contents                   | An AEAD-encrypted (AES-256-GCM) blob holding the refresh token, the current access token, its expiry, and a device-id hash. Encrypted with `NEXORA_WEB_SESSION_SECRET`, two-secret list during rotation |
| Refresh                           | Performed server-side by the BFF when the access token is within 60 s of expiry, transparently to the browser                                                                                           |
| CSRF                              | Double-submit: a random 32-byte token in a readable cookie plus an `X-Nexora-Csrf` header, compared with constant-time equality. Plus `Origin`/`Sec-Fetch-Site` validation server-side                  |
| Rotation                          | Cookie is rotated on login, on privilege change, and on refresh                                                                                                                                         |
| Public pages                      | Rendered as server components with **no** session, calling the API anonymously. An anonymous visitor never downloads the authenticated bundle                                                           |
| **The API never accepts cookies** | `OriginValidationFilter` plus bearer-only extraction. A browser-initiated cross-site request cannot authenticate to the API at all, which removes CSRF against the API as a category                    |

## Alternatives considered

| Alternative                                                               | Why rejected                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access + refresh token in `localStorage`                                  | Readable by any injected script. One XSS becomes full account takeover with persistence                                                                                                                                                                                                                                                                                                       |
| Access token in memory, refresh in an `HttpOnly` cookie                   | Better, and a legitimate design. Rejected because it needs the API to accept cookies for the refresh endpoint, which reintroduces CSRF surface there, and because a full page load must always make a refresh round trip before it can render anything authenticated                                                                                                                          |
| Cookie sent directly to the Spring API (session cookie on the API domain) | Requires CORS with credentials, requires CSRF defence on every API endpoint, and couples the API's auth model to the browser's. The mobile clients would then be a second auth path in the same service                                                                                                                                                                                       |
| A separate OAuth2/OIDC provider (Cognito, Keycloak, Auth0)                | Genuinely reduces work on flows like passkeys and social login. Rejected for now because our session model is tied to product features — device list, per-session revoke, trust levels, suspicious-login alerts, staff step-up — and delegating identity would mean either duplicating that state or accepting the provider's model. Revisit if the auth surface becomes a maintenance burden |
| Server-side session store (Redis-backed session id in the cookie)         | Needs a Redis lookup per request and makes Redis availability a hard dependency of _serving pages_, which ADR 0003 avoids. The encrypted-cookie approach keeps the BFF stateless                                                                                                                                                                                                              |

## Consequences

**Positive.** XSS cannot exfiltrate a token. CSRF against the API is structurally impossible, not
merely defended. The BFF is stateless, so web instances scale freely and a Redis outage does not log
everyone out. Public pages are fast and indexable with no authenticated JavaScript shipped. The
mobile and web clients share one API with one auth mechanism (bearer), with the cookie being purely a
browser-transport detail.

**Negative.** Every browser→API call is proxied through the Next.js server, adding a hop (measured
3–8 ms in-region) and making the web tier's availability a dependency of the web experience. Cookie
size grows with the encrypted payload (~700 bytes) and must stay under 4 KiB. Server-side refresh
means a rare race when several tabs refresh simultaneously — handled with a short Redis-free
in-process mutex per session id plus the API's 10 s refresh-reuse leeway. Streaming responses (long
uploads) must not be proxied, which is fine because media goes direct to S3 (ADR 0004).

**Neutral.** The admin app uses the same mechanism with stricter settings (`SameSite=Strict`,
30-minute idle, 4–8 hour absolute, mandatory step-up before sensitive reads).

## Revisit when

The BFF hop becomes a measured p95 problem for interactive actions, or a managed identity provider
becomes attractive enough to absorb the auth surface.
