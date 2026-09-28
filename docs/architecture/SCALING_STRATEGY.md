# Nexora — Scaling Strategy

> Five phases, each entered only when a **measured** signal says so. Conforms to
> `CANONICAL_DECISIONS.md` and `SYSTEM_ARCHITECTURE.md`.
>
> We do not claim to support any particular user count until `docs/testing/TEST_STRATEGY.md`
> holds load-test evidence at that level. Everything below is a plan, not a claim.

---

## 1. The rule that governs every phase change

A phase is entered when a named metric crosses a named threshold, sustained, and the cheaper
options are exhausted. No phase is entered because of a headcount, a conference talk, or a
resume. Each row of §7 is a trigger with an owner.

Order of preference when something is slow, always:

```
1. Fix the query or the N+1               (free, usually the actual problem)
2. Add or fix an index                    (cheap, reversible)
3. Cache it, with a documented contract   (cheap, adds an invalidation bug surface)
4. Scale the stateless tier out           (cheap, linear)
5. Scale the database up                  (cheap, one restart, buys ~4-8x)
6. Add read replicas                      (moderate)
7. Partition the hot table                (moderate, one-way-ish)
8. Extract the module to a service         (expensive, adds a network and a failure mode)
9. Shard                                   (very expensive, changes every query)
```

Anyone proposing step 8 or 9 must show that 1–7 were done and are insufficient.

---

## 2. Phase 1 — Single region, single database

**Target: launch through roughly 10k DAU. Cost target: under $600/month.**

```
Route53 → CloudFront + WAF → ALB
                              ├── nexora-api      ECS Fargate, 2 tasks, 1 vCPU / 2 GiB
                              ├── nexora-realtime ECS Fargate, 2 tasks, 0.5 vCPU / 1 GiB
                              └── nexora-web/admin  Vercel or ECS
   nexora-workers   ECS Fargate, 1 task, 2 vCPU / 4 GiB (ffmpeg)
   RDS PostgreSQL   db.t4g.medium, Multi-AZ, 100 GiB gp3, 7-day PITR
   ElastiCache      cache.t4g.small, 1 primary + 1 replica
   S3               nexora-uploads (lifecycle 24 h), nexora-media
   CloudFront       media distribution, OAC, signed URLs
```

| Concern       | Phase 1 answer                                                                        |
| ------------- | ------------------------------------------------------------------------------------- |
| Availability  | Multi-AZ RDS, tasks across 3 AZs, ALB health checks                                   |
| Deployment    | Rolling, minimum-healthy 100 %, one task at a time                                    |
| Backups       | Automated daily + 5-minute PITR, 35-day retention, cross-region snapshot copy monthly |
| Search        | PostgreSQL FTS                                                                        |
| Async         | Outbox + in-process events                                                            |
| Observability | OTel → managed collector, Prometheus + Grafana, CloudWatch logs                       |
| Autoscaling   | Target-tracking on CPU 60 % and ALB request-count-per-target, min 2 max 6             |

What we deliberately do not have: Kafka, OpenSearch, Kubernetes, read replicas for reads, a CDN in
front of the API, or more than one region.

### 2.1 Known Phase 1 limits, measured before launch

| Resource               | Ceiling                                         | First thing that breaks                                                                       |
| ---------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `db.t4g.medium`        | ~340 connections, ~2 000 simple reads/s         | Connection exhaustion, not CPU. HikariCP is capped at 20 per API task for exactly this reason |
| Fan-out worker         | ~8 000 timeline inserts/s with batch size 1 000 | Timeline lag for a viral post                                                                 |
| ffmpeg worker (1 task) | ~2 concurrent 720p transcodes                   | Media backlog. Visible to users as `PROCESSING`                                               |
| WebSocket task         | ~20 000 idle connections per 0.5 vCPU task      | Memory, then GC pauses                                                                        |
| Redis `t4g.small`      | ~1.4 GiB usable                                 | Feed cache eviction, which is safe (recompute)                                                |

---

## 3. Phase 2 — Read scaling and async decoupling

**Trigger: replica-lag-free read load above 60 % of primary capacity, or p95 read latency above
250 ms with query work already optimised.**

| Change                                                                                                                                                                                                                                                         | Rationale                                                                   | Rollback                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Add 1–2 RDS read replicas and set `NEXORA_DB_REPLICA_URL` on the API. **The routing is built** (`platform.persistence.routing`): `@Transactional(readOnly = true)` on request threads reads the replica; schedulers, workers and Flyway always use the primary | Feed, profile, and search reads dominate and tolerate ~100 ms staleness     | Unset `NEXORA_DB_REPLICA_URL`; one pool again, all reads on the primary |
| Read-your-writes (built): after a write commits, the rest of the request and the principal — user id, and device id across sign-in — are pinned to the primary for `NEXORA_DB_REPLICA_PIN_WINDOW` (5 s) in Redis; Redis unavailable means primary              | Otherwise a user posts and does not see their post                          | —                                                                       |
| Lag guard (built): replay lag above `NEXORA_DB_REPLICA_MAX_LAG` (2 s), a failed probe or a refused connection routes every read to the primary; `nexora_db_route_total{target,reason}` shows the split                                                         | A lagging replica would outlive the pin window and break read-your-writes   | —                                                                       |
| Before enabling: make read-only service paths `readOnly = true` (a read-write transaction pins its caller) and wrap cache-filling security reads (`PrincipalLoader`) in `DatabaseRouting.onPrimary`                                                            | Otherwise the replica share stays near zero, or a stale principal is cached | —                                                                       |
| Scale `nexora-workers` horizontally; split the worker pool by family (media / feed / notify / retention) so ffmpeg cannot starve fan-out                                                                                                                       | Different CPU and memory profiles                                           | Merge back into one pool                                                |
| Upgrade RDS to `db.r7g.large` (memory-optimised)                                                                                                                                                                                                               | Buffer cache hit ratio matters more than CPU for this workload              | Instance-class change, one failover                                     |
| Introduce `pgbouncer` (transaction pooling) in front of RDS                                                                                                                                                                                                    | Connection count is the first ceiling, not CPU                              | Remove; raise per-task pool caps                                        |
| CDN tuning: long-lived immutable media URLs, `stale-while-revalidate` on public profile SSR                                                                                                                                                                    | Cuts origin load and improves the tier-2-city experience                    | Cache-control change                                                    |
| Enable partition pruning benefits: `analytics_event`, `notifications_notification`, `messaging_message` are already partitioned from Phase 1                                                                                                                   | Retention becomes `DROP PARTITION` instead of a mass delete                 | —                                                                       |

**Exit criteria for Phase 2 to be considered done:** replica lag p95 under 500 ms, primary CPU
under 50 % at peak, connection utilisation under 60 %.

---

## 4. Phase 3 — Kafka, OpenSearch, and the first extraction

**Triggers (any one, sustained a week):**

- Outbox drain lag p95 above 30 s, or outbox depth above 100 k rows at peak.
- PostgreSQL FTS p95 above 400 ms, or search CPU above 25 % of the primary's total.
- Media backlog p95 above 5 minutes with the worker pool already at its scaling ceiling.

| Change                                                                | What it buys                                                                                                                           | What it costs                                                                                                      |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Kafka** (MSK Serverless first) with `NEXORA_EVENTS_TRANSPORT=kafka` | Fan-out and indexing decouple from the API's process; replay becomes possible; consumer lag becomes visible and independently scalable | An operational system, a DLQ to watch, schema discipline. The outbox stays, so correctness is unchanged            |
| **OpenSearch** with `NEXORA_SEARCH_ENGINE=opensearch`                 | Real relevance tuning, faceting, cross-entity search, autocomplete at scale                                                            | A second datastore to keep in sync and to secure. Mitigated by dual-running and diffing results for a full release |
| **Extract `media`** to its own service                                | ffmpeg CPU stops competing with request threads; media can scale to zero overnight and burst for a launch                              | A network hop for presign and status. It is the safest first extraction: no inbound synchronous dependency         |
| Then, if measured: extract `search`, `notifications`, `feed`          | Each has an independent scaling driver                                                                                                 | Per `adr/0010` criteria only                                                                                       |

Extraction order is `media` → `search` → `notifications` → `feed` → `messaging`. The core
(`identity`/`auth`/`privacy`/`socialgraph`) is not extracted; splitting the authorization core is
how authorization bugs get shipped.

---

## 5. Phase 4 — Partitioning, Kubernetes, autoscaling

**Triggers:** a single table above ~300 GiB or ~500 M rows with degrading index maintenance; or
more than 8 distinct deployables making ECS task definitions the bottleneck for delivery.

| Change                           | Detail                                                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Partition `posts_post`           | `RANGE` on `created_at`, monthly. Social reads are overwhelmingly recent, so pruning is dramatic. Requires the cursor to carry `created_at` — which it already does                       |
| Partition `feed_timeline_entry`  | `HASH` on `user_id`, 32 partitions. Already pruned to 800 rows/user by a reaper, so this is about write contention, not size                                                              |
| Partition `reactions_reaction`   | `HASH` on `post_id`, 16 partitions                                                                                                                                                        |
| Partition `security_audit_event` | `RANGE` on `occurred_at`, monthly, with the hash chain sharded by `shard_key` so partitioning does not break it                                                                           |
| Move to EKS                      | Only when the number of deployables and the need for richer scheduling (bin-packing ffmpeg, spot for workers) justify it. Manifests already exist and are validated in CI                 |
| HPA + KEDA                       | CPU/memory for API; Kafka consumer lag and SQS depth for workers; connection count for realtime                                                                                           |
| Specialised stores if measured   | ClickHouse for analytics if PostgreSQL aggregation becomes the constraint; a graph store only if mutual-friend queries cannot be served by the existing indexes, which they currently can |

---

## 6. Phase 5 — Regional expansion

**Trigger: a market with a legal residency requirement, or p95 network latency above 200 ms for a
material user population.** Not before.

Order matters, and each step is independently valuable:

1. **Edge first.** CloudFront POPs and regional Next.js rendering. Often removes the perceived
   latency problem entirely without touching data.
2. **Regional read replicas** + a read-only API tier per region. Writes still go to the primary
   region. This is the cheapest genuine win.
3. **Regional media** — S3 Cross-Region Replication and regional origins. Media is the bulk of
   bytes and is immutable, so this is easy.
4. **Data residency partitioning** — route a user's records to a home region by
   `identity_user.home_region`, with cross-region reads for public content only. This is a product
   and legal design, not a database feature, and it needs the legal review items in
   `PRIVACY_MODEL.md#legal-review` resolved first.
5. **Multi-region writes** — only for a market that legally requires it. Accepts either a
   partitioned social graph (users in different regions cannot see each other cheaply) or conflict
   resolution. Both are real product compromises and must be decided as product decisions.

**We do not go to Phase 5 to feel global.** Steps 1–3 solve almost every real latency complaint.

---

## 7. Trigger table

| Signal                     | Threshold (sustained)                         | Action                                                              | Owner         |
| -------------------------- | --------------------------------------------- | ------------------------------------------------------------------- | ------------- |
| API p95 latency            | > 400 ms for 1 h                              | Profile, fix queries, then scale out                                | Backend       |
| API p99 latency            | > 1.5 s for 1 h                               | Same, plus check GC and connection waits                            | Backend       |
| DB CPU                     | > 70 % at peak for 3 days                     | Optimise, then scale up (Phase 2)                                   | Backend + SRE |
| DB connections             | > 70 % of `max_connections`                   | pgbouncer (Phase 2)                                                 | SRE           |
| DB replica lag             | p95 > 500 ms                                  | Add a replica or reduce read amplification                          | SRE           |
| Largest table              | > 300 GiB or > 500 M rows                     | Partition (Phase 4)                                                 | Database      |
| Redis memory               | > 75 %                                        | Scale up or shorten TTLs — never add a key without a TTL            | Backend       |
| Redis hit ratio            | < 85 % on the profile/relationship caches     | Investigate invalidation storms                                     | Backend       |
| Outbox depth               | > 100 k at peak, or drain lag p95 > 30 s      | Kafka (Phase 3)                                                     | Backend       |
| Feed fan-out lag           | p95 > 60 s from `PostCreated` to timeline row | Scale fan-out workers, then lower the fan-out threshold, then Kafka | Backend       |
| Media backlog              | p95 wait > 5 min                              | Scale the media pool, then extract `media` (Phase 3)                | Backend       |
| Search p95                 | > 400 ms                                      | OpenSearch (Phase 3)                                                | Backend       |
| WebSocket connections/task | > 20 k                                        | Scale realtime out                                                  | SRE           |
| Error rate                 | > 0.5 % of requests for 15 min                | Incident, not a scaling change                                      | On-call       |
| Cost per DAU               | > $0.02                                       | Cost review before any further scale-out                            | Eng lead      |

---

## 8. Load-test plan (the evidence we must have before making any claim)

Defined in `docs/testing/TEST_STRATEGY.md`, run with k6 against staging, results committed to
`docs/operations/load-results/`.

| Stage | Concurrent users   | Mix                                                                                       | Pass criteria                                                                                 |
| ----- | ------------------ | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| S1    | 1 000              | 70 % feed read, 10 % post detail, 8 % reaction, 5 % comment, 4 % post create, 3 % message | p95 < 300 ms, error < 0.1 %, DB CPU < 50 %                                                    |
| S2    | 10 000             | same                                                                                      | p95 < 500 ms, error < 0.5 %, no connection saturation, fan-out lag p95 < 30 s                 |
| S3    | 100 000            | same                                                                                      | p95 < 800 ms, error < 1 %, documented topology (the config that achieved it, not "it scales") |
| Spike | 0 → 20 000 in 60 s | feed-read heavy                                                                           | Autoscaling stabilises within 5 min, no 5xx above 1 %                                         |
| Soak  | 5 000 for 12 h     | mixed                                                                                     | No memory growth trend, no connection leak, no unbounded Redis key growth                     |
| Abuse | 1 000 hostile      | credential stuffing, cursor walk, DM fan-out, upload flood                                | Limiters engage, legitimate p99 stays within SLO                                              |

Until S1–S3 have committed results, the honest statement is: _"designed to scale; benchmarked to
[the highest completed stage]."_ Nothing more.

---

## 9. Cost awareness

| Component             | Phase 1  | Phase 3    | Control                                                                                                                                                                                 |
| --------------------- | -------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RDS                   | ~$140/mo | ~$700/mo   | Right-size on buffer-cache hit ratio, not CPU alone; Graviton; reserved capacity once stable                                                                                            |
| ElastiCache           | ~$50/mo  | ~$250/mo   | Every key has a TTL; `allkeys-lru`; no cache without a documented contract                                                                                                              |
| ECS/Fargate           | ~$180/mo | ~$900/mo   | Spot for workers; scale-to-zero for the media pool overnight; ARM                                                                                                                       |
| S3                    | ~$25/mo  | ~$400/mo   | Intelligent-Tiering; originals deleted after variants are produced; `nexora-uploads` 24 h lifecycle                                                                                     |
| CloudFront egress     | ~$40/mo  | ~$1 200/mo | **The single biggest long-run cost.** Aggressive image sizing (never serve a 2048px image to a 360px slot), AVIF/WebP, HLS with a sane top rung, long cache lifetimes on immutable keys |
| Logs/metrics          | ~$40/mo  | ~$300/mo   | 30-day hot retention, sample debug logs, cardinality budget on metric labels (no user id as a label, ever)                                                                              |
| Kafka (Phase 3+)      | —        | ~$250/mo   | MSK Serverless first; provisioned only with measured throughput                                                                                                                         |
| OpenSearch (Phase 3+) | —        | ~$350/mo   | Index only what is searched; no full post bodies beyond a truncation limit                                                                                                              |

Rules: no always-on environment nobody uses; preview environments expire after 7 days; a cost
anomaly alert at 25 % week-over-week; every architecture proposal states its monthly delta.

---

## 10. What would force a rewrite (and how we avoid it)

| Risk                                            | Why it would be fatal                                                   | Prevention already in place                                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Sequential/auto-increment ids                   | Sharding later requires rewriting every key and every foreign reference | UUIDv7 from day one                                                                           |
| Offset pagination                               | Deep offsets get slower with scale and cannot survive partitioning      | Signed cursors only, enforced by review and by the absence of any offset parameter in the API |
| Authorization decided in the client             | Every endpoint becomes a hole                                           | Backend-only gate, deny-by-default startup check, per-module authorization tests              |
| Media served through the app tier               | Bandwidth costs and request threads collapse together                   | Signed URLs only, enforced by there being no media byte-serving endpoint                      |
| Privacy logic duplicated per module             | Guaranteed divergence, guaranteed breach                                | One `VisibilityEvaluator`, matrix-tested over both enums                                      |
| Cross-module foreign keys and JPA relationships | Blocks extraction, turns every migration into a coordination problem    | ArchUnit + `SchemaOwnershipTest`                                                              |
| Unversioned events                              | A consumer change breaks a producer forever                             | `schemaVersion` + golden fixtures                                                             |
| Breaking API changes for mobile                 | Users do not upgrade; a broken old client is a support catastrophe      | `/api/v1` additive-only, `X-Nexora-App-Version` floor negotiation, `426` with an upgrade URL  |
| Timezone-naive timestamps                       | Silent, endless correctness bugs                                        | `timestamptz` UTC everywhere, injected `Clock`                                                |
