# Nexora infrastructure (Terraform)

AWS, per `docs/operations/DEPLOYMENT.md` and brief §88. Phase 1 of the scaling strategy: a load
balancer, ECS Fargate services, one RDS PostgreSQL instance, one ElastiCache Redis replication group,
S3 and CloudFront. **Not** Kubernetes — see `docs/architecture/adr/0001-modular-monolith.md` and brief
§98.

## Status

This is **written and never applied.** No AWS account has run it, so no output here is evidence that it
works. `tofu fmt -check` and `tofu validate` (every module and both environments) run in CI and pass
locally, and the plan graph of both environments builds without a dependency cycle. That proves the
configuration is well formed and internally consistent — it does not prove an apply succeeds, that the
IAM policies are sufficient, or that the alarm thresholds are right. Nothing in this directory should be
described as "provisioned" until an apply has happened and the runbooks have been walked.

Known open items, marked `TODO(infra)` in place rather than guessed at:

- workers are not autoscaled: the outbox drain does not yet publish a queue-depth metric (`compute`);
- the JDBC URL uses `sslmode=require`, not `verify-full`, until the RDS CA bundle is baked into the
  image (`data`).

## What exists

```
terraform/
├── modules/            reusable, no environment-specific values
│   ├── network/        VPC, three subnet tiers, NAT, VPC endpoints, security groups (tasks, web_tasks, data)
│   ├── data/           RDS PostgreSQL 17, ElastiCache Redis, their secrets
│   ├── storage/        S3 (uploads, media, exports), CloudFront for media on media.<domain>
│   ├── registry/       ECR: api, realtime, workers, web, admin, creator-studio
│   ├── compute/        ALB + host rules, regional WAF, ECS cluster, six Fargate services, Cloud Map, autoscaling
│   ├── edge/           Route53 zone (created or adopted), ACM certs (regional + us-east-1), CloudFront WAF, records
│   ├── backup/         AWS Backup vault + daily plan, 35-day retention, cross-region copy
│   └── alarms/         CloudWatch alarms → KMS-encrypted SNS topic with email subscriptions
└── environments/
    ├── staging/
    └── production/
```

| Concern          | Where                    | Notes                                                                                                                                                      |
| ---------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ECR              | `registry`               | Immutable tags, scan on push, KMS (environment key), lifecycle: untagged after 7 days, keep the last N releases (15 staging, 30 production).               |
| DNS              | `edge`                   | `create_hosted_zone` creates the zone (with `prevent_destroy`) or adopts `hosted_zone_id`, checked at plan time to belong to `domain_name`.                |
| TLS              | `edge`                   | DNS-validated ACM: regional cert for `<domain>`, www, api, studio, admin on the ALB listener; us-east-1 cert for `media.<domain>` on CloudFront.           |
| Routing          | `compute`                | `<domain>`/www → web, `studio.` → creator-studio, `admin.` → admin, `/ws` → realtime, everything else (`api.`) → api.                                      |
| Admin allow-list | `compute` (regional WAF) | `admin_allowed_cidrs`; empty blocks the console entirely.                                                                                                  |
| Web tier         | `compute`                | Port 3000, health check `/favicon.ico` expecting 200-499 (as `docker/next-healthcheck.mjs`), read-only root, `/tmp` + `.next/cache` volumes, no task role. |
| Internal API     | `compute`                | Cloud Map `api.<name_prefix>.internal:8080` → the web tier's `NEXORA_API_URL`; `realtime.<name_prefix>.internal:8081` → `NEXORA_REALTIME_URL`.             |
| Web secrets      | environment root         | `edge_bff_shared_secret`, `web_session_secret`, `admin_session_secret` added to the environment's application secret and injected by ECS.                  |
| CDN WAF          | `edge`                   | CLOUDFRONT scope in us-east-1: per-IP rate limit, IP reputation, known bad inputs. Attached to the media distribution.                                     |
| Backups          | `backup`                 | Daily 18:00 UTC, 35 days, copied to `dr_region` under a DR-region KMS key. Selects RDS plus the media and exports buckets (now versioned).                 |
| Alarms           | `alarms`                 | ALB 5xx rate, p95/p99 target response time per target group, RDS CPU/free storage/connections, Redis memory/evictions per node, ECS running < desired.     |

## Inputs

Both environments take the same variables; the defaults differ.

| Variable                 | Required | Staging default         | Production default | Meaning                                                                  |
| ------------------------ | -------- | ----------------------- | ------------------ | ------------------------------------------------------------------------ |
| `image_tag`              | yes      | —                       | —                  | Commit SHA for the initial task definitions. `latest` is refused.        |
| `hosted_zone_id`         | \*       | `null`                  | `null`             | Existing zone for `domain_name`. \*Required unless `create_hosted_zone`. |
| `create_hosted_zone`     | no       | `false`                 | `false`            | Create the zone here instead.                                            |
| `domain_name`            | no       | `staging.nexora.app`    | `nexora.app`       | Apex; every hostname derives from it.                                    |
| `admin_allowed_cidrs`    | no       | `[]`                    | `[]`               | Who can reach `admin.<domain>`. Empty = nobody.                          |
| `alarm_email_addresses`  | no       | `[]`                    | `[]`               | Alarm recipients. Each must confirm the AWS email.                       |
| `dr_region`              | no       | `ap-southeast-1`        | `ap-southeast-1`   | Backup copy region; must differ from `region`.                           |
| `region`                 | no       | `ap-south-1`            | `ap-south-1`       | Workload region.                                                         |
| `vpc_cidr`               | no       | `10.30.0.0/16`          | `10.20.0.0/16`     |                                                                          |
| `allowed_upload_origins` | no       | staging apex            | apex + www         | CORS origins for direct uploads.                                         |
| `otlp_endpoint`          | no       | `http://localhost:4318` | same               | OTel collector.                                                          |

No `*.tfvars` is committed: the values that matter are account-specific, and a committed placeholder
fails at apply with a message about the placeholder's consequences rather than about configuration.

## Apply order (first time)

1. **By hand, once:** the state bucket (`nexora-tfstate-<env>`) and its KMS key, per
   `docs/operations/DISASTER_RECOVERY.md`. They are deliberately not managed here.
2. `tofu init` in `environments/<env>`.
3. **DNS.** If `create_hosted_zone = true`, create only the zone first and delegate it:
   `tofu apply -target='module.edge.aws_route53_zone.main[0]'`, then add the `name_servers` output as NS
   records in the parent zone (or at the registrar). Certificate validation in step 5 waits on that
   delegation and times out after 75 minutes if it is missing. With an adopted zone, skip this.
4. **Images.** `tofu apply -target=module.registry`, then push all six images tagged with one commit SHA
   (run `.github/workflows/deploy.yml` with `workflow_dispatch`, or build and push by hand). The
   repositories are immutable, so pick the SHA you intend to run.
5. **Everything else:** `tofu plan -var image_tag=<sha> -out=tfplan`, read it, `tofu apply tfplan`.
   Services start as soon as the certificates validate and the database is up; the API runs Flyway on
   its first boot.
6. **Confirm** every SNS email subscription (AWS sends one email per address). Until then, alarms go
   nowhere.
7. **Admin access:** set `admin_allowed_cidrs` and apply again. Until then `admin.<domain>` answers 403
   from the WAF.
8. **Deploy role:** create the GitHub OIDC role the deploy workflow assumes and set the repository
   variables — `docs/operations/DEPLOYMENT.md` lists the permissions and variables. After this, the
   workflow owns the running image: services ignore `task_definition` changes, so a later
   `tofu apply` does not roll a deploy back.

Later applies are the plain `plan -out` / `apply tfplan` of step 5.

### Things that do not change on a re-apply

- The application secret has `ignore_changes = [secret_string]` (rotating `data_encryption_key` is an
  outage). A new key added to it in this configuration is therefore **not** written to an environment
  that already exists — add it with `aws secretsmanager put-secret-value` before deploying code that
  reads it. The three web tier keys were added before any environment existed, so a first apply
  includes them.
- `desired_count` and `task_definition` on every ECS service belong to the autoscaler and the deploy
  workflow respectively.

## Environments are directories

Not workspaces. Workspaces share one state backend and one variable file, so a `tofu apply` in the
wrong workspace is one mistyped word away from changing production — and the guard is a habit rather
than a mechanism. Separate directories mean separate state, separate backend configuration and separate
credentials, so the same mistake needs a `cd`.

## State

S3 with native locking (`use_lockfile`), not DynamoDB. S3 has supported conditional writes since 2024,
so the DynamoDB table that every older guide provisions is now an extra resource to create, pay for and
forget to restore during a disaster recovery drill.

The state bucket and its KMS key are **not** managed here. State that describes its own backend cannot
be recovered when the backend is what broke, so they are created once, by hand.

## Local checks

```bash
tofu fmt -recursive -check
for d in modules/*/ environments/*/; do
  (cd "$d" && tofu init -backend=false -input=false >/dev/null && tofu validate) || echo "FAILED: $d"
done
```

`plan -out` then `apply <file>` rather than a bare `apply`: a bare apply re-plans, so what you approve
is not necessarily what you reviewed.
