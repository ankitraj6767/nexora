# ADR 0002 — PostgreSQL 16 as the single primary datastore

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Database Architect, Staff Backend Engineer

## Context

A social platform has a transactional core (accounts, credentials, the social graph, privacy
settings, moderation records) where correctness is non-negotiable, and a set of derived,
high-volume surfaces (timelines, counters, search, analytics) where eventual consistency is fine.

The temptation is to pick a specialised store per surface immediately: Cassandra for timelines,
Neo4j for the graph, Elasticsearch for search, ClickHouse for analytics, Redis for counters.

## Decision

**One PostgreSQL 16 cluster is the source of truth for everything.** Specialised stores are added
only behind a port, and only with a measured trigger from `SCALING_STRATEGY.md` §7.

Specific choices inside PostgreSQL:

| Need                | Mechanism                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary keys        | UUIDv7 generated in the application (`platform.id.Uuid7`)                                                                                                                   |
| Variable-shape data | `jsonb` for privacy settings, feature-flag rules, analytics properties, audit before/after state — with generated columns for anything used in a predicate                  |
| Search              | `tsvector` generated columns + `pg_trgm` GIN for typo tolerance and prefix autocomplete                                                                                     |
| Time-series volume  | Declarative `RANGE` partitioning on `analytics_event` and `notifications_notification`; `HASH` on `messaging_message`                                                       |
| Counter hot rows    | Sharded counters (`reactions_counter_shard`, 16 shards per target) summed on read and cached                                                                                |
| Graph queries       | Covering indexes on `socialgraph_follow (follower_id, followee_id)` and the reverse; `FRIENDS_OF_FRIENDS` answered with a `LIMIT 1` existence check rather than a traversal |
| Append-only audit   | Grant restriction + `BEFORE UPDATE OR DELETE` trigger + hash chain                                                                                                          |

## Alternatives considered

| Alternative                          | Why rejected                                                                                                                                                                                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MySQL 8                              | Comparable, but weaker `jsonb` ergonomics, no equivalent of `pg_trgm`/FTS quality, and partial/expression indexes are less capable. No decisive advantage                                                                                                                              |
| MongoDB as primary                   | Our core is relational — a friendship is inherently a relation. Multi-document transactions exist but the modelling pressure pushes toward denormalisation exactly where we need consistency (privacy, moderation, credentials)                                                        |
| Cassandra for timelines from day one | Correct at very large scale, wrong at ours: no joins for hydration, no transactions for the write-plus-outbox pattern, and an operational burden before any measured need. `feed_timeline_entry` in PostgreSQL, pruned to 800 rows/user, handles our first several orders of magnitude |
| Neo4j for the social graph           | Our graph queries are one and two hops (`is follower`, `is friend`, `has a mutual friend`). Those are index lookups. A graph database earns its place at 4+ hops and path finding, which we do not do                                                                                  |
| Polyglot from day one                | Five stores means five backup strategies, five failure modes, five security reviews, and five sources of truth to reconcile — with a team that has not yet operated one                                                                                                                |

## Consequences

**Positive.** One backup and restore procedure, one PITR story, one security posture, one set of
transactional guarantees. `save(aggregate) + outbox.append(event)` in a single transaction is
possible, which is the foundation of our event correctness. Any developer can reason about the
whole data model.

**Negative.** PostgreSQL becomes the shared fate of the platform, so we invest heavily in Multi-AZ,
PITR, tested restores, statement timeouts, connection pooling, and slow-query alerting. Full-text
search quality is good-not-great and will need OpenSearch eventually. Analytics aggregation will
eventually want a columnar store.

**Neutral.** `SearchPort` and `DomainEventPublisher` already exist as ports, so the two most likely
additions (OpenSearch, Kafka) are configuration switches with a dual-run migration path.

## Revisit when

Triggers in `SCALING_STRATEGY.md` §7 fire: FTS p95 > 400 ms (add OpenSearch), a table above
300 GiB (partition), analytics aggregation dominating primary CPU (add a columnar store).
