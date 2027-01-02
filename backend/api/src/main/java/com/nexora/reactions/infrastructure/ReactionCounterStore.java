package com.nexora.reactions.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The 16-way sharded reaction counters.
 *
 * <h2>Why sharded at all</h2>
 * A single counter row per post serialises every writer on that row. On a viral post taking thousands of
 * reactions per second, every transaction queues behind the same row lock and throughput collapses to
 * whatever one row can sustain while the rest of the database sits idle. Sixteen shards keyed by
 * {@code actor_id % 16} spread that contention sixteen ways for the cost of a {@code SUM} on read.
 *
 * <h2>Why {@code actor_id % 16} and not random</h2>
 * A random shard would spread writes equally well and would make one thing impossible: an actor's own
 * increment and decrement must land on the same shard, or removing a reaction could drive one shard negative
 * while another stays high. Keying on the actor makes each actor's arithmetic self-consistent, so the
 * {@code count >= 0} check constraint holds per shard rather than only in aggregate.
 *
 * <h2>Why JDBC and not a JPA entity</h2>
 * A shard row is a counter: never loaded, only upserted and summed. Mapping it to an entity would invite
 * exactly the read-modify-write that the sharding exists to avoid, and the {@code ON CONFLICT} upsert has no
 * JPA equivalent — a "find then insert or update" would reintroduce the race the upsert removes.
 *
 * <p>An earlier version tried to express this as {@code Repository<Object, Long>} to reuse Spring Data's
 * {@code @Query} plumbing. Spring Data cannot build a repository for a non-entity domain type, so the
 * application refused to start — which was the right answer to a wrong idea.
 *
 * <p>{@code JdbcTemplate} shares the {@code DataSource} with JPA and therefore joins the surrounding
 * {@code @Transactional} boundary. There is no interleaving hazard because nothing else writes this table.
 *
 * <h2>Why {@code Store} and not {@code Repository}</h2>
 * It was called {@code ReactionCounterRepository} and that broke {@code LayerArchTest.repositoriesAreInterfaces},
 * whose rule is that a {@code *Repository} is an interface implemented by Spring Data — because a hand-written
 * one is where a second copy of a query appears without the visibility predicates the real one carries.
 *
 * <p>The rule is right and this class is also right; the name was the thing that was wrong. Everything here is
 * an upsert or a {@code SUM} over a counter table with no visibility predicate to lose, which is a different
 * kind of object from {@code PostRepository}. {@code Store} is already the codebase's word for it —
 * {@code NotificationGroupStore}, {@code AnalyticsMetricStore}, {@code FlagStore} and {@code ConsentLedgerStore}
 * are all {@code JdbcTemplate} classes for the same reason — so this is joining an existing convention rather
 * than inventing an exemption.
 */
@Repository
public class ReactionCounterStore {

    /** How many shards. Changing this needs a migration to redistribute existing counts. */
    public static final int SHARD_COUNT = 16;

    private final JdbcTemplate jdbc;

    public ReactionCounterStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * The shard an actor's writes land on.
     *
     * <p>{@code Math.floorMod} rather than {@code %}: {@code UUID.hashCode()} is frequently negative and
     * {@code -3 % 16} is {@code -3} in Java, which would violate the {@code shard >= 0} check constraint for
     * roughly half of all actors.
     */
    public static short shardFor(UUID actorId) {
        return (short) Math.floorMod(actorId.hashCode(), SHARD_COUNT);
    }

    /**
     * Applies a delta to one shard.
     *
     * <p>An upsert, so the first reaction of a given type on a given target needs no separate insert and
     * cannot race a concurrent one. {@code GREATEST(0, …)} keeps the check constraint satisfied even if a
     * decrement arrives without its matching increment — which can happen after a manual data repair, and
     * should degrade a count rather than take the write path down.
     */
    public void applyDelta(String targetType, UUID targetId, String reactionType, short shard, int delta) {
        jdbc.update("""
                INSERT INTO reactions_counter_shard (target_type, target_id, reaction_type, shard, count)
                VALUES (?, ?, ?, ?, GREATEST(0, ?))
                ON CONFLICT (target_type, target_id, reaction_type, shard) DO UPDATE
                   SET count = GREATEST(0, reactions_counter_shard.count + ?)
                """, targetType, targetId, reactionType, shard, delta, delta);
    }

    /**
     * Totals per reaction type for one target, highest first.
     *
     * <p>Only types with a non-zero total. A type that has been fully un-reacted should disappear from the
     * breakdown rather than appear as zero, because a client renders the keys it is given.
     */
    public Map<String, Long> breakdown(String targetType, UUID targetId) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT reaction_type, SUM(count) AS total
                  FROM reactions_counter_shard
                 WHERE target_type = ? AND target_id = ?
                 GROUP BY reaction_type
                HAVING SUM(count) > 0
                 ORDER BY total DESC, reaction_type
                """, targetType, targetId);

        Map<String, Long> totals = new LinkedHashMap<>(rows.size());
        for (Map<String, Object> row : rows) {
            totals.put((String) row.get("reaction_type"),
                    ((Number) row.get("total")).longValue());
        }
        return totals;
    }

    /**
     * Current own reaction and positive shard totals from one database statement.
     *
     * <p>The ordinary GET must not mix an own edge captured before a concurrent type switch with the
     * breakdown captured after it. Preserve the same sorted, non-zero aggregate and use the unique own-edge
     * scalar; the left join retains a row even for an empty breakdown. A null viewer has no own edge.
     */
    public StateSnapshot stateSnapshot(String targetType, UUID targetId, UUID viewerId) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT counts.reaction_type, counts.total, own.own_reaction
                  FROM (SELECT (SELECT reaction_type FROM reactions_reaction
                                 WHERE target_type = ? AND target_id = ? AND actor_id = ?) AS own_reaction) own
                  LEFT JOIN (SELECT reaction_type, SUM(count) AS total
                               FROM reactions_counter_shard
                              WHERE target_type = ? AND target_id = ?
                              GROUP BY reaction_type
                             HAVING SUM(count) > 0) counts ON TRUE
                 ORDER BY counts.total DESC, counts.reaction_type
                """, targetType, targetId, viewerId, targetType, targetId);
        Map<String, Long> totals = new LinkedHashMap<>(rows.size());
        for (Map<String, Object> row : rows) {
            if (row.get("reaction_type") != null) {
                totals.put((String) row.get("reaction_type"), ((Number) row.get("total")).longValue());
            }
        }
        return new StateSnapshot(totals, (String) rows.getFirst().get("own_reaction"));
    }

    public record StateSnapshot(Map<String, Long> breakdown, String ownReaction) {
    }

    /** The single total across every reaction type. */
    public long total(String targetType, UUID targetId) {
        Long total = jdbc.queryForObject("""
                SELECT COALESCE(SUM(count), 0)
                  FROM reactions_counter_shard
                 WHERE target_type = ? AND target_id = ?
                """, Long.class, targetType, targetId);
        return total == null ? 0L : total;
    }

    /** Clears every shard for a target. Used when the target itself is hard-deleted. */
    public void clearTarget(String targetType, UUID targetId) {
        jdbc.update("DELETE FROM reactions_counter_shard WHERE target_type = ? AND target_id = ?",
                targetType, targetId);
    }

    // Reconciliation lives in ReactionCounterReconciliationWorker, and it DETECTS rather than repairs.
    //
    // The history is worth keeping, because it is the reason that worker is written the way it is. A draft
    // rebuilt the shards with a SQL expression, `abs(hashtext(actor_id::text)) % 16`. That is not the same
    // function as `shardFor` above, so it would have redistributed every count onto different shards than the
    // write path uses. The totals would still have summed correctly, which is exactly what made it dangerous:
    // nothing would look wrong until a later decrement from Java hit a shard that had never been incremented,
    // silently clamped at zero by GREATEST(0, …), and the count drifted down.
    //
    // So the worker reads the reaction rows and buckets them with `shardFor` in application code, and it
    // compares per shard as well as per total — a per-total check alone would pass on exactly the wrongly
    // bucketed data that draft would have produced.
    //
    // It reports and does not fix. These counters are written in the same transaction as the reaction row, so
    // disagreement means something broke rather than something lagged, and a worker that quietly corrected the
    // symptom every hour would destroy the only evidence of the cause.
}
