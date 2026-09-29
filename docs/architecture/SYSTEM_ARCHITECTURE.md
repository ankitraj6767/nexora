# Nexora — System Architecture

> Conforms to `docs/architecture/CANONICAL_DECISIONS.md`. Where they disagree, the canonical
> decisions win and this file is a bug.

| Field         | Value                           |
| ------------- | ------------------------------- |
| Owner         | Distributed Systems Architect   |
| Status        | Active — baseline for Phase 1–6 |
| Last reviewed | 2026-08-27                      |

---

## 1. Shape of the system

Nexora is a **modular monolith** with a small number of separately-scaled deployables around it.
That is a deliberate choice, recorded in `adr/0001-modular-monolith.md`. The three Java
deployables share one codebase and one database, and differ only in which Spring profiles and
which entry point they activate.

```
                              ┌──────────────────────────────┐
   Android / iOS  ─────────┐  │  Route 53 (DNS)              │
   (Flutter)               │  └──────────────┬───────────────┘
                           │                 │
   Web (Next.js)  ─────────┼────────► CloudFront + AWS WAF
   Admin (Next.js)─────────┘          (TLS, X-Request-Id, bot + rate rules)
                                              │
                    ┌─────────────────────────┼──────────────────────────┐
                    │                         │                          │
             static / SSR             /api/v1/**                  /media/** (CDN)
                    │                         │                          │
          ┌─────────▼────────┐     ┌──────────▼──────────┐    ┌──────────▼─────────┐
          │ Next.js (web,    │     │  ALB → nexora-api   │    │  S3 nexora-media   │
          │ admin) — BFF     │     │  N pods, stateless  │    │  (OAC, signed URL) │
          │ holds the cookie │     │  virtual threads    │    └────────────────────┘
          └─────────┬────────┘     └──────────┬──────────┘
                    │ bearer JWT              │
                    └─────────────────────────┤
                                              │
                              ┌───────────────┼─────────────────┬───────────────────┐
                              │               │                 │                   │
                   ┌──────────▼───────┐ ┌─────▼─────┐ ┌─────────▼────────┐ ┌────────▼────────┐
                   │ PostgreSQL 16    │ │ Redis 7   │ │ S3 nexora-uploads│ │ nexora-realtime │
                   │ primary + replica│ │ cluster   │ │ (private)        │ │ WebSocket pods  │
                   └──────────┬───────┘ └─────┬─────┘ └─────────┬────────┘ └────────┬────────┘
                              │               │                 │                   │
                              │      pub/sub for WS fan-out ────┘                   │
                              │               └─────────────────────────────────────┘
                              │
                   ┌──────────▼─────────────────────────────────┐
                   │ nexora-workers                             │
                   │  outbox drain · media pipeline (ffmpeg)    │
                   │  feed fan-out · notification dispatch      │
                   │  link unfurl · export/delete sagas         │
                   │  retention reapers · search indexer        │
                   └────────────────────────────────────────────┘
```

### 1.1 Deployables

| Deployable        | Maven module       | Scaling driver                   | Stateless?                          |
| ----------------- | ------------------ | -------------------------------- | ----------------------------------- |
| `nexora-api`      | `backend/api`      | Request rate, p95 latency        | Yes                                 |
| `nexora-realtime` | `backend/realtime` | Concurrent WebSocket connections | Connection-affine, no durable state |
| `nexora-workers`  | `backend/workers`  | Queue depth, media backlog       | Yes (jobs are idempotent)           |
| `nexora-web`      | `apps/web`         | Page requests                    | Yes                                 |
| `nexora-admin`    | `apps/admin`       | Staff traffic (tiny)             | Yes                                 |

All three Java deployables depend on `backend/platform` (the shared kernel) and on the module
JARs. `nexora-api` is the only one that serves `/api/v1/**`. `nexora-realtime` serves `/ws` only.
`nexora-workers` serves no HTTP traffic except `/actuator/health` and `/actuator/prometheus`.

Why split realtime and workers out of the API from day one, when the brief says "don't start with
microservices"? Because they have genuinely different resource shapes and failure modes, and the
split costs nothing: same repo, same build, same database, same domain code. A WebSocket pod holds
tens of thousands of idle sockets and must not be recycled by an API deploy; an ffmpeg worker
needs 2 CPU and 1 GiB for two minutes and must not be able to starve a request thread. That is the
`adr/0009-three-deployables.md` rationale. Everything else stays in one process.

### 1.2 Request path, end to end

A `POST /api/v1/posts` from the Flutter client:

```
1  Client         builds request, attaches Bearer access JWT (15 min TTL),
                  X-Request-Id (client-generated ULID), X-Nexora-Platform: android,
                  X-Nexora-App-Version: 1.4.0, X-Nexora-Device-Id, Idempotency-Key.
2  CloudFront     TLS terminate, WAF rules, normalise X-Forwarded-For, inject the
                  origin secret header, forward to the ALB. /api/v1/** is never cached.
3  ALB            health-checked target group, sticky-less round robin.
4  Filter chain   RequestIdFilter → StructuredLoggingFilter → OriginValidationFilter
                  → RateLimitFilter → JwtAuthenticationFilter → PrincipalLoader
                  → AppVersionFilter → IdempotencyFilter.
5  Controller     PostController.create() — a thin adapter. Validates the request
                  record (Bean Validation, unknown properties rejected), resolves the
                  authorization declaration (@RequiresPermission + @RequiresGuard).
6  Authorization  RBAC: does the principal hold posts:post:create?
                  ABAC: AccountActive, NotRestricted(POST), PostRateWithinBudget.
7  Domain         PostCreateService: resolve audience (per-post value, else the user's
                  privacy.posts.default_audience), extract entities with the linear
                  scanner, attach already-uploaded media by id (must be READY and owned),
                  persist the post + entities + audience rows, and write a PostCreated
                  row into platform_outbox_event — all in ONE transaction.
8  Response       201 with the PostResponse projection for the author's own viewpoint.
9  Async          OutboxDrainWorker picks up PostCreated, publishes it to the in-process
                  event bus (Phase 1-6) or Kafka (Phase 7). Subscribers:
                    feed          → fan-out to follower timelines (or mark for pull)
                    search        → index the post
                    notifications → notify mentioned users (after a privacy re-check)
                    analytics     → post_created event
                    moderation    → run deterministic heuristics
```

Every step 4–8 is synchronous and bounded. Nothing that can be slow (media transcode, fan-out to
2 M followers, push delivery) happens inside the request.

### 1.3 Read path and the privacy gate

Reads are the hot path and the place where privacy bugs become breaches. The shape is fixed:

```
Controller → ReadService → { RepositoryQuery, PrivacyDecisionService } → Projection
```

Rules:

- A controller never touches a repository. Enforced by ArchUnit
  (`web must not depend on infrastructure`).
- A list read resolves relationships **once** for the whole page via
  `RelationshipSnapshotBatchLoader`, then filters. No per-item privacy query, ever.
- The projection type encodes the audience: `PostPublicResponse` vs `PostOwnerResponse` are
  different Java records, not one record with nullable fields. You cannot leak a field that does
  not exist on the type you returned.
- Denials for private resources are `404`, not `403` (canonical §7).

Full algorithm: `docs/security/PRIVACY_MODEL.md#visibility-algorithm`.

---

## 2. Data architecture

### 2.1 PostgreSQL is the source of truth

One logical database, one schema (`public`), tables namespaced by module prefix
(`posts_post`, `socialgraph_follow`, `messaging_message`). Namespacing by prefix rather than by
PostgreSQL schema keeps Flyway simple now and makes a future extraction a mechanical
`pg_dump --table='posts_*'`.

| Decision                                                                | Rationale                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UUIDv7 primary keys, generated in the application                       | Time-ordered so B-tree inserts stay at the right edge (no random-UUID write amplification), globally unique so a future shard split needs no key rewrite, and opaque so nothing leaks counts                                                                        |
| Foreign keys **within** a module, raw `uuid` columns **across** modules | An FK across a module boundary is a hidden coupling that blocks extraction. Cross-module referential integrity is maintained by domain events and reconciliation jobs, and the absence of the FK is documented per column                                           |
| No JPA relationship crosses a module                                    | ArchUnit-enforced. A `Post` has an `authorId`, not a `User`                                                                                                                                                                                                         |
| `timestamptz` everywhere, UTC                                           | No local-time columns anywhere in the schema                                                                                                                                                                                                                        |
| Soft delete only where a real product or legal requirement exists       | `deletedAt` exists on posts, comments, messages, communities (appeal window, `MODERATION_SYSTEM.md` §7.1). Everything else is hard-deleted                                                                                                                          |
| Partitioning from day one on three tables                               | `analytics_event` (monthly, `RANGE` on `occurred_at`), `notifications_notification` (monthly), `messaging_message` (hash on `conversation_id`, 16 partitions). Retro-partitioning a hot table is far more painful than starting partitioned                         |
| Read replica behind a routing datasource                                | `@Transactional(readOnly = true)` on request threads routes to the replica when `NEXORA_DB_REPLICA_URL` is set (`docs/operations/DATABASE_ACCESS.md` §3). Read-your-writes is preserved by pinning to the primary for the remainder of any request that has written |

### 2.2 Redis is never the source of truth

Every cache carries a documented contract. `docs/operations/OBSERVABILITY.md` lists them all;
the shape is:

| Key                                           | Contents                           | TTL               | Source of truth                  | Invalidation               | On Redis failure                                                             |
| --------------------------------------------- | ---------------------------------- | ----------------- | -------------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| `nexora:v1:profile:{userId}`                  | Profile projection                 | 5 min             | `profiles_profile`               | `ProfileUpdated`           | Query PostgreSQL                                                             |
| `nexora:v1:relationship:{viewerId}:{ownerId}` | `RelationshipSnapshot`             | 60 s (blocks 5 s) | `socialgraph_*`                  | Block/follow/friend writes | Query PostgreSQL                                                             |
| `nexora:v1:feed:home:{userId}`                | Ranked post-id list + cursor       | 3 min             | `feed_timeline_entry` + ranker   | On new fan-out             | Recompute from PostgreSQL                                                    |
| `nexora:v1:count:reactions:{postId}`          | Aggregated counter                 | 30 s              | `reactions_counter_shard`        | Write-through              | Sum the shards                                                               |
| `nexora:v1:unread:{userId}`                   | Unread notification/message counts | 10 min            | `notifications_*`, `messaging_*` | Write-through              | `COUNT(*)` query                                                             |
| `nexora:v1:presence:{userId}`                 | Online state                       | 45 s (heartbeat)  | Redis **is** authoritative       | Expiry                     | Everyone shows offline. Documented degradation                               |
| `nexora:v1:rl:{scope}:{key}`                  | Token bucket                       | Window            | Redis **is** authoritative       | Expiry                     | **Fail closed** on auth/OTP/signup; fail open with a warning on read budgets |
| `nexora:v1:trust:{userId}`                    | Trust level                        | 1 h               | Recomputed                       | On strike/verification     | Recompute                                                                    |
| `nexora:v1:idem:{actorId}:{route}:{key}`      | Idempotency record                 | 24 h              | Redis **is** authoritative       | Expiry                     | Reject unsafe writes that require idempotency                                |

Two documented exceptions where Redis _is_ authoritative: **presence** (ephemeral by nature, losing
it means everyone looks offline for 45 s, which is acceptable) and **rate-limit counters** (losing
them resets budgets, which we mitigate by failing closed on the security-critical limiters).
Everything else: Redis loss costs latency, never correctness (canonical §10.6).

### 2.3 Object storage and the media pipeline

Media never transits the API pods (canonical §10.4).

```
Client                     API                        S3                    Worker              CDN
  │  POST /media/upload-tickets                        │                       │                  │
  ├──────────────────────────►│ authorize, generate    │                       │                  │
  │                           │ key = {ownerId}/{mediaId}/original.{ext}       │                  │
  │                           │ presign PUT, pin Content-Type + Content-Length │                  │
  │◄──────────────────────────┤ 201 {mediaId, uploadUrl, expiresAt}            │                  │
  │  PUT (bytes, direct)                              │                        │                  │
  ├───────────────────────────────────────────────────►│ nexora-uploads        │                  │
  │  POST /media/{id}/complete                         │                       │                  │
  ├──────────────────────────►│ mark UPLOADED, outbox MediaUploaded ───────────┼─────────────────►│
  │                           │                        │                       │ validate:        │
  │                           │                        │                       │  magic bytes     │
  │                           │                        │                       │  ImageBombGuard  │
  │                           │                        │                       │  malware scan    │
  │                           │                        │                       │  strip metadata  │
  │                           │                        │                       │  variants        │
  │                           │                        │◄──────────────────────┤ copy to          │
  │                           │                        │  nexora-media         │ nexora-media     │
  │                           │◄───────────────────────┼───────────────────────┤ mark READY       │
  │  GET /media/{id}/url      │                        │                       │                  │
  ├──────────────────────────►│ privacy gate, then sign a 5-min URL ───────────┼─────────────────►│
  │◄──────────────────────────┤ 200 {url, expiresAt, variants[]}               │      serve       │
```

Image variants: `thumb` 160px, `small` 480px, `medium` 1080px, `large` 2048px, plus the original.
WebP and AVIF are produced alongside JPEG; the client sends `Accept` and the CDN varies on it.

Video variants: 360p / 480p / 720p / 1080p H.264 in fMP4, packaged as HLS with a master playlist.
DASH is added when a measured need appears. A poster frame is extracted at 1 s.

Upload states are real and surfaced to the user: `PENDING → UPLOADED → PROCESSING → READY`, or
`FAILED` / `REJECTED` with a reason. A post may be composed while media is `PROCESSING`; the post
is created in `AWAITING_MEDIA` and published automatically when the last asset reaches `READY`,
or after a 30-minute timeout it publishes without the failed asset and tells the author.

### 2.4 Search

Behind `com.nexora.search.api.SearchPort`. Two implementations:

| Phase | Implementation          | Mechanism                                                                                                                                                                                                                                                |
| ----- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–6   | `PostgresSearchAdapter` | `tsvector` generated columns with a weighted `setweight` (handle A, display name B, bio C), `pg_trgm` GIN indexes for typo tolerance and prefix autocomplete, `websearch_to_tsquery` for user input. Ranking `ts_rank_cd` blended with a popularity term |
| 7     | `OpenSearchAdapter`     | Selected by `NEXORA_SEARCH_ENGINE=opensearch`. The indexer worker consumes the same domain events, so the two can run in parallel during a cutover and be diffed                                                                                         |

Both post-filter results through the privacy gate, because an index can lag a block by up to two
seconds. The index stores a visibility descriptor so the _bulk_ of filtering happens index-side and
the post-filter only catches the tail.

### 2.5 Async transport

Behind `com.nexora.platform.event.DomainEventPublisher`, with the **transactional outbox** in front
of it so a state change and its event are never inconsistent.

```
@Transactional
save(aggregate);
outbox.append(event);       -- same transaction, platform_outbox_event
                           -- commit
                           ↓
OutboxDrainWorker: SELECT ... WHERE published_at IS NULL
                   ORDER BY id
                   FOR UPDATE SKIP LOCKED LIMIT 100
                   → publish → mark published_at
```

| Phase | Transport                                                     | Guarantees                                                                                                                                                                |
| ----- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–6   | In-process `ApplicationEventPublisher` after the outbox drain | At-least-once. Consumers are idempotent by `eventId` recorded in `platform_consumed_event`                                                                                |
| 7     | Kafka                                                         | Same at-least-once contract, plus partitioning by aggregate id for per-aggregate ordering, DLQ after 5 attempts, `schemaVersion` on every envelope, consumer lag alerting |

Switching transports is a configuration change (`NEXORA_EVENTS_TRANSPORT`), not a code change,
because every publisher and consumer is written against the port. The outbox stays either way —
it is what makes the switch safe.

---

## 3. Realtime

`nexora-realtime` speaks raw JSON frames over WebSocket at `/ws`. No STOMP, no SockJS: the frame
vocabulary is small enough that a protocol layer adds only weight and attack surface.

```
Client                    nexora-realtime               Redis pub/sub          nexora-api
  │  WSS /ws                    │                            │                      │
  ├────────────────────────────►│ accept, start 5 s timer    │                      │
  │  {"t":"AUTH","token":"..."} │                            │                      │
  ├────────────────────────────►│ verify JWT, check the      │                      │
  │                             │ revocation set, load the   │                      │
  │◄────────────────────────────┤ principal → {"t":"READY"}  │                      │
  │  {"t":"SUB","ch":"conversation:018f..."}                 │                      │
  ├────────────────────────────►│ ChannelSubscriptionGuard   │                      │
  │                             │ → IsConversationMember     │                      │
  │◄────────────────────────────┤ {"t":"SUBBED"} | close 4403│                      │
  │                             │  SUBSCRIBE ch ────────────►│                      │
  │                             │                            │◄── PUBLISH ──────────┤ message sent
  │◄────────────────────────────┤◄───────────────────────────┤                      │
  │  {"t":"MSG","ch":...,"d":{...}}                          │                      │
```

| Property        | Value                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frame types     | `AUTH`, `SUB`, `UNSUB`, `PING`, `MSG_SEND`, `TYPING`, `READ` inbound; `READY`, `SUBBED`, `MSG`, `PRESENCE`, `TYPING`, `RECEIPT`, `NOTIFICATION`, `PONG`, `ERROR` outbound |
| Channels        | `conversation:{id}`, `user:{id}` (own notifications only), `presence:{id}`, `community:{id}`                                                                              |
| Auth deadline   | 5 s, else close `4401`                                                                                                                                                    |
| Limits          | 5 connections/user, 20/IP, 100 subscriptions/connection, 32 KiB/frame, 20 frames/s                                                                                        |
| Token re-check  | Every 60 s against the Redis revocation set; close `4401` on revocation                                                                                                   |
| Sender identity | Always the connection principal. A `senderId` in a frame is rejected                                                                                                      |
| Fan-out         | Redis pub/sub, so any pod can serve any subscriber and no sticky routing is needed                                                                                        |
| Reconnect       | Client backs off 1s/2s/4s/8s/16s/30s with jitter, then resumes with `lastEventId` and pulls the gap over REST                                                             |
| Writes          | `MSG_SEND` calls the same `messaging` module API the REST endpoint calls. There is one write path                                                                         |

Realtime is used for messages, typing, presence, read receipts, and notification badges — nothing
else (canonical §10, brief §82). Feeds are pulled.

---

## 4. Feed architecture

Multiple feeds, one engine. `com.nexora.feed.api.FeedService#load(FeedKind, viewer, cursor)`.

| Feed        | Source                                                               | Ranking                        |
| ----------- | -------------------------------------------------------------------- | ------------------------------ |
| `HOME`      | Fan-out timeline + pull-on-read for large accounts + community posts | Scored (§4.2)                  |
| `FOLLOWING` | Follow edges                                                         | Strictly reverse-chronological |
| `FRIENDS`   | Friendship edges                                                     | Reverse-chronological          |
| `DISCOVER`  | Recommendation candidates                                            | Scored, with diversity rules   |
| `COMMUNITY` | One community's posts                                                | Scored within the community    |
| `PROFILE`   | One author's posts                                                   | Reverse-chronological          |

### 4.1 Hybrid fan-out

```
PostCreated
    │
    ├── author.followerCount <= FANOUT_THRESHOLD (default 10 000)
    │      → FeedFanoutWorker inserts feed_timeline_entry rows in batches of 1 000
    │        for eligible followers (excludes blocks, mutes, and audience misses at
    │        write time so the read path stays cheap)
    │
    └── author.followerCount > FANOUT_THRESHOLD
           → no fan-out. The author is marked as a "pull author".
             At read time, HOME merges:
               (a) the viewer's materialised timeline, and
               (b) a bounded query over the viewer's pull-authors
                   (posts_post WHERE author_id = ANY(pullAuthors) AND created_at > cursor
                    ORDER BY created_at DESC LIMIT 50),
             then re-ranks the merged set.
```

The threshold is configuration, not code (`nexora.feed.fanout-threshold`), and it is per-author
overridable so a specific account can be pinned to pull. Fan-out is never synchronous: the post
creation transaction only appends `PostCreated` to the outbox.

Timeline entries are pruned to the most recent 800 per user by a reaper, because nobody scrolls
past that and an unbounded timeline table is a slow-motion outage.

### 4.2 Ranking

`com.nexora.feed.api.FeedRanker` — one interface, two implementations today
(`HeuristicFeedRanker`, `ChronologicalFeedRanker`), and a third later
(`ModelFeedRanker` calling a scoring service). Selected by a feature flag, so an experiment is a
flag flip and a fallback is instant.

```
score = w_fresh  · freshness            // exp(-ageHours / halfLife), halfLife = 8 h
      + w_rel    · relationshipStrength // interaction recency+frequency with the author
      + w_eng    · engagementQuality    // reactions/comments/shares, weighted by reactor affinity
      + w_int    · userInterest         // topic overlap with the viewer's interest vector
      + w_conv   · conversationProb     // predicted likelihood the viewer replies
      + w_qual   · contentQuality       // media present, alt text, length, link reputation
      - w_spam   · spamPenalty          // duplicate content, trust level, link reputation
      - w_rep    · repetitionPenalty    // same author or same topic already high in this page
      - w_safe   · safetyPenalty        // open reports, safety labels, prior enforcement
```

Weights live in configuration and are versioned; every scored page records the `rankerVersion` and
the weight set so a metric change can be attributed. `ChronologicalFeedRanker` is the documented
fallback when the ranker throws or when a viewer has opted out of personalisation
(`privacy.data.personalised_recommendations = false`).

Discover (`GET /feed/discover`) is ranked separately by `DiscoverRanker` — engagement velocity × interest — because
every candidate there is, by construction, an account the viewer does not follow. Version 2 (V1073) adds the
viewer's **content languages** (`/users/me/preferences`) as a soft multiplier: a post whose `language` primary
subtag is one of them scores ×1.5; any other post, or one with no language, keeps its full score and is never
dropped, and a viewer with no languages listed gets version 1's order. It is the viewer's stated preference, not an
inferred profile, and it reorders only posts that are already moving. Follows are not affected — Discover excludes
them before ranking, and the home, following and friends feeds do not read the preference.

#### Recommended posts (brief §48) — heuristic, not ML

Discover now serves `recommendations`' POSTS pipeline (`PostCandidateGenerator`, `rankingVersion` 3) and keeps
the velocity window above as its fallback; `GET /recommendations/posts` serves the same pipeline as ids with
reason codes. The stages:

1. **Candidate generation** — public originals from the last `nexora.recommendations.posts.lookback-days` (7)
   days, from four sources: authors followed by the viewer's follows (walking only follows whose following list
   the viewer may see), hashtags the viewer follows or found on _public_ posts they reacted to or commented on
   (30 days), public posts in their communities, and the global velocity window.
2. **Retrieval** — each source reads newest first below the cursor; the page's lower edge is the newest oldest
   row among the sources that filled their read, so pages never overlap and `nextCursor` stays an instant.
3. **Policy and safety filtering** — own posts; followed and befriended authors (Home and Following already have
   them); blocked either way, muted, restricted and restricting authors; hidden posts and authors and 90-day "not
   interested" authors (`feed_negative_signal`); dismissed posts; reach limits; keyword mutes; and moderation
   labels — none at all for a minor or with `privacy.data.sensitive_content_filter` on (the default), otherwise
   never a removed, under-review or geo-withheld post. Hydration then applies the full privacy gate.
4. **Ranking** — `log1p(engagement + 1) / (ageHours + 2)^1.5` × source boost (friends-of-follows >
   interest > community > global) × interest overlap × content language. A weighted formula; nothing is learned
   and nothing is written.
5. **Diversity** — at most `max-per-author` (2) posts per author per page, and no source above 60% of a page
   while others have candidates (backfilled, so the mix never shortens a page).

With `privacy.data.personalised_recommendations` off (decided by `TelemetryConsent`, always off for a minor) only
the global source runs, ranked by velocity and content language. Any failure in the pipeline serves the velocity
window instead, logged and counted as `nexora.feed.discover.fallback`. Module boundaries:
`MODULE_BOUNDARIES.md` §"RECOMMENDATIONS".

### 4.3 Pagination

Cursor only, everywhere (canonical §10.5). The cursor is
`base64url(HMAC-SHA256(payload) ‖ payload)` where payload is
`{sortKey, id, principalId, endpointId, filterHash, issuedAt}`. Binding the cursor to the
principal and endpoint is what stops a scraper from replaying someone else's cursor
(`THREAT_MODEL.md` T-15). `limit` is capped at 50, defaults to 20.

---

## 5. Cross-cutting platform services

All in `backend/platform`, importable by every module, importing no module.

| Package                  | Responsibility                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform.id`            | `Uuid7` generator (48-bit ms timestamp + 74 random bits, monotonic within a ms)                                                              |
| `platform.error`         | `ErrorCode` enum, `NexoraException` hierarchy, `ProblemMapper` (`@RestControllerAdvice`) producing the canonical envelope                    |
| `platform.security`      | Filter chain, `JwtVerifier`, `PrincipalLoader`, `@RequiresPermission`, `@RequiresGuard`, `Guard` SPI, deny-by-default startup coverage check |
| `platform.ratelimit`     | `TokenBucketLimiter` (Redis Lua, atomic), `CompositeKeyLimiter`, `ReadBudgetLimiter`                                                         |
| `platform.pagination`    | `Cursor`, `SignedCursor`, `Page<T>`                                                                                                          |
| `platform.event`         | `DomainEvent`, `DomainEventPublisher`, outbox append + drain, `@IdempotentConsumer`                                                          |
| `platform.storage`       | `ObjectStoragePort` with `S3ObjectStorage` and `LocalFilesystemObjectStorage`                                                                |
| `platform.cache`         | `CachePort`, typed namespaced keys, `@Cached` with a documented TTL and a fail-open/fail-closed policy per call site                         |
| `platform.logging`       | JSON encoder, MDC propagation, `Redactor` field deny-list                                                                                    |
| `platform.observability` | Micrometer config, OTel bridge, `@Timed` conventions, correlation ids in spans                                                               |
| `platform.text`          | `LinearScanner` (mention/hashtag/URL extraction, no regex), `BoundedRegex`, `SimHash`                                                        |
| `platform.http`          | `SafeHttpClient` (SSRF-hardened, used for every outbound fetch of user-supplied URLs)                                                        |
| `platform.config`        | `SecretString`, Secrets Manager / SSM property sources, fail-fast production checks                                                          |
| `platform.time`          | `Clock` injection so every time-dependent test is deterministic                                                                              |
| `platform.i18n`          | Message resolution, locale negotiation, `MessageKey` constants                                                                               |
| `platform.branding`      | `BrandingProperties` — the only place the product name, colours, and URLs are read                                                           |

---

## 6. Failure modes and graceful degradation

Designed, not hoped for. Each row is a runbook entry in `docs/operations/RUNBOOKS.md`.

| Failure                        | Behaviour                                                                                                                                                                                                                                                                                                                | Not affected                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Redis unavailable              | Profile/feed/count caches miss through to PostgreSQL; presence reports everyone offline; security-critical limiters **fail closed** (login, OTP, signup, password reset) and return `429`; read-budget limiters fail open with a logged warning; idempotency-required writes are rejected with `IDEMPOTENCY_UNAVAILABLE` | Posting, reading, commenting, messaging persistence |
| PostgreSQL replica unavailable | Read traffic routes to the primary; a metric and an alert fire; if the primary saturates, the ranker degrades to chronological to cut query cost                                                                                                                                                                         | Writes                                              |
| PostgreSQL primary unavailable | Writes fail with `503 DEPENDENCY_UNAVAILABLE` and a `Retry-After`. Reads continue from the replica in a degraded read-only mode advertised by `GET /api/v1/meta/status`. The mobile client shows a persistent "read-only right now" banner and **queues nothing that could be lost silently**                            | Reading                                             |
| Search unavailable             | Search endpoints return `503 SEARCH_UNAVAILABLE` with a friendly empty state; autocomplete falls back to a handle prefix query on the primary                                                                                                                                                                            | Feed, messaging, posting                            |
| Recommendation/ranking failure | `HeuristicFeedRanker` exception → `ChronologicalFeedRanker`; the response includes `rankerVersion: fallback` so the client and our metrics both know                                                                                                                                                                     | Everything else                                     |
| Media worker backlog           | Uploads stay `PROCESSING` with a visible progress state and an honest ETA; posts wait in `AWAITING_MEDIA`; the composer refuses new video uploads above a configured backlog and says why                                                                                                                                | Text posts, everything else                         |
| Push provider failure          | Notifications persist in-app and retry with exponential backoff and a DLQ; the in-app badge is correct even when push is down                                                                                                                                                                                            | In-app notifications                                |
| Email/SMS provider failure     | Verification and reset are queued and retried; the UI says "we're having trouble sending — try again in a minute" rather than claiming success                                                                                                                                                                           | Everything else                                     |
| Realtime pods unavailable      | Clients fall back to REST polling at 15 s for conversations and 60 s for notifications, with an explicit "reconnecting" indicator                                                                                                                                                                                        | Sending messages (REST path)                        |
| Kafka unavailable (Phase 7)    | Outbox rows accumulate with an alert on age; nothing is lost; consumers catch up                                                                                                                                                                                                                                         | Synchronous request paths                           |
| One AZ lost                    | ALB and pods span 3 AZs; RDS Multi-AZ fails over in 60–120 s; ElastiCache replica promotes                                                                                                                                                                                                                               | Steady state after failover                         |

The rule behind all of it: **a dependency failure degrades a feature, it never corrupts data and
it never silently loses something a user created.**

---

## 7. Environments

| Environment  | Purpose           | Data                                                | Notes                                                                                                                                                |
| ------------ | ----------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`      | Developer machine | Synthetic seeds                                     | Docker Compose: PostgreSQL, Redis, MinIO, Mailpit, OTel collector, Prometheus, Grafana. `log`/`noop` providers for mail, SMS, push, malware scanning |
| `test`       | CI                | Ephemeral                                           | Testcontainers per module; no shared state between jobs                                                                                              |
| `staging`    | Pre-production    | Synthetic, generated by `scripts/seed-synthetic.ts` | Same topology as production at 1 pod each. **Never shares a database with production.** Real provider integrations against sandbox credentials       |
| `production` | Live              | Real                                                | Multi-AZ, autoscaled, no `.env` files (Secrets Manager + SSM only)                                                                                   |

Guardrails: the application fails to start if `NEXORA_ENV=production` and any secret still holds a
`CHANGE_ME` value, or `NEXORA_JWT_ALGORITHM=HS256`, or a `.env` file is present, or
`NEXORA_BOOTSTRAP_ADMIN_ENABLED=true`.

---

## 8. Technology choices in one table

| Concern          | Choice                                                            | Alternative rejected           | Why                                                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend language | Java 21                                                           | Kotlin, Go, Node               | Virtual threads make a thread-per-request model cheap again, the ecosystem for a data-heavy transactional product is unmatched, and hiring at scale in our target market is easiest. Kotlin was close; Java 21 records + pattern matching closed most of the gap |
| Framework        | Spring Boot 3.4                                                   | Quarkus, Micronaut             | Operational maturity, Spring Security's filter chain as an authorization backbone, Spring Data's transaction semantics                                                                                                                                           |
| Modularity       | Modular monolith with ArchUnit-enforced boundaries                | Microservices; Spring Modulith | Microservices at this stage buy distributed failure and cost nothing less. Spring Modulith is a reasonable choice but adds a dependency for rules we can enforce with ArchUnit and one naming convention                                                         |
| Datastore        | PostgreSQL 16                                                     | MySQL, MongoDB, Cassandra      | Real transactions, `jsonb` for the genuinely-variable parts, partitioning, FTS good enough for Phase 1–6, `pg_trgm`, and the best operational story on RDS                                                                                                       |
| Cache            | Redis 7                                                           | Memcached, Hazelcast           | Data structures we actually use (sorted sets for feeds and rate limits, pub/sub for WS fan-out), Lua for atomic limiters                                                                                                                                         |
| Realtime         | Raw WebSocket + Redis pub/sub                                     | STOMP, Socket.IO, SSE          | The frame vocabulary is 15 types; a protocol layer is weight and attack surface. SSE cannot carry the client→server frames we need                                                                                                                               |
| Mobile           | Flutter                                                           | React Native, native ×2        | One team ships both platforms with genuinely equal quality, and the rendering model gives us the 60 fps scroll a social feed needs on a mid-range Android                                                                                                        |
| Web              | Next.js 15 App Router                                             | Remix, plain React SPA         | Server components let public profiles be SEO-visible and fast without shipping the authenticated bundle to anonymous visitors (brief §84)                                                                                                                        |
| Web auth         | Cookie session in a Next.js BFF that exchanges for a bearer token | Token in `localStorage`        | An `HttpOnly` cookie is not readable by injected script. The API accepts bearer only, so a cross-site request cannot authenticate to it at all                                                                                                                   |
| Async            | Outbox + in-process events → Kafka later                          | Kafka from day one; RabbitMQ   | The outbox is the part that makes correctness possible; the broker is an implementation detail we defer until fan-out volume justifies the operational cost                                                                                                      |
| IaC              | Terraform                                                         | CDK, Pulumi                    | Provider maturity and a plan output a reviewer can actually read                                                                                                                                                                                                 |

---

## 9. What this architecture deliberately does not do yet

Stated so nobody has to guess, and so nobody claims otherwise:

- **No Kubernetes.** ECS Fargate in Phase 1–3. Kubernetes manifests exist in
  `infrastructure/kubernetes` and are exercised in CI, but they are staged for Phase 4.
- **No Kafka, no OpenSearch** running in Phase 1–6. Both are behind ports with working
  alternatives.
- **No multi-region.** Single region (`ap-south-1`) with cross-region backups. Multi-region read
  paths are Phase 5 and require a data-residency design first.
- **No end-to-end encryption.** `PRIVACY_MODEL.md#messaging`.
- **No ML in the ranking or moderation path.** `MODERATION_SYSTEM.md` §1.3.
- **No sharding.** Vertical scale, then read replicas, then partitioning. Sharding is Phase 4+ and
  only with a measured bottleneck.
- **No claim about supporting millions of users** until `docs/testing/TEST_STRATEGY.md` load-test
  evidence exists at the stated concurrency levels.

---

## 10. Change log

| Date       | Change           |
| ---------- | ---------------- |
| 2026-08-27 | Initial baseline |
