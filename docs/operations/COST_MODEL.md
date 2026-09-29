# Nexora — Cost model

> Planning estimates, not a bill. The per-component figures and the cost rules are owned by
> `../architecture/SCALING_STRATEGY.md` §9; this document adds the phase view, the components §9 does not
> list, and the controls that exist in code and Terraform today. If a number here and §9 disagree, §9 wins and
> this file is fixed.
>
> All figures are rough monthly USD at on-demand list prices for `ap-south-1`, excluding tax, support plans,
> reserved-capacity discounts and free tiers. They have not been reconciled against a real invoice — re-price
> with the AWS Pricing Calculator before any budget decision.

---

## 1. Phase-by-phase estimate

Phases and their entry triggers are defined in `SCALING_STRATEGY.md` §2–§7. A phase is entered on a measured
signal, so cost follows load; nothing below is a commitment to reach a phase.

| Phase | Shape (`SCALING_STRATEGY.md`)                                            | Estimate                                        | Basis                                                                                                                                         |
| ----- | ------------------------------------------------------------------------ | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Single region, one Multi-AZ RDS, ElastiCache pair, ECS Fargate, S3 + CDN | **~$475/mo** in §9 rows; target under $600 (§2) | Sum of §9's Phase 1 column. The ~$125 headroom is for the §2 components §9 does not list (ALB, NAT, WAF, KMS/Secrets Manager, backup storage) |
| 2     | + 1–2 read replicas, pgbouncer, split worker pools, `db.r7g.large`       | Between Phase 1 and 3; not estimated            | Driven mainly by replica count and instance class. Each replica roughly duplicates the primary's instance cost; pgbouncer is a small task     |
| 3     | + Kafka (MSK Serverless), OpenSearch, `media` extracted                  | **~$4 350/mo** in §9 rows                       | Sum of §9's Phase 3 column. CloudFront egress is ~28 % of it                                                                                  |
| 4     | Partitioning, EKS, HPA/KEDA                                              | Not estimated                                   | Partitioning is free in infrastructure terms; EKS adds a control-plane fee and changes compute packing. Priced when a Phase 4 trigger fires   |
| 5     | Regional edge, replicas, media, then residency                           | Not estimated                                   | Each step (§6 of the strategy) is a separate proposal that must state its monthly delta                                                       |

The review trigger that governs all of this is **cost per DAU above $0.02** (`SCALING_STRATEGY.md` §7).

### 1.1 What Terraform would provision today

The checked-in environments do not match the Phase 1 plan one-for-one, and the difference is cost:

| Setting                   | Phase 1 plan (§2)         | `environments/staging`   | `environments/production`          |
| ------------------------- | ------------------------- | ------------------------ | ---------------------------------- |
| RDS                       | `db.t4g.medium`, Multi-AZ | `db.t4g.medium`          | `db.m7g.large`                     |
| ElastiCache               | `cache.t4g.small` ×2      | `cache.t4g.small`        | `cache.m7g.large`                  |
| API / realtime / workers  | 2 / 2 / 1 tasks           | 2 / 2 / 1                | 3 / 2 / 2 (workers 1 vCPU / 4 GiB) |
| Web / admin / studio      | "Vercel or ECS"           | —                        | ECS, 3 / 2 / 2 tasks               |
| NAT gateways              | not stated                | 1 (`single_nat_gateway`) | one per AZ                         |
| CloudFront price class    | not stated                | `PriceClass_100`         | `PriceClass_200`                   |
| Application log retention | 30-day hot (§9)           | 14 days                  | 90 days                            |

Production as written is above the Phase 1 target. That may be intended launch headroom; it has not been priced,
and it should be before the first production `apply`.

---

## 2. The expensive components

In order of how they grow with usage:

1. **CDN egress** — §9 calls it the single biggest long-run cost. It scales with media views, not users, so one
   viral video moves it more than a month of signups.
2. **Compute for video** — ffmpeg transcoding on the workers (`nexora.media.video`). CPU-bound and bursty.
3. **RDS** — instance class, Multi-AZ doubling, replicas, storage and PITR. Connection count is the first ceiling
   (`SCALING_STRATEGY.md` §3), so pgbouncer comes before a bigger instance.
4. **Logs and metrics** — ingestion volume × retention, and metric cardinality.
5. **NAT gateway data processing** — every byte from private subnets to the internet (S3 without a VPC endpoint,
   provider APIs, image pulls) is metered. Per-AZ NAT in production multiplies the fixed hourly fee.
6. **SMS** — usage-priced per message by the provider, not AWS. OTP is the one flow an attacker can make us pay
   for ("SMS pumping"); see §3.4.
7. **Kafka and OpenSearch** (Phase 3 only) — both are off today (`NEXORA_EVENTS_TRANSPORT=inprocess`,
   `NEXORA_SEARCH_ENGINE=postgres`), so they cost nothing until switched on.

---

## 3. Controls

### 3.1 Egress

| Control                                                                             | State                                                                                                   |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Image variants 160/480/1080/2048 px with WebP/AVIF; clients request the slot's size | Designed (`SYSTEM_ARCHITECTURE.md` §2.3); serving the right variant per slot is a client responsibility |
| Long cache lifetimes on immutable media keys                                        | Planned for Phase 2 (`SCALING_STRATEGY.md` §3, CDN tuning)                                              |
| CloudFront price class restricts edge locations                                     | Terraform: `PriceClass_100` staging, `PriceClass_200` production                                        |
| Signed URLs are short-lived (5 min) and never cached server-side                    | Built. Limits hot-linking, which is otherwise free egress for somebody else                             |

### 3.2 Video

| Control                                     | Where                                                                                                           |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Upload ceiling 512 MiB, 600 s               | `NEXORA_MEDIA_MAX_VIDEO_BYTES`, `NEXORA_MEDIA_MAX_VIDEO_SECONDS`                                                |
| Ladder 360/480/720/1080, never above source | `nexora.media.video` — no rung is produced that the source cannot fill                                          |
| Transcoder concurrency and threads          | `NEXORA_VIDEO_CONCURRENCY` (default 1), `NEXORA_VIDEO_THREADS`; job timeout `NEXORA_VIDEO_JOB_TIMEOUT` (30 min) |
| Backlog refusal                             | The composer refuses new video uploads with an explanation when the backlog is high (RB-27)                     |
| Kill switch                                 | `NEXORA_VIDEO_TRANSCODER=disabled` → video uploads answer `501`, images unaffected                              |
| Spot and scale-to-zero for the media pool   | Planned (`SCALING_STRATEGY.md` §9); not in Terraform today                                                      |

### 3.3 Storage and log retention

| Data                          | Retention as configured                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `uploads` bucket              | Objects expire after **7 days**, incomplete multipart after 1 day (`modules/storage`). §9 says 24 h; 7 days is what ships                                                                              |
| `media` originals             | Standard-IA at 90 days, Glacier Instant Retrieval at 365 days; noncurrent versions expire after 7 days. §9's "originals deleted after variants" is not implemented — originals are tiered, not deleted |
| `exports` bucket              | 14 days, noncurrent 1 day                                                                                                                                                                              |
| Application logs (CloudWatch) | 14 days staging, 90 days production                                                                                                                                                                    |
| Redis slow log                | 90 days production                                                                                                                                                                                     |
| ALB/CDN access logs (S3)      | Production: Standard-IA at 30 days, expire at 365 days                                                                                                                                                 |
| Traces                        | Head-sampled at 10 % (`OTEL_TRACES_SAMPLER_ARG=0.1`)                                                                                                                                                   |
| Metrics                       | Cardinality budget: no user id as a label (`OBSERVABILITY.md` §3.2)                                                                                                                                    |
| Audit archive                 | Object Lock compliance mode, 400 days (`DISASTER_RECOVERY.md` §2) — deliberately not a cost lever                                                                                                      |
| RDS backups                   | 7 days staging, 35 days production PITR                                                                                                                                                                |

The 90-day production log retention is three times §9's 30-day hot figure. Either move logs older than 30 days to
S3 (cheaper per GB) or update §9 — do not leave the two disagreeing.

### 3.4 Abuse-driven cost

- SMS: `sms.ip` and `sms.number` rate limiters fail closed (`CACHE_DESIGN.md` §2.2); the provider is off by
  default (`NEXORA_SMS_PROVIDER=log`).
- Uploads: `upload.ticket` rate limit; per-file size ceilings above.
- Exports: `data.export` limiter fails closed; exports expire in 14 days.

---

## 4. Rules

From `SCALING_STRATEGY.md` §9, restated so they are next to the numbers: no always-on environment nobody uses;
preview environments expire after 7 days; a cost-anomaly alert at 25 % week over week; every architecture proposal
states its monthly delta. Add to that: every new external provider is off by default behind configuration, so it
cannot start costing money by being deployed.
