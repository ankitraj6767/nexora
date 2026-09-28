package com.nexora.platform.crypto;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;

/**
 * Re-seals every {@link SealedColumn} value with the active data-encryption key.
 *
 * <p>The second half of a key rotation (RB-31): switching {@code nexora.secrets.active-key-id} changes what new
 * values are sealed with, and this moves the stored ones across so the previous key can eventually be retired.
 *
 * <ul>
 *   <li><b>Off unless asked for.</b> {@code nexora.secrets.reencryption.enabled=true}; it is run for the duration
 *       of a rotation and switched off again.</li>
 *   <li><b>Idempotent.</b> A row already on the active key is skipped from its header alone, so a pass over a
 *       converted table decrypts nothing, and running it on several instances at once is safe — the write is a
 *       compare-and-swap on the old ciphertext.</li>
 *   <li><b>Batched and keyset-paged.</b> {@value #BATCH} rows per transaction, paged by the column's id.</li>
 *   <li><b>A row it cannot open is left alone and counted,</b> never rewritten: an unknown key id means a key is
 *       missing from configuration, and the fix is restoring it.</li>
 * </ul>
 */
@Component
@ConditionalOnProperty(name = "nexora.secrets.reencryption.enabled", havingValue = "true")
public class SecretReencryptionWorker {

    private static final Logger log = LoggerFactory.getLogger(SecretReencryptionWorker.class);

    static final int BATCH = 200;

    private final SecretBox box;
    private final List<SealedColumn> columns;
    private final SealedRowStore store;
    private final TransactionOperations batchTransaction;
    private final MeterRegistry meters;

    @Autowired
    public SecretReencryptionWorker(SecretBox box, ObjectProvider<SealedColumn> columns, JdbcTemplate jdbc,
                                    PlatformTransactionManager transactions, ObjectProvider<MeterRegistry> meters) {
        this(box, columns.orderedStream().toList(), new SealedRowStore.Jdbc(jdbc), requiresNew(transactions),
                meters.getIfAvailable(SimpleMeterRegistry::new));
    }

    SecretReencryptionWorker(SecretBox box, List<SealedColumn> columns, SealedRowStore store,
                             TransactionOperations batchTransaction, MeterRegistry meters) {
        this.box = box;
        this.columns = List.copyOf(columns);
        this.store = store;
        this.batchTransaction = batchTransaction;
        this.meters = meters;
    }

    @Scheduled(fixedDelayString = "${nexora.secrets.reencryption.interval:PT10M}",
            initialDelayString = "${nexora.secrets.reencryption.initial-delay:PT1M}")
    public void scheduledPass() {
        try {
            Result result = runPass();
            if (result.resealed() > 0 || result.failed() > 0) {
                log.info("Secret re-encryption pass to key '{}': {}", box.activeKeyId(), result);
            }
        } catch (RuntimeException e) {
            log.warn("Secret re-encryption pass failed; retried next interval", e);
            count("error", 1);
        }
    }

    /** One sweep of every registered column. */
    public Result runPass() {
        Result total = Result.ZERO;
        for (SealedColumn column : columns) {
            Object after = null;
            while (true) {
                Object cursor = after;
                Batch batch = batchTransaction.execute(status -> reseal(column, cursor));
                if (batch == null || batch.scanned() == 0) {
                    break;
                }
                total = total.plus(batch.result());
                after = batch.lastId();
                if (batch.scanned() < BATCH) {
                    break;
                }
            }
        }
        count("resealed", total.resealed());
        count("failed", total.failed());
        return total;
    }

    private Batch reseal(SealedColumn column, Object after) {
        List<SealedRowStore.Row> rows = store.page(column, after, BATCH);
        long resealed = 0;
        long current = 0;
        long failed = 0;
        long raced = 0;
        for (SealedRowStore.Row row : rows) {
            try {
                if (box.isSealedWithActiveKey(row.value())) {
                    current++;
                    continue;
                }
                if (store.replace(column, row.id(), row.value(), box.reseal(row.value()))) {
                    resealed++;
                } else {
                    raced++;
                }
            } catch (RuntimeException e) {
                // The id and the reason, never the value.
                log.error("Cannot re-seal {} row {}: {}", column, row.id(), e.getMessage());
                failed++;
            }
        }
        Object last = rows.isEmpty() ? after : rows.getLast().id();
        return new Batch(rows.size(), last, new Result(rows.size(), resealed, current, failed, raced));
    }

    private void count(String outcome, long amount) {
        if (amount > 0) {
            meters.counter("nexora_secret_reencryption_total", "outcome", outcome).increment(amount);
        }
    }

    private static TransactionOperations requiresNew(PlatformTransactionManager transactions) {
        TransactionTemplate template = new TransactionTemplate(transactions);
        template.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        return template;
    }

    private record Batch(int scanned, Object lastId, Result result) {
    }

    /**
     * @param alreadyCurrent rows already on the active key
     * @param raced          rows changed underneath the pass (a re-enrolment); already sealed with the active key
     */
    public record Result(long scanned, long resealed, long alreadyCurrent, long failed, long raced) {

        static final Result ZERO = new Result(0, 0, 0, 0, 0);

        Result plus(Result other) {
            return new Result(scanned + other.scanned, resealed + other.resealed,
                    alreadyCurrent + other.alreadyCurrent, failed + other.failed, raced + other.raced);
        }
    }
}
