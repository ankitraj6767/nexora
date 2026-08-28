# API

Full specification: [`docs/api/API_SPEC.md`](docs/api/API_SPEC.md).
Machine-readable contract: `GET /api/v1/openapi.json`, browsable at `/swagger-ui.html` outside
production.

## Base

```
https://api.nexora.example/api/v1
wss://api.nexora.example/ws
```

## Conventions in one screen

```http
POST /api/v1/posts
Authorization: Bearer <access-jwt>            # 15-minute TTL, RS256
X-Request-Id: 01K3XQ9M4T7VJ2C8ZR5N            # correlation; generated if absent
X-Nexora-Platform: android                    # android | ios | web | admin
X-Nexora-App-Version: 1.4.0                   # drives the 426 version floor
X-Nexora-Device-Id: <opaque>                  # hashed server-side; binds refresh tokens
Idempotency-Key: 01998f3c-6a2e-7b41-...       # required on unsafe non-idempotent writes
Content-Type: application/json
```

**Single resource** — the object directly, no envelope.
**Collection** — `{ "items": [...], "nextCursor": "..." | null }`. `totalCount` is `null` on social
surfaces by design: exact counts are expensive, leak volume, and nobody needs them.
**Mutation** — the mutated resource, or `204`.

**Error** — always this shape, never anything else:

```json
{
  "error": {
    "code": "POST_NOT_FOUND",
    "message": "This post is no longer available.",
    "requestId": "01K3XQ9M4T7VJ2C8ZR5N",
    "details": [{ "field": "audience", "code": "INVALID_ENUM" }]
  }
}
```

Branch on `code`, never on `message`. Stack traces are never serialised.

## Rules that will surprise you (and why)

| Rule                                                     | Why                                                                                                                                                                                     |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`404`, not `403`, for private resources**              | A `403` confirms the resource exists. `USER_NOT_FOUND` is identical for absent, private and blocked — including response timing                                                         |
| **Cursors only. No `page`, no `offset`, anywhere**       | Deep offsets degrade with scale and cannot survive partitioning. Cursors are HMAC-signed and bound to `{principalId, endpointId}`, so replaying someone else's returns `INVALID_CURSOR` |
| **`PUT` for reactions, not `POST`**                      | Reacting is idempotent. A double-tap on a flaky connection must not create two reactions or need an idempotency key                                                                     |
| **Signup and password reset always return `202`**        | Identical body whether or not the contact exists. If it exists, the _existing owner_ is emailed instead. The caller learns nothing                                                      |
| **No role or permission claim in the JWT**               | Roles load from the database per request (30 s cache). A revoked role stops working in 30 s without waiting for token expiry                                                            |
| **A payload field named `role` is rejected outright**    | `400 VALIDATION_FAILED`. Unknown JSON properties are rejected globally                                                                                                                  |
| **`GET /api/v1/meta/status` tells you what is degraded** | `{ "readOnly": false, "degraded": ["search"] }`. Clients render honest banners instead of guessing                                                                                      |
| **`426 APP_VERSION_UNSUPPORTED`**                        | A stale client can still reach `/auth/login` so it can be _told_ to upgrade                                                                                                             |
| **`billing:*` returns `501 NOT_IMPLEMENTED`**            | The namespace is reserved so no role accidentally inherits billing power later. It is not built, and it does not pretend to be                                                          |

## Status codes

`200` ok · `201` created · `202` accepted (async or uniform auth response) · `204` no content ·
`400` malformed or validation · `401` unauthenticated · `403` forbidden (existence not private) ·
`404` absent **or** private · `409` conflict · `410` gone · `413` too large · `415` unsupported type ·
`422` semantically invalid · `426` upgrade required · `429` rate limited · `451` legal ·
`500` internal · `501` not implemented · `503` dependency unavailable.

## Rate limiting

```
X-RateLimit-Limit: 30
X-RateLimit-Remaining: 12
X-RateLimit-Reset: 1787654400
Retry-After: 47
```

Budgets are keyed on combinations of user, device, IP and route class, and scale with **trust level**
(`T0`–`T3`). Baselines: [`docs/security/THREAT_MODEL.md`](docs/security/THREAT_MODEL.md) §9.3.

## Versioning

`/api/v1` is **additive-only**. `oasdiff` runs in CI and fails on any breaking change.

| Allowed                                                      | Not allowed                     |
| ------------------------------------------------------------ | ------------------------------- |
| New endpoint, new optional request field, new response field | Removing or renaming anything   |
| New enum value in a **response**                             | New enum value in a **request** |
| Relaxing validation                                          | Tightening validation           |

Breaking changes create `/api/v2`; `v1` remains until adoption of the new floor exceeds 98 % of
30-day-active installs, minimum six months. Generated clients ignore unknown response fields, so an
additive server change can never break a shipped app.

## WebSocket

```
Client                              Server
  ── WSS /ws ──────────────────────►
  ── {"t":"AUTH","token":"..."} ───►   (required within 5 s, else close 4401)
  ◄─ {"t":"READY"} ────────────────
  ── {"t":"SUB","ch":"conversation:018f..."} ►   (guard-checked; close 4403 if denied)
  ◄─ {"t":"MSG","ch":"...","d":{...}}
```

Inbound: `AUTH` `SUB` `UNSUB` `PING` `MSG_SEND` `TYPING` `READ`.
Outbound: `READY` `SUBBED` `MSG` `RECEIPT` `TYPING` `PRESENCE` `NOTIFICATION` `PONG` `ERROR`.
Close codes: `4401` unauthenticated/revoked · `4403` subscription denied · `4429` frame rate ·
`4400` malformed · `1012` restarting.

Sender identity always comes from the connection principal; a `senderId` in a frame is rejected.
`clientId` on `MSG_SEND` is echoed on `MSG` so an optimistic bubble reconciles with the server id.

Realtime carries messages, typing, presence, receipts and notification badges — nothing else. Feeds
are pulled.

## Generated clients

```bash
pnpm --filter @nexora/contracts generate     # openapi.json → TS types + Dart client
```

`apps/web` and `apps/admin` typecheck against the generated types, so a server change that breaks the
web build is caught in the same pull request.
