package com.nexora.privacy.domain;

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
 * Deletes consent records that have passed the horizon in {@code PRIVACY_MODEL.md} §7.
 *
 * <p>Five years after withdrawal, and five years after account deletion for the ledger the erasure saga
 * retained. The delete itself is {@code nexora_purge_expired_consent}: the application role cannot
 * {@code DELETE} from {@code privacy_consent_record}.
 *
 * <p>Idempotent. A second pass over an already-swept ledger deletes nothing. Each pass that removes rows
 * writes an append-only audit row with the count and no consent values.
 */
@Component
@ConditionalOnProperty(name = "nexora.privacy.consent-retention.enabled", matchIfMissing = true)
public class ConsentRetentionWorker {

    private static final Logger log = LoggerFactory.getLogger(ConsentRetentionWorker.class);

    static final int BATCH = 200;
    static final int MAX_BATCHES = 20;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public ConsentRetentionWorker(JdbcTemplate jdbc,
                                  PlatformTransactionManager transactions,
                                  Clock clock,
                                  ObjectProvider<MeterRegistry> meters) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.meters = meters;
        this.transaction = new TransactionTemplate(transactions);
        this.transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Scheduled(fixedDelayString = "${nexora.privacy.consent-retention.interval-ms:86400000}",
            initialDelayString = "${nexora.privacy.consent-retention.initial-delay-ms:120000}")
    public void purgeExpired() {
        Instant started = clock.instant();
        int deleted = 0;
        try {
            for (int i = 0; i < MAX_BATCHES; i++) {
                Integer batch = transaction.execute(status ->
                        jdbc.queryForObject("SELECT nexora_purge_expired_consent(?)", Integer.class, BATCH));
                int n = batch == null ? 0 : batch;
                deleted += n;
                if (n < BATCH) {
                    break;
                }
            }
            if (deleted > 0) {
                int removed = deleted;
                transaction.executeWithoutResult(status -> audit(started, removed));
                log.info("Consent retention deleted {} record(s)", deleted);
                count(deleted);
            }
        } catch (RuntimeException e) {
            log.error("Consent retention pass failed", e);
        }
    }

    private void audit(Instant started, int deleted) {
        jdbc.update("""
                INSERT INTO privacy_retention_audit
                    (id, job_name, started_at, finished_at, rows_deleted, detail)
                VALUES (?, 'ConsentRetentionWorker', ?, ?, ?, '{"horizon":"5 years"}'::jsonb)
                """,
                Uuid7.generate(), Timestamp.from(started), Timestamp.from(clock.instant()), deleted);
    }

    private void count(int deleted) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.privacy.consent.retention.deleted").increment(deleted);
        }
    }
}
