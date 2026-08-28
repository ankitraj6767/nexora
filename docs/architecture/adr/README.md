# Architecture Decision Records

Each ADR records **context**, **decision**, **alternatives considered**, and **consequences** —
including the negative ones. An ADR without honest negative consequences is marketing.

| #                                                  | Title                                                  | Status   | Summary                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------- |
| [0001](0001-modular-monolith.md)                   | Modular monolith before microservices                  | Accepted | One codebase, ArchUnit-enforced module boundaries, extraction pre-planned                |
| [0002](0002-postgresql-as-primary-datastore.md)    | PostgreSQL 16 as the single primary datastore          | Accepted | One source of truth; specialised stores only behind a port with a measured trigger       |
| [0003](0003-redis-is-never-the-source-of-truth.md) | Redis is a cache, not a source of truth                | Accepted | Two documented exceptions (presence, rate limits); per-call-site fail-open/closed policy |
| [0004](0004-signed-url-media-pipeline.md)          | Media moves through signed URLs, never through the API | Accepted | Two buckets, worker validation, 5-minute private read URLs                               |
| [0005](0005-hybrid-feed-fanout.md)                 | Hybrid feed fan-out with a configurable threshold      | Accepted | Write fan-out below 10k followers, read fan-out above, merged and re-ranked              |
| [0006](0006-uuidv7-identifiers.md)                 | UUIDv7 keys, opaque signed cursors, no offsets         | Accepted | Time-ordered and unguessable; cursors bound to principal and endpoint                    |
| [0007](0007-authorization-in-the-backend.md)       | RBAC + ABAC, backend-decided, deny by default          | Accepted | No role in the token; missing check fails startup; 404 over 403 for private resources    |
| [0008](0008-transactional-outbox.md)               | Transactional outbox, in-process events first          | Accepted | Atomic state+event; Kafka is a config switch at Phase 7                                  |
| [0009](0009-three-deployables.md)                  | Three Java deployables from one codebase               | Accepted | api / realtime / workers — split by workload shape, not by domain                        |
| [0010](0010-microservice-extraction-criteria.md)   | When a module may become a service                     | Accepted | ≥2 evidenced justifications, all 6 readiness criteria, written cost; strangler process   |
| [0011](0011-flutter-for-mobile.md)                 | Flutter for Android and iOS                            | Accepted | One codebase, mid-range-Android performance budget, explicit size and a11y mitigations   |
| [0012](0012-web-bff-cookie-session.md)             | Web auth is a cookie session in a Next.js BFF          | Accepted | `HttpOnly` cookie in the browser, bearer-only API, CSRF structurally impossible          |

## Writing a new ADR

```
docs/architecture/adr/NNNN-short-kebab-title.md
```

Required sections: Status · Date · Deciders · Context · Decision · Alternatives considered
(with why each was rejected) · Consequences (positive, negative, neutral) · Revisit when.

Status values: `Proposed` → `Accepted` → `Superseded by ADR-NNNN` / `Deprecated`.
Never edit an accepted ADR's decision. Write a new one that supersedes it, and link both ways.
