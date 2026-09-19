package com.nexora.reactions.domain;

import com.nexora.reactions.infrastructure.ReactionCounterStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Detects drift between the sharded reaction counters and the reactions that actually exist.
 *
 * <h2>What this closes, and what it deliberately does not do</h2>
 * {@code ReactionCounterStore} ended with a comment saying "Reconciliation is deliberately absent", explaining
 * that a draft had been written in SQL with {@code abs(hashtext(actor_id::text)) % 16} — a different function
 * from {@link ReactionCounterStore#shardFor}. That draft would have produced correct totals while placing the
 * counts on shards the write path never touches, so a later decrement from Java would hit a shard that had never
 * been incremented, clamp at zero under {@code GREATEST(0, …)}, and the count would drift <em>down</em> for ever.
 * Nothing would have looked wrong until then.
 *
 * <p>So this bucket by the <b>Java</b> function, reading reaction rows and grouping them in application code.
 * That is the whole reason it is a worker rather than a query.
 *
 * <p>It <b>reports</b> drift and does not repair it, which is the behaviour {@code TODO.md} asks for. The
 * reasoning is that drift here is not expected: the shard write and the content row's own counter are updated in
 * one transaction, so they agree unless something has gone wrong — a crashed transaction, a manual data fix, or a
 * bug in the write path. A worker that silently corrected the symptom would remove the only evidence of the
 * cause, and a counter that is quietly repaired every hour looks identical to one that was never broken.
 *
 * <p>Repair, when it is wanted, should be a deliberate operator action against a named target. That is why the
 * per-target detail is logged rather than only counted.
 *
 * <h2>Scope: a rolling sample, not the whole table</h2>
 * Every reacted target would be every post ever reacted to. Instead this walks a bounded slice per pass, ordered
 * by target id, resuming from where the previous pass stopped — so the whole space is covered over many passes
 * without any single pass being unbounded. A cursor in memory rather than a table: losing it on restart costs a
 * re-scan from the beginning, which is harmless for a read-only check.
 */
@Component
@ConditionalOnProperty(name = "nexora.reactions.reconciliation.enabled", matchIfMissing = true)
public class ReactionCounterReconciliationWorker {

    private static final Logger log =
            LoggerFactory.getLogger(ReactionCounterReconciliationWorker.class);

    /**
     * Targets examined per pass.
     *
     * <p>Each one costs two indexed reads. A hundred keeps a pass well under a second on a large table while
     * still covering a meaningful slice, and the cursor means the bound is on latency per pass rather than on
     * total coverage.
     */
    private static final int TARGETS_PER_PASS = 100;

    /**
     * Per-target discrepancies logged per pass.
     *
     * <p>If a write-path bug has skewed everything, the log line matters once and then becomes noise that buries
     * the next unrelated problem. The counter keeps the true magnitude; this bounds the prose.
     */
    private static final int MAX_LOGGED_PER_PASS = 20;

    private final JdbcTemplate jdbc;
    /**
     * An explicit template rather than {@code @Transactional} on the pass method.
     *
     * <p>{@code @Scheduled} invokes the method on the bean directly, so a self-invoked {@code @Transactional}
     * never passes through the Spring proxy and the annotation is inert — the defect
     * {@code TransactionBoundaryArchTest} exists to catch, and which {@code EventScheduleWorker},
     * {@code StoryExpiryWorker} and {@code TrendingWorker} each shipped with.
     *
     * <p>Read-only, because this worker does not repair.
     */
    private final TransactionTemplate readTransaction;
    private final ObjectProvider<MeterRegistry> meters;

    /** Where the next pass resumes. Null restarts from the lowest target id. */
    private volatile UUID cursor;

    public ReactionCounterReconciliationWorker(JdbcTemplate jdbc,
                                              TransactionTemplate readTransaction,
                                              ObjectProvider<MeterRegistry> meters) {
        this.jdbc = jdbc;
        this.readTransaction = readTransaction;
        this.meters = meters;
    }

    /**
     * One pass.
     *
     * <p>Hourly. Frequent enough that a write-path regression is noticed the same day, infrequent enough that the
     * rolling scan costs nothing measurable.
     */
    @Scheduled(fixedDelayString = "${nexora.reactions.reconciliation.interval-ms:3600000}",
            initialDelayString = "${nexora.reactions.reconciliation.initial-delay-ms:180000}")
    public void reconcile() {
        try {
            readTransaction.executeWithoutResult(status -> runPass());
        } catch (RuntimeException e) {
            // A failed check is not a failed product. Logged at warn and retried next hour; the cursor is
            // unchanged, so the same slice is re-examined rather than skipped.
            log.warn("Reaction counter reconciliation pass failed", e);
            count("error", 1);
        }
    }

    private void runPass() {
        List<UUID> targets = nextTargets();
        if (targets.isEmpty()) {
            // End of the table. Restart from the beginning on the next pass rather than idling for ever.
            if (cursor != null) {
                log.debug("Reaction reconciliation reached the end of the table; restarting next pass");
                cursor = null;
            }
            return;
        }

        int drifted = 0;
        int logged = 0;

        for (UUID targetId : targets) {
            Map<String, Long> expected = expectedPerType(targetId);
            Map<Short, Map<String, Long>> expectedByShard = expectedPerShard(targetId);
            Map<String, Long> stored = storedPerType(targetId);
            Map<Short, Map<String, Long>> storedByShard = storedPerShard(targetId);

            List<String> problems = new ArrayList<>();

            // 1. Totals per reaction type. The number a reader actually sees.
            for (String type : union(expected.keySet(), stored.keySet())) {
                long want = expected.getOrDefault(type, 0L);
                long have = stored.getOrDefault(type, 0L);
                if (want != have) {
                    problems.add("%s total expected=%d stored=%d".formatted(type, want, have));
                }
            }

            // 2. Per-shard placement, which is the check that matters and the one a SQL rebuild would have
            //    passed while being wrong. Two shards can hold counts that sum correctly while sitting on the
            //    wrong shards, and that only becomes visible when a decrement clamps at zero. Comparing per
            //    shard catches it while the totals still look fine.
            for (Short shard : union(expectedByShard.keySet(), storedByShard.keySet())) {
                Map<String, Long> want = expectedByShard.getOrDefault(shard, Map.of());
                Map<String, Long> have = storedByShard.getOrDefault(shard, Map.of());
                for (String type : union(want.keySet(), have.keySet())) {
                    long w = want.getOrDefault(type, 0L);
                    long h = have.getOrDefault(type, 0L);
                    if (w != h) {
                        problems.add("shard %d %s expected=%d stored=%d".formatted(shard, type, w, h));
                    }
                }
            }

            if (problems.isEmpty()) {
                continue;
            }
            drifted++;
            if (logged < MAX_LOGGED_PER_PASS) {
                logged++;
                // Error, not warn. These counters are written in the same transaction as the reaction row, so
                // disagreement means something broke rather than something lagged, and there is no self-healing
                // path that will clear it.
                log.error("Reaction counter drift on target {}: {}. Not repaired — reconciliation reports "
                          + "drift deliberately, so the cause stays visible. Repair is an operator action.",
                        targetId, problems);
            }
        }

        cursor = targets.get(targets.size() - 1);
        count("checked", targets.size());
        if (drifted > 0) {
            count("drifted", drifted);
        }
    }

    // ------------------------------------------------------------------ reads

    /**
     * The next slice of targets that have at least one reaction.
     *
     * <p>Driven from {@code reactions_reaction} rather than from the counter table, deliberately. A target whose
     * shard rows were deleted but whose reactions remain is exactly the drift worth finding, and scanning the
     * counter table would skip it — the check would be blind to the case where the counters are missing
     * entirely.
     */
    private List<UUID> nextTargets() {
        String sql = cursor == null
                ? """
                  SELECT DISTINCT target_id FROM reactions_reaction
                   WHERE target_type = 'POST'
                   ORDER BY target_id
                   LIMIT ?
                  """
                : """
                  SELECT DISTINCT target_id FROM reactions_reaction
                   WHERE target_type = 'POST' AND target_id > ?
                   ORDER BY target_id
                   LIMIT ?
                  """;
        return cursor == null
                ? jdbc.queryForList(sql, UUID.class, TARGETS_PER_PASS)
                : jdbc.queryForList(sql, UUID.class, cursor, TARGETS_PER_PASS);
    }

    /**
     * What the counters should say, bucketed by the <b>Java</b> shard function.
     *
     * <p>The actor ids are read out and {@link ReactionCounterStore#shardFor} is applied in application code.
     * That is the entire point of this class: a SQL {@code GROUP BY} on any hash expression produces a different
     * bucketing from {@code Math.floorMod(UUID.hashCode(), 16)}, and a reconciliation that used one would report
     * drift on healthy data and silence on broken data.
     */
    private Map<Short, Map<String, Long>> expectedPerShard(UUID targetId) {
        Map<Short, Map<String, Long>> byShard = new HashMap<>();
        jdbc.query("""
                SELECT actor_id, reaction_type FROM reactions_reaction
                 WHERE target_type = 'POST' AND target_id = ?
                """,
                rs -> {
                    UUID actorId = rs.getObject("actor_id", UUID.class);
                    String type = rs.getString("reaction_type");
                    short shard = ReactionCounterStore.shardFor(actorId);
                    byShard.computeIfAbsent(shard, key -> new HashMap<>())
                            .merge(type, 1L, Long::sum);
                },
                targetId);
        return byShard;
    }

    private Map<String, Long> expectedPerType(UUID targetId) {
        Map<String, Long> totals = new LinkedHashMap<>();
        expectedPerShard(targetId).values()
                .forEach(perType -> perType.forEach((type, n) -> totals.merge(type, n, Long::sum)));
        return totals;
    }

    private Map<Short, Map<String, Long>> storedPerShard(UUID targetId) {
        Map<Short, Map<String, Long>> byShard = new HashMap<>();
        jdbc.query("""
                SELECT shard, reaction_type, count FROM reactions_counter_shard
                 WHERE target_type = 'POST' AND target_id = ?
                """,
                rs -> {
                    short shard = rs.getShort("shard");
                    long value = rs.getLong("count");
                    if (value == 0) {
                        // A zero row and an absent row mean the same thing. Treating them differently would
                        // report drift every time a reaction was removed.
                        return;
                    }
                    byShard.computeIfAbsent(shard, key -> new HashMap<>())
                            .put(rs.getString("reaction_type"), value);
                },
                targetId);
        return byShard;
    }

    private Map<String, Long> storedPerType(UUID targetId) {
        Map<String, Long> totals = new LinkedHashMap<>();
        storedPerShard(targetId).values()
                .forEach(perType -> perType.forEach((type, n) -> totals.merge(type, n, Long::sum)));
        return totals;
    }

    private static <T> java.util.Set<T> union(java.util.Set<T> a, java.util.Set<T> b) {
        java.util.Set<T> all = new java.util.LinkedHashSet<>(a);
        all.addAll(b);
        return all;
    }

    private void count(String outcome, int amount) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            // The ratio of drifted to checked is the number to alert on. A non-zero drift rate means the write
            // path has a bug, because these counters are written transactionally with the reaction itself.
            registry.counter("nexora_reaction_counter_reconciliation_total", "outcome", outcome)
                    .increment(amount);
        }
    }
}
