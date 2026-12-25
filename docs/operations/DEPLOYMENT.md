# Nexora — Deployment

> Environments, pipeline, and the rules that make a deploy boring. Topology per
> `../architecture/SCALING_STRATEGY.md` §2. Three Java deployables per `../architecture/adr/0009`, plus
> the three Next.js apps.
>
> **Status:** the pipeline below is written (`.github/workflows/deploy.yml`) and has never run against
> an account — every job is skipped until `vars.AWS_DEPLOY_ROLE_ARN` is set, and no environment has
> been applied (`infrastructure/terraform/README.md`). Items marked _target_ are the design, not yet
> built.

---

## 1. Environments

| Environment  | Trigger                                                                     | Topology                                            | Data                                         | Secrets                                                                                                 |
| ------------ | --------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `local`      | Manual                                                                      | Docker Compose                                      | Synthetic seeds                              | `.env` from `.env.example`                                                                              |
| `test`       | Every CI run                                                                | Service containers, ephemeral                       | Generated per test                           | Fixtures                                                                                                |
| `staging`    | Push to `main` (`deploy.yml`)                                               | ECS Fargate, 1-2 tasks per service, `db.t4g.medium` | **Synthetic only** — never a production copy | Secrets Manager `nexora-staging/application`, `nexora-staging/database/master`, `nexora-staging/redis…` |
| `production` | Same run, after staging, on approval of the `production` GitHub environment | ECS Fargate, 2-3+ tasks per service, Multi-AZ RDS   | Real                                         | Secrets Manager `nexora-production/…`                                                                   |

A `preview` environment per pull request (Vercel against staging) is a _target_; nothing builds it.

Hard rules, enforced by startup checks rather than trust:

- Staging and production **never share a database**. Separate VPCs and separate KMS keys always;
  separate accounts is supported by the pipeline (a per-environment deploy role) and recommended.
- Production secrets never exist outside Secrets Manager and task memory. No `.env` file is read when
  `NEXORA_ENV=production` — the application refuses to start if one is present.
- The application fails fast in production on: any secret still holding `CHANGE_ME`,
  `NEXORA_JWT_ALGORITHM=HS256`, or `NEXORA_BOOTSTRAP_ADMIN_ENABLED=true`.
- No developer needs production credentials to build, test, or debug any feature.

## 2. Pipeline

```
Pull request  (.github/workflows/ci.yml)
   │
   ├─ static: compile (zero warnings), JUnit, scripts/verify.sh, route inventory
   ├─ verify: every end-to-end suite against real PostgreSQL + Redis
   ├─ e2e, admin-e2e: Playwright against the real API
   ├─ contract: oasdiff vs the PR base, breaking = fail unless labelled `api-breaking`
   ├─ frontend: format, typecheck, lint, packages
   ├─ web-budgets: next build ×3, first-load JS/CSS budgets (scripts/web-budgets.json)
   ├─ containers: all six images build, uid 65532, no shell, read-only start, Trivy
   ├─ infrastructure: tofu fmt/validate, Checkov, kustomize + kubeconform
   ├─ dependencies (OSV, pnpm audit), codeql
   └─ mobile: analyze, test, debug APK · mobile-ios: simulator build
   │
Push to main  (.github/workflows/deploy.yml)
   │
   ├─ build ×6 (linux/arm64), Trivy before push, push to staging ECR as :<commit-sha>
   ├─ staging: api (runs Flyway on boot) → realtime, workers, web, admin, creator-studio
   │           wait for convergence on the new revision → smoke → rollback on any failure
   ├─ production  [approval: GitHub environment `production`]
   │           copy the staging manifests by digest → same deploy, smoke, rollback
   └─ done
```

_Targets, not built:_ SBOM attached to each image, a pre-deploy production snapshot step, E2E and
authenticated DAST against staging, and a 30-minute watch window with automatic rollback on the
error-rate alarm. The CloudWatch alarms exist (`modules/alarms`); nothing connects them to a rollback.

For changes to notification preference writes, run the [notification preference rollout check](NOTIFICATION_PREFERENCE_ROLLOUT.md) before rollout. CI health and signed-out smoke tests do not cover overlapping client versions.

## 2a. Images and ECR

| Image            | Dockerfile                                         | Repository (`modules/registry`) | Port |
| ---------------- | -------------------------------------------------- | ------------------------------- | ---- |
| `api`            | `infrastructure/docker/Dockerfile.api`             | `<name_prefix>/api`             | 8080 |
| `realtime`       | `infrastructure/docker/Dockerfile.realtime`        | `<name_prefix>/realtime`        | 8081 |
| `workers`        | `infrastructure/docker/Dockerfile.workers`         | `<name_prefix>/workers`         | 8090 |
| `web`            | `infrastructure/docker/Dockerfile.next`, `APP=web` | `<name_prefix>/web`             | 3000 |
| `admin`          | `Dockerfile.next`, `APP=admin`                     | `<name_prefix>/admin`           | 3000 |
| `creator-studio` | `Dockerfile.next`, `APP=creator-studio`            | `<name_prefix>/creator-studio`  | 3000 |

- Tagged with the full commit SHA. Tags are **immutable**; `latest` is refused by the compute module and
  by `scripts/deploy/ecs-deploy.sh`.
- Built for `linux/arm64` (the task definitions run Graviton). The build runs on a native arm64 runner
  (`ubuntu-24.04-arm`) unless `vars.DEPLOY_BUILD_RUNNER` names another, in which case QEMU emulates.
- Scanned on push by ECR (basic scanning) in addition to Trivy in CI and in the build job.
- Lifecycle: untagged images expire after 7 days; the newest 15 (staging) / 30 (production) release
  images are kept. That count is the rollback horizon.
- Built once. Production receives the staging manifest by digest (`docker buildx imagetools create`),
  so it runs byte-for-byte what staging ran. The cost: `NEXT_PUBLIC_*` values are inlined at build time,
  so `NEXT_PUBLIC_SITE_URL` (from `vars.PUBLIC_SITE_URL`) is production's in both environments.

## 2b. The deploy workflow

`scripts/deploy/ecs-deploy.sh` does the rollout, per service:

1. read the task definition the service is running now and record it (the rollback target);
2. register a new revision identical except for that service's image;
3. `update-service` to it;
4. wait until the PRIMARY deployment **is that revision**, its rollout is `COMPLETED`, no older
   deployment is still draining, and running equals desired. `aws ecs wait services-stable` is not
   used: it reports success after the circuit breaker has rolled a service back to the old revision.

Terraform owns the task definition's shape (secrets, volumes, sizing); the pipeline owns only the image.
The ECS services ignore `task_definition` changes, so a later `tofu apply` does not undo a deploy.

`api` is deployed alone first because it applies Flyway migrations at startup; the other five follow
together. After both, `scripts/deploy/smoke.sh` checks through the public ALB:
`https://api.<domain>/actuator/health/readiness` must be 200, and `https://<domain>/favicon.ico` below 500
and `https://<domain>/` below 400.

## 2c. Required configuration

Repository variables (Settings → Secrets and variables → Actions → Variables):

| Variable                 | Required | Meaning                                                                                           |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------- |
| `AWS_DEPLOY_ROLE_ARN`    | yes      | The OIDC role for build and staging. **Unset = every deploy job is skipped.**                     |
| `AWS_REGION`             | yes      | e.g. `ap-south-1`. Staging and production registries must be in this region.                      |
| `STAGING_NAME_PREFIX`    | no       | Terraform `name_prefix` for staging; default `nexora-staging` (cluster, ECR namespace, family)    |
| `PRODUCTION_NAME_PREFIX` | no       | Default `nexora-production`                                                                       |
| `PUBLIC_SITE_URL`        | no       | Baked into the Next.js bundles as `NEXT_PUBLIC_SITE_URL`, e.g. `https://nexora.app`               |
| `DEPLOY_BUILD_RUNNER`    | no       | Runner label for the build job; default `ubuntu-24.04-arm`                                        |
| `MIGRATE_TASK_ENABLED`   | no       | `true` runs the one-off migrate task before `Deploy api` (needs Terraform `migrate_task_enabled`) |
| `STAGING_E2E_ENABLED`    | no       | `true` runs the web `@critical` Playwright subset against staging (`staging-e2e`, report only)    |

GitHub environments (Settings → Environments):

| Environment  | Variables                                                                               | Protection                                                        |
| ------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `staging`    | `API_BASE_URL` (`https://api.staging.nexora.app`), `WEB_BASE_URL`                       | Deployment branch: `main`                                         |
| `production` | `API_BASE_URL`, `WEB_BASE_URL`; optionally `AWS_DEPLOY_ROLE_ARN` for a separate account | **Required reviewers** (not the author), deployment branch `main` |

**No repository secrets are needed.** Credentials come from GitHub OIDC; nothing long-lived exists.

The deploy role (not created by this Terraform — one per account, created once):

- trust: `token.actions.githubusercontent.com`, `aud = sts.amazonaws.com`, and
  `sub = repo:<owner>/nexora:ref:refs/heads/main` or `repo:<owner>/nexora:environment:<env>` — never
  a wildcard on the repository;
- ECR: `GetAuthorizationToken`; push/pull (`BatchCheckLayerAvailability`, `InitiateLayerUpload`,
  `UploadLayerPart`, `CompleteLayerUpload`, `PutImage`, `BatchGetImage`, `GetDownloadUrlForLayer`,
  `DescribeImages`) on `<name_prefix>/*` only;
- ECS: `DescribeServices`, `DescribeTaskDefinition`, `RegisterTaskDefinition`, `UpdateService` on the
  environment's cluster and services; with `MIGRATE_TASK_ENABLED`, also `RunTask` on the
  `<name_prefix>-migrate` family and `DescribeTasks` on the cluster (`DATABASE_ACCESS.md` §2.5);
- IAM: `PassRole` on the environment's `-ecs-execution` and `-ecs-task` roles only, conditioned on
  `iam:PassedToService = ecs-tasks.amazonaws.com`;
- KMS: `GenerateDataKey`/`Decrypt` on the environment key via ECR (`kms:ViaService`), for the
  KMS-encrypted repositories;
- cross-account production: the staging registry's `pull_principal_arns` must include the production
  deploy role, so the promotion can read the staging manifests.

### Optional offline evidence check for synthetic staging

`scripts/deploy/verify_staging_release_evidence.py` checks the completeness of an operator's private
evidence pack for one exact `main` commit, with successful push-triggered CI and API contract runs.
The Deploy run may be triggered by that push or dispatched manually on the same `main` commit.
It does not fetch records, read credentials, deploy,
validate the authenticity of supplied records, replace CI, or approve production. A skipped
deployment or optional staging browser job is not completion evidence.

Build the manifest privately from first-party records. Do not include keys, passwords, production
data, raw logs, connection strings, backup contents, or customer identifiers.

- `schemaVersion: 1`, `scope: "synthetic-staging"`, and the full `commit` SHA.
- `ciRun`, `apiContractRun`, and `deployRun`: workflow-run metadata from GitHub Actions. For
  `deployJobs`, put the exact attempt jobs endpoint (path only, no query) in `endpoint` and its raw
  job records in `jobs`. The checker requires successful six-image builds, `Deploy staging`, the
  staging smoke step and `Staging browser check`; it does not require production to have started.
- `images`: keys `api`, `realtime`, `workers`, `web`, `admin`, and `creator-studio`. For each, record
  `commit`, `deployRunId`, `runAttempt`, `platform` (`linux/arm64`), `builtDigest` and `stagedDigest`.
  Compare the same platform manifest digest from the immutable build and observed running staging
  tasks, not a tag or an OCI index digest against its child manifest.
- `privateRestore`: `scope: "private-synthetic-staging"`, `source`, `reportSha256` (lowercase hash of
  the private `restore-drill.sh --report` file) and operator-confirmed `deletionConfirmed: true`.
  Use an actual private synthetic restore with nonempty core SQL checks and separately verify that
  the disposable instance was deleted (not `--keep`). Do not infer achieved RPO or application RTO
  from this report. Keep both input files private.

```bash
python3 -I scripts/deploy/verify_staging_release_evidence.py --commit "$EXPECTED_MAIN_SHA" \
  --staging-source "$EXPECTED_SYNTHETIC_DB" --manifest "$PRIVATE_MANIFEST" \
  --restore-report "$PRIVATE_RESTORE_REPORT"
```

Offline test: `python3 -m unittest discover -s scripts/deploy -p test_staging_release_evidence.py`.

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

| Service                            | Strategy                                                              | Notes                                                                                                                                                                                                                                             |
| ---------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api`                              | Rolling, max 200 % / min healthy 100 %, circuit breaker with rollback | Deployed first and alone. Readiness requires PostgreSQL reachable and migrations at head. 120 s health-check grace for Flyway on a cold start, 30 s ALB deregistration delay so in-flight requests finish                                         |
| `realtime`                         | Rolling, **300 s drain**                                              | On `SIGTERM` it stops accepting new connections, sends `{"t":"ERROR","code":"SERVER_RESTARTING"}` and closes with `1012`, so clients reconnect with backoff to a healthy task instead of all reconnecting at once. Deploys are scheduled off-peak |
| `workers`                          | Rolling, drain in-flight jobs                                         | Jobs are idempotent, so a killed job is safely retried                                                                                                                                                                                            |
| `web` / `admin` / `creator-studio` | Rolling, same breaker; health check `/favicon.ico` expecting 200-499  | Static assets are immutable and content-hashed, so an old client keeps loading its own chunks after a deploy. `admin.<domain>` is behind the WAF source-IP allow-list (`admin_allowed_cidrs`)                                                     |

## 5. Rollback

| Situation                     | Action                                                                                                                                                                                                               | Time         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Deploy fails to converge      | **Automatic.** The ECS circuit breaker returns a crash-looping service to its previous revision; `ecs-deploy.sh` detects that and fails the job, and the workflow's rollback step returns _every_ service it touched | < 10 min     |
| Deploy converges, smoke fails | **Automatic.** The workflow's rollback step (`ecs-deploy.sh rollback`) points every touched service back at the revision recorded before the deploy                                                                  | < 10 min     |
| Bad code found later          | Re-run `deploy.yml` (`workflow_dispatch`) on the previous good commit — its images still exist (last 15/30 releases) — or roll back by hand, below                                                                   | < 10 min     |
| Bad feature                   | Flip the feature flag. **This is the primary mechanism** — a risky change ships dark and is enabled by flag, so rollback does not need a deploy                                                                      | < 30 s       |
| Bad migration (additive)      | Roll back the application. The additive schema change is harmless and is removed later                                                                                                                               | < 10 min     |
| Bad migration (destructive)   | Should not be possible — the three-release rule exists to prevent it. If it happens: PITR restore (`DISASTER_RECOVERY.md` §3.1)                                                                                      | Up to 90 min |
| Config or limit regression    | Revert via `config:write`, audited                                                                                                                                                                                   | < 1 min      |

Rolling one service back by hand, to the revision before the current one:

```bash
cluster=nexora-production service=api
current="$(aws ecs describe-services --cluster "$cluster" --services "$service" \
  --query 'services[0].taskDefinition' --output text)"
previous="${current%:*}:$(( ${current##*:} - 1 ))"
aws ecs update-service --cluster "$cluster" --service "$service" --task-definition "$previous"
```

An automatic rollback on the error-rate alarm during a watch window is a _target_ (§2).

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

### 7a. The mobile release workflow

`.github/workflows/mobile-release.yml` runs on a `mobile-v<major.minor.patch>` tag or manually. It produces the
**internal** step of the channel ladder above — a signed App Bundle on the Play internal track and an App Store
Connect upload that appears in TestFlight — and nothing further: promotion to alpha, beta and staged rollout stays
a human action in the store consoles. Each platform is skipped (not failed) while its secrets are incomplete, like
`deploy.yml` without `AWS_DEPLOY_ROLE_ARN`. It has not yet run against a real store account.

Repository secrets:

| Secret                                                                   | Platform | Meaning                                                                                 |
| ------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`                                                | Android  | Upload keystore, base64. Decoded into `$RUNNER_TEMP` at run time, deleted after the job |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Android  | Keystore credentials                                                                    |
| `PLAY_SERVICE_ACCOUNT_JSON`                                              | Android  | Service account with release permission for this app only                               |
| `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`                | iOS      | App Store Connect API key                                                               |
| `APP_STORE_CONNECT_KEY_BASE64`                                           | iOS      | The `.p8`, base64. Needs a role that can manage cloud signing certificates (Admin)      |

Repository variables: `MOBILE_API_URL` (required — the build refuses to ship `localhost`), `IOS_TEAM_ID` (iOS),
and optionally `MOBILE_REALTIME_URL`, `MOBILE_WEB_URL`, `MOBILE_EXTRA_DART_DEFINES`, `ANDROID_PACKAGE_NAME`,
`PLAY_RELEASE_STATUS` (`draft` until the app's first Play review, then `completed`). Details and how to create each
value: `apps/mobile/README.md`, "Release builds".

A keystore or `.p8` in the repository is an incident: rotate it (Play upload-key reset, revoke the API key), do
not just delete the file.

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
Route 53  (modules/edge: zone created or adopted, DNS-validated ACM)
   ├── <domain>, www.<domain>  → ALB (regional WAF) → ECS Fargate: web             (port 3000)
   ├── studio.<domain>         → ALB                → ECS Fargate: creator-studio  (port 3000)
   ├── admin.<domain>          → ALB, WAF source-IP allow-list → ECS Fargate: admin (port 3000)
   ├── api.<domain>            → ALB default action → ECS Fargate: api             (port 8080)
   │                             /ws path rule      → ECS Fargate: realtime        (port 8081, sticky)
   └── media.<domain>          → CloudFront (us-east-1 cert, CLOUDFRONT-scope WAF) → S3 media via OAC

   web tier → api.<prefix>.internal:8080, realtime.<prefix>.internal:8081 (Cloud Map, in-VPC)
   ECS Fargate: workers (no load balancer; ffmpeg; outbox drain and media processing)
   RDS PostgreSQL 17, Multi-AZ in production, isolated subnets, TLS forced
   ElastiCache Redis, primary + replica, TLS + AUTH
   S3: uploads (private, short lifecycle) · media (versioned) · exports (versioned, 14 d)
   Secrets Manager · CloudWatch Logs + alarms → SNS · AWS Backup (daily, 35 d, DR-region copy)
   ECR: six repositories, immutable tags, KMS
```

Single cloud (AWS) deliberately. Mixing vendors without a rationale multiplies IAM models, network
paths, and incident surfaces (brief §88).

## 10. Cost guardrails

Budget alarms at 80 % and 100 % of the monthly forecast, plus a week-over-week anomaly alert at 25 %.
Preview environments expire after 7 days. Non-production scales to a single task overnight. Every
architecture proposal states its monthly delta (`../architecture/SCALING_STRATEGY.md` §9).
