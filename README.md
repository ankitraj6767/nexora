<div align="center">

# Nexora

**Your people. Your places. Your pace.**

A modern social platform: people, communities, conversations, content, discovery — private by default.

[Architecture](docs/architecture/SYSTEM_ARCHITECTURE.md) ·
[Local setup](LOCAL_SETUP.md) ·
[API](docs/api/API_SPEC.md) ·
[Security](docs/security/THREAT_MODEL.md) ·
[Roadmap](docs/ROADMAP.md) ·
[Status](TODO.md)

</div>

---

## What this is

A production-grade social platform built as a **modular monolith** that can evolve into services when
measurements justify it — not before. Android, iOS, web, an admin/moderation console, and a creator
surface, on one backend.

```
apps/mobile          Flutter 3.44 · Android + iOS
apps/web             Next.js 15 · React 19 · Tailwind 4
apps/admin           Next.js 15 · staff + moderation console
apps/creator-studio  Next.js · creator and business console

backend/platform     Shared kernel: ids, errors, security, cursors, rate limits, outbox, storage
backend/api          Spring Boot 3.4 · Java 21 · /api/v1
backend/realtime     WebSocket gateway
backend/workers      Media pipeline, feed fan-out, notifications, outbox drain, retention

packages/*           design-tokens · shared-types · validation · contracts · analytics-events
database/            Flyway migrations + seeds
infrastructure/      Terraform (AWS) · Docker · Kubernetes (staged)
docs/                Everything below
```

## Honest status

The web app, staff console, Creator Studio, and Flutter app all exist in this repository. Feature
coverage and verification vary across clients. [Development status](TODO.md) records implementation
and known gaps; the [feature matrix](docs/product/FEATURE_MATRIX.md) also includes scope that has not
been re-audited. Neither document substitutes for a passing CI run or release verification.

Things we **do not** claim, and will not until they are true:

| Claim                          | Reality                                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| End-to-end encrypted messaging | **Not implemented.** Transport and at-rest encryption only. CI fails on copy implying otherwise. [Why, and what it would take](docs/security/PRIVACY_MODEL.md#messaging) |
| AI-powered moderation          | **No classifier in production.** Deterministic heuristics plus human review. [Capability statement](docs/moderation/MODERATION_SYSTEM.md#capability-statement)           |
| Verified age                   | Self-declared, with protective defaults for 13–17 and stated limits                                                                                                      |
| Legal compliance               | 18 items require counsel. [Legal review list](docs/security/PRIVACY_MODEL.md#legal-review)                                                                               |
| Supports N million users       | No capacity claim until load-test stages have committed results. [Test plan](docs/testing/TEST_STRATEGY.md#11-load-tests)                                                |

## Quick start

Requires Java 21, Node 22, pnpm 9, Flutter 3.44, Docker.

```bash
git clone <repo> nexora && cd nexora
cp .env.example .env          # local-only placeholder values
pnpm install
pnpm infra:up                 # postgres, redis, minio, mailpit, otel, prometheus, grafana
pnpm build:packages           # design tokens and the generated API types
bash scripts/run-api.sh       # http://localhost:8080 — Flyway migrates at boot
pnpm seed                     # development seed data; safe to re-run
pnpm dev:web                  # http://localhost:3000
pnpm dev:admin                # http://localhost:3100
bash scripts/run-realtime.sh  # ws://localhost:8081/ws — optional
```

There is no `pnpm bootstrap` step: Flyway applies migrations at boot, `pnpm seed` drives the HTTP API
rather than the database, and the MinIO buckets are created by `pnpm infra:up`. See the [Flutter setup
and verification notes](apps/mobile/README.md) for the Android and iOS client.

Full walkthrough, ports, seeded accounts and troubleshooting: [`LOCAL_SETUP.md`](LOCAL_SETUP.md).

## Principles

The ones that actually change decisions:

1. **The feed serves the user's choices first.** Followed and friend content is the majority of the
   home feed — a floor enforced in the ranker, not an aspiration. Chronological is always one tap away.
2. **Privacy is a default, not a feature.** Protective defaults, one settings screen in plain
   language, and [one backend evaluator](docs/security/PRIVACY_MODEL.md#visibility-algorithm) that
   every read path calls. Hiding something in the UI is never a privacy control.
3. **Fast on the phone people actually have.** Budgeted against a mid-range Android on 4G. Budgets
   fail the build.
4. **Say what is true, especially about what we don't do.** See the table above.
5. **Enforcement is explained and appealable.** The specific rule, the content, an exact expiry, and a
   reviewer who was not the original decider. We publish our own reversal rate.
6. **Every feature ships complete.** Loading, skeleton, empty, error, offline, retry, pagination,
   disabled, confirm and success states — plus backend authorization tests — or it is not done.

Full set with the costs each one imposes: [`docs/product/PRD.md`](docs/product/PRD.md) §3.

## Architecture in one paragraph

One Spring Boot codebase, [19 of 27 modules built](docs/IMPLEMENTATION_AUDIT.md) with
[boundaries](docs/architecture/MODULE_BOUNDARIES.md) that say a module may import only another module's
`api` package and that no foreign key or JPA relationship crosses a module. The foreign-key half is
enforced — `scripts/verify-schema.sh` fails on any FK crossing a module prefix. The import half is a
convention today: the ArchUnit suite that would check it is listed in `TESTING.md` and is not written.
Deployed as three processes that
share the code — `api`, `realtime`, `workers` — split by [workload
shape](docs/architecture/adr/0009-three-deployables.md), not by domain. PostgreSQL 16 is the single
source of truth; [Redis is a cache and never
authoritative](docs/architecture/adr/0003-redis-is-never-the-source-of-truth.md). State changes and
their events are atomic via a [transactional
outbox](docs/architecture/adr/0008-transactional-outbox.md), so Kafka later is a config switch rather
than a rewrite. Media never touches the API tier — [signed URLs
only](docs/architecture/adr/0004-signed-url-media-pipeline.md). Authorization is [RBAC + ABAC decided
in the backend](docs/architecture/adr/0007-authorization-in-the-backend.md), deny-by-default, and an
endpoint missing its declaration **fails application startup**.

## Documentation

| Area               | Documents                                                                                                                                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Start here**     | [Canonical decisions](docs/architecture/CANONICAL_DECISIONS.md) — the single source of truth for names, enums, conventions. Change it first, then propagate                                                                                                                                    |
| Product            | [PRD](docs/product/PRD.md) · [Personas](docs/product/PERSONAS.md) · [User flows](docs/product/USER_FLOWS.md) · [Feature matrix](docs/product/FEATURE_MATRIX.md) · [Information architecture](docs/product/INFORMATION_ARCHITECTURE.md) · [Screen inventory](docs/product/SCREEN_INVENTORY.md)  |
| Architecture       | [System architecture](docs/architecture/SYSTEM_ARCHITECTURE.md) · [Module boundaries](docs/architecture/MODULE_BOUNDARIES.md) · [Scaling strategy](docs/architecture/SCALING_STRATEGY.md) · [Event catalogue](docs/architecture/EVENT_CATALOG.md) · [12 ADRs](docs/architecture/adr/README.md) |
| Data & API         | [ERD and index rationale](docs/database/ERD.md) · [API specification](docs/api/API_SPEC.md)                                                                                                                                                                                                    |
| Security & privacy | [Threat model](docs/security/THREAT_MODEL.md) · [RBAC matrix](docs/security/RBAC_MATRIX.md) · [Privacy model](docs/security/PRIVACY_MODEL.md)                                                                                                                                                  |
| Trust & safety     | [Moderation system](docs/moderation/MODERATION_SYSTEM.md)                                                                                                                                                                                                                                      |
| Operations         | [Observability](docs/operations/OBSERVABILITY.md) · [Disaster recovery](docs/operations/DISASTER_RECOVERY.md) · [Deployment](docs/operations/DEPLOYMENT.md) · [Runbooks](docs/operations/RUNBOOKS.md)                                                                                          |
| Analytics & QA     | [Event schema](docs/analytics/EVENT_SCHEMA.md) · [Test strategy](docs/testing/TEST_STRATEGY.md)                                                                                                                                                                                                |
| Planning           | [Roadmap](docs/ROADMAP.md) · [Status](TODO.md)                                                                                                                                                                                                                                                 |

## Commands

```bash
pnpm infra:up | infra:down | infra:reset | infra:logs   # local dependencies
pnpm seed                                               # development seed data; safe to re-run
pnpm verify                                             # every end-to-end suite, one summary
pnpm verify:schema | verify:routes | routes

pnpm backend:run | backend:test | backend:build         # backend:test is 317 JUnit tests
pnpm dev:web | dev:admin                                # :3000 and :3200
pnpm build | build:packages | typecheck | lint | format | format:check
pnpm test:e2e                                           # the apps/web browser suite
```

Every command above exists and runs. There is no `pnpm bootstrap`, no `pnpm mobile:*` and no root
`pnpm test`: Flyway migrates at boot, `apps/mobile` is empty, and the backend suite is
`pnpm backend:test`. The full list is in [`TESTING.md`](TESTING.md).

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md). Two rules worth knowing up front:

- **Never weaken an authorization or privacy test to make CI pass.** That is treated as a security
  incident, not a maintenance task.
- **Documentation changes in the same pull request as the code.** A `FEATURE_MATRIX.md` status change
  without code is a documentation bug; the reverse is an undocumented feature.

## Security

Report vulnerabilities per [`SECURITY.md`](SECURITY.md). Please do not open a public issue.

## Licence

Not yet chosen. Treat as all rights reserved until a `LICENSE` file exists.
