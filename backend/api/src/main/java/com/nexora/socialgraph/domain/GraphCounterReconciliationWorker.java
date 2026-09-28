package com.nexora.socialgraph.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.socialgraph.infrastructure.GraphCounterStore;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Detects drift between {@code socialgraph_counter} and the follow and friendship edges it summarises.
 *
 * <h2>Reports; does not silently repair</h2>
 * The counters are adjusted in the same transaction as the edge ({@code GraphCounterStore}), so disagreement is not
 * lag — it means something broke: a write path that forgot to count, a manual data fix, an old instance serving
 * writes during a rolling deploy of V1053. A worker that quietly corrected every row each hour would destroy the only
 * evidence of the cause, and a counter that is repaired hourly looks identical to one that was never broken. So each
 * finding is logged at error (bounded per pass), counted in {@code nexora_graph_counter_reconciliation_total
 * {outcome="drifted"}}, and written once to {@code socialgraph_counter_drift} with {@code corrected_at} null — the
 * same stance as {@code ReactionCounterReconciliationWorker}.
 *
 * <h2>The repair path needs no admin route</h2>
 * Two operator actions, both documented in V1053:
 * <ol>
 *   <li>set {@code NEXORA_GRAPH_COUNTER_REPAIR=true} for one reconciliation cycle: each pass then repairs exactly the
 *       accounts it has just reported, recounting from the edges under a row lock and stamping
 *       {@code corrected_at} on their findings — so the drift is still reported, and the record says when it was
 *       fixed. Turn it off again afterwards;</li>
 *   <li>or run the per-account recompute statement from V1053's header as the migration owner.</li>
 * </ol>
 *
 * <h2>A rolling slice</h2>
 * {@link #ACCOUNTS_PER_PASS} accounts per pass, keyset by user id, resuming where the previous pass stopped and
 * wrapping at the end, so the whole graph is covered over many passes without any pass being unbounded. The cursor
 * is in memory; losing it on restart re-scans from the start, which is harmless.
 */
@Component
@ConditionalOnProperty(name = "nexora.socialgraph.counter-reconciliation.enabled", matchIfMissing = true)
public class GraphCounterReconciliationWorker {

    private static final Logger log = LoggerFactory.getLogger(GraphCounterReconciliationWorker.class);

    /** Each account is four indexed counts in one statement; 200 keeps a pass well under a second. */
    static final int ACCOUNTS_PER_PASS = 200;

    /** Bounds the prose if a write-path bug has skewed everything; the metric keeps the true magnitude. */
    private static final int MAX_LOGGED_PER_PASS = 20;

    private final GraphCounterStore counters;
    /**
     * An explicit template, not {@code @Transactional} on the scheduled method: {@code @Scheduled} calls the bean
     * directly, so the annotation would be inert ({@code TransactionBoundaryArchTest}). Read-write, because findings
     * are recorded.
     */
    private final TransactionTemplate passTransaction;
    private final ObjectProvider<MeterRegistry> meters;
    private final boolean repair;

    private volatile UUID cursor;

    public GraphCounterReconciliationWorker(GraphCounterStore counters,
                                            PlatformTransactionManager transactions,
                                            ObjectProvider<MeterRegistry> meters,
                                            @Value("${nexora.socialgraph.counter-reconciliation.repair:false}")
                                            boolean repair) {
        this.counters = counters;
        this.passTransaction = new TransactionTemplate(transactions);
        this.meters = meters;
        this.repair = repair;
        if (repair) {
            log.warn("Graph counter reconciliation is in REPAIR mode: reported drift will be corrected. "
                     + "Turn nexora.socialgraph.counter-reconciliation.repair off once the findings are fixed.");
        }
    }

    @Scheduled(fixedDelayString = "${nexora.socialgraph.counter-reconciliation.interval-ms:3600000}",
            initialDelayString = "${nexora.socialgraph.counter-reconciliation.initial-delay-ms:240000}")
    public void reconcile() {
        try {
            passTransaction.executeWithoutResult(status -> runPass());
        } catch (RuntimeException e) {
            // A failed check is not a failed product. The cursor is unchanged, so the slice is re-examined.
            log.warn("Graph counter reconciliation pass failed", e);
            count("error", 1);
        }
    }

    /** One pass. Package-private so a test can drive it without the scheduler. */
    PassResult runPass() {
        List<GraphCounterStore.Check> slice = counters.slice(cursor, ACCOUNTS_PER_PASS);
        if (slice.isEmpty()) {
            cursor = null;
            return new PassResult(0, List.of(), 0);
        }

        List<UUID> drifted = new ArrayList<>();
        int repaired = 0;
        for (GraphCounterStore.Check check : slice) {
            if (!check.drifted()) {
                continue;
            }
            drifted.add(check.userId());
            record(check, "follower_count", check.stored().followers(), check.actual().followers());
            record(check, "following_count", check.stored().following(), check.actual().following());
            record(check, "friend_count", check.stored().friends(), check.actual().friends());
            if (drifted.size() <= MAX_LOGGED_PER_PASS) {
                log.error("Graph counter drift for account {}: stored {} (row {}), edges say {}. {}",
                        check.userId(), check.stored(), check.hasRow() ? "present" : "MISSING", check.actual(),
                        repair ? "Repairing (repair mode is on)."
                               : "Not repaired — see GraphCounterReconciliationWorker for the repair path.");
            }
            if (repair) {
                counters.repair(check.userId());
                repaired++;
            }
        }

        cursor = slice.size() < ACCOUNTS_PER_PASS ? null : slice.get(slice.size() - 1).userId();
        count("checked", slice.size());
        if (!drifted.isEmpty()) {
            count("drifted", drifted.size());
        }
        if (repaired > 0) {
            count("repaired", repaired);
        }
        return new PassResult(slice.size(), List.copyOf(drifted), repaired);
    }

    private void record(GraphCounterStore.Check check, String counter, int stored, int actual) {
        if (stored != actual) {
            counters.recordDrift(Uuid7.generate(), check.userId(), counter, stored, actual);
        }
    }

    private void count(String outcome, int amount) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora_graph_counter_reconciliation_total", "outcome", outcome).increment(amount);
        }
    }

    /** What one pass saw. */
    record PassResult(int checked, List<UUID> drifted, int repaired) {
    }
}
