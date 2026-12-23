package com.nexora.moderation.domain;

import com.nexora.platform.id.Uuid7;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;

/**
 * Deletes moderation rows that have passed the horizons in {@code PRIVACY_MODEL.md} §7.
 *
 * <p>Reports three years after case closure, strikes three years after expiry, appeals and decided
 * cases five years after the decision. Child-safety, legal-order and law-enforcement records are
 * never selected. A deleted account's rows are also held until five years after the tombstone, which
 * is the period the deletion notice states.
 *
 * <p>The delete is {@code nexora_purge_expired_moderation}, because the application role cannot
 * {@code DELETE} from {@code moderation_decision}. Idempotent: a second pass deletes nothing.
 */
@Component
@ConditionalOnProperty(name = "nexora.moderation.retention.enabled", matchIfMissing = true)
public class ModerationRetentionWorker {

    private static final Logger log = LoggerFactory.getLogger(ModerationRetentionWorker.class);

    static final int BATCH = 200;
    static final int MAX_BATCHES = 20;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public ModerationRetentionWorker(JdbcTemplate jdbc,
                                     PlatformTransactionManager transactions,
                                     Clock clock,
                                     ObjectProvider<MeterRegistry> meters) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.meters = meters;
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Scheduled(fixedDelayString = "${nexora.moderation.retention.interval-ms:86400000}",
            initialDelayString = "${nexora.moderation.retention.initial-delay-ms:180000}")
    public void purgeExpired() {
        Instant started = clock.instant();
        int deleted = 0;
        try {
            for (int i = 0; i < MAX_BATCHES; i++) {
                Integer batch = transaction.execute(status ->
                        jdbc.queryForObject("SELECT nexora_purge_expired_moderation(?)", Integer.class, BATCH));
                int n = batch == null ? 0 : batch;
                deleted += n;
                if (n < BATCH) {
                    break;
                }
            }
            if (deleted > 0) {
                int removed = deleted;
                transaction.executeWithoutResult(status -> audit(started, removed));
                log.info("Moderation retention deleted {} row(s)", deleted);
                count(deleted);
            }
        } catch (RuntimeException e) {
            log.error("Moderation retention pass failed", e);
        }
    }

    private void audit(Instant started, int deleted) {
        jdbc.update("""
                INSERT INTO moderation_retention_audit
                    (id, job_name, started_at, finished_at, rows_deleted, detail)
                VALUES (?, 'ModerationRetentionWorker', ?, ?, ?, '{"reports":"3 years","cases":"5 years"}'::jsonb)
                """,
                Uuid7.generate(), Timestamp.from(started), Timestamp.from(clock.instant()), deleted);
    }

    private void count(int deleted) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.moderation.retention.deleted").increment(deleted);
        }
    }
}
