# ADR 0003 — Redis is a cache, not a source of truth

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Staff Backend Engineer, DevOps/SRE Engineer

## Context

Redis is the obvious place for hot profile data, feed pages, unread counters, rate limits,
presence, and distributed locks. It is also the obvious place for a whole class of outages: a cache
that quietly becomes authoritative turns an eviction into data loss, and a Redis failover into an
incident that corrupts state rather than merely slowing things down.

## Decision

**PostgreSQL is authoritative. Redis loss degrades latency, never correctness** — with exactly two
documented exceptions.

Every cache must document six things at its call site and in
`docs/operations/OBSERVABILITY.md`: key shape, TTL, source of truth, invalidation trigger,
behaviour on Redis failure, and whether it fails open or closed. A cache added without those six
fails code review.

### The two documented exceptions

| Exception                                    | Why it is acceptable                                                                                                                                                  | Failure behaviour                                                                                                                                                               |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Presence** (`nexora:v1:presence:{userId}`) | Online status is inherently ephemeral. There is no meaningful PostgreSQL representation of "is connected right now", and persisting it would be a write per heartbeat | Everyone appears offline for up to 45 s. Users see an honest "offline" rather than a stale "online"                                                                             |
| **Rate-limit counters** (`nexora:v1:rl:*`)   | A durable counter per request is not affordable, and a slightly-reset budget is a smaller harm than the write amplification                                           | Security-critical limiters (login, OTP, signup, password reset, MFA verify) **fail closed** and return `429`. Read-budget limiters fail open with a logged warning and a metric |

### Fail-open vs fail-closed, by call site

| Call site                                                   | On Redis failure                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login / OTP / signup / password reset / MFA verify limiters | **Fail closed** — reject with `429`. Better to be briefly unavailable than to permit unlimited credential stuffing                                                        |
| Idempotency records                                         | **Fail closed** — reject unsafe writes with `IDEMPOTENCY_UNAVAILABLE`, because a double-charge-equivalent (double post, double follow notification) is worse than a retry |
| Read-budget / scraping limiters                             | Fail open, log, alert                                                                                                                                                     |
| Profile, relationship, feed, count, trust-level caches      | Fail open — query PostgreSQL                                                                                                                                              |
| Block lookups                                               | Fail open to PostgreSQL, and the cache TTL is only 5 s so a stale block is bounded to 5 s                                                                                 |

### Additional rules

- **Every key has a TTL.** A key without one is a memory leak. `CacheKeyTtlTest` asserts that
  every `CachePort` call site passes a non-null TTL.
- Keys are namespaced `nexora:{schemaVersion}:{domain}:{scope}` and built by typed factories, never
  string-concatenated at the call site. This is what prevents the feed-cache-collision class of bug
  (`THREAT_MODEL.md` T-28).
- The viewer id is always part of any key holding privacy-filtered content.
- `maxmemory-policy allkeys-lru`. If eviction hurts correctness anywhere, that call site is the bug.
- Distributed locks use Redis only for **advisory** coordination (e.g. "one fan-out worker per
  author at a time"). Anything requiring mutual exclusion for correctness uses PostgreSQL row locks
  or `FOR UPDATE SKIP LOCKED` — see the moderation case-claim SQL.

## Alternatives considered

| Alternative                         | Why rejected                                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Redis as primary for feeds/counters | Turns eviction and failover into data loss. Sorted-set timelines are attractive but we would then need a durable rebuild path anyway, which is what `feed_timeline_entry` already is |
| In-process cache only (Caffeine)    | No cross-pod coherence; a profile update would take a full TTL to appear on other pods; no shared rate limiting, which makes limits per-pod and therefore N× looser                  |
| Both (near-cache + Redis)           | Reasonable eventually for the hottest read-only projections; deferred because two invalidation layers is two chances to be wrong. Revisit with measured Redis round-trip cost        |
| Memcached                           | No sorted sets, no pub/sub, no Lua. We use all three                                                                                                                                 |

## Consequences

**Positive.** A Redis incident is a latency incident. Restores and failovers are boring. Load tests
run meaningfully with Redis disabled, and we do exactly that in CI (`RedisDownDegradationTest`
brings the container down mid-suite and asserts core flows still work).

**Negative.** Some operations do double work on a cache miss. Presence and rate limits have
accepted, documented degradation. Fail-closed limiters mean a Redis outage makes login unavailable
— we consider that the correct trade and it is stated in the runbook.

## Revisit when

Cache-miss cost on the profile or relationship path becomes a measurable share of p95, at which
point a short-TTL in-process near-cache in front of Redis is the next step — with a documented
invalidation story, not before.
