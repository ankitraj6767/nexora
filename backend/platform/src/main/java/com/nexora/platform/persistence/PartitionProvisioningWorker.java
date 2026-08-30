package com.nexora.platform.persistence;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;

/**
 * Keeps monthly partitions created ahead of time.
 *
 * <h2>This class was named in a migration comment and did not exist</h2>
 * {@code V1001} defines {@code nexora_ensure_month_partition} and comments it with "Called by
 * PartitionProvisioningWorker". There was no such class, and {@code NexoraWorkersApplication}'s javadoc
 * also listed partition provisioning among the worker process's responsibilities. What actually created
 * partitions was a {@code DO $$} block in each migration, pre-creating the previous month through three
 * ahead — so every partitioned table had partitions until roughly three months after whenever the
 * migration last ran, and then would begin refusing inserts with "no partition of relation found for row".
 *
 * <p>That is a scheduled outage with a fuse measured in months, affecting four tables at once: the outbox
 * (so every domain event stops publishing), notifications, the audit log (so every audited administrative
 * action fails, because {@code AuditWriter} deliberately rolls back its caller), and analytics.
 *
 * <h2>Why the tables are listed here rather than discovered</h2>
 * Discovering partitioned tables from {@code pg_partitioned_table} would be fewer lines and would
 * automatically cover a new table. It would also mean this worker's behaviour depended on a schema query,
 * and a table added with a non-monthly partitioning scheme would silently get monthly partitions created
 * for it. An explicit list is a place where somebody adding a partitioned table has to make a decision, and
 * {@code PartitionProvisioningWorkerTest} asserts the list matches every {@code PARTITION BY RANGE} table
 * in the migrations, so forgetting is a build failure rather than a surprise in three months.
 */
@Component
@ConditionalOnProperty(name = "nexora.partitions.provisioning.enabled", matchIfMissing = true)
public class PartitionProvisioningWorker {

    private static final Logger log = LoggerFactory.getLogger(PartitionProvisioningWorker.class);

    /**
     * Every monthly {@code RANGE}-partitioned table.
     *
     * <p>Asserted against the migrations by a test. Adding a partitioned table without adding it here is a
     * failure that would otherwise appear months later as inserts refusing.
     */
    public static final List<String> PARTITIONED_TABLES = List.of(
            "platform_outbox_event",
            "notifications_notification",
            "security_audit_event",
            "analytics_event");

    /**
     * How many months ahead to maintain.
     *
     * <p>Three. The window has to be longer than the longest plausible gap between successful runs of this
     * worker, because the failure at the end of it is total for the affected table. Three months means the
     * worker can be broken, or the whole {@code workers} deployment can be down, for a full quarter before
     * anything stops accepting writes — and the log line below is emitted on every creation, so the
     * approach of that horizon is visible long beforehand.
     */
    private static final int MONTHS_AHEAD = 3;

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public PartitionProvisioningWorker(JdbcTemplate jdbc,
                                       Clock clock,
                                       ObjectProvider<MeterRegistry> meters) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.meters = meters;
    }

    /**
     * Ensures the current month and the next {@link #MONTHS_AHEAD}.
     *
     * <p>Every six hours. Frequent for something that changes monthly, deliberately: the operation is a
     * no-op when the partitions exist ({@code nexora_ensure_month_partition} checks {@code pg_class}
     * first), and the cost of running it too often is nothing while the cost of running it too rarely is an
     * outage.
     *
     * <p>Also ensures the <em>current</em> month rather than only future ones, so a freshly restored
     * database or a newly provisioned environment becomes writable without waiting for a month boundary.
     */
    @Scheduled(fixedDelayString = "${nexora.partitions.provisioning.interval-ms:21600000}",
            initialDelayString = "${nexora.partitions.provisioning.initial-delay-ms:30000}")
    public void ensurePartitions() {
        LocalDate thisMonth = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC).withDayOfMonth(1);
        int created = 0;

        for (String table : PARTITIONED_TABLES) {
            for (int monthOffset = 0; monthOffset <= MONTHS_AHEAD; monthOffset++) {
                LocalDate month = thisMonth.plusMonths(monthOffset);
                try {
                    // The function returns the partition name and is idempotent. There is no cheap way to
                    // learn from it whether it created anything, so existence is checked separately only
                    // for the log line — a worker that logged "created 4 partitions" every six hours
                    // would train people to ignore it.
                    boolean existedBefore = partitionExists(table, month);
                    jdbc.queryForObject("SELECT nexora_ensure_month_partition(?, ?)",
                            String.class, table, java.sql.Date.valueOf(month));
                    if (!existedBefore) {
                        log.info("Created partition for {} covering {}", table, month);
                        created++;
                    }
                } catch (RuntimeException e) {
                    // One table's failure must not stop the others. A lost race with another instance
                    // creating the same partition lands here and is harmless; a genuine permission or
                    // schema problem also lands here and is why this is logged at error.
                    log.error("Could not ensure the {} partition for {}", table, month, e);
                }
            }
        }

        if (created > 0) {
            count(created);
        }
    }

    private boolean partitionExists(String table, LocalDate month) {
        String partition = "%s_p%04d%02d".formatted(table, month.getYear(), month.getMonthValue());
        Boolean exists = jdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM pg_class WHERE relname = ?)", Boolean.class, partition);
        return Boolean.TRUE.equals(exists);
    }

    private void count(int created) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            registry.counter("nexora.partitions.created").increment(created);
        }
    }
}
