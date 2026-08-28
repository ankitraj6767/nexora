# Architecture

Full treatment: [`docs/architecture/SYSTEM_ARCHITECTURE.md`](docs/architecture/SYSTEM_ARCHITECTURE.md).
Start with [`docs/architecture/CANONICAL_DECISIONS.md`](docs/architecture/CANONICAL_DECISIONS.md).

## Shape

```
Clients (Flutter · Next.js web · Next.js admin)
    │
CloudFront + WAF ──────────────────────────────► S3 nexora-media (signed URLs only)
    │
    ├─► ALB ─► nexora-api        Spring Boot 3.4 · Java 21 · /api/v1 · stateless
    └─► ALB ─► nexora-realtime   WebSocket · Redis pub/sub fan-out
                │
              nexora-workers     media · feed fan-out · notifications · outbox drain · retention
                │
        PostgreSQL 16 (source of truth) · Redis 7 (cache) · S3 · Prometheus/OTel
```

Three deployables, **one codebase**, one database. Split by workload shape, not by domain
([ADR 0009](docs/architecture/adr/0009-three-deployables.md)). `messaging`'s write path is the same
class whether the request arrives over REST or a WebSocket frame.

## Modules

26 modules under `com.nexora.<module>/{api,domain,infrastructure,web}`. Four rules, each enforced by a
build-failing test ([module boundaries](docs/architecture/MODULE_BOUNDARIES.md)):

1. A module may import only `com.nexora.<other>.api..`.
2. `com.nexora.platform..` imports no module.
3. No JPA relationship and no foreign key crosses a module.
4. `web` never depends on `infrastructure`.

`platform` is the shared kernel: ids, errors, security, cursors, rate limits, outbox, storage, cache,
logging, observability, text scanning, safe HTTP, config, time, i18n, branding.

## The decisions that shape everything else

| Decision                                                 | Consequence                                                               | ADR                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Modular monolith, boundaries enforced by tests           | Extraction stays cheap without paying distributed costs now               | [0001](docs/architecture/adr/0001-modular-monolith.md)                   |
| PostgreSQL is the single source of truth                 | One backup story, one transaction model, `save + outbox.append` atomic    | [0002](docs/architecture/adr/0002-postgresql-as-primary-datastore.md)    |
| Redis is never authoritative (two documented exceptions) | A Redis incident is a latency incident, not a data incident               | [0003](docs/architecture/adr/0003-redis-is-never-the-source-of-truth.md) |
| Media via signed URLs, two buckets                       | API scales on requests, not bytes; access is revocable                    | [0004](docs/architecture/adr/0004-signed-url-media-pipeline.md)          |
| Hybrid feed fan-out with a configurable threshold        | Bounded write amplification and bounded read cost                         | [0005](docs/architecture/adr/0005-hybrid-feed-fanout.md)                 |
| UUIDv7 keys, signed cursors, no offsets                  | No enumeration, no volume leak, shard-ready, scraping is expensive        | [0006](docs/architecture/adr/0006-uuidv7-identifiers.md)                 |
| RBAC + ABAC in the backend, deny by default              | A missing check fails startup, not production                             | [0007](docs/architecture/adr/0007-authorization-in-the-backend.md)       |
| Transactional outbox                                     | No lost or phantom events; Kafka later is a config switch                 | [0008](docs/architecture/adr/0008-transactional-outbox.md)               |
| Three deployables                                        | Independent restarts and resource profiles, zero domain duplication       | [0009](docs/architecture/adr/0009-three-deployables.md)                  |
| Extraction needs evidence                                | No service without ≥2 justified reasons and written costs                 | [0010](docs/architecture/adr/0010-microservice-extraction-criteria.md)   |
| Flutter for mobile                                       | One team, both platforms, identical design system                         | [0011](docs/architecture/adr/0011-flutter-for-mobile.md)                 |
| Web cookie session in a BFF, bearer-only API             | XSS cannot steal a token; CSRF against the API is structurally impossible | [0012](docs/architecture/adr/0012-web-bff-cookie-session.md)             |

## Request path

```
Client → CloudFront/WAF → ALB → filter chain → controller → guards → domain → repository
                                                                        │
                                            one transaction: state + outbox.append(event)
                                                                        │
                                                    OutboxDrainWorker → subscribers
                                                    (feed · search · notifications · analytics · moderation)
```

Filter chain order: `RequestId` → `StructuredLogging` → `OriginValidation` → `RateLimit` →
`JwtAuthentication` → `PrincipalLoader` → `AppVersion` → `Idempotency`.

## Read path and the privacy gate

```
Controller → ReadService → { RepositoryQuery, PrivacyDecisionService } → Projection
```

One `VisibilityEvaluator`, called by every read path, evaluating in a fixed order:
**deleted → block → account state → audience → setting → mute/restrict → safety label**. Blocks are
first, bidirectionally, for [four specific reasons](docs/security/PRIVACY_MODEL.md#visibility-algorithm).
List reads batch-load relationships once per page, so there is never a performance excuse to skip the
check. Denials on private resources are `404`, not `403`.

## Graceful degradation

| Failure            | Behaviour                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Redis down         | Caches miss through to PostgreSQL; presence shows offline; **security limiters fail closed**; core posting and reading work |
| Replica down       | Reads move to the primary; ranker degrades to chronological if the primary saturates                                        |
| Primary down       | Degraded read-only, advertised honestly via `GET /api/v1/meta/status`                                                       |
| Search down        | `503` with a friendly empty state; feed and messaging unaffected                                                            |
| Ranker throws      | Chronological fallback, `rankerVersion: fallback` in the response                                                           |
| Media backlog      | Uploads stay `PROCESSING` with a real ETA; text posts unaffected                                                            |
| Push provider down | In-app notifications and badges stay correct; push retries with a DLQ                                                       |
| Realtime down      | Clients fall back to REST polling with a visible reconnecting state                                                         |

The rule: **a dependency failure degrades a feature; it never corrupts data and never silently loses
something a user created.**

## What this architecture does not do yet

No Kubernetes (ECS Fargate) · no Kafka · no OpenSearch · no multi-region · no sharding · no
end-to-end encryption · no ML in ranking or moderation · no capacity claim without committed
load-test results. Each is behind a port or a documented trigger in
[`docs/architecture/SCALING_STRATEGY.md`](docs/architecture/SCALING_STRATEGY.md) §7.
