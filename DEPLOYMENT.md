# Deployment

Full detail: [`docs/operations/DEPLOYMENT.md`](docs/operations/DEPLOYMENT.md).
Failure handling: [`docs/operations/RUNBOOKS.md`](docs/operations/RUNBOOKS.md).
Backups: [`docs/operations/DISASTER_RECOVERY.md`](docs/operations/DISASTER_RECOVERY.md).

## Environments

| Environment  | Trigger                  | Data                 | Secrets                                |
| ------------ | ------------------------ | -------------------- | -------------------------------------- |
| `local`      | Manual                   | Synthetic seeds      | `.env` from `.env.example`             |
| `test`       | Every CI run             | Ephemeral, generated | Fixtures                               |
| `preview`    | PRs touching `apps/web`  | Staging (synthetic)  | Injected, read-only                    |
| `staging`    | Merge to `main`          | **Synthetic only**   | Secrets Manager `/nexora/staging/*`    |
| `production` | Manual approval on a tag | Real                 | Secrets Manager `/nexora/production/*` |

Staging and production never share a database — separate accounts, VPCs and KMS keys. Production reads
no `.env` file at all, and the application **refuses to start** if one is present, if any secret still
holds `CHANGE_ME`, if `NEXORA_JWT_ALGORITHM=HS256`, or if `NEXORA_BOOTSTRAP_ADMIN_ENABLED=true`.

## Pipeline

```
PR ──► format · lint · typecheck
       backend: unit · arch · integration · AUTHORIZATION (never skippable)
       api-contract + oasdiff (breaking = fail)
       web unit + a11y · mobile analyze
       security scan (SAST, deps, secrets, IaC)
       e2e-critical (journeys 1-20)                    target < 20 min total

main ──► build images (SHA-tagged, immutable) ─► Trivy ─► SBOM
         deploy staging ─► migrate ─► e2e-full ─► DAST ─► smoke

tag ──► MANUAL APPROVAL (not the author)
        pre-deploy DB snapshot
        migrate production (backward compatible, separate task)
        deploy api ─► workers ─► realtime ─► web/admin
        smoke + synthetics
        30-minute watch window with automatic rollback on the error-rate alarm
```

## Rollback

| Situation              | Action                                                                             | Time     |
| ---------------------- | ---------------------------------------------------------------------------------- | -------- |
| **Bad feature**        | Flip the feature flag. **This is the primary mechanism** — risky changes ship dark | < 30 s   |
| Bad code               | Redeploy the previous image tag (immutable, retained 90 days)                      | < 5 min  |
| Bad additive migration | Roll back the application; the schema change is harmless                           | < 5 min  |
| Destructive migration  | Should be impossible — the three-release rule prevents it. Otherwise PITR          | ≤ 90 min |
| Automatic              | Error-rate alarm during the watch window reverts the task definition               | < 3 min  |

**Rollback is always available because migrations are backward compatible.** That is the entire reason
for the migration rules in [`DATABASE.md`](DATABASE.md).

## Per-service notes

| Service                | Strategy                            | Why it differs                                                                                                                                                         |
| ---------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nexora-api`           | Rolling 25 %, minimum healthy 100 % | Readiness requires migrations at head. 30 s `preStop` + 30 s deregistration delay so in-flight requests finish                                                         |
| `nexora-realtime`      | Rolling, one task, **120 s drain**  | On `SIGTERM` it stops accepting connections, sends `SERVER_RESTARTING` and closes `1012` so clients reconnect with backoff rather than all at once. Scheduled off-peak |
| `nexora-workers`       | Rolling, drain in-flight jobs       | Jobs are idempotent, so a killed job retries safely                                                                                                                    |
| `nexora-web` / `admin` | Atomic or rolling                   | Assets are content-hashed and immutable, so an old client keeps loading its own chunks                                                                                 |

## Providers

Every external provider is chosen by environment variable and documented in [`.env.example`](.env.example).
Credentials live in Secrets Manager, never in the repository. A provider that is selected but misconfigured
fails boot rather than degrading silently.

| Capability             | Variables                                                                    | Notes                                                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email                  | `NEXORA_MAIL_PROVIDER=smtp` + `SMTP_*`, or `ses` + `NEXORA_SES_REGION`       | `smtp` covers SES SMTP, Postmark and similar. STARTTLS is mandatory in staging/production. `ses` uses the task's IAM role (`ses:SendEmail` on the sender identity only)                                                                                                     |
| SMS                    | `NEXORA_SMS_PROVIDER=twilio` + `TWILIO_*`, or `sns` + `NEXORA_SNS_*`         | Used only for adding a phone number and phone sign-in. `NEXORA_SMS_ALLOWED_PREFIXES` (default `+91`) is the anti-pumping control. India needs DLT ids (SNS) or a DLT-registered messaging service (Twilio). `disabled` hides phone features; `log` is refused outside local |
| Google / Apple sign-in | `NEXORA_GOOGLE_CLIENT_ID` + `NEXORA_GOOGLE_CLIENT_SECRET`; `NEXORA_APPLE_*`  | Enabled when credentials are present. Register `<origin>/oauth/<provider>/callback` for every origin in `NEXORA_OAUTH_REDIRECT_ORIGINS`. Add app client ids / bundle ids for native sign-in. A new provider identity never attaches to an existing account by email         |
| Push                   | `NEXORA_FCM_PROJECT_ID` + `NEXORA_FCM_SERVICE_ACCOUNT_JSON`; `NEXORA_APNS_*` | Each provider turns on when its credentials are present (`NEXORA_PUSH_PROVIDER=auto`). Set `NEXORA_APNS_SANDBOX=true` only for development builds. `noop` disables push entirely                                                                                            |

Delivery is verified locally without real accounts: `scripts/run-api-providers.sh` boots the API with SMTP
into Mailpit and FCM/APNs pointed at `scripts/dev/mock-push-provider.py`, and `scripts/smoke-delivery.sh`
asserts the whole path (sends, suppression by preference, dead-token disabling).

## Discipline

- No production deploy after 16:00 local or on a Friday without an incident justification.
- The author does not approve their own production release.
- Every deploy is announced with its diff and migration list; deploy markers appear on every dashboard.
- A deploy is done when the metrics are boring, not when the pipeline is green — hence the owned
  30-minute watch window.
- One migration release at a time.
- Staging deploys from `main` on every merge, because staging that drifts from `main` stops being
  evidence.

## Mobile

Versioned `major.minor.patch+build`. Internal → closed alpha → beta → staged rollout 5/20/50/100 %,
gated at each step on crash-free sessions ≥ 99.5 %.

The **version floor** (`GET /api/v1/meta/minimum-versions`) is raised only for a security fix, never
for convenience — a forced update is a hostile act toward users on old devices, and it requires a
written justification. `/api/v1` is additive-only precisely so a shipped app keeps working.

Release builds pass their provider values as `--dart-define`s (Firebase project and app ids, Google iOS
and server client ids; see [`apps/mobile/README.md`](apps/mobile/README.md)). They are public client
identifiers rather than secrets, but they are kept in CI variables so debug and release builds point at
different projects. The API side must list the app's audiences: the iOS Google client id in
`NEXORA_GOOGLE_NATIVE_CLIENT_IDS` and the bundle id `com.nexora.nexoraMobile` in `NEXORA_APPLE_BUNDLE_IDS`.
Release iOS builds need `aps-environment` = `production` (Xcode sets it when archiving for distribution),
and `NEXORA_APNS_SANDBOX=false` on the API.

## Initial AWS topology

```
Route 53 → CloudFront + WAF
             ├── /            web (Vercel or S3+CloudFront)
             ├── /admin       separate distribution and origin
             ├── /api/v1/*    ALB → ECS Fargate nexora-api      (2-6 tasks)
             ├── /ws          ALB → ECS Fargate nexora-realtime (2-4 tasks)
             └── /media/*     S3 nexora-media via OAC, signed URLs only

ECS Fargate nexora-workers (1-4 tasks, 2 vCPU, ffmpeg sandbox)
RDS PostgreSQL 16 Multi-AZ, 35-day PITR · ElastiCache Redis 7 (TLS + AUTH)
S3: nexora-uploads (24 h lifecycle) · nexora-media · nexora-exports (7 d)
Secrets Manager + SSM · CloudWatch → S3 · Prometheus + Grafana · ECR (immutable tags)
```

Single cloud deliberately. Web may live on Vercel because it is a better Next.js host and the coupling
is one HTTPS call.

## Cost guardrails

Budget alarms at 80 % and 100 % of forecast, plus a 25 % week-over-week anomaly alert. Preview
environments expire after 7 days. Non-production scales to one task overnight. Every architecture
proposal states its monthly delta.
