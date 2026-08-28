# ADR 0006 — UUIDv7 primary keys, opaque signed cursors, no offsets

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Database Architect, Cybersecurity Architect

## Context

Identifier choice is one of the few decisions that is genuinely hard to reverse: it appears in every
table, every foreign reference, every URL, every cursor, and every client cache. Getting it wrong
forces a migration that touches everything.

Three pressures conflict:

1. **Performance** — random UUIDv4 keys scatter B-tree inserts across the whole index, causing page
   splits and write amplification. `bigserial` is ideal here.
2. **Security** — sequential ids leak volume (`/posts/48213` tells a competitor our post count),
   enable enumeration, and make IDOR probing cheap. Random ids are ideal here.
3. **Distribution** — a future shard split or an offline-created id needs uniqueness without
   coordination. `bigserial` is the worst option here.

## Decision

**UUIDv7 for every primary key**, generated in the application by `com.nexora.platform.id.Uuid7`.

```
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                unix_ts_ms (48 bits)                           |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
| ver(4) |  rand_a (12)  |var(2)|      rand_b (62 bits)          |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

- 48-bit millisecond timestamp prefix → **time-ordered**, so inserts land at the right edge of the
  index. We measured roughly a 3× insert-throughput difference against UUIDv4 on a 10 M-row table.
- 74 bits of randomness → unguessable, and no volume leak.
- Monotonic within a millisecond: the generator tracks the last timestamp and increments `rand_a`
  when called again in the same millisecond, so ids from one process never collide and never go
  backwards.
- Stored as PostgreSQL `uuid` (16 bytes), not `text`.
- Generated in the application, not by the database, so an aggregate has its id before it is saved —
  which is what makes the outbox event and the entity share an id inside one transaction.

**Cursors** are opaque and signed, never offsets:

```
cursor = base64url( HMAC-SHA256(key, payload) ‖ payload )
payload = { sortKey, id, principalId, endpointId, filterHash, issuedAt }
```

Binding the cursor to the principal and endpoint means a cursor issued to one user cannot be
replayed by another or against a different endpoint — the control that makes bulk graph scraping
expensive (`THREAT_MODEL.md` T-15). Cursors expire after 1 hour. Two HMAC keys are accepted during
rotation.

**No offset pagination anywhere on a social surface** (canonical §10.5). There is no `page` or
`offset` parameter in the API. `limit` is capped at 50, defaults to 20.

## Alternatives considered

| Alternative                                             | Why rejected                                                                                                                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bigserial`                                             | Leaks counts and ordering, enables enumeration, and requires a rewrite for any future shard split                                                                           |
| UUIDv4                                                  | Random insert distribution causes index fragmentation and write amplification; no natural sort                                                                              |
| ULID (Crockford base32 text)                            | Same ordering benefits, but stored as text it is 26 bytes and loses PostgreSQL's native `uuid` type and its index efficiency. UUIDv7 is ULID's ordering with `uuid` storage |
| Snowflake ids (`bigint`)                                | Compact and ordered, but needs worker-id coordination and still leaks approximate volume through the sequence component                                                     |
| Hashids / obfuscated sequential ids                     | Obscurity over a sequential id. Reversible, and the underlying enumeration remains                                                                                          |
| `gen_random_uuid()` in the database                     | UUIDv4 semantics, plus the entity has no id before insert, which breaks the single-transaction outbox pattern                                                               |
| Keyset pagination with a plain `(createdAt, id)` cursor | Correct on performance but replayable across principals; signing it costs one HMAC and closes a real scraping vector                                                        |

## Consequences

**Positive.** No enumeration, no volume leak, index-friendly inserts, shard-ready keys, ids
available before persistence. Cursors are stable under concurrent inserts (no skipped or duplicated
rows the way offsets produce) and are cheap to validate.

**Negative.** 16 bytes per key against 8 for `bigint`, so indexes are larger — an acceptable cost we
measured as roughly 12 % index size on our largest table. URLs are long and not human-memorable;
we mitigate with handles for profiles (`/@ankit`) and slugs for communities. Cursors are opaque, so
debugging needs a decoder — `scripts/decode-cursor.ts` exists for that.

**Neutral.** UUIDv7 is standardised in RFC 9562, so PostgreSQL 18's native `uuidv7()` is a drop-in
replacement for our generator when we upgrade.

## Revisit when

Never for the id type — this is the decision we most want to be stable. Cursor payload may gain
fields additively (the HMAC covers the whole payload, so old cursors keep validating until they
expire).
