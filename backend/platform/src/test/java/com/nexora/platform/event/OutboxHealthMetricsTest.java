package com.nexora.platform.event;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.domain.Limit;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.when;

/**
 * The gauges the observability design alerts on, which had no series behind them.
 *
 * <h2>Why this file is not ceremony</h2>
 * An alerting rule against a metric that is never registered is not an error in Prometheus. It is a rule that
 * evaluates to nothing and is therefore permanently green — indistinguishable, on a dashboard, from a rule
 * watching a healthy system. {@code OutboxEventRepository} carried three queries whose javadoc named the gauges
 * they fed ({@code nexora_outbox_depth}, the §7.1 age alert, the exhausted set) and not one of them had a
 * caller.
 *
 * <p>So the assertions here are about the arithmetic that turns rows into the numbers an alert compares, and
 * about the two ways this class could fail silently: an empty table reporting something other than zero, and a
 * database error freezing the gauges at their last value while looking healthy.
 */
class OutboxHealthMetricsTest {

    private static final Instant NOW = Instant.parse("2026-09-18T12:00:00Z");

    private final OutboxEventRepository outbox = Mockito.mock(OutboxEventRepository.class);
    private final DeadLetterEventRepository deadLetters =
            Mockito.mock(DeadLetterEventRepository.class);
    private final MeterRegistry registry = new SimpleMeterRegistry();

    private OutboxHealthMetrics metrics() {
        return new OutboxHealthMetrics(outbox, deadLetters, Clock.fixed(NOW, ZoneOffset.UTC), registry);
    }

    @Nested
    @DisplayName("the gauges exist")
    class Registration {

        /**
         * Registered in the constructor, not on first refresh.
         *
         * <p>This is the assertion that would have caught the original defect. A gauge created lazily inside
         * {@code refresh()} does not exist until the first scheduled run, so a process that crashed during
         * startup, or one whose scheduler was disabled, would expose no series at all — and the alert would be
         * green for the entire window in which the process was most likely to be broken.
         */
        @Test
        void everyGaugeIsRegisteredBeforeAnyRefreshRuns() {
            metrics();

            assertThat(registry.find("nexora.outbox.depth").gauge()).isNotNull();
            assertThat(registry.find("nexora.outbox.oldest.age").gauge()).isNotNull();
            assertThat(registry.find("nexora.outbox.exhausted").gauge()).isNotNull();
            assertThat(registry.find("nexora.outbox.dead_letter.unresolved").gauge()).isNotNull();
            assertThat(registry.find("nexora.outbox.dead_letter.oldest.age").gauge()).isNotNull();
        }
    }

    @Nested
    @DisplayName("refresh")
    class Refresh {

        @Test
        void publishesDepthAgeAndTheDeadLetterCount() {
            when(outbox.countUnpublished()).thenReturn(42L);
            when(outbox.oldestUnpublishedCreatedAt()).thenReturn(NOW.minusSeconds(90));
            when(outbox.findExhausted(anyInt(), any(Limit.class))).thenReturn(List.of());
            when(deadLetters.countUnresolved()).thenReturn(3L);
            when(deadLetters.oldestUnresolvedCreatedAt()).thenReturn(NOW.minusSeconds(3600));

            OutboxHealthMetrics metrics = metrics();
            metrics.refresh();

            assertThat(registry.get("nexora.outbox.depth").gauge().value()).isEqualTo(42.0);
            assertThat(registry.get("nexora.outbox.oldest.age").gauge().value()).isEqualTo(90.0);
            assertThat(registry.get("nexora.outbox.dead_letter.unresolved").gauge().value())
                    .isEqualTo(3.0);
            assertThat(registry.get("nexora.outbox.dead_letter.oldest.age").gauge().value())
                    .isEqualTo(3600.0);
        }

        /**
         * An empty queue reports zero age, not a negative number and not the epoch.
         *
         * <p>The repository returns {@code null} from {@code MIN(created_at)} over no rows. Passing that
         * through arithmetic would produce an age of about 56 years, which on an age-based alert reads as the
         * most severe possible incident — fired by a perfectly healthy, completely drained queue.
         */
        @Test
        void anEmptyQueueReportsZeroAgeRatherThanTheAgeOfTheEpoch() {
            when(outbox.countUnpublished()).thenReturn(0L);
            when(outbox.oldestUnpublishedCreatedAt()).thenReturn(null);
            when(outbox.findExhausted(anyInt(), any(Limit.class))).thenReturn(List.of());
            when(deadLetters.countUnresolved()).thenReturn(0L);
            when(deadLetters.oldestUnresolvedCreatedAt()).thenReturn(null);

            OutboxHealthMetrics metrics = metrics();
            metrics.refresh();

            assertThat(registry.get("nexora.outbox.oldest.age").gauge().value()).isZero();
            assertThat(registry.get("nexora.outbox.dead_letter.oldest.age").gauge().value()).isZero();
        }

        /**
         * A row created slightly in the future clamps to zero rather than reporting a negative age.
         *
         * <p>Reachable without anything being wrong: {@code created_at} defaults to the database clock while
         * this class reads the application clock, and the two are different machines. A negative value on a
         * gauge that alerts above a threshold is harmless, but it makes a graph that nobody trusts.
         */
        @Test
        void clampsANegativeAgeToZero() {
            when(outbox.countUnpublished()).thenReturn(1L);
            when(outbox.oldestUnpublishedCreatedAt()).thenReturn(NOW.plusSeconds(5));
            when(outbox.findExhausted(anyInt(), any(Limit.class))).thenReturn(List.of());
            when(deadLetters.countUnresolved()).thenReturn(0L);
            when(deadLetters.oldestUnresolvedCreatedAt()).thenReturn(null);

            OutboxHealthMetrics metrics = metrics();
            metrics.refresh();

            assertThat(registry.get("nexora.outbox.oldest.age").gauge().value()).isZero();
        }

        /**
         * The exhausted gauge counts outbox rows at the attempt cap, which is deliberately a different number
         * from the dead-letter count.
         *
         * <p>They agree when {@code DeadLetterRecorder} is working and diverge when it is not — and since that
         * class swallows its own failures by design, this pair is the only way a swallowed failure becomes
         * visible. Collapsing them into one gauge would remove the cross-check.
         */
        @Test
        void countsTheExhaustedOutboxSetSeparatelyFromTheDeadLetterQueue() {
            when(outbox.countUnpublished()).thenReturn(7L);
            when(outbox.oldestUnpublishedCreatedAt()).thenReturn(NOW.minusSeconds(10));
            when(outbox.findExhausted(anyInt(), any(Limit.class)))
                    .thenReturn(List.of(event(), event(), event()));
            when(deadLetters.countUnresolved()).thenReturn(1L);
            when(deadLetters.oldestUnresolvedCreatedAt()).thenReturn(NOW.minusSeconds(10));

            OutboxHealthMetrics metrics = metrics();
            metrics.refresh();

            assertThat(registry.get("nexora.outbox.exhausted").gauge().value()).isEqualTo(3.0);
            assertThat(registry.get("nexora.outbox.dead_letter.unresolved").gauge().value())
                    .as("two exhausted rows have no dead letter, which is how a swallowed "
                            + "DeadLetterRecorder failure becomes visible")
                    .isEqualTo(1.0);
        }

        /** The exhausted query asks for the drain worker's cap, not a number of its own. */
        @Test
        void asksForExhaustionAtTheDrainWorkersAttemptCap() {
            when(outbox.oldestUnpublishedCreatedAt()).thenReturn(null);
            when(outbox.findExhausted(anyInt(), any(Limit.class))).thenReturn(List.of());
            when(deadLetters.oldestUnresolvedCreatedAt()).thenReturn(null);

            metrics().refresh();

            Mockito.verify(outbox).findExhausted(
                    org.mockito.ArgumentMatchers.eq(OutboxDrainWorker.MAX_ATTEMPTS),
                    any(Limit.class));
        }
    }

    @Nested
    @DisplayName("failure behaviour")
    class Failure {

        /**
         * A database error must not kill the scheduler thread.
         *
         * <p>Spring's scheduler does not restart a method that throws — it stops invoking it. The symptom would
         * be every gauge frozen at its last value, which on a dashboard is a flat line, which is what a stable
         * healthy system also looks like. So the exception is caught and the staleness is logged.
         */
        @Test
        void aDatabaseErrorDoesNotEscapeAndKillTheScheduler() {
            when(outbox.countUnpublished()).thenThrow(new RuntimeException("connection reset"));

            OutboxHealthMetrics metrics = metrics();

            assertThatCode(metrics::refresh).doesNotThrowAnyException();
        }

        /** After a failed refresh the gauges still exist, so the series does not disappear mid-incident. */
        @Test
        void theGaugesSurviveAFailedRefresh() {
            when(outbox.countUnpublished()).thenThrow(new RuntimeException("connection reset"));

            metrics().refresh();

            assertThat(registry.get("nexora.outbox.depth").gauge()).isNotNull();
        }
    }

    private static OutboxEvent event() {
        return new OutboxEvent(
                java.util.UUID.randomUUID(),
                "Post",
                java.util.UUID.randomUUID(),
                "posts.PostCreated",
                1,
                "{}",
                null,
                null,
                NOW.minusSeconds(120));
    }
}
