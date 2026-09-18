package com.nexora.platform.event;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.DataIntegrityViolationException;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The properties that make dead-lettering safe to run inside the drain worker's batch transaction.
 *
 * <h2>Why these assertions rather than "it saves a row"</h2>
 * Saving a row is the easy part and any smoke test that breaks a handler would observe it. What cannot be
 * observed end to end is the failure behaviour, and that is where the whole design risk sits: this code runs
 * inside the transaction that also increments {@code attempts}, and the attempt counter is the only thing
 * stopping a poison event from being retried at full rate forever.
 *
 * <p>So the assertion that earns its place is {@link FailureIsContained#aRepositoryFailureDoesNotPropagate()}.
 * If recording threw, the batch would roll back, the increment would roll back with it, and the event would be
 * reclaimed on the next tick — a tight retry loop produced by the mechanism whose entire purpose is to end
 * retry loops. That is a self-inflicted outage, and it would present as a healthy worker at 100% CPU.
 */
class DeadLetterRecorderTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:15:30Z");

    private final DeadLetterEventRepository repository =
            Mockito.mock(DeadLetterEventRepository.class);
    private final MeterRegistry meters = new SimpleMeterRegistry();

    private final DeadLetterRecorder recorder = new DeadLetterRecorder(
            repository,
            Clock.fixed(NOW, ZoneOffset.UTC),
            providerOf(meters));

    private static OutboxEvent exhaustedEvent() {
        OutboxEvent event = new OutboxEvent(
                UUID.randomUUID(),
                "Post",
                UUID.randomUUID(),
                "posts.PostCreated",
                1,
                "{\"postId\":\"...\"}",
                UUID.randomUUID(),
                "req-1",
                NOW.minusSeconds(600));
        for (int i = 0; i < OutboxDrainWorker.MAX_ATTEMPTS; i++) {
            event.markFailed("FeedFanoutHandler: boom");
        }
        return event;
    }

    @Nested
    @DisplayName("recording")
    class Recording {

        @Test
        void writesAnEntryCarryingTheHandlerNameAndTheAttemptCount() {
            OutboxEvent event = exhaustedEvent();
            when(repository.existsByOriginalEventIdAndConsumerName(event.getId(), "FeedFanoutHandler"))
                    .thenReturn(false);

            boolean recorded = recorder.record(event, "FeedFanoutHandler", "boom");

            assertThat(recorded).isTrue();

            var captor = org.mockito.ArgumentCaptor.forClass(DeadLetterEvent.class);
            verify(repository).save(captor.capture());
            DeadLetterEvent saved = captor.getValue();

            assertThat(saved.getOriginalEventId()).isEqualTo(event.getId());
            assertThat(saved.getConsumerName())
                    .as("which handler gave up is the first question anybody asks")
                    .isEqualTo("FeedFanoutHandler");
            assertThat(saved.getEventType()).isEqualTo("posts.PostCreated");
            assertThat(saved.getAttempts()).isEqualTo((short) OutboxDrainWorker.MAX_ATTEMPTS);
            assertThat(saved.getCreatedAt()).isEqualTo(NOW);
            assertThat(saved.isResolved()).isFalse();
        }

        /**
         * The payload is copied, not referenced.
         *
         * <p>It has to be: the outbox is reaped by {@code deletePublishedBefore} and its partitions are
         * dropped monthly, so an entry that only held a reference would become unreplayable exactly when
         * somebody finally got round to it.
         */
        @Test
        void copiesThePayloadSoTheEntrySurvivesTheOutboxBeingReaped() {
            OutboxEvent event = exhaustedEvent();

            recorder.record(event, "FeedFanoutHandler", "boom");

            var captor = org.mockito.ArgumentCaptor.forClass(DeadLetterEvent.class);
            verify(repository).save(captor.capture());
            assertThat(captor.getValue().getPayload()).isEqualTo(event.getPayload());
        }

        /**
         * A null consumer is a real case, not a missing value: an unparseable payload never reached a handler.
         *
         * <p>Worth pinning because it is the one path guaranteed to repeat — a payload that will not parse is
         * deterministic — and it is the case the {@code NULLS NOT DISTINCT} clause in {@code V1023} exists for.
         */
        @Test
        void acceptsANullConsumerForAnEventThatNeverReachedAHandler() {
            OutboxEvent event = exhaustedEvent();

            boolean recorded = recorder.record(event, null, "unparseable payload");

            assertThat(recorded).isTrue();
            var captor = org.mockito.ArgumentCaptor.forClass(DeadLetterEvent.class);
            verify(repository).save(captor.capture());
            assertThat(captor.getValue().getConsumerName()).isNull();
        }

        @Test
        void countsTheEventSoTheMetricCanBeAlertedOn() {
            recorder.record(exhaustedEvent(), "FeedFanoutHandler", "boom");

            assertThat(meters.get("nexora.outbox.dead_letter")
                    .tag("eventType", "posts.PostCreated")
                    .tag("consumer", "FeedFanoutHandler")
                    .counter().count()).isEqualTo(1.0);
        }

        /** The null consumer must still produce a usable tag, not a dropped meter. */
        @Test
        void tagsANullConsumerAsNoneRatherThanOmittingTheMeter() {
            recorder.record(exhaustedEvent(), null, "unparseable payload");

            assertThat(meters.get("nexora.outbox.dead_letter")
                    .tag("consumer", "none")
                    .counter().count()).isEqualTo(1.0);
        }
    }

    @Nested
    @DisplayName("recording is idempotent")
    class Idempotent {

        /**
         * A crash between this insert and the batch commit brings the same event back to the same branch. Without
         * the existence check, one permanently-broken handler fills the operator queue with copies of itself —
         * which is the specific kind of noise that gets a work queue ignored.
         */
        @Test
        void aSecondRecordForTheSameEventAndConsumerWritesNothing() {
            OutboxEvent event = exhaustedEvent();
            when(repository.existsByOriginalEventIdAndConsumerName(event.getId(), "FeedFanoutHandler"))
                    .thenReturn(true);

            boolean recorded = recorder.record(event, "FeedFanoutHandler", "boom");

            assertThat(recorded).isFalse();
            verify(repository, never()).save(any());
        }

        /**
         * Two handlers on one event are two independent faults and two entries.
         *
         * <p>The scope is {@code (event, consumer)} rather than {@code event} for exactly this: if
         * {@code FeedFanoutHandler} and {@code NotificationHandler} both consume {@code PostCreated} and both
         * break, collapsing them to one entry would hide one of two unrelated bugs.
         */
        @Test
        void aDifferentConsumerOnTheSameEventIsADistinctEntry() {
            OutboxEvent event = exhaustedEvent();
            when(repository.existsByOriginalEventIdAndConsumerName(event.getId(), "FeedFanoutHandler"))
                    .thenReturn(true);
            when(repository.existsByOriginalEventIdAndConsumerName(event.getId(), "NotificationHandler"))
                    .thenReturn(false);

            assertThat(recorder.record(event, "FeedFanoutHandler", "boom")).isFalse();
            assertThat(recorder.record(event, "NotificationHandler", "boom")).isTrue();

            verify(repository).save(any());
        }

        /**
         * The unique index catching a race is not an error condition.
         *
         * <p>Two drain instances can cross the attempt cap on the same row and both pass the existence check.
         * The loser must return quietly, because the desired state — one entry exists — has been reached.
         */
        @Test
        void aLostRaceAgainstTheUniqueIndexIsNotAnError() {
            when(repository.save(any())).thenThrow(new DataIntegrityViolationException("duplicate key"));

            assertThat(recorder.record(exhaustedEvent(), "FeedFanoutHandler", "boom")).isFalse();
        }
    }

    @Nested
    @DisplayName("failure is contained")
    class FailureIsContained {

        /**
         * The assertion this class exists for.
         *
         * <p>This code runs inside the drain worker's batch transaction, next to the {@code attempts}
         * increment. If it propagated, the batch would roll back, the increment would go with it, the event
         * would be reclaimed next tick, fail again, and arrive back here — a full-rate retry loop created by
         * the mechanism that exists to stop retry loops.
         *
         * <p>The cost of swallowing is one missing queue entry. The cost of propagating is an outage that looks
         * like a busy worker. So it swallows, loudly.
         */
        @Test
        void aRepositoryFailureDoesNotPropagate() {
            when(repository.save(any())).thenThrow(new RuntimeException("connection reset"));

            assertThatCode(() -> recorder.record(exhaustedEvent(), "FeedFanoutHandler", "boom"))
                    .doesNotThrowAnyException();
        }

        @Test
        void aRepositoryFailureReportsThatNothingWasRecorded() {
            when(repository.save(any())).thenThrow(new RuntimeException("connection reset"));

            assertThat(recorder.record(exhaustedEvent(), "FeedFanoutHandler", "boom"))
                    .as("the caller must not be told an entry exists when it does not")
                    .isFalse();
        }

        /** A failing existence check is the same class of problem and must behave the same way. */
        @Test
        void aFailingExistenceCheckDoesNotPropagateEither() {
            when(repository.existsByOriginalEventIdAndConsumerName(any(), any()))
                    .thenThrow(new RuntimeException("connection reset"));

            assertThatCode(() -> recorder.record(exhaustedEvent(), "FeedFanoutHandler", "boom"))
                    .doesNotThrowAnyException();
            verify(repository, never()).save(any());
        }

        /**
         * A missing meter registry must not break recording.
         *
         * <p>The registry is an {@code ObjectProvider} because the {@code workers} deployable can run without
         * one. Recording the entry matters; counting it does not.
         */
        @Test
        void worksWithNoMeterRegistryPresent() {
            DeadLetterRecorder withoutMeters = new DeadLetterRecorder(
                    repository, Clock.fixed(NOW, ZoneOffset.UTC), providerOf(null));

            assertThat(withoutMeters.record(exhaustedEvent(), "FeedFanoutHandler", "boom")).isTrue();
        }
    }

    /** Minimal {@link ObjectProvider}: only {@code getIfAvailable} is ever called. */
    private static ObjectProvider<MeterRegistry> providerOf(MeterRegistry registry) {
        return new ObjectProvider<>() {
            @Override
            public MeterRegistry getObject() {
                return registry;
            }

            @Override
            public MeterRegistry getObject(Object... args) {
                return registry;
            }

            @Override
            public MeterRegistry getIfAvailable() {
                return registry;
            }

            @Override
            public MeterRegistry getIfUnique() {
                return registry;
            }
        };
    }
}
