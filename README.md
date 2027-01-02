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
apps/mobile          Flutter 3.44.2 · Android + iOS
apps/web             Next.js 15 · React 19 · Tailwind 3
apps/admin           Next.js 15 · staff + moderation console
apps/creator-studio  Next.js · creator and business console

backend/platform     Shared kernel: ids, errors, security, cursors, rate limits, outbox, storage
backend/api          Spring Boot 4.0.10 · Java 21 · /api/v1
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

Use Java 21, Maven 3.9+, Node 22, pnpm 9.15.4 and Docker Compose v2. Flutter 3.44.2 is needed
only for the Android/iOS client.

From the repository root:

```bash
cp .env.example .env          # local-only placeholder values, for the compose stack
corepack enable
corepack prepare pnpm@9.15.4 --activate
pnpm install --frozen-lockfile
pnpm infra:up                 # local dependencies
pnpm build:packages           # design tokens and generated API types
bash scripts/run-api.sh 2>&1 | tee /tmp/nexora-api.log
```

Leave the API running in that terminal. After it is healthy, run these from the repository root
in separate terminals (one per long-running app):

```bash
pnpm seed http://localhost:8080 /tmp/nexora-api.log  # optional local development data
pnpm dev:web                                        # http://localhost:3000
pnpm dev:admin                                      # http://localhost:3200
pnpm --filter @nexora/creator-studio dev             # http://localhost:3300
bash scripts/run-realtime.sh                         # ws://localhost:8081/ws — messaging/presence
```

There is no `pnpm bootstrap` step: Flyway applies migrations at boot, the seed command drives the HTTP API
rather than the database for most seed operations, and the MinIO buckets are created by `pnpm infra:up`.
For Android or iOS, follow the [Flutter setup and verification notes](apps/mobile/README.md).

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
enforced — `scripts/verify-schema.sh` fails on any FK crossing a module prefix. The import boundaries also have an
ArchUnit test suite (`ModuleBoundaryArchTest`).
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

Run the commands relevant to your task from the repository root:

```bash
pnpm infra:up
pnpm infra:logs
pnpm infra:down
bash scripts/run-api.sh 2>&1 | tee /tmp/nexora-api.log
pnpm seed http://localhost:8080 /tmp/nexora-api.log
pnpm verify http://localhost:8080 /tmp/nexora-api.log
pnpm verify:schema
pnpm verify:routes
pnpm routes
pnpm backend:test
pnpm backend:build
pnpm dev:web
pnpm dev:admin
pnpm --filter @nexora/creator-studio dev
pnpm build
pnpm --filter @nexora/creator-studio build
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test:e2e
```

These are separate commands, not a single script. The seed and end-to-end suites are for local
disposable development data only. Use `pnpm infra:reset` only when deliberately discarding the local
dependency volumes. For host-run backend work, prefer `scripts/run-api.sh` over the bare
`pnpm backend:run` Maven shortcut; the wrapper installs the shared kernel and uses the dedicated
local database/cache ports. There is no root `pnpm mobile:*` or root `pnpm test`; the mobile app has its
own [Flutter commands](apps/mobile/README.md). See [TESTING.md](TESTING.md) for scope and further
verification instructions.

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
