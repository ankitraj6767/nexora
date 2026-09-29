# Nexora — Runbooks

> One entry per alert in `OBSERVABILITY.md` §7. An alert without an entry here gets deleted, not
> muted. Every entry answers the same four questions: **what fired, what it means, what to check,
> what to do.**
>
> Severity ladder and roles: `../security/THREAT_MODEL.md` §10.

---

## Before anything: the first five minutes

```
1. Acknowledge the page. Silence is worse than a wrong guess.
2. Look at the deploy markers. Most incidents are the last deploy.
   -> If a deploy is within 30 min: consider rollback FIRST, diagnose after.
3. Check GET /api/v1/meta/status and the service-health dashboard.
4. Declare an incident in the channel with a severity. Over-declaring is encouraged.
5. Assign a Scribe. The timeline is the post-mortem's spine.
```

**Preserve evidence before you clean up** (snapshot, export the audit range) and **revoke before you
investigate** when a credential may be exposed.

---

## RB-01 — API 5xx rate above 1 %

**Means:** requests are failing for real users.

**Check:** error-code breakdown on `service-health` · deploy markers · `nexora_db_*` and
`hikaricp_connections_pending` · a single failing task versus all of them · `ERROR` logs grouped by
`logger`.

**Do:**

1. Deploy within 30 minutes → roll back to the previous task definition. Do not debug first.
2. One task failing → drain it; ECS replaces it.
3. Errors concentrated in one module → flip that module's kill switch (`flags:killswitch:write`) and
   accept the degradation.
4. `DEPENDENCY_UNAVAILABLE` dominating → follow RB-03 or RB-06.
5. `AUDIT_WRITE_FAILED` present → RB-08 immediately; those transactions rolled back by design.

---

## RB-02 — API health checks failing on the majority of targets

**Check:** readiness versus liveness (they are separate for exactly this reason) · migrations at head
(`/actuator/info`) · database reachability · a migration release still running.

**Do:** if readiness fails but liveness passes, the dependency is the problem, not the code — go to
RB-03/RB-06. If a migration is mid-flight, wait; do not restart tasks. If the image is bad, roll back.
Never "fix" this by pointing liveness at nothing.

---

## RB-03 — Database unreachable

**Check:** RDS events for a failover · security-group changes · connection count against
`max_connections` · whether it is one AZ or all.

**Do:**

1. Multi-AZ failover in progress → it completes in 60–120 s. Post to the status page, do not restart
   pods (a restart storm makes reconnection slower).
2. Not a failover → check for a security-group or credential-rotation change in the last hour.
3. Confirmed down → the system enters degraded read-only via the replica. Verify
   `GET /api/v1/meta/status` reports `readOnly: true` so clients show an honest banner.
4. Data loss suspected → `DISASTER_RECOVERY.md` §3.1. **Restore to a new cluster, never over the live one.**

---

## RB-04 — Connection pool exhausted

**Means:** connection count is the ceiling, not CPU — the usual first limit for our workload.

**Check:** `hikaricp_connections_pending` and `_active` per task · `pg_stat_activity` for
`idle in transaction` · a long-running query · a recent task-count increase multiplying pool size.

**Do:** terminate `idle in transaction` sessions older than 5 minutes (`idle_in_transaction_session_timeout`
should have done it — if not, that is the bug). Cancel a runaway query.
Reduce task count temporarily if a scale-out multiplied pools past the ceiling.
Then fix the leak: a pool exhausted without load is a missing `@Transactional` boundary or an
unclosed stream. Longer term: pgbouncer (`../architecture/SCALING_STRATEGY.md` §3).

---

## RB-05 — Replica lag above 30 s

**Check:** write volume spike · a long transaction on the primary blocking WAL apply · replica CPU/IO
· a bulk backfill worker.

**Do:** pause any running backfill worker first — that is the usual cause. Route reads back to the
primary by clearing `NEXORA_DB_REPLICA_URL` if lag makes reads visibly stale. The router already
does this on its own above `NEXORA_DB_REPLICA_MAX_LAG` (2 s) — check
`nexora_db_route_total{reason="replica_lagging"}` and `nexora_db_replica_lag_seconds` before
assuming users see stale data ([DATABASE_ACCESS.md](DATABASE_ACCESS.md) §3). Watch primary
saturation; if it climbs, flip the ranker to chronological to cut query cost.

---

## RB-06 — Redis unreachable

**Means (by design):** latency degrades, correctness does not (`../architecture/adr/0003`).

**Expect:** caches miss through to PostgreSQL · presence shows everyone offline · **login, OTP,
signup and password reset fail closed with `429`** · idempotency-required writes return
`IDEMPOTENCY_UNAVAILABLE`.

**Do:** confirm the fail-closed behaviour is actually happening (`nexora_ratelimit_fail_mode_total`)
— if security limiters are failing _open_, that is a far more serious problem than the outage.
Watch database load, which will rise. Post an honest status note: sign-in may be temporarily
unavailable. Do not "fix" it by disabling the limiters.

---

## RB-07 — Audit chain verification failure

**SEV1 candidate. Treat as a possible active cover-up until proven otherwise.**

**Do:**

1. **Preserve first.** Snapshot the database. Export the affected audit range to the incident bucket.
   Do not run any repair.
2. Page Security and the exec sponsor. This is not a normal engineering incident.
3. Identify the break point: `AuditChainVerifier` reports the shard and `sequence_no`.
4. Reconcile against the sealed S3 Object Lock archive — it cannot have been altered, so it is the
   ground truth for what the rows were.
5. If the archive matches and only the database diverges → tampering or corruption in the database.
   Investigate access to that shard's rows in the window.
6. If both diverge → suspect the writer. Check for a code change to `AuditHashChain`.
7. Never "repair" the chain by rewriting rows. The break itself is evidence.

---

## RB-08 — Audit write failure

**Means:** a privileged action rolled back because its audit event could not be written. That is the
designed behaviour (`AuditRequired` is a post-condition), so the alert is about _why_ the write failed.

**Check:** database writability · the `security_audit_event` partition for the current month exists ·
a grant change on the table · disk.

**Do:** if the current month's partition is missing, create it (the partition-provisioning job should
have; that job failing is the real bug). If grants were altered, restore them from the migration.
Staff actions will keep failing until fixed — that is correct, not a reason to relax the constraint.

---

## RB-09 — `SEV_CRITICAL` queue has unassigned cases

**Means:** a severity-5 case is waiting. SLA is 15–30 minutes.

**Do:** page the T&S on-call if not already acknowledged. Check whether reviewers are actually online
and whether wellbeing opt-outs have left no eligible reviewer for the category — if so, escalate to
`TRUST_SAFETY_ADMIN` who can review or reassign. If the queue query is failing rather than empty of
reviewers, that is RB-01. Never clear the queue by bulk-closing.

---

## RB-10 — Child-safety or terrorism case created

**Do:** follow `../moderation/MODERATION_SYSTEM.md` §3 exactly. The content is already behind
`PENDING_REVIEW` containment. `SENIOR_MODERATOR`+ only; `TRUST_SAFETY_ADMIN` confirms within 4 h.
Legal is notified automatically. Preserve evidence under legal hold **before** any removal, so
removal cannot destroy the record. Referral via `moderation:law-enforcement:refer`.
Mandatory 30-minute break for the reviewer afterwards.

---

## RB-11 — Credential stuffing (many accounts failing from one ASN)

**Do:** confirm the pattern (distinct accounts, high failure ratio, few source ASNs). Add a
time-boxed ASN entry via `security:blocklist:write` (30-day max, expiry mandatory). Raise the WAF
rate rule for `/auth/login`. Identify any account that _succeeded_ from that ASN — those are
compromised: revoke sessions, force a reset, notify. Do not mass-lock accounts; that hands the
attacker a denial-of-service.

---

## RB-12 — Refresh-token reuse detected

**Means:** a used refresh token was replayed. Either a stolen token or a client bug.

**Do:** the family is already revoked automatically. Check whether reuse is concentrated on one app
version — that is a client bug (a race between two refresh calls), not theft, and the fix is client
side. If spread across versions and accounts, treat as token theft: notify affected users, review
their sessions, consider a global refresh rotation.

---

## RB-13 — Staff read of a sensitive account

**Do:** identify the actor, the target, the justification and whether a case was attached. No case
attached → contact the actor's lead within the hour. A read of an account sharing a surname or
geography with the actor is a red flag. Unexplained → SEV2 insider-abuse investigation, and the
staff account is disabled pending it (disable, never delete — deleting orphans the audit trail).

---

## RB-14 — Break-glass session activated

**Do:** confirm a second approver exists and an incident or change reference is attached. Verify the
60-minute box. Watch the real-time stream to the separate log account. When the session ends, open the
mandatory review ticket — an unreviewed session older than 5 business days blocks further activations.
If activation was not expected, treat as a compromise: revoke, rotate, investigate.

---

## RB-15 — Outbox stalled (lag above 5 minutes)

**Means:** state changed but downstream work is not happening — feeds are not fanning out, search is
not indexing, notifications are not sending. Nothing is lost; it is queued.

**Check:** the drain worker is running · a poison message at the head (`attempts` climbing on one row)
· database contention on `platform_outbox_event` · a consumer throwing.

**Do:** a poison message at the head is the usual cause — move it to the dead-letter table manually so
the queue drains, then debug the single event. Scale worker tasks if the depth is genuine volume.
Never `DELETE FROM platform_outbox_event WHERE published_at IS NULL` to "clear" it.

---

## RB-16 — Realtime connection collapse

**Check:** was a realtime deploy just performed (expected — clients reconnect with backoff) · pod
count · `nexora_ws_close_total` by code (`4401` mass close means token verification is failing) ·
Redis pub/sub health.

**Do:** mass `4401` → check the JWKS/key rotation; a bad rotation invalidates every token. Reconnect
storm → confirm client backoff has jitter (it does; if not, that is the bug) and scale realtime
temporarily. Clients fall back to REST polling meanwhile, so messaging still works — verify that
fallback engaged.

---

## RB-17 — Certificate expiring within 14 days

**Do:** ACM renews automatically for DNS-validated certificates; confirm the validation CNAME still
exists (the usual failure is someone cleaning up DNS). Manually re-validate if needed. Anything
under 7 days is a page, not a ticket.

---

## RB-18 — Backup failure

**Do:** check RDS events for the reason. Take a manual snapshot immediately so the gap is bounded.
Verify PITR is still continuous (it is independent of the daily snapshot). If two consecutive
failures, escalate to SEV2 — we are operating without a recent restore point.
**Never** disable the alarm to stop the noise.

---

## RB-19 to RB-26 — Backup and DR monitoring

| ID    | Alert                                               | Action                                                                                                                |
| ----- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| RB-19 | PITR window shorter than 35 days                    | Check the retention setting; someone reduced it. Restore the Terraform value                                          |
| RB-20 | Cross-region monthly copy missing                   | Trigger manually; check the multi-region KMS key grant                                                                |
| RB-21 | Cross-account vault copy failed twice               | SEV2. This is the ransomware protection; without it a compromised production account can destroy every backup         |
| RB-22 | Snapshot storage growth above 20 % month over month | Usually an unpruned manual snapshot set. Review and prune with retention in mind                                      |
| RB-23 | Audit archive batch not sealed in 2 h               | Check `AuditArchiveWorker`; the archive is the ground truth for RB-07, so a gap is serious                            |
| RB-24 | Object Lock retention changed                       | **Page.** Compliance mode should make this impossible — a change means a policy or account boundary was altered       |
| RB-25 | KMS key deletion scheduled                          | **Page immediately, cancel it.** A deleted key silently destroys every backup encrypted with it. There is no recovery |
| RB-26 | Last restore drill older than 100 days              | Schedule it. At 120 days it pages, because an untested backup is a hypothesis                                         |

---

## RB-27 — Media backlog above 5 minutes

**Means:** uploads sit in `PROCESSING`. Users see an honest progress state, so this is a degradation,
not an outage.

**Do:** scale the media worker pool. Check for a single pathological file consuming a worker (ffmpeg
should be killed at 120 s — if not, that is the bug). Verify the composer's backlog threshold has
kicked in and is refusing new video uploads with an explanation. If the backlog is a spike from one
account, check for an upload flood and apply a rate limit.

---

## RB-28 — Ranker fallback rate above 1 %

**Means:** `HeuristicFeedRanker` is throwing and feeds are silently chronological — which is the
correct degradation, but it should be rare.

**Do:** find the exception in logs grouped by `logger = ...feed.domain.HeuristicFeedRanker`. Usually a
null in a newly-added signal. Fix forward or pin the ranker to chronological by flag until fixed.
Feed composition metrics will look unusual during this; note it in the incident so the product read is
not misinterpreted.

---

## RB-29 — Notification failure rate above 5 %

**Do:** identify the channel. Push → check FCM/APNs status and credential validity (an expired APNs
key is the classic). Email/SMS → provider status. Failures retry with backoff and dead-letter, so
nothing is lost. **The in-app badge remains correct even when push is down** — verify that, because it
is what makes this a degradation rather than an outage.

---

## RB-30 — Read-only mode (deliberate)

Sometimes the right move is to _choose_ degradation.

```
1. flags:killswitch:write on `writes.enabled` = false
2. Verify GET /api/v1/meta/status reports readOnly: true
3. Clients show a persistent banner. The composer disables with a reason.
   Mobile queues NOTHING that could be silently lost - it refuses and says why.
4. Post to the status page.
5. Exit: re-enable, watch the write error rate, confirm queued client mutations drain
   without duplicates (idempotency keys make this safe).
```

Use when the primary database is degraded but readable, during an emergency migration, or while
containing an active abuse campaign.

---

## RB-31 — Rotating the data-encryption key (SecretBox)

`SecretBox` seals the values that must be recoverable — today only TOTP seeds
(`auth_mfa_totp.secret_encrypted`). Every ciphertext names its key: a version-2 envelope carries the key id,
and a version-1 envelope (everything sealed before the keyring) belongs to the key with id `legacy`, which is
`NEXORA_DATA_ENCRYPTION_KEY`. Rotation is **add, switch, re-seal, then retire** — never replace, because replacing
the key in place locks every enrolled user out of their second factor.

Scheduled (annual) or on suspected exposure of the key. On exposure, treat the database as exposed too: the old key
opens any backup taken before the re-seal finished, so it stays SEV1 until the backups age out.

```
1. Generate:      openssl rand -base64 32
   Store it in Secrets Manager beside the current key; pick an id (1-32 of [A-Za-z0-9._-]), e.g. 2026q3.
2. Add it, still inactive, and deploy everywhere:
     NEXORA_SECRETS_DATAENCRYPTIONKEYS_0_ID=2026q3
     NEXORA_SECRETS_DATAENCRYPTIONKEYS_0_KEY=<key>
   Every instance can now OPEN values sealed with it. Keep NEXORA_DATA_ENCRYPTION_KEY set (it is "legacy").
3. Switch writes, and deploy:
     NEXORA_DATA_ENCRYPTION_ACTIVE_KEY_ID=2026q3
   Only after step 2 is on every instance: an instance without the key cannot open what the others now write.
   While the active id is "legacy", writes stay version 1, so a previous release reads them.
4. Re-seal the stored values, on one or more instances:
     NEXORA_SECRET_REENCRYPTION_ENABLED=true   (NEXORA_SECRET_REENCRYPTION_INTERVAL, default PT10M)
   SecretReencryptionWorker sweeps every registered SealedColumn in keyset batches of 200, one transaction per
   batch, compare-and-swap per row. Idempotent: rows already on the active key are skipped from the header alone,
   and a user re-enrolling mid-sweep keeps the new seed.
5. Verify: a pass logs nothing (it logs only when it re-sealed or failed something),
   nexora_secret_reencryption_total{outcome="resealed"} stops increasing and {outcome="failed"} is 0. The header
   is readable in SQL — byte 0 is the version, byte 1 the id length, then the id — so no row is left on another key:
     SELECT count(*) FROM auth_mfa_totp
      WHERE substring(secret_encrypted from 1 for 2 + octet_length('2026q3'))
            <> '\x02'::bytea || set_byte('\x00'::bytea, 0, octet_length('2026q3')) || convert_to('2026q3', 'UTF8');
   returns 0. Then set NEXORA_SECRET_REENCRYPTION_ENABLED=false.
6. Retire the previous key only after the backup retention window has passed since step 5 — a restore from an
   older backup brings back rows sealed with it. For a non-legacy key: remove its _N_ID/_N_KEY pair.
```

- **`failed` > 0** means a row names a key id that is not configured — the log line names the row id and the
  key (`Ciphertext is sealed with data-encryption key '<id>', which is not configured`). Restore that key from
  Secrets Manager. Never "fix" it by re-enrolling users or deleting rows.
- **`legacy` cannot be removed from configuration yet.** `NEXORA_DATA_ENCRYPTION_KEY` is also the (domain-separated)
  HMAC key for HLS playlist signing in `media.HlsService`, and `NexoraProperties` requires it. After a rotation it
  opens nothing sealed, but it must stay set until HLS signing moves to its own key.
- A module that starts sealing a new column must declare a `SealedColumn` bean (see `auth.infrastructure.AuthSealedColumns`),
  or step 4 will not reach it and step 6 will lock its rows.

---

## RB-32 — Rotating the analytics salt

`analytics_event.actor_key` is `HMAC-SHA256(userId, salt)` (`ActorKeyDeriver`), so analysts can count people without
being able to name them. The salt is versioned (V1051): the single `NEXORA_ANALYTICS_SALT` is always version 1, and
each event records the version it was keyed under in `analytics_event.salt_version`. Rotation is **add, switch,
link, then retire**. Replacing the salt in place would split every person into two actors across the rotation and
leave erasure unable to find the rows written before it.

Scheduled (annual) or on suspected exposure of the salt. On exposure, the old salt can re-identify every row keyed
under it, so treat those rows as exposed until they age out (13 months, `PartitionRetentionWorker`).

```
1. Generate:     openssl rand -base64 48
   Store it in Secrets Manager beside the current salt; pick the next version number (2, 3, ...).
2. Add it and switch new events to it, in one deploy:
     NEXORA_SECRETS_ANALYTICSSALTS_0_VERSION=2
     NEXORA_SECRETS_ANALYTICSSALTS_0_SALT=<salt>
     NEXORA_ANALYTICS_SALT_ACTIVE_VERSION=2
   Keep NEXORA_ANALYTICS_SALT set: it is version 1 and every older row is keyed under it.
   Every configured version other than the active one is now IN TRANSITION:
     - ActorKeyLinker writes old key -> new key into analytics_actor_key_link the first time an account is seen
       under the new version, and the rollups map old-version rows forward through it, so one person stays one actor;
     - AnalyticsAccountErasure derives the key under every configured version, so erasure still reaches old rows.
3. Wait. The window stays open until the rows keyed under the old version have aged out: 13 months after the switch
   (analytics_event partitions are dropped by PartitionRetentionWorker at that age). Check:
     SELECT salt_version, count(*) FROM analytics_event GROUP BY 1;
4. Close the window once the old version has no rows left:
     DELETE FROM analytics_actor_key_link WHERE old_version = 1;   -- ActorKeyLinkStore.dropLinksFrom; nothing calls it
   then remove the old salt from configuration and deploy. For version 1 that means NEXORA_ANALYTICS_SALT stays set
   (it is required at boot) but nothing new is keyed under it.
```

**Never** close a window while rows under the old version remain: once the salt is gone, erasure cannot find them,
and `AnalyticsAccountErasure` would no longer be able to say it removed everything. If a window must close early
(salt exposure), drop the remaining old-version partitions first, and record in the incident that the analytics
history before the switch was deleted.

---

## RB-33 — Search unavailable

**Means:** people cannot find accounts, posts or hashtags. Nothing else should be affected: feed, messaging and
posting do not read the search index (`../architecture/SYSTEM_ARCHITECTURE.md` §6). If they are failing too, this is
not a search incident — go to RB-01 or RB-03.

**Designed behaviour:** search routes (`/api/v1/search/**`) return `503 SEARCH_UNAVAILABLE` ("Search is temporarily
unavailable. Everything else is working.") and clients render a friendly empty state with a retry; autocomplete
(`/api/v1/search/users/suggest`) falls back to a handle-prefix query on the primary.

**Today** (Phase 1–6, `NEXORA_SEARCH_ENGINE=postgres`): the index is the `search_document` table in the primary
database, so search shares PostgreSQL's fate. The designed behaviour is wired:

- A database-unavailable failure (`DataAccessResourceFailureException`, `TransientDataAccessException`) on a search
  route — `/api/v1/search/**` and the module searches ending in `/search` — answers `503 SEARCH_UNAVAILABLE` with
  `Retry-After` (`ProblemMapper`); elsewhere it is `503 DEPENDENCY_UNAVAILABLE`.
- `/api/v1/search/users/suggest` retries a failed `search_document` query as a handle-prefix lookup through identity
  (`AccountDirectory.findActiveByHandlePrefix`), in its own read-only transaction, with the same profile, block and
  searchability gates. The response has `degraded: true`, no snippet or verified badge, and handle order. Only if
  identity fails too does suggest answer `SEARCH_UNAVAILABLE`.
- `GET /api/v1/meta/status` adds `search` to `degraded` while this instance's index queries are failing
  (`SearchHealth`: at least 3 infrastructure failures in the last 60 s, and at least half of the queries in that
  window). It is per instance and clears by itself once failures age out; validation errors and rate limits never
  count. Log lines: `Search reported degraded` (WARN) and `Search no longer degraded` (INFO).
- `GET /api/v1/search/trending` is served from the `TRENDING` cache (10 min) when it is warm, so it can keep
  answering through a short outage (`CACHE_DESIGN.md` §2.1).

**Check:** `http_server_requests_seconds_count{uri=~"/api/v1/search.*",status=~"5.."}` against the other routes (only
search failing, or everything) · `ERROR` logs grouped by `logger = com.nexora.search.*` · a slow or locked
`search_document` (`pg_stat_activity`, GIN index bloat after a bulk reindex) · a running `SearchReconciliationWorker`
or backfill competing for the same rows · deploy markers.

**Do:**

1. Deploy within 30 minutes and search is the only thing failing → roll back.
2. Everything is failing → this is the database: RB-03 / RB-04. Search recovers with it.
3. Search queries alone are slow or timing out → pause the reconciliation worker
   (`nexora.search.reconciliation.enabled=false`) and any backfill first, then cancel the runaway query. Search load
   must never be allowed to starve the primary that feed and messaging depend on.
4. Post an honest status note: search is temporarily unavailable, everything else works.
5. After recovery, confirm the indexer has caught up (RB-15 if the outbox is behind) — anything written during the
   outage is indexed from the outbox, nothing is lost. Never "fix" missing results by truncating and rebuilding
   `search_document` during the incident.

---

## Post-incident

Every SEV1 and SEV2 gets a blameless written post-mortem within 5 business days
(`../security/THREAT_MODEL.md` §10.5). Required: a summary a non-engineer can read, impact in
numbers, a timestamped timeline, root cause as a chain of conditions, **what worked**, what did not
(including detection gaps), action items with named owners and dates, and the threat-model delta.

An incident is closed when every action item ships or is explicitly dropped with a documented
rationale. A post-mortem that produces no change to this document, the tests, or the detections is
re-opened as too shallow.
