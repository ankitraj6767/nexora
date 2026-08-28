# Nexora — Deployment

> Environments, pipeline, and the rules that make a deploy boring. Topology per
> `../architecture/SCALING_STRATEGY.md` §2. Three Java deployables per `../architecture/adr/0009`.

---

## 1. Environments

| Environment  | Trigger                      | Topology                           | Data                                         | Secrets                                  |
| ------------ | ---------------------------- | ---------------------------------- | -------------------------------------------- | ---------------------------------------- |
| `local`      | Manual                       | Docker Compose                     | Synthetic seeds                              | `.env` from `.env.example`               |
| `test`       | Every CI run                 | Testcontainers, ephemeral          | Generated per test                           | Fixtures                                 |
| `preview`    | Every PR touching `apps/web` | Vercel preview against staging API | Staging (synthetic)                          | Injected, read-only scope                |
| `staging`    | Merge to `main`              | 1 task per service, `db.t4g.small` | **Synthetic only** — never a production copy | Secrets Manager (`/nexora/staging/*`)    |
| `production` | Manual approval on a tag     | 2+ tasks per service, Multi-AZ     | Real                                         | Secrets Manager (`/nexora/production/*`) |

Hard rules, enforced by startup checks rather than trust:

- Staging and production **never share a database**. Separate accounts, separate VPCs, separate KMS keys.
- Production secrets never exist outside Secrets Manager and pod memory. No `.env` file is read when
  `NEXORA_ENV=production` — the application refuses to start if one is present.
- The application fails fast in production on: any secret still holding `CHANGE_ME`,
  `NEXORA_JWT_ALGORITHM=HS256`, or `NEXORA_BOOTSTRAP_ADMIN_ENABLED=true`.
- No developer needs production credentials to build, test, or debug any feature.

## 2. Pipeline

```
Pull request
   │
   ├─ format ── lint ── typecheck ────────────────────┐
   ├─ backend-unit ── backend-arch ── backend-integration
   ├─ backend-authorization        (NEVER skippable)  │
   ├─ api-contract ── oasdiff      (breaking = fail)  │  all must pass
   ├─ web-unit ── web-a11y ── mobile-analyze          │  target < 20 min
   ├─ security-scan (SAST, deps, secrets, IaC)        │
   └─ e2e-critical (journeys 1-20)      ──────────────┘
   │
Merge to main
   │
   ├─ build images (api, realtime, workers) - tagged with the commit SHA, immutable
   ├─ container-scan (Trivy, HIGH/CRITICAL blocks)
   ├─ SBOM (CycloneDX) attached to the artifact
   ├─ deploy staging (automatic)
   ├─ migrate staging (Flyway, as a pre-deploy task)
   ├─ e2e-full against staging
   ├─ dast (authenticated ZAP against staging)
   └─ smoke + synthetic checks
   │
Tag  v*.*.*
   │
   ├─ MANUAL APPROVAL (release manager, not the author)
   ├─ pre-deploy snapshot of the production database
   ├─ migrate production (Flyway, separate task, must be backward compatible)
   ├─ deploy api (rolling, 25% at a time, health-gated)
   ├─ deploy workers (rolling)
   ├─ deploy realtime (rolling, long drain - see §4)
   ├─ deploy web + admin
   ├─ smoke + synthetic checks
   └─ 30-minute watch window with automatic rollback on the error-rate alarm
```

## 3. Migration discipline

**Every migration must be safe to run while the previous version is still serving traffic**, because
during a rolling deploy both versions run simultaneously.

| Change                  | Safe pattern                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a column            | Nullable, or with a default (PG11+ makes this metadata-only). Never `NOT NULL` without a default on a populated table                         |
| Add `NOT NULL`          | `ADD CONSTRAINT ... CHECK (col IS NOT NULL) NOT VALID`, deploy, backfill in a worker, then `VALIDATE CONSTRAINT`                              |
| Add an index            | `CREATE INDEX CONCURRENTLY` (in its own migration — it cannot run in a transaction)                                                           |
| Rename or drop a column | **Three releases.** Add new → dual-write and backfill → switch reads → stop writing old → drop. An old mobile client keeps working throughout |
| Change a type           | New column, backfill, switch, drop                                                                                                            |
| Add an enum value       | Trivial, because enums are `text` + `CHECK`, not native types (`../database/ERD.md`)                                                          |
| Data backfill           | Always a worker job, never a migration. A 40-minute migration blocks a deploy                                                                 |
| Partition               | `CREATE TABLE ... PARTITION OF` for new ranges; converting an existing table is a planned maintenance operation with a rehearsal in staging   |

Migrations are forward-only. A mistake is fixed by a new migration, because a down-migration that
has never been exercised is a comfortable lie.

## 4. Per-service deployment notes

| Service                       | Strategy                                       | Notes                                                                                                                                                                                                                                            |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nexora-api`                  | Rolling, 25 % at a time, minimum healthy 100 % | Readiness requires PostgreSQL reachable and migrations at head. 30 s `preStop` sleep plus a 30 s ALB deregistration delay so in-flight requests finish                                                                                           |
| `nexora-realtime`             | Rolling, one task at a time, **120 s drain**   | On `SIGTERM` it stops accepting new connections, sends `{"t":"ERROR","code":"SERVER_RESTARTING"}` and closes with `1012`, so clients reconnect with backoff to a healthy pod instead of all reconnecting at once. Deploys are scheduled off-peak |
| `nexora-workers`              | Rolling, drain in-flight jobs                  | Jobs are idempotent, so a killed job is safely retried. `preStop` waits up to 120 s for the current job                                                                                                                                          |
| `nexora-web` / `nexora-admin` | Atomic (Vercel) or rolling (ECS)               | Static assets are immutable and content-hashed, so an old client keeps loading its own chunks after a deploy                                                                                                                                     |

## 5. Rollback

| Situation                   | Action                                                                                                                                          | Time         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Bad application code        | Redeploy the previous image tag. Images are immutable and retained 90 days                                                                      | < 5 min      |
| Bad feature                 | Flip the feature flag. **This is the primary mechanism** — a risky change ships dark and is enabled by flag, so rollback does not need a deploy | < 30 s       |
| Bad migration (additive)    | Roll back the application. The additive schema change is harmless and is removed later                                                          | < 5 min      |
| Bad migration (destructive) | Should not be possible — the three-release rule exists to prevent it. If it happens: PITR restore (`DISASTER_RECOVERY.md` §3.1)                 | Up to 90 min |
| Config or limit regression  | Revert via `config:write`, audited                                                                                                              | < 1 min      |
| Automatic                   | The error-rate alarm during the 30-minute watch window triggers rollback to the previous task definition                                        | < 3 min      |

**Rollback is always available because migrations are backward compatible.** That property is the
whole reason for the migration rules in §3.

## 6. Feature flags as the release mechanism

| Flag type       | Use                                                                                 | Lifetime                                  |
| --------------- | ----------------------------------------------------------------------------------- | ----------------------------------------- |
| Release flag    | Ship dark, enable by percentage                                                     | Deleted within 2 releases of full rollout |
| Kill switch     | Disable a subsystem during an incident                                              | Permanent, tested quarterly               |
| Experiment flag | A/B with a readout that **must** include counter-metrics (`../product/PRD.md` §8.3) | Deleted when the experiment concludes     |
| Permission flag | Gate a capability by role or trust level                                            | Permanent (it is product logic)           |

Targeting dimensions: global · percentage (stable hash of user id, so a user does not flip between
requests) · account · platform · app version · country · role · trust level.

A release flag older than two releases past full rollout appears in a weekly report and is deleted.
Flags are not permanent technical debt (brief §54).

## 7. Mobile release

| Step                | Detail                                                                                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Versioning          | `major.minor.patch+build`. Build number is the CI run number, monotonic                                                                                              |
| Channels            | Internal → closed alpha → open beta (Play) / TestFlight → staged rollout 5 % → 20 % → 50 % → 100 %                                                                   |
| Staged rollout gate | Crash-free sessions ≥ 99.5 % and no new `ERROR`-class code spike before each increase                                                                                |
| Version floor       | `GET /api/v1/meta/minimum-versions`. A client below the floor gets `426` with an upgrade URL. **The floor is raised only for a security fix**, never for convenience |
| Forced update       | A separate, higher-severity floor. Used for a security fix only, with a written justification, because it is a hostile act toward users on old devices               |
| API compatibility   | `v1` is additive-only (`../api/API_SPEC.md` §1.1). A shipped app must keep working for at least 6 months and until adoption of the new floor exceeds 98 %            |
| Rollback            | Play staged-rollout halt, App Store phased-release pause. A shipped binary cannot be recalled, which is exactly why server-side flags carry the risk                 |

## 8. Deploy discipline

| Rule                                                                                      | Reason                                                                                  |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| No production deploy after 16:00 local, or on a Friday, without an incident justification | Someone must be awake to notice                                                         |
| The author does not approve their own production release                                  | Two pairs of eyes                                                                       |
| Every deploy is announced in the engineering channel with the diff and the migration list | Correlating an incident with a deploy should take seconds                               |
| Deploy markers on every dashboard                                                         | Same reason                                                                             |
| 30-minute watch window with an owner                                                      | A deploy is not done when the pipeline is green; it is done when the metrics are boring |
| One migration release at a time                                                           | Concurrent migrations are how you get a lock storm                                      |
| Staging is deployed from `main` on every merge                                            | If staging drifts from `main`, staging stops being evidence                             |

## 9. Initial AWS topology

```
Route 53
   └── CloudFront + AWS WAF
         ├── /            → Vercel or S3+CloudFront (web)
         ├── /admin       → separate distribution, separate origin (admin)
         ├── /api/v1/*    → ALB → ECS Fargate: nexora-api        (2-6 tasks, 1 vCPU / 2 GiB)
         ├── /ws          → ALB → ECS Fargate: nexora-realtime   (2-4 tasks, 0.5 vCPU / 1 GiB)
         └── /media/*     → S3 nexora-media via OAC, signed URLs only

   ECS Fargate: nexora-workers (1-4 tasks, 2 vCPU / 4 GiB, ffmpeg sandbox)
   RDS PostgreSQL 16, db.t4g.medium, Multi-AZ, 100 GiB gp3, 35-day PITR
   ElastiCache Redis 7, cache.t4g.small, primary + replica, TLS + AUTH
   S3: nexora-uploads (private, 24 h lifecycle) · nexora-media · nexora-exports (7 d)
   Secrets Manager + SSM Parameter Store
   CloudWatch Logs → S3 · Prometheus + Grafana (AMP/AMG or self-hosted)
   ECR with immutable tags, cross-region replication
```

Single cloud (AWS) deliberately. Mixing vendors without a rationale multiplies IAM models, network
paths, and incident surfaces (brief §88). Web may live on Vercel because it is a genuinely better
Next.js host and the coupling is one HTTPS call to the API.

## 10. Cost guardrails

Budget alarms at 80 % and 100 % of the monthly forecast, plus a week-over-week anomaly alert at 25 %.
Preview environments expire after 7 days. Non-production scales to a single task overnight. Every
architecture proposal states its monthly delta (`../architecture/SCALING_STRATEGY.md` §9).
