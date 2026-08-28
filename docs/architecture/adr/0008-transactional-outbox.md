# ADR 0008 — Transactional outbox, in-process events first, Kafka later

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Distributed Systems Architect, Staff Backend Engineer

## Context

A post creation must do several things: persist the post, fan out to timelines, index for search,
notify mentioned users, record analytics, and run moderation heuristics. Only the first belongs in
the request.

The naive approach — save, commit, then publish — has a real gap: if the process dies between commit
and publish, the post exists and nothing downstream ever happens. The mirror approach — publish then
save — produces events for state that does not exist. Both are silent, and both are the kind of bug
you discover from a user complaint six weeks later.

## Decision

**Transactional outbox, always. Broker choice is a configuration detail.**

```java
@Transactional
public PostView create(Principal author, CreatePostCommand cmd) {
    PostEntity post = repository.save(PostEntity.from(author, cmd));
    outbox.append(new PostCreated(post.id(), author.userId(), post.audience(), ...));
    return projection.of(post, author);
}   // one commit: the post and the intent to publish are atomic
```

```sql
-- OutboxDrainWorker, every 200 ms
SELECT * FROM platform_outbox_event
 WHERE published_at IS NULL
 ORDER BY id
   FOR UPDATE SKIP LOCKED
 LIMIT 100;
-- publish each, then UPDATE ... SET published_at = now()
```

| Phase | Transport                                                       | Selected by                         |
| ----- | --------------------------------------------------------------- | ----------------------------------- |
| 1–6   | Spring `ApplicationEventPublisher`, invoked by the drain worker | `NEXORA_EVENTS_TRANSPORT=inprocess` |
| 7     | Kafka, partitioned by `aggregateId`                             | `NEXORA_EVENTS_TRANSPORT=kafka`     |

The outbox stays in both phases. It is what makes the switch safe: the same rows, the same
at-least-once contract, the same idempotent consumers.

### Consumer contract

| Property    | Mechanism                                                                                                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idempotency | `platform_consumed_event (consumer_name, event_id)` UNIQUE, written in the same transaction as the side effect. A duplicate is a no-op, not an error                                          |
| Retry       | 5 attempts, exponential backoff with jitter (1 s → 2 s → 8 s → 30 s → 120 s)                                                                                                                  |
| Dead letter | `platform_dead_letter_event` with the last error. Any row alerts                                                                                                                              |
| Ordering    | Per `aggregateId` only. Handlers must be commutative across aggregates                                                                                                                        |
| Payload     | Identifiers and immutable facts. **Never** a mutable projection, never PII. A consumer that needs current state reloads by id and re-authorizes — which is precisely what makes a replay safe |
| Versioning  | `schemaVersion` on every envelope; golden JSON fixtures per version in `EventSchemaCompatibilityTest`                                                                                         |

## Alternatives considered

| Alternative                                               | Why rejected                                                                                                                                                                                                                                                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publish after commit, no outbox                           | Loses events on a crash between commit and publish. Silent, unrecoverable, and impossible to audit after the fact                                                                                                                                                 |
| Publish inside the transaction to an external broker      | A distributed transaction in disguise: the broker ack is not part of the DB commit, so you get either lost events or phantom events depending on the ordering                                                                                                     |
| Two-phase commit / XA                                     | Operationally painful, poorly supported by modern brokers, and a availability liability                                                                                                                                                                           |
| Change Data Capture (Debezium on the WAL)                 | Genuinely elegant and removes the outbox table. Rejected for now: it couples our event schema to our table schema, so a column rename becomes a breaking event change, and it needs a Kafka Connect deployment before we need Kafka at all. Reconsider at Phase 7 |
| Kafka from day one                                        | The mechanism above is unchanged; the broker is deferred until outbox drain lag justifies its operational cost. Adding it early would mean operating Kafka to move a few thousand events a day                                                                    |
| Job table instead of an event log ("SendNotificationJob") | Commands couple the producer to the consumer's behaviour and make replay dangerous (a replay re-sends). Facts in the past tense let the consumer decide                                                                                                           |
| Spring `@TransactionalEventListener(AFTER_COMMIT)` alone  | Runs in the same process, so a crash after commit still loses the work, and there is no retry or DLQ                                                                                                                                                              |

## Consequences

**Positive.** No lost events and no phantom events, provably. The outbox table is an audit trail of
intent that we can inspect and replay. Switching to Kafka is a config change with no consumer
rewrite. Consumers can be developed and tested against the in-process bus with the same semantics
they will have on Kafka.

**Negative.** One extra insert per event-producing transaction (measured under 0.4 ms). Up to
~200 ms of publish latency from the polling interval — acceptable for everything we publish, and
the drain interval is configurable. The outbox table needs its own reaper (published rows deleted
after 7 days) and a depth/age alert. At-least-once delivery means every consumer must be idempotent,
which is discipline we have to hold.

**Neutral.** `platform_outbox_event` is partitioned by `created_at` monthly, so cleanup is a
partition drop rather than a mass delete.

## Revisit when

Outbox depth exceeds 100 k at peak or drain lag p95 exceeds 30 s (→ Kafka), or the drain worker
becomes a single-writer bottleneck (→ shard the drain by `aggregateId % N` using the existing
`SKIP LOCKED` pattern).
