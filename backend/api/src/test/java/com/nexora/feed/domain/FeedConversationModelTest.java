package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.ConversationOutcomeStore;
import com.nexora.feed.infrastructure.ConversationOutcomeStore.BucketTotal;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("conversationProbability: smoothed reply outcomes")
class FeedConversationModelTest {

    private static final Instant NOW = Instant.parse("2026-05-01T12:00:00Z");

    private static Relationship friend() {
        return new Relationship(UUID.randomUUID(), UUID.randomUUID(), false, false, true, true, true, false, false,
                false, 0);
    }

    private static Relationship follows() {
        return new Relationship(UUID.randomUUID(), UUID.randomUUID(), false, false, true, false, false, false, false,
                false, 0);
    }

    private static Relationship stranger() {
        return new Relationship(UUID.randomUUID(), UUID.randomUUID(), false, false, false, false, false, false, false,
                false, 0);
    }

    private static Relationship self() {
        UUID id = UUID.randomUUID();
        return new Relationship(id, id, true, false, false, false, false, false, false, false, 0);
    }

    @Nested
    @DisplayName("the snapshot")
    class SnapshotMath {

        @Test
        @DisplayName("is empty — every feature 0 — below the minimum impressions")
        void zeroBelowMinimum() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("FRIEND", "FRIEND", 400, 80),
                    new BucketTotal("FOLLOW", "FOLLOW", 500, 10)));
            assertThat(snapshot.ready()).isFalse();
            assertThat(snapshot.feature(friend(), "FRIEND")).isZero();
        }

        @Test
        @DisplayName("is empty when nothing has ever been replied to")
        void zeroWithoutReplies() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("FRIEND", "FRIEND", 5_000, 0)));
            assertThat(snapshot.feature(friend(), "FRIEND")).isZero();
        }

        @Test
        @DisplayName("the most conversational bucket scores 1 and the rest in proportion")
        void normalised() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("FRIEND", "FRIEND", 10_000, 1_000),
                    new BucketTotal("FOLLOW", "FOLLOW", 10_000, 250)));

            double friend = snapshot.feature(friend(), "FRIEND");
            double follow = snapshot.feature(follows(), "FOLLOW");
            assertThat(friend).isEqualTo(1.0);
            assertThat(follow).isBetween(0.2, 0.35);
            assertThat(follow).isLessThan(friend);
        }

        @Test
        @DisplayName("a thin bucket is pulled toward its relationship, not left at its raw rate")
        void smoothing() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("FOLLOW", "FOLLOW", 20_000, 400),
                    // Three impressions, all replied to: raw rate 1.0, which would lead every page.
                    new BucketTotal("FOLLOW", "PAGE", 3, 3),
                    new BucketTotal("FRIEND", "FRIEND", 20_000, 2_000)));

            double page = snapshot.feature(follows(), "PAGE");
            double follow = snapshot.feature(follows(), "FOLLOW");
            assertThat(page).as("three lucky impressions barely move the estimate").isCloseTo(follow, within(0.2));
            assertThat(page).isLessThan(snapshot.feature(friend(), "FRIEND"));
        }

        @Test
        @DisplayName("an unobserved source falls back to its relationship; an unobserved relationship is 0")
        void fallback() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("FRIEND", "FRIEND", 10_000, 900),
                    new BucketTotal("FOLLOW", "FOLLOW", 10_000, 300)));

            assertThat(snapshot.feature(friend(), "COMMUNITY")).isGreaterThan(0);
            assertThat(snapshot.feature(stranger(), "RECOMMENDED"))
                    .as("no NONE bucket was ever measured: no made-up global prior").isZero();
            assertThat(snapshot.feature(friend(), null)).isGreaterThan(0);
        }

        @Test
        @DisplayName("self is always 0 and self rows never enter the estimate")
        void selfIsZero() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("SELF", "FOLLOW", 1_000_000, 900_000),
                    new BucketTotal("FRIEND", "FRIEND", 10_000, 900)));
            assertThat(snapshot.feature(self(), "FOLLOW")).isZero();
            assertThat(snapshot.feature(friend(), "FRIEND")).isCloseTo(1.0, within(1e-9));
        }

        @Test
        @DisplayName("corrupt counts are clamped rather than producing a probability over 1")
        void clamped() {
            FeedConversationModel.Snapshot snapshot = FeedConversationModel.Snapshot.from(List.of(
                    new BucketTotal("FRIEND", "FRIEND", 2_000, 9_000),
                    new BucketTotal("FOLLOW", "FOLLOW", 2_000, -5)));
            assertThat(snapshot.feature(friend(), "FRIEND")).isBetween(0.0, 1.0);
            assertThat(snapshot.feature(follows(), "FOLLOW")).isBetween(0.0, 1.0);
        }
    }

    @Nested
    @DisplayName("the component")
    class Component {

        @Test
        @DisplayName("reads once per refresh window and keeps the last snapshot when a refresh fails")
        void cachesAndDegrades() {
            ConversationOutcomeStore store = Mockito.mock(ConversationOutcomeStore.class);
            AtomicReference<Instant> now = new AtomicReference<>(NOW);
            Clock clock = new Clock() {
                @Override
                public java.time.ZoneId getZone() {
                    return ZoneOffset.UTC;
                }

                @Override
                public Clock withZone(java.time.ZoneId zone) {
                    return this;
                }

                @Override
                public Instant instant() {
                    return now.get();
                }
            };
            when(store.totalsSince(any())).thenReturn(List.of(
                    new BucketTotal("FRIEND", "FRIEND", 10_000, 900)));
            FeedConversationModel model = new FeedConversationModel(store, clock);

            assertThat(model.current().feature(friend(), "FRIEND")).isCloseTo(1.0, within(1e-9));
            assertThat(model.current().feature(friend(), "FRIEND")).isCloseTo(1.0, within(1e-9));
            verify(store, times(1)).totalsSince(any());

            when(store.totalsSince(any())).thenThrow(new IllegalStateException("database down"));
            now.set(NOW.plus(FeedConversationModel.REFRESH).plus(Duration.ofSeconds(1)));
            assertThat(model.current().feature(friend(), "FRIEND"))
                    .as("a failed refresh keeps serving the previous estimate").isCloseTo(1.0, within(1e-9));
        }

        @Test
        @DisplayName("a failing store on first read is the empty snapshot, which scores 0")
        void failsToZero() {
            ConversationOutcomeStore store = Mockito.mock(ConversationOutcomeStore.class);
            when(store.totalsSince(any())).thenThrow(new IllegalStateException("database down"));
            FeedConversationModel model = new FeedConversationModel(store, Clock.fixed(NOW, ZoneOffset.UTC));
            assertThat(model.current().feature(friend(), "FRIEND")).isZero();
        }
    }

    @Nested
    @DisplayName("in the ranker")
    class Ranker {

        private final FeedRanker shipped = new FeedRanker(PropertiesFixture.defaults());

        private FeedRanker.Candidate candidate(double conversation) {
            return new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW, null, 0, 0, 0, false, 0,
                    FeedRanker.Safety.NONE, 0, 0, conversation);
        }

        @Test
        @DisplayName("the term contributes exactly its configured weight times the feature")
        void weighted() {
            NexoraProperties.FeedWeights weights = PropertiesFixture.defaults().feed().weights();
            double delta = shipped.score(candidate(0.5), NOW) - shipped.score(candidate(0), NOW);
            assertThat(delta).isCloseTo(weights.conversationProbability() * 0.5, within(1e-9));
            assertThat(weights.conversationProbability()).as("the shipped weight is live").isGreaterThan(0);
        }

        @Test
        @DisplayName("is clamped, so no caller can make it exceed its weight; missing data is 0")
        void clampedAndZero() {
            NexoraProperties.FeedWeights weights = PropertiesFixture.defaults().feed().weights();
            double max = shipped.score(candidate(7), NOW) - shipped.score(candidate(0), NOW);
            assertThat(max).isCloseTo(weights.conversationProbability(), within(1e-9));
            assertThat(shipped.score(candidate(Double.NaN), NOW)).isEqualTo(shipped.score(candidate(0), NOW));
            assertThat(candidate(-1).conversation()).isZero();
        }

        @Test
        @DisplayName("the shapes without the term score it as 0")
        void legacyShapes() {
            FeedRanker.Candidate legacy = new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW, null,
                    0, 0, 0, false, 0, FeedRanker.Safety.NONE, 0, 0);
            assertThat(legacy.conversation()).isZero();
        }
    }
}
