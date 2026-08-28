# ADR 0005 — Hybrid feed fan-out with a configurable threshold

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Distributed Systems Architect, Staff Backend Engineer

## Context

Two classic feed strategies, each with a failure mode we would actually hit:

- **Fan-out on write** — insert a timeline row per follower when a post is created. Reads become a
  single indexed scan. But an account with 2 M followers generates 2 M writes per post, which is a
  self-inflicted outage.
- **Fan-out on read** — query the union of everyone you follow at read time. Writes are free. But a
  user following 2 000 accounts makes the read a wide, unbounded query on the hottest path.

Neither works alone. The distribution of follower counts is a power law, so the right answer is
different for different authors.

## Decision

**Hybrid, chosen per author by follower count, with the threshold in configuration.**

```
PostCreated (from the outbox, never inside the request transaction)
    │
    ├─ followerCount <= nexora.feed.fanout-threshold   (default 10 000)
    │     FeedFanoutWorker inserts feed_timeline_entry in batches of 1 000,
    │     excluding blocks, mutes, and audience misses at write time
    │
    └─ followerCount >  threshold
          No fan-out. The author is recorded in feed_pull_author for each follower.
          HOME read merges:
            (a) the viewer's materialised timeline (indexed scan), and
            (b) a bounded query over the viewer's pull-authors:
                posts_post WHERE author_id = ANY(:pullAuthors)
                            AND created_at > :cursor
                       ORDER BY created_at DESC LIMIT 50
          then re-ranks the merged set.
```

Supporting rules:

- The threshold is `nexora.feed.fanout-threshold`, hot-reloadable, and **per-author overridable** so
  a specific account can be pinned to pull without a deploy.
- Fan-out is always asynchronous. The post-creation transaction only appends `PostCreated`.
- Timelines are pruned to the most recent **800 entries per user** by a reaper. Nobody scrolls past
  that, and an unbounded timeline table is a slow-motion outage.
- Backfill on a new follow: `FollowCreated` triggers insertion of the followee's recent posts into
  the follower's timeline (bounded to 50), so a new follow is not an empty feed.
- A viewer's pull-author list is capped (default 200, the accounts they follow with the highest
  follower counts). Beyond that, the tail is served from the materialised timeline only. This bounds
  the read query regardless of how many accounts someone follows.

## Alternatives considered

| Alternative                            | Why rejected                                                                                                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure fan-out on write                  | 2 M-row write amplification per celebrity post; timeline table growth is `posts × followers`                                                                                                                               |
| Pure fan-out on read                   | Unbounded `IN` query on the hottest path; latency grows with following count; no place to cache a ranked page                                                                                                              |
| Redis sorted sets as the timeline      | Attractive and fast, but then the timeline is only in a cache and needs a durable rebuild path — which is `feed_timeline_entry`. We would have built both. Redis caches the _ranked page_, which is the part worth caching |
| Precompute a ranked feed on a schedule | Stale for the fast-moving case, wasteful for inactive users, and it removes the ability to react to a block or a mute immediately                                                                                          |
| Kafka-based fan-out from day one       | The mechanism is identical; the transport is deferred until outbox drain lag justifies it (`SCALING_STRATEGY.md` §7)                                                                                                       |

## Consequences

**Positive.** Bounded write amplification and bounded read cost, both tunable without a deploy.
Post creation stays fast regardless of the author's follower count. Ranking operates on a merged
candidate set, so the algorithm is independent of the storage strategy.

**Negative.** Two code paths in the read merge, which is genuinely more complex — mitigated by
`FeedMergeTest` covering only-materialised, only-pull, and mixed cases with overlapping cursors.
Timeline pruning means very old posts are not reachable through the home feed (they are reachable on
the author's profile, which is where people look for them). Write-time filtering of blocks and mutes
means a _later_ block requires a purge job for already-materialised rows; `UserBlocked` triggers it,
and the read path re-checks anyway, so a lag is invisible.

**Neutral.** `FeedRanker` is an interface with heuristic, chronological, and (later) model
implementations, selected by a feature flag. The fan-out strategy does not constrain the ranker.

## Revisit when

Fan-out lag p95 exceeds 60 s from `PostCreated` to timeline row with the worker pool at its ceiling
(then: Kafka, then a lower threshold), or the merge read exceeds 40 % of feed p95 (then: raise the
threshold so more authors are materialised).
