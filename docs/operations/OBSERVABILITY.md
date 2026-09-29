# Nexora — Observability

> Instrumentation, SLOs, dashboards and alerts. The rule that governs this document:
> **every alert must be actionable by the person it wakes.** An alert without a runbook entry gets
> deleted, not muted.

---

## 1. The three signals

| Signal  | Stack                                        | Retention                                     |
| ------- | -------------------------------------------- | --------------------------------------------- |
| Logs    | Structured JSON → CloudWatch Logs → S3       | 30 days hot, 90 days total                    |
| Metrics | Micrometer → Prometheus → Grafana            | 15 days raw, 13 months at 5-minute resolution |
| Traces  | OpenTelemetry → OTLP collector → Tempo/X-Ray | 7 days, sampled                               |

All three join on **`requestId`** (`X-Request-Id`, canonical §3). One id takes you from an edge access
log to an application log line to a trace span to the audit event, which is the property that makes
an incident debuggable at 3 a.m.

## 2. Logging

```json
{
  "ts": "2026-08-27T09:15:04.221Z",
  "level": "WARN",
  "logger": "com.nexora.posts.domain.PostCreateService",
  "message": "Post rejected by link policy",
  "requestId": "01K3XQ9M4T7VJ2C8ZR5N",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7",
  "actorId": "01998a10-3311-7c02-8bd4-9911aa22bb33",
  "sessionId": "01998f3a-1c02-7b31-9012-aa4471bb2210",
  "module": "posts",
  "route": "POST /api/v1/posts",
  "httpStatus": 400,
  "errorCode": "LINK_NOT_PERMITTED_YET",
  "durationMs": 34,
  "platform": "android",
  "appVersion": "1.4.0",
  "env": "production",
  "service": "nexora-api",
  "version": "1.14.2"
}
```

| Rule               | Detail                                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Format             | JSON in every environment except `local` (`NEXORA_LOG_FORMAT=console` there)                                                                                                                                       |
| MDC propagation    | `requestId`, `actorId`, `sessionId`, `module` set by the filter chain and propagated across virtual threads and into worker jobs                                                                                   |
| **Redaction**      | `platform.logging.Redactor` masks a field-name deny-list (`password`, `token`, `secret`, `authorization`, `email`, `phone`, `body`, `signature`, `url`, `code`) before serialisation. Unit-tested (`RedactorTest`) |
| Never logged       | Passwords, tokens, signed URLs, message bodies, post bodies, OTP codes, full IPs after 90 days, recovery codes, TOTP secrets                                                                                       |
| Levels             | `ERROR` = needs a human. `WARN` = a degradation or a rejected request worth counting. `INFO` = a state change. `DEBUG` = off in production, sampled at 1 % when a flag enables it                                  |
| `ERROR` discipline | An expected client error (validation, 404, rate limit) is **never** `ERROR`. Only unhandled failures and dependency failures are, so the `ERROR` rate is a meaningful signal                                       |
| No `System.out`    | `NoConsoleOutputArchTest`                                                                                                                                                                                          |
| Sampling           | `INFO` request logs at 100 % up to 2 000 rps, then sampled to keep cost bounded. `WARN`/`ERROR` never sampled                                                                                                      |

## 3. Metrics

Naming: `nexora_<subsystem>_<measure>_<unit>`. Micrometer conventions, Prometheus exposition at
`/actuator/prometheus`.

### 3.1 What is instrumented

> **Status:** this section is the target design. What is actually exposed, alerted on and
> dashboarded today is in [§10](#10-what-is-wired-today-local-stack); names below that §10 does not list do not exist yet.

| Subsystem     | Key metrics                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP          | `http_server_requests_seconds` {method, uri-template, status, outcome} — **uri-template, never the raw path**, or cardinality explodes                                              |
| Authorization | `nexora_authz_decisions_total` {permission, outcome, denialReason} · `nexora_authz_duration_seconds`                                                                                |
| Privacy gate  | `nexora_privacy_decisions_total` {kind, decision} · `nexora_privacy_batch_size`                                                                                                     |
| Database      | `hikaricp_connections_*`, `nexora_db_statement_seconds` {module, operation}, `nexora_db_slow_queries_total`, `nexora_db_replica_lag_seconds`                                        |
| Cache         | `nexora_cache_requests_total` {name, result=hit\|miss\|error} · `nexora_cache_duration_seconds`                                                                                     |
| Rate limiting | `nexora_ratelimit_decisions_total` {scope, outcome} · `nexora_ratelimit_fail_mode_total` {mode=open\|closed}                                                                        |
| Outbox        | `nexora_outbox_depth` · `nexora_outbox_lag_seconds` · `nexora_outbox_published_total` · `nexora_outbox_dead_letter_total`                                                           |
| Feed          | `nexora_feed_load_seconds` {feedKind, rankerVersion} · `nexora_feed_fanout_lag_seconds` · `nexora_feed_fanout_targets` · `nexora_feed_ranker_fallback_total`                        |
| Media         | `nexora_media_pipeline_seconds` {stage} · `nexora_media_backlog_depth` · `nexora_media_rejected_total` {reason} · `nexora_media_variant_bytes`                                      |
| Realtime      | `nexora_ws_connections_active` · `nexora_ws_frames_total` {type, direction} · `nexora_ws_subscriptions_active` · `nexora_ws_close_total` {code}                                     |
| Messaging     | `nexora_message_send_seconds` · `nexora_message_delivery_lag_seconds`                                                                                                               |
| Notifications | `nexora_notification_dispatch_seconds` {channel} · `nexora_notification_failures_total` {channel, reason} · `nexora_notification_suppressed_total` {reason}                         |
| Search        | `nexora_search_seconds` {type, engine} · `nexora_search_zero_result_ratio`                                                                                                          |
| Moderation    | `nexora_moderation_queue_depth` {queue} · `nexora_moderation_oldest_case_age_seconds` {queue} · `nexora_moderation_sla_breach_total` {queue} · `nexora_moderation_decision_seconds` |
| Security      | `nexora_login_failures_total` {reason} · `nexora_refresh_reuse_detected_total` · `nexora_audit_write_failures_total` · `nexora_audit_chain_verify_failures_total`                   |
| Workers       | `nexora_job_duration_seconds` {job} · `nexora_job_failures_total` {job} · `nexora_job_retries_total`                                                                                |
| JVM           | Standard Micrometer: heap, GC pause, threads, virtual-thread pinning                                                                                                                |

### 3.2 Cardinality budget

A metric label may not exceed **200 distinct values**. Never a label: `userId`, `postId`,
`conversationId`, raw URI path, handle, IP, query string. This is enforced by review and by a
Prometheus recording rule that alerts on a series count above 50 000 per job.

## 4. Tracing

| Aspect          | Value                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instrumentation | OpenTelemetry Java agent + explicit spans at module boundaries                                                                                                                                                                                                      |
| Sampling        | `parentbased_traceidratio`, 10 % baseline; **100 %** for errors, for `/api/v1/admin/**` and `/api/v1/moderation/**`, and for any request whose `actorId` is on the sensitive-account watchlist                                                                      |
| Span attributes | `nexora.request_id`, `nexora.actor_id`, `nexora.module`, `nexora.permission`, `nexora.privacy_decision`, `nexora.feed_kind`, `nexora.ranker_version`                                                                                                                |
| Propagation     | W3C `traceparent` from the client through the edge, the API, Redis and worker jobs. A worker job's span is a **child of the request that produced the event**, via `correlationId` on the outbox row — so "why did this post never appear in the feed" is one trace |
| Never in a span | Bodies, tokens, PII                                                                                                                                                                                                                                                 |

## 5. SLOs

Error budgets are computed over a 28-day rolling window. Burning more than 50 % of a budget in 7 days
freezes non-essential deploys for that subsystem until the budget recovers — a rule, not a suggestion.

| Service               | SLI                                                 | Objective | Budget (28 d) |
| --------------------- | --------------------------------------------------- | --------- | ------------- |
| API availability      | Non-5xx / total, excluding client errors            | 99.9 %    | 40 min        |
| API latency (read)    | p95 of `GET /api/v1/**`                             | < 400 ms  | —             |
| API latency (write)   | p95 of unsafe methods                               | < 600 ms  | —             |
| Feed load             | p95 `GET /feed/home`                                | < 350 ms  | —             |
| Message send          | p95 accept-to-fan-out                               | < 500 ms  | —             |
| Message delivery      | p99 sender-to-recipient (both online)               | < 2 s     | —             |
| Realtime availability | Successful connect / attempts                       | 99.5 %    | 3.4 h         |
| Media ready           | p95 upload-complete → `READY` (image)               | < 20 s    | —             |
| Media ready           | p95 upload-complete → `READY` (720p video)          | < 3 min   | —             |
| Feed fan-out          | p95 `PostCreated` → timeline row                    | < 30 s    | —             |
| Notification delivery | p95 create → push accepted                          | < 10 s    | —             |
| Search                | p95                                                 | < 400 ms  | —             |
| Moderation SLA        | `SEV_CRITICAL` decided within 15–30 min             | 95 %      | —             |
| Moderation SLA        | `MINOR_SAFETY` within the halved SLA                | 95 %      | —             |
| Login success         | Successful / attempted, excluding wrong credentials | 99.5 %    | —             |

## 6. Dashboards

> **Status:** this section is the target design. What is actually exposed, alerted on and
> dashboarded today is in [§10](#10-what-is-wired-today-local-stack); names below that §10 does not list do not exist yet.

| Dashboard            | Audience         | Panels                                                                                                                                                                     |
| -------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service-health`     | On-call          | Request rate, error rate by code class, p50/p95/p99 by route class, saturation (CPU, memory, connections), deploy markers                                                  |
| `database`           | On-call, backend | Connection pool utilisation and wait time, statement duration by module, slow queries, replica lag, cache hit ratio, table and index growth, autovacuum                    |
| `cache`              | Backend          | Hit ratio per cache name, memory, eviction rate, fail-open vs fail-closed counts                                                                                           |
| `async`              | Backend          | Outbox depth and lag, publish rate, retries, dead-letter count, job duration and failures by job                                                                           |
| `feed`               | Product, backend | Feed load latency by kind, fan-out lag, fan-out target distribution, ranker version mix, **fallback rate**, feed-composition share                                         |
| `media`              | Backend          | Pipeline stage durations, backlog depth, rejection reasons, variant bytes produced, CDN hit ratio and egress                                                               |
| `realtime`           | On-call          | Active connections per pod, frame rates by type, subscription counts, close codes, reconnect storms                                                                        |
| `moderation-ops`     | T&S              | Queue depth and oldest-case age per queue, SLA attainment, decisions per hour, appeal rate, reversal rate, reviewer exposure ledger (aggregate only)                       |
| `security`           | Security         | Login failure rate, distinct accounts failing per ASN, refresh-reuse detections, privileged reads without a case, audit chain status, WAF blocks, scraping-detector scores |
| `product`            | Product          | DAU/WAU/MAU, activation funnel, retention cohorts, posts and comments per active user, **all counter-metrics from `PRD.md` §8.2 on the same screen as the primaries**      |
| `cost`               | Eng lead         | Spend by service, cost per DAU, CDN egress, log volume, week-over-week delta                                                                                               |
| `client-performance` | Mobile, web      | App start, feed paint, frame drops, upload throughput — **always segmented by `deviceClass` and `networkType`**                                                            |

The `product` dashboard deliberately places counter-metrics beside primaries so that nobody can
present a win without its cost visible in the same glance (`PRD.md` §8.3).

## 7. Alerts

> **Status:** this section is the target design. What is actually exposed, alerted on and
> dashboarded today is in [§10](#10-what-is-wired-today-local-stack); names below that §10 does not list do not exist yet.

Severity maps to `THREAT_MODEL.md` §10.1. Every row has a runbook entry in `RUNBOOKS.md`.

### 7.1 Page immediately (SEV1/SEV2 candidates)

| Alert                                 | Condition                                            | Runbook                                                         |
| ------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- |
| API error rate                        | 5xx > 1 % for 5 min                                  | `RB-01`                                                         |
| API down                              | Health check failing on > 50 % of targets for 2 min  | `RB-02`                                                         |
| Database unreachable                  | Connection failures > 10 % for 2 min                 | `RB-03`                                                         |
| Database connections exhausted        | Pool wait > 1 s p95 for 5 min                        | `RB-04`                                                         |
| Replica lag                           | > 30 s for 5 min                                     | `RB-05`                                                         |
| Redis unreachable                     | Errors > 25 % for 3 min                              | `RB-06`                                                         |
| **Audit chain verification failure**  | Any                                                  | `RB-07` — SEV1 candidate by definition                          |
| **Audit write failure**               | > 0 in 5 min                                         | `RB-08` — an action rolled back because it could not be audited |
| `SEV_CRITICAL` queue non-empty        | Unassigned > 0 for 10 min                            | `RB-09`                                                         |
| Child-safety / terrorism case created | Any                                                  | `RB-10` — pages T&S within 60 s                                 |
| Credential stuffing                   | Distinct accounts failing login from one ASN > 200/h | `RB-11`                                                         |
| Refresh-token reuse                   | > 20/h                                               | `RB-12`                                                         |
| Staff read of a sensitive account     | Any                                                  | `RB-13`                                                         |
| Break-glass session activated         | Any                                                  | `RB-14`                                                         |
| Outbox stalled                        | Lag > 5 min                                          | `RB-15`                                                         |
| Realtime connection collapse          | Active connections drop > 60 % in 5 min              | `RB-16`                                                         |
| Certificate expiry                    | < 14 days                                            | `RB-17`                                                         |
| Backup failure                        | Any automated backup fails                           | `RB-18`                                                         |

### 7.2 Ticket, business hours

Slow-query rate up 3× · cache hit ratio below 85 % on the profile or relationship cache ·
media backlog p95 > 5 min · notification failure rate > 5 % · ranker fallback rate > 1 % ·
search zero-result ratio up 2× · dead-letter rows present · secret past its rotation interval ·
`SEV_LOW` queue oldest case past 80 % of SLA · cost anomaly > 25 % week over week ·
Prometheus series count > 50 000 per job.

### 7.3 Anti-noise rules

| Rule                                  | Why                                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Every alert names a runbook           | An alert you cannot act on trains people to ignore alerts                                                          |
| Deploy-aware suppression              | A 2-minute window after a deploy suppresses transient restart noise, but **not** error-rate alerts                 |
| Multi-window burn rate for SLO alerts | 1 h at 14× **and** 6 h at 6×, so a brief blip does not page but a real burn does                                   |
| Grouped by service and cause          | Not one page per failing pod                                                                                       |
| Auto-resolve                          | Every alert must clear itself when the condition clears                                                            |
| Monthly review                        | Any alert that fired and required no action is deleted or re-tuned. Target: **zero non-actionable pages per week** |
| No alert on a metric nobody owns      | Every alert has a named owning team                                                                                |

## 8. Cache contract register

Required by `adr/0003`. Every cache appears here or it does not ship.

| Cache name         | Key                                                                                                           | TTL            | Source of truth                                                           | Invalidation                                                                                                                                             | On Redis failure                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `profile` (built)  | `nexora:v1:c:prof:{userId}` — viewer-independent projection only; every privacy gate runs per read            | 5 min ±12.5 %  | `profiles_profile` + `identity_user` (handle, name, state, age band)      | Evicted inside the write (failure fails the write) and again after commit: profile PATCH incl. avatar/cover, handle, display name, state change, erasure | Query PG (fail open)                                                     |
| `handle` (built)   | `nexora:v1:c:handle:{lowercased handle}`; absence not cached; resolved projection must still carry the handle | 10 min ±12.5 % | `identity_user.handle`                                                    | Old and new handle evicted on handle change (loud)                                                                                                       | Query PG (fail open)                                                     |
| `relationship`     | `nexora:v1:relationship:{viewerId}:{ownerId}`                                                                 | 60 s           | `socialgraph_*`                                                           | follow/friend writes                                                                                                                                     | Query PG (fail open)                                                     |
| `block`            | `nexora:v1:block:{a}:{b}`                                                                                     | **5 s**        | `socialgraph_block`                                                       | `UserBlocked`/`UserUnblocked`                                                                                                                            | Query PG (fail open)                                                     |
| `feed-home`        | `nexora:v1:feed:home:{userId}:{cursorHash}`                                                                   | 3 min          | `feed_timeline_entry` + ranker                                            | new fan-out, block, mute                                                                                                                                 | Recompute (fail open)                                                    |
| `reaction-count`   | `nexora:v1:count:reactions:{targetId}`                                                                        | 30 s           | `reactions_counter_shard`                                                 | write-through                                                                                                                                            | Sum shards (fail open)                                                   |
| `unread` (built)   | `nexora:v1:c:unread:{notifications\|conversations}:{userId}`; zero is cached                                  | 30 s ±12.5 %   | `notifications_notification`, `messaging_participant`/`messaging_message` | Evict, not write-through: notification create/read/read-all (quiet), message send/read/unsend (quiet), leave/remove/decline and block purge (loud)       | `COUNT(*)` (fail open)                                                   |
| `trending` (built) | `nexora:v1:c:trend:search:{GLOBAL\|country}:{limit}`                                                          | 10 min ±12.5 % | `search_trending` (`TrendingWorker`)                                      | Namespace evicted after each worker commit; failure logged, TTL bounds it                                                                                | Query PG (fail open)                                                     |
| `principal`        | `nexora:v1:principal:{userId}`                                                                                | 30 s           | `identity_user_role`                                                      | role grant/revoke                                                                                                                                        | Query PG (fail open)                                                     |
| `trust`            | `nexora:v1:trust:{userId}`                                                                                    | 1 h            | recomputed                                                                | strike, verification                                                                                                                                     | Recompute (fail open)                                                    |
| `flags`            | `nexora:v1:flags:{userId}`                                                                                    | 60 s           | `featureflags_*`                                                          | `FeatureFlagChanged` pub/sub                                                                                                                             | Defaults (fail open)                                                     |
| `presence`         | `nexora:v1:presence:{userId}`                                                                                 | 45 s           | **Redis is authoritative**                                                | heartbeat expiry                                                                                                                                         | All offline (documented)                                                 |
| `ratelimit`        | `nexora:v1:rl:{scope}:{key}`                                                                                  | window         | **Redis is authoritative**                                                | expiry                                                                                                                                                   | **Fail closed** on auth/OTP/signup/reset; fail open on read budgets      |
| `idempotency`      | `nexora:v1:idem:{actorId}:{route}:{key}`                                                                      | 24 h           | **Redis is authoritative**                                                | expiry                                                                                                                                                   | **Fail closed** (`IDEMPOTENCY_UNAVAILABLE`)                              |
| `search-suggest`   | `nexora:v1:suggest:{queryHash}`                                                                               | 5 min          | PG FTS                                                                    | none (TTL only)                                                                                                                                          | Query PG (fail open)                                                     |
| `media-signed-url` | not cached                                                                                                    | —              | —                                                                         | —                                                                                                                                                        | Signed URLs are **never** cached — the privacy gate must run per request |

Rows marked _(built)_ are in the code; the rest are the design. The as-built register, with the code locations and
where the two differ (`relationship`, `block`, `feed-home`, `reaction-count`, `trust` and `search-suggest` are not
cached), is `CACHE_DESIGN.md` §2–§4. Every built cache reports `nexora_cache_operations_total{namespace,outcome}`
(`namespace` = `PROFILE`, `HANDLE_TO_ID`, `UNREAD_COUNT`, `TRENDING`, `FEATURE_FLAG`) and
`nexora_cache_degraded_total{namespace,operation}`.

## 9. Health endpoints

| Endpoint                     | Purpose                                                                                                                                     | Exposure       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `/actuator/health/liveness`  | Process alive. **No dependency checks** — a database blip must not restart every pod                                                        | Internal       |
| `/actuator/health/readiness` | PostgreSQL reachable, migrations at head, Redis reachable-or-degraded-acceptable                                                            | Internal (ALB) |
| `/actuator/prometheus`       | Metrics                                                                                                                                     | Internal       |
| `/actuator/info`             | Build version, commit, timestamp                                                                                                            | Internal       |
| `GET /api/v1/meta/status`    | **User-facing honest degradation:** `{ "readOnly": false, "degraded": ["search"] }`. Clients render a banner from this rather than guessing | Public         |

Separating liveness from readiness matters: conflating them turns a 30-second database failover into
a full pod-recycle storm.

## 10. What is wired today (local stack)

Everything below lives in `infrastructure/docker/` and runs only in the local compose stack.

### 10.1 Files

| File                                              | Purpose                                                                                  |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `prometheus.yml`                                  | Scrape config; `rule_files: [prometheus/alerts.yml]`                                     |
| `prometheus/alerts.yml`                           | 13 alert rules (§10.3)                                                                   |
| `prometheus/alerts.test.yml`                      | `promtool test rules` cases for the error-ratio, outbox, audit-chain and realtime alerts |
| `grafana/provisioning/datasources/prometheus.yml` | Prometheus datasource, `uid: prometheus`, `http://prometheus:9090`                       |
| `grafana/provisioning/dashboards/nexora.yml`      | File provider for `grafana/dashboards/` (folder "Nexora", read-only)                     |
| `grafana/dashboards/*.json`                       | Six dashboards (§10.4)                                                                   |

There is no Alertmanager. Alerts show in Prometheus (`http://localhost:9090/alerts`) and notify nobody.

### 10.2 Running it

```sh
docker compose -f infrastructure/docker/docker-compose.yml up -d prometheus grafana
# Prometheus  http://localhost:9090   (scrapes host.docker.internal:8080/8081/8082)
# Grafana     http://localhost:3001   anonymous Viewer; admin = GRAFANA_ADMIN_USER / GRAFANA_ADMIN_PASSWORD,
#                                     default admin / nexora_grafana_local_only
```

The admin password applies only when the `grafana-data` volume is first created; an existing volume
keeps its old password. Validate rules after an edit (from `infrastructure/docker`):

```sh
docker run --rm -v "$PWD":/etc/prometheus:ro --entrypoint promtool prom/prometheus:v3.0.1 check config /etc/prometheus/prometheus.yml
docker run --rm -v "$PWD":/etc/prometheus:ro --entrypoint promtool prom/prometheus:v3.0.1 test rules /etc/prometheus/prometheus/alerts.test.yml
```

Rules group by `job` (`nexora-api`, `nexora-realtime`, `nexora-workers`). All three processes share
`application.yml` and so all export `service="nexora-api"`; that collides with the scrape target's
`service` label and arrives in Prometheus as `exported_service`. Do not group on it.

### 10.3 Alerts

`http.server.requests` has server-side histogram buckets (`ObservabilityConfiguration.latencyHistograms`,
with explicit 50 ms–5 s boundaries), so `histogram_quantile` works. Other timers
(media, Hikari, Lettuce) have no buckets: mean and decaying `_max` only.

| Alert                               | Severity | Condition                                                                                                         | Runbook                                     |
| ----------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `NexoraTargetDown`                  | page     | `up{job=~"nexora-.*"} == 0` for 2 m                                                                               | RB-02                                       |
| `NexoraApiHighErrorRatio`           | page     | 5xx (excluding deliberate 501s and `/actuator`) / all > 1 % and > 0.5 rps, for 5 m                                | RB-01                                       |
| `NexoraApiHighLatencyP99`           | ticket   | p99 of `http_server_requests_seconds_bucket` > 2 s and > 0.5 rps, for 10 m                                        | first-five-minutes (no latency runbook yet) |
| `NexoraOutboxStalled`               | page     | `max(nexora_outbox_oldest_age) > 300` for 5 m                                                                     | RB-15                                       |
| `NexoraOutboxBacklogHigh`           | ticket   | `max(nexora_outbox_depth) > 5000` for 15 m                                                                        | RB-15                                       |
| `NexoraOutboxDeadLetters`           | ticket   | `max(nexora_outbox_dead_letter_unresolved) > 0` for 15 m                                                          | RB-15                                       |
| `NexoraDbPoolSaturated`             | page     | `hikaricp_connections_active / _max >= 0.9` and `hikaricp_connections_pending > 0`, for 5 m                       | RB-04                                       |
| `NexoraDbConnectionTimeouts`        | ticket   | `increase(hikaricp_connections_timeout_total[5m]) > 0` for 5 m                                                    | RB-04                                       |
| `NexoraRedisDegraded`               | page     | Rate of Redis fallback counters (cache, rate limiter, flags, session revocation, realtime notice) > 0.2/s for 3 m | RB-06                                       |
| `NexoraMediaProcessingFailures`     | ticket   | > 5 `outcome="failed"` image/video jobs in 30 m, for 15 m                                                         | RB-27                                       |
| `NexoraRealtimeConnectionCollapse`  | page     | `nexora_realtime_connections` < 40 % of 5 m ago, with > 100 connections 5 m ago, for 2 m                          | RB-16                                       |
| `NexoraAuditChainBroken`            | page     | `nexora_security_audit_chain_intact == 0` for 1 m                                                                 | RB-07                                       |
| `NexoraAuditChainVerificationStale` | ticket   | `min(nexora_security_audit_chain_last_success_age_seconds) > 26 h` for 30 m                                       | RB-07                                       |

Outbox gauges are computed from the shared database, so every process reports the same value;
those rules use `max()` to produce one alert, not one per process. There is no message broker, so
"consumer lag" is `nexora_outbox_oldest_age`.

### 10.4 Dashboards (folder "Nexora")

| Dashboard                 | Contents                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API overview              | Target health, rate by outcome, 5xx ratio, p50/p95/p99, top routes, 5xx by route/exception, rate-limit denials, authz, idempotency, mail/SMS           |
| Feed & posting            | Feed and post/comment/reaction routes (rate, latency), feed/search outbox handlers, write rate limits, timeline maintenance                            |
| Messaging & realtime      | Gateway connections/channels, connect lifecycle, frames, Redis notice bus, conversations routes, message fan-out handler                               |
| Media pipeline            | Image/video jobs by outcome, mean/max processing time, malware verdicts, upload tickets, media routes                                                  |
| Moderation & trust-safety | Audit chain status and age, verifications, audit enforcement outcomes, authz denials, session revocations, abuse rate limits, moderation/report routes |
| JVM, database & Redis     | Hikari pool, acquire/usage time, repository timings, outbox, Lettuce latency, Redis fallbacks, cache ops, heap, GC, threads, CPU, log levels           |

### 10.5 Metric provenance

**Confirmed live** on a scrape of the API (`:8080`) and realtime gateway (`:8081`): `up`,
`http_server_requests_seconds_*`, `http_server_requests_active_seconds_gcount`, `hikaricp_connections_*`,
`jvm_*`, `process_*`, `system_cpu_usage`, `logback_events_total`, `lettuce_command_completion_seconds_*`,
`spring_data_repository_invocations_seconds_*`, `nexora_outbox_{depth,oldest_age,exhausted,dead_letter_unresolved,dead_letter_oldest_age,handled_total}`,
`nexora_security_audit_chain_{intact,last_success_age_seconds,verifications_total}`, all `nexora_realtime_*`,
`nexora_media_{processed,video_processed}_total`, `nexora_media_{processing,video}_duration_seconds_*`,
`nexora_malware_scan_total`, `nexora_ratelimit_decisions_total`, `nexora_authz_decisions_total`,
`nexora_audit_enforcement_total`, `nexora_idempotency_total`, `nexora_mail_total`, `nexora_sms_total`,
`nexora_session_revoked_total`.

**From source only** (registered on first increment, so absent until something happens):
`nexora_outbox_failed_total`, `nexora_cache_degraded_total`, `nexora_cache_operations_total`,
`nexora_ratelimit_fail_mode_total`, `nexora_featureflag_degraded_total`,
`nexora_session_revocation_check_degraded_total`, `nexora_authz_guard_denials_total`,
`nexora_feed_timeline_pruned_total`, `nexora_feed_seen_markers_expired_total`,
`nexora_moderation_locks_released_total`, and the `outcome="failed"` value of the media counters.
The workers process (`:8082`) was not running, so nothing was confirmed against it.

### 10.6 Validated

- `promtool check rules` (13 rules) and `promtool check config` pass, using `prom/prometheus:v3.0.1`.
- `promtool test rules prometheus/alerts.test.yml` passes.
- Prometheus and Grafana started from compose: all rules load with `health: ok`; Grafana provisions the
  datasource (health check OK) and all six dashboards; every panel query parses against live Prometheus.
- `docker compose config` passes; every dashboard passes `jq empty`.

### 10.7 Gaps — not alertable yet

| Wanted                                            | Missing                                                                                                                                                                                         |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Media backlog above 5 min (RB-27)                 | A backlog gauge (e.g. pending-asset count and oldest pending age). Only failures are alertable                                                                                                  |
| WebSocket drops by close code                     | A close/disconnect counter tagged by code. Collapse is inferred from the connection gauge                                                                                                       |
| Redis error ratio (RB-06 "> 25 %")                | Lettuce timers carry no error tag; the alert uses fallback rate, not a ratio                                                                                                                    |
| Audit write failure (RB-08)                       | `nexora_audit_write_failures_total` does not exist                                                                                                                                              |
| Moderation queue depth / SLA (RB-09)              | No queue metrics. `nexora_moderation_containment_{active,stale}` exist but use `registry.gauge(name, long)`, which pins the first value, so they are left off dashboards and alerts until fixed |
| Database unreachable (RB-03), replica lag (RB-05) | No connection-failure or replica-lag metric; pool timeouts and target-down cover part of it                                                                                                     |
| Series count > 50 000 per job (§3.2)              | Not implemented                                                                                                                                                                                 |
| Latency runbook                                   | No RUNBOOKS.md entry; the p99 alert links to "the first five minutes"                                                                                                                           |
| Notification delivery                             | No alert added here                                                                                                                                                                             |

### 10.8 Not wired in AWS

`infrastructure/terraform` provisions no Prometheus, Grafana, Amazon Managed Prometheus or Managed
Grafana, and no CloudWatch alarms yet, only log groups. Production alerting is planned as CloudWatch
alarms in Terraform, which another engineer is adding separately. None of the rules or dashboards
above run outside the local stack.
