# Nexora — Canonical Decisions

> Single source of truth for cross-cutting names, identifiers and technology choices.
> Every other document and every code module must agree with this file.
> If a decision changes, change it **here first**, then propagate.

Last reviewed: 2026-08-27

---

## 1. Product identity

| Key                    | Value                                                                       |
| ---------------------- | --------------------------------------------------------------------------- |
| Product name           | Nexora                                                                      |
| Codename               | `nexora`                                                                    |
| Tagline                | Your people. Your places. Your pace.                                        |
| Handle format          | `@username`, 3–24 chars, `[a-z0-9_.]`, no leading/trailing `.`/`_`, no `..` |
| Bundle id (mobile)     | `com.nexora.app`                                                            |
| Package root (backend) | `com.nexora`                                                                |
| npm scope              | `@nexora`                                                                   |
| Dart package           | `nexora_mobile`                                                             |

Branding is **never** hardcoded. It resolves from:

- Backend → `com.nexora.platform.branding.BrandingProperties` (`nexora.branding.*`)
- Web/Admin → `@nexora/design-tokens` + `NEXT_PUBLIC_PRODUCT_NAME`
- Mobile → `packages/design-tokens/dart/nexora_tokens.dart` + `BrandConfig`

## 2. Technology baseline (Phase 1–6)

| Concern           | Choice                                                                 | Notes                                                                        |
| ----------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Backend language  | Java 21                                                                | Virtual threads enabled for the servlet executor                             |
| Backend framework | Spring Boot 3.4.x                                                      | Modular monolith, single deployable                                          |
| Build             | Maven (multi-module)                                                   | `backend/api`, `backend/realtime`, `backend/workers` share `nexora-platform` |
| Primary datastore | PostgreSQL 16                                                          | Transactional source of truth                                                |
| Migrations        | Flyway                                                                 | `database/migrations`, versioned `V<major><NNN>__name.sql`                   |
| Cache / ephemeral | Redis 7                                                                | Never the source of truth (documented exceptions only)                       |
| Object storage    | S3-compatible                                                          | MinIO locally, S3 in AWS                                                     |
| CDN               | CloudFront                                                             | `NEXORA_CDN_BASE_URL`                                                        |
| Search            | PostgreSQL FTS + `pg_trgm` (Phase 1–6) → OpenSearch (Phase 7)          | Behind `SearchIndexPort`                                                     |
| Async transport   | In-process domain events + DB outbox (Phase 1–6) → Kafka (Phase 7)     | Behind `DomainEventPublisher`                                                |
| Realtime          | Spring WebSocket (STOMP-free, raw JSON frames) + Redis pub/sub fan-out |                                                                              |
| Web               | Next.js 15 (App Router), React 19, TypeScript 5.7, Tailwind CSS 4      |                                                                              |
| Admin             | Next.js 15, same design system, separate deployable                    |                                                                              |
| Mobile            | Flutter 3.44 / Dart 3, Riverpod, go_router, Dio                        |                                                                              |
| Observability     | OpenTelemetry → OTLP; Micrometer → Prometheus; Grafana                 |                                                                              |
| CI                | GitHub Actions                                                         |                                                                              |
| IaC               | Terraform (AWS), Kubernetes manifests staged for Phase 4               |                                                                              |

## 3. Identifiers

- All primary keys are **UUIDv7** (`uuid` column type) generated in the application
  (`com.nexora.platform.id.Uuid7`). Time-ordered → index locality without exposing counts.
- Never expose sequential integers on public surfaces.
- Cursors are opaque base64url of `{sortKey, id}`; never a raw offset.
- Correlation id header: `X-Request-Id` (accepted from edge, generated when absent),
  propagated to logs (`requestId`), traces (`nexora.request_id`) and error envelopes.
- Idempotency header for unsafe writes: `Idempotency-Key`.
- Client identity headers: `X-Nexora-Platform` (`android|ios|web|admin`),
  `X-Nexora-App-Version` (semver), `X-Nexora-Device-Id` (opaque, client-generated).

## 4. Module list (stable module keys)

`auth`, `identity`, `users`, `profiles`, `socialgraph`, `posts`, `media`, `comments`,
`reactions`, `feed`, `stories`, `shortvideo`, `messaging`, `notifications`, `search`,
`communities`, `pages`, `events`, `creators`, `moderation`, `privacy`, `security`,
`analytics`, `admin`, `recommendations`, `featureflags`.

`groups` is **not** a separate module: groups are the concrete aggregate inside
`communities`. See `docs/architecture/MODULE_BOUNDARIES.md`.

Package shape per module (enforced by ArchUnit):

```
com.nexora.<module>
├── api/            # PUBLIC. Interfaces, DTOs, domain events. Only this is importable.
├── domain/         # Entities, value objects, domain services. Package-private-ish.
├── infrastructure/ # Repositories, adapters, external clients.
├── web/            # REST controllers, request/response records.
└── <Module>Module.java  # Spring @Configuration + module descriptor
```

Rules:

1. A module may import `com.nexora.<other>.api..` only. Never `domain`, `infrastructure`, `web`.
2. `com.nexora.platform..` (shared kernel) is importable by all modules; it imports no module.
3. Cross-module writes go through the other module's `api` interface **or** a domain event.
4. No JPA relationship may cross a module boundary. Cross-module references are raw
   `UUID` columns with no FK when the target lives in another module's schema slice.

## 5. Role hierarchy

```
USER < CREATOR ≈ BUSINESS   (product roles, self-service)
SUPPORT < MODERATOR < SENIOR_MODERATOR < TRUST_SAFETY_ADMIN   (T&S ladder)
ANALYST                                (read-only aggregate data)
OPERATIONS_ADMIN                       (flags, config, announcements)
ADMIN                                  (staff/role management)
SUPER_ADMIN                            (break-glass, 2-person rule, always audited)
SERVICE_ACCOUNT                        (machine-to-machine, no interactive login)
```

- Roles are **never** accepted from a client payload. They are read from the DB on every
  request via the session/principal loader.
- Staff roles require MFA. `SUPER_ADMIN` additionally requires a justification string on
  every privileged action.
- Authorization = RBAC (role → permission set) **plus** ABAC (`Guard` predicates over the
  target object: ownership, audience, block state, community role).
- Canonical permission strings: `<domain>:<action>[:<scope>]`, e.g.
  `moderation:case:assign`, `admin:user:suspend`, `flags:write`.

## 6. Privacy visibility model

Audience values (stored on content):
`PUBLIC`, `FOLLOWERS`, `FRIENDS`, `CLOSE_FRIENDS`, `PRIVATE`, `CUSTOM`.

Setting values (stored in `privacy_settings`), evaluated by
`com.nexora.privacy.api.PrivacyDecisionService`:
`EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE`.

Every read path calls the privacy/visibility gate **in the backend**. Hiding in the UI is
never sufficient. Blocks are evaluated before every other rule and are bidirectional.

**Containers are not audiences.** Community posts added no seventh audience value and the set above is
still exactly six. An audience value _replaces_ the tier check, so a `COMMUNITY` audience would have made a
`PUBLIC` post inside a `RESTRICTED` community world-readable — the container and the author's choice are
independent questions and both must be answered. `VisibilityEvaluator` therefore has a separate container
stage carrying a `CommunityGate` (`NOT_APPLICABLE` / `READABLE` / `WITHHELD`), supplied by the caller because
resolving it needs a repository the evaluator deliberately does not hold. Pages and events are the same shape
and belong in that stage too, not here.

## 7. Error envelope

```json
{
  "error": {
    "code": "POST_NOT_FOUND",
    "message": "This post is no longer available.",
    "requestId": "01J8Z...",
    "details": [{ "field": "audience", "code": "INVALID_ENUM" }]
  }
}
```

- `code` is a stable `SCREAMING_SNAKE_CASE` constant from `com.nexora.platform.error.ErrorCode`.
- `message` is safe to show to end users, localizable, never contains internals.
- Stack traces are never serialized. 5xx bodies carry only `code`, `message`, `requestId`.
- Authorization failures on private resources return `404` (not `403`) when leaking
  existence would itself be a privacy leak.

## 8. API conventions

- Base path `/api/v1`. Breaking changes create `/api/v2`; `v1` stays until mobile
  adoption of the new floor exceeds the deprecation policy in `docs/api/API_SPEC.md`.
- Collections return `{ "items": [...], "nextCursor": "..." | null }`.
- Single resources return the resource object directly (no envelope).
- Mutations return the mutated resource or `204 No Content`.
- Timestamps are RFC 3339 UTC strings (`2026-08-27T09:15:00Z`).
- Enum values are `SCREAMING_SNAKE_CASE`.

## 9. Event naming

`<Aggregate><PastTenseVerb>` in `com.nexora.<module>.api.event`, e.g. `PostCreated`.
Every event carries `eventId` (UUIDv7), `occurredAt`, `actorId?`, `correlationId?`,
`schemaVersion` (int, starts at 1). Critical DB→event consistency uses the transactional
outbox (`platform_outbox_event`).

## 10. Non-negotiables

1. No feature ships without backend authorization tests.
2. No fake functionality. Unimplemented capability is either absent or explicitly labelled
   with a `NOT_IMPLEMENTED` code / "Coming soon" state that does not pretend to work.
3. Messaging transport is TLS. **Nexora does not implement end-to-end encryption today**
   and must never claim it does. See `docs/security/PRIVACY_MODEL.md#messaging`.
4. Media never streams through the API pods. Signed URLs only.
5. No offset pagination on social surfaces.
6. Redis loss degrades performance, never correctness.
