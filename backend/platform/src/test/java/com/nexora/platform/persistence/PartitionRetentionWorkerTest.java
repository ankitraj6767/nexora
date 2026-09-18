package com.nexora.platform.persistence;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Pins the retention policy and the name arithmetic it depends on.
 *
 * <h2>What can go wrong here, and why a test rather than review</h2>
 * Two things, and they fail in opposite directions.
 *
 * <p>A table with <b>no policy</b> is skipped, so it grows for ever while a privacy document publishes a
 * retention figure for it. That is the state this worker was written to fix, and forgetting to add an entry when
 * a partitioned table is added would quietly restore it.
 *
 * <p>A table with the <b>wrong policy</b> destroys data early, irreversibly, on a schedule. The worst case is
 * {@code security_audit_event}: its retention is three to seven years and the sealed archive that would make a
 * deletion recoverable does not exist yet, so a numeric entry there would be a timer that erases the only copy
 * of the audit trail. {@link #auditEventsAreNeverDropped()} is the assertion that has to be deliberately deleted
 * before that can happen.
 */
class PartitionRetentionWorkerTest {

    @Nested
    @DisplayName("policy coverage")
    class Coverage {

        @Test
        @DisplayName("every provisioned table has an explicit retention decision")
        void everyProvisionedTableHasAPolicy() {
            assertThat(PartitionRetentionWorker.POLICY.keySet())
                    .as("a partitioned table with no entry in POLICY is never dropped and never says so, "
                        + "which is how a published retention figure becomes fiction")
                    .containsExactlyInAnyOrderElementsOf(
                            PartitionProvisioningWorker.PARTITIONED_TABLES);
        }

        @Test
        @DisplayName("no policy names a table that is not partitioned")
        void noPolicyForAnUnpartitionedTable() {
            // The other direction. An entry for a table with no partitions would make the discovery query
            // return nothing for ever — harmless, and indistinguishable from a policy that is working.
            assertThat(PartitionProvisioningWorker.PARTITIONED_TABLES)
                    .containsAll(PartitionRetentionWorker.POLICY.keySet());
        }

        @Test
        @DisplayName("the audit log is never dropped on a timer")
        void auditEventsAreNeverDropped() {
            assertThat(PartitionRetentionWorker.POLICY.get("security_audit_event"))
                    .as("audit retention is 3–7 years per PRIVACY_MODEL.md §7 and deletion is gated on "
                        + "archive confirmation against an Object Lock bucket that does not exist yet. A "
                        + "number here is a scheduled, irreversible erasure of the only copy.")
                    .isEqualTo(PartitionRetentionWorker.NEVER);
        }

        @Test
        @DisplayName("every horizon is either NEVER or at least one month")
        void horizonsAreSane() {
            PartitionRetentionWorker.POLICY.forEach((table, months) ->
                    assertThat(months == PartitionRetentionWorker.NEVER || months >= 1)
                            .as("%s has a horizon of %d months; zero or negative would drop the partition "
                                + "currently being written to", table, months)
                            .isTrue());
        }

        @Test
        @DisplayName("the analytics horizon matches the published 13 months")
        void analyticsMatchesTheDocument() {
            // Transcribed from PRIVACY_MODEL.md §7, "Analytics events (row level) — 13 months,
            // partition-dropped monthly". Pinned because the document is the commitment and this is the
            // implementation of it; the two drifting is the defect, in either direction.
            assertThat(PartitionRetentionWorker.POLICY.get("analytics_event")).isEqualTo(13);
        }
    }

    @Nested
    @DisplayName("partition month parsing")
    class MonthParsing {

        @Test
        @DisplayName("reads the month out of a well-formed partition name")
        void parsesTheScheme() {
            assertThat(monthOf("analytics_event_p202603")).contains(LocalDate.of(2026, 3, 1));
            assertThat(monthOf("platform_outbox_event_p202512")).contains(LocalDate.of(2025, 12, 1));
        }

        @Test
        @DisplayName("a table name containing _p does not confuse it")
        void anchorsOnTheSuffix() {
            // The pattern is greedy on the table half and anchored at the end, which is what makes this work.
            // A non-greedy version would match "notifications" + "_p" + ... on the wrong boundary.
            assertThat(monthOf("notifications_notification_p202601"))
                    .contains(LocalDate.of(2026, 1, 1));
        }

        @Test
        @DisplayName("anything not following the scheme is left alone rather than guessed at")
        void refusesWhatItCannotRead() {
            // The important one. A partition this worker cannot date must never be dropped: returning a
            // default month would make an unparseable name look ancient and delete it.
            assertThat(monthOf("analytics_event")).isEmpty();
            assertThat(monthOf("analytics_event_default")).isEmpty();
            assertThat(monthOf("analytics_event_p2026")).isEmpty();
            assertThat(monthOf("analytics_event_p20260")).isEmpty();
            assertThat(monthOf("analytics_event_p202613")).isEmpty();
            assertThat(monthOf("analytics_event_p202600")).isEmpty();
        }
    }

    /**
     * Reaches the private parser.
     *
     * <p>Reflection rather than widening the method's visibility. The parser is an implementation detail of the
     * discovery query and nothing outside the class should call it, but its failure mode — returning a month for
     * a name it did not understand — deletes data, so it is worth pinning directly rather than only through the
     * behaviour that uses it.
     */
    @SuppressWarnings("unchecked")
    private static Optional<LocalDate> monthOf(String partition) {
        try {
            var method = PartitionRetentionWorker.class.getDeclaredMethod("monthOf", String.class);
            method.setAccessible(true);
            return (Optional<LocalDate>) method.invoke(null, partition);
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(
                    "PartitionRetentionWorker.monthOf(String) is gone or has changed shape. It is the guard "
                    + "that stops an undateable partition being treated as expired.", e);
        }
    }
}
