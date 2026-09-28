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
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Drops monthly partitions that have passed their retention horizon.
 *
 * <h2>The other half of {@link PartitionProvisioningWorker}, and it was missing</h2>
 * Provisioning creates partitions ahead of time; nothing ever removed one. So every partitioned table grew
 * without bound, and two documented retention commitments were descriptions of nothing:
 * {@code PRIVACY_MODEL.md} §7 promises analytics events are "13 months, partition-dropped monthly" by an
 * {@code AnalyticsPartitionWorker} that did not exist, and notifications are described as a 90-day window in
 * the data-export table with the note that "the notification retention job does not exist yet, so a window
 * would be a claim rather than a behaviour". {@code AnalyticsEventStore.dropPartitionsBefore} was written,
 * tested for and called by nobody; it issued a direct {@code DROP TABLE}, which the non-owner application role
 * cannot run, and has since been deleted — this worker is the only partition drop.
 *
 * <p>Unbounded growth is the mild consequence. The one that matters is that a retention promise in a privacy
 * document is a commitment about data the platform holds, and holding it for ever while publishing a 13-month
 * figure is the kind of discrepancy that is discovered by somebody else.
 *
 * <h2>Why dropping a partition rather than deleting rows</h2>
 * {@code DROP TABLE} on a partition is a catalogue operation: constant time, no dead tuples, no vacuum debt. A
 * {@code DELETE} over 13 months of analytics rows is a long transaction that bloats the table it is trying to
 * shrink. The cost of the partition approach is granularity — a whole month goes at once, so the effective
 * retention is the horizon plus up to a month — and that is why the horizons below are expressed in whole
 * months and why the documented figures are ceilings rather than exact ages.
 *
 * <h2>{@code security_audit_event} is deliberately never dropped here</h2>
 * It is the one partitioned table with a retention measured in years ({@code PRIVACY_MODEL.md} §7: three years
 * for product and moderation actions, seven for role, staff and break-glass actions), and the document is
 * explicit that deletion happens "only after archive confirmation" against the sealed Object Lock archive. That
 * archive does not exist yet. A worker that dropped audit partitions on a timer would therefore be destroying
 * the only copy, and it would do so silently and irreversibly.
 *
 * <p>It is listed in {@link #POLICY} with {@link #NEVER} rather than omitted, so that the decision is visible
 * and so that {@code PartitionRetentionWorkerTest} can require every provisioned table to have an explicit
 * policy. A table missing from the map is a build failure; a table that should not be dropped says so.
 */
@Component
@ConditionalOnProperty(name = "nexora.partitions.retention.enabled", matchIfMissing = true)
public class PartitionRetentionWorker {

    private static final Logger log = LoggerFactory.getLogger(PartitionRetentionWorker.class);

    /** A table whose partitions are never dropped by this worker. */
    public static final int NEVER = -1;

    /**
     * How many whole months of history each partitioned table keeps.
     *
     * <p>Every table in {@link PartitionProvisioningWorker#PARTITIONED_TABLES} appears here, asserted by a test.
     * The numbers are transcribed from {@code docs/security/PRIVACY_MODEL.md} §7 rather than chosen here — this
     * worker enforces a published policy and is not the place the policy is decided.
     */
    public static final Map<String, Integer> POLICY = Map.of(
            // 13 months, per §7 "Analytics events (row level)". The figure the privacy document publishes.
            "analytics_event", 13,

            // 90 days, per the export table's notification window. Expressed as 3 whole months because the unit
            // of deletion is a partition: a 90-day horizon with monthly partitions means the oldest surviving
            // row is between 90 and 120 days old, which is what "90-day window" has to mean in practice and is
            // why the export describes a window rather than a guarantee.
            "notifications_notification", 3,

            // The outbox holds no user content and is reaped row-wise by `deletePublishedBefore` as events
            // publish. One month is generous for what is left over: an unpublished row older than that is
            // either dead-lettered (in which case `platform_dead_letter_event` holds the copy a human needs) or
            // evidence that the drain has been down for a month, which is a much louder problem than this.
            //
            // Guarded, though — see `isSafeToDrop`. A partition still holding claimable events is skipped
            // rather than dropped, because dropping it would silently discard fan-out work nobody knows was
            // pending.
            "platform_outbox_event", 1,

            // Years, and only after archive confirmation against an archive that does not exist yet. See the
            // class javadoc.
            "security_audit_event", NEVER);

    /** {@code <table>_p<YYYY><MM>}, the naming scheme {@code nexora_ensure_month_partition} produces. */
    private static final Pattern PARTITION_NAME = Pattern.compile("^(.+)_p(\\d{4})(\\d{2})$");

    /**
     * Partitions dropped in one pass, across all tables.
     *
     * <p>Bounds a first run against a database that has accumulated years of partitions — which is the case for
     * any deployment that has been running since before this worker existed, so it is the normal case rather
     * than a pathological one. Each {@code DROP TABLE} takes an {@code ACCESS EXCLUSIVE} lock on the parent for
     * the duration of the catalogue update, and taking forty of those in a row is a visible stall on a table
     * that is being written to continuously. The backlog clears over the following days instead.
     */
    private static final int MAX_DROPS_PER_PASS = 4;

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meters;

    public PartitionRetentionWorker(JdbcTemplate jdbc,
                                    Clock clock,
                                    ObjectProvider<MeterRegistry> meters) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.meters = meters;
    }

    /**
     * Drops what has aged out.
     *
     * <p>Daily, with a long initial delay. Daily rather than monthly because a worker that only does useful work
     * on one day a month is a worker whose failure is invisible for a month; this one is a no-op on most days
     * and that is the point — the no-op path exercises the discovery query, so a permission or naming problem
     * surfaces the day it appears rather than at the next month boundary.
     */
    @Scheduled(fixedDelayString = "${nexora.partitions.retention.interval-ms:86400000}",
            initialDelayString = "${nexora.partitions.retention.initial-delay-ms:120000}")
    public void dropExpiredPartitions() {
        LocalDate thisMonth = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC).withDayOfMonth(1);
        int dropped = 0;
        int skipped = 0;

        for (Expired candidate : findExpired(thisMonth)) {
            if (dropped >= MAX_DROPS_PER_PASS) {
                log.info("Reached the per-pass drop limit of {}; {} partition(s) remain for the next run",
                        MAX_DROPS_PER_PASS, MAX_DROPS_PER_PASS - dropped);
                break;
            }
            if (!isSafeToDrop(candidate)) {
                skipped++;
                continue;
            }
            try {
                // Through nexora_drop_month_partition (V1050), not DROP TABLE. The application connects as a
                // non-owner role, and DROP TABLE needs ownership; the function is SECURITY DEFINER, owned by the
                // migration role, re-checks that the name is a monthly partition of this parent, and refuses every
                // append-only table outright — so even a POLICY entry for security_audit_event could not drop one.
                // Both arguments are bind parameters; no identifier is interpolated on this side.
                Boolean removed = jdbc.queryForObject("SELECT nexora_drop_month_partition(?, ?)",
                        Boolean.class, candidate.table(), candidate.partition());
                if (!Boolean.TRUE.equals(removed)) {
                    // Already gone: another instance dropped it between discovery and now.
                    continue;
                }
                log.info("Dropped partition {} ({} retains {} month(s))",
                        candidate.partition(), candidate.table(), POLICY.get(candidate.table()));
                dropped++;
            } catch (RuntimeException e) {
                // One table's failure must not stop the others, for the same reason provisioning tolerates a
                // per-table failure. Logged at error because the alternative to dropping is growing.
                log.error("Could not drop partition {}", candidate.partition(), e);
            }
        }

        if (dropped > 0 || skipped > 0) {
            record(dropped, skipped);
        }
    }

    /**
     * Every existing partition whose whole range is older than its table's horizon.
     *
     * <p>Read from {@code pg_class}/{@code pg_inherits} rather than assembled by generating names backwards from
     * today. Generating names would miss a partition created under a previous scheme and would produce
     * {@code DROP TABLE IF EXISTS} against hundreds of names that never existed, which works and tells you
     * nothing. Reading the catalogue means the worker sees what is actually there.
     */
    private List<Expired> findExpired(LocalDate thisMonth) {
        List<Expired> expired = new ArrayList<>();

        for (Map.Entry<String, Integer> entry : POLICY.entrySet()) {
            String table = entry.getKey();
            int months = entry.getValue();
            if (months == NEVER) {
                continue;
            }
            // The first month that survives. A partition covering this month or later is kept.
            LocalDate keepFrom = thisMonth.minusMonths(months);

            List<String> partitions = jdbc.queryForList("""
                    SELECT child.relname
                      FROM pg_inherits
                      JOIN pg_class parent ON parent.oid = pg_inherits.inhparent
                      JOIN pg_class child  ON child.oid  = pg_inherits.inhrelid
                     WHERE parent.relname = ?
                     ORDER BY child.relname
                    """, String.class, table);

            for (String partition : partitions) {
                monthOf(partition)
                        .filter(month -> month.isBefore(keepFrom))
                        .ifPresent(month -> expired.add(new Expired(table, partition, month)));
            }
        }
        return expired;
    }

    /**
     * Whether dropping this partition can lose work.
     *
     * <p>Only the outbox is checked, and only for unpublished rows. Every other table here holds records rather
     * than pending work: an analytics event or a notification past its horizon is exactly what retention says to
     * remove, and asking whether it has been "processed" would be inventing a state it does not have.
     *
     * <p>The outbox is different because a row in it is an <em>instruction</em> — a fan-out, a notification, a
     * search index update — that has not happened yet. Dropping a partition holding one destroys that work with
     * no error anywhere, and the visible symptom weeks later is a post missing from some followers' timelines. A
     * month-old unpublished row means the drain has been broken for a month, which is a separate and much louder
     * problem; this worker's job in that situation is to not make it worse.
     */
    private boolean isSafeToDrop(Expired candidate) {
        if (!"platform_outbox_event".equals(candidate.table())) {
            return true;
        }
        Long unpublished = jdbc.queryForObject(
                "SELECT COUNT(*) FROM " + candidate.partition() + " WHERE published_at IS NULL",
                Long.class);
        if (unpublished != null && unpublished > 0) {
            log.warn("Keeping partition {}: {} event(s) in it have never been published. The drain is behind, "
                     + "or these are exhausted rows that dead-lettering should have taken. Dropping would "
                     + "discard the work silently.", candidate.partition(), unpublished);
            return false;
        }
        return true;
    }

    /** The month a partition name encodes, when it parses. */
    private static Optional<LocalDate> monthOf(String partition) {
        Matcher matcher = PARTITION_NAME.matcher(partition);
        if (!matcher.matches()) {
            // A partition that does not follow the scheme was made by something other than
            // nexora_ensure_month_partition, and this worker has no basis for deciding its age. Left alone.
            return Optional.empty();
        }
        try {
            return Optional.of(LocalDate.of(
                    Integer.parseInt(matcher.group(2)), Integer.parseInt(matcher.group(3)), 1));
        } catch (NumberFormatException | java.time.DateTimeException e) {
            return Optional.empty();
        }
    }

    private void record(int dropped, int skipped) {
        MeterRegistry registry = meters.getIfAvailable();
        if (registry == null) {
            return;
        }
        if (dropped > 0) {
            registry.counter("nexora.partitions.dropped").increment(dropped);
        }
        if (skipped > 0) {
            // A separate counter rather than a log line only, because a partition being skipped repeatedly is
            // the shape of a stuck outbox and deserves to be alertable.
            registry.counter("nexora.partitions.retention.skipped").increment(skipped);
        }
    }

    /** A partition that has passed its table's horizon. */
    record Expired(String table, String partition, LocalDate month) {
    }
}
