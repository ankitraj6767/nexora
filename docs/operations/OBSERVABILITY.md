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

| Cache name         | Key                                           | TTL     | Source of truth                  | Invalidation                  | On Redis failure                                                         |
| ------------------ | --------------------------------------------- | ------- | -------------------------------- | ----------------------------- | ------------------------------------------------------------------------ |
| `profile`          | `nexora:v1:profile:{userId}`                  | 5 min   | `profiles_profile`               | `ProfileUpdated`              | Query PG (fail open)                                                     |
| `relationship`     | `nexora:v1:relationship:{viewerId}:{ownerId}` | 60 s    | `socialgraph_*`                  | follow/friend writes          | Query PG (fail open)                                                     |
| `block`            | `nexora:v1:block:{a}:{b}`                     | **5 s** | `socialgraph_block`              | `UserBlocked`/`UserUnblocked` | Query PG (fail open)                                                     |
| `feed-home`        | `nexora:v1:feed:home:{userId}:{cursorHash}`   | 3 min   | `feed_timeline_entry` + ranker   | new fan-out, block, mute      | Recompute (fail open)                                                    |
| `reaction-count`   | `nexora:v1:count:reactions:{targetId}`        | 30 s    | `reactions_counter_shard`        | write-through                 | Sum shards (fail open)                                                   |
| `unread`           | `nexora:v1:unread:{userId}`                   | 10 min  | `notifications_*`, `messaging_*` | write-through                 | `COUNT(*)` (fail open)                                                   |
| `principal`        | `nexora:v1:principal:{userId}`                | 30 s    | `identity_user_role`             | role grant/revoke             | Query PG (fail open)                                                     |
| `trust`            | `nexora:v1:trust:{userId}`                    | 1 h     | recomputed                       | strike, verification          | Recompute (fail open)                                                    |
| `flags`            | `nexora:v1:flags:{userId}`                    | 60 s    | `featureflags_*`                 | `FeatureFlagChanged` pub/sub  | Defaults (fail open)                                                     |
| `presence`         | `nexora:v1:presence:{userId}`                 | 45 s    | **Redis is authoritative**       | heartbeat expiry              | All offline (documented)                                                 |
| `ratelimit`        | `nexora:v1:rl:{scope}:{key}`                  | window  | **Redis is authoritative**       | expiry                        | **Fail closed** on auth/OTP/signup/reset; fail open on read budgets      |
| `idempotency`      | `nexora:v1:idem:{actorId}:{route}:{key}`      | 24 h    | **Redis is authoritative**       | expiry                        | **Fail closed** (`IDEMPOTENCY_UNAVAILABLE`)                              |
| `search-suggest`   | `nexora:v1:suggest:{queryHash}`               | 5 min   | PG FTS                           | none (TTL only)               | Query PG (fail open)                                                     |
| `media-signed-url` | not cached                                    | —       | —                                | —                             | Signed URLs are **never** cached — the privacy gate must run per request |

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
