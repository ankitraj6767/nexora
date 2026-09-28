package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.FeedExperimentStore;
import com.nexora.featureflags.api.EvaluationContext;
import com.nexora.featureflags.api.FeatureFlags;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The personalised-ranking variant: the weights it uses, who gets it, and what is recorded about it. */
class PersonalisedRankingTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();

    private static FeedPersonalisationProperties enabled() {
        return new FeedPersonalisationProperties(true, null, null, null);
    }

    @Nested
    @DisplayName("weights")
    class Weights {

        private final FeedRanker ranker = new FeedRanker(PropertiesFixture.defaults(), enabled());

        private FeedRanker.Candidate candidate(Relationship relationship, double interest) {
            return new FeedRanker.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW.minusSeconds(3_600),
                    relationship, 3, 1, 0, false, 0, FeedRanker.Safety.NONE, interest);
        }

        @Test
        @DisplayName("control is exactly the shipped ranker")
        void controlUnchanged() {
            FeedRanker.Candidate c = candidate(friend(), 0.5);
            assertThat(ranker.score(c, NOW, RankingVariant.CONTROL)).isEqualTo(ranker.score(c, NOW));
            assertThat(ranker.score(c, NOW, null)).isEqualTo(ranker.score(c, NOW));
        }

        @Test
        @DisplayName("treatment boosts relationship and interest, and only those")
        void treatmentBoostsPersonalTerms() {
            FeedRanker.Candidate stranger = candidate(null, 0);
            // No relationship, no interest: the two boosted terms are zero, so the scores are identical.
            assertThat(ranker.score(stranger, NOW, RankingVariant.TREATMENT))
                    .isEqualTo(ranker.score(stranger, NOW, RankingVariant.CONTROL));

            FeedRanker.Candidate close = candidate(friend(), 1.0);
            double delta = ranker.score(close, NOW, RankingVariant.TREATMENT)
                    - ranker.score(close, NOW, RankingVariant.CONTROL);
            // friends = 0.85 relationship: (1.6 - 1.2) * 0.85 + (1.4 - 0.7) * 1.0
            assertThat(delta).isCloseTo(0.4 * 0.85 + 0.7, org.assertj.core.api.Assertions.within(1e-9));
        }

        @Test
        @DisplayName("treatment pages report their own ranking version")
        void versions() {
            assertThat(ranker.weightsVersion(RankingVariant.CONTROL)).isEqualTo(ranker.weightsVersion());
            assertThat(ranker.weightsVersion(RankingVariant.TREATMENT)).isNotEqualTo(ranker.weightsVersion());
        }

        private Relationship friend() {
            return new Relationship(UUID.randomUUID(), UUID.randomUUID(), false, false, true, true, true, false,
                    false, false, 0);
        }
    }

    @Nested
    @DisplayName("variant selection")
    class Selection {

        private final FeatureFlags flags = mock(FeatureFlags.class);
        private final NexoraPrincipal viewer = principal();

        @Test
        @DisplayName("the flag's per-account answer picks the variant")
        void flagPicks() {
            when(flags.isSubsystemAvailable("recommendations.enabled")).thenReturn(true);
            when(flags.isEnabled(eq(FeedPersonalisationProperties.DEFAULT_FLAG), any(EvaluationContext.class)))
                    .thenReturn(true);
            assertThat(new RankingVariantSelector(flags, enabled()).variantFor(viewer))
                    .isEqualTo(RankingVariant.TREATMENT);
        }

        @Test
        @DisplayName("every doubt is CONTROL: experiment off, kill switch pulled, anonymous, flag failure")
        void doubtsAreControl() {
            assertThat(new RankingVariantSelector(flags, FeedPersonalisationProperties.defaults()).variantFor(viewer))
                    .isEqualTo(RankingVariant.CONTROL);
            verify(flags, never()).isEnabled(anyString(), any(EvaluationContext.class));

            when(flags.isSubsystemAvailable("recommendations.enabled")).thenReturn(false);
            when(flags.isEnabled(anyString(), any(EvaluationContext.class))).thenReturn(true);
            assertThat(new RankingVariantSelector(flags, enabled()).variantFor(viewer))
                    .isEqualTo(RankingVariant.CONTROL);

            assertThat(new RankingVariantSelector(flags, enabled()).variantFor(NexoraPrincipal.anonymous()))
                    .isEqualTo(RankingVariant.CONTROL);

            FeatureFlags broken = mock(FeatureFlags.class);
            when(broken.isSubsystemAvailable(anyString())).thenThrow(new IllegalStateException("boom"));
            assertThat(new RankingVariantSelector(broken, enabled()).variantFor(viewer))
                    .isEqualTo(RankingVariant.CONTROL);
        }
    }

    @Nested
    @DisplayName("recording")
    class Recording {

        private final FeedExperimentStore store = mock(FeedExperimentStore.class);
        private final FeatureFlags flags = mock(FeatureFlags.class);

        private FeedExperimentRecorder recorder(FeedPersonalisationProperties properties) {
            @SuppressWarnings("unchecked")
            ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meters = mock(ObjectProvider.class);
            return new FeedExperimentRecorder(store, new RankingVariantSelector(flags, properties),
                    new NoopTransactions(), Clock.fixed(NOW, ZoneOffset.UTC), meters);
        }

        @Test
        @DisplayName("pages, impressions and negative signals accumulate per variant and drain as one delta each")
        void accumulates() {
            FeedExperimentRecorder recorder = recorder(enabled());
            recorder.pageServed(RankingVariant.TREATMENT, 20);
            recorder.pageServed(RankingVariant.TREATMENT, 18);
            recorder.impressions(RankingVariant.TREATMENT, 30);
            recorder.negativeSignal(RankingVariant.TREATMENT, NegativeSignalEntity.Signal.HIDE_POST);
            recorder.negativeSignal(RankingVariant.TREATMENT, NegativeSignalEntity.Signal.NOT_INTERESTED);
            recorder.negativeSignal(RankingVariant.TREATMENT, NegativeSignalEntity.Signal.HIDE_TOPIC);
            recorder.pageServed(RankingVariant.CONTROL, 20);

            List<FeedExperimentRecorder.Delta> deltas = recorder.drain();
            assertThat(deltas).hasSize(2);
            FeedExperimentRecorder.Delta treatment = deltas.stream()
                    .filter(d -> d.variant() == RankingVariant.TREATMENT).findFirst().orElseThrow();
            assertThat(treatment).isEqualTo(new FeedExperimentRecorder.Delta(
                    java.time.LocalDate.of(2026, 3, 15), RankingVariant.TREATMENT, 2, 38, 30, 1, 0, 1));
            assertThat(recorder.drain()).isEmpty();
        }

        @Test
        @DisplayName("a failed flush is put back whole and written by the next one — nothing lost, nothing doubled")
        void failedFlushRestores() {
            FeedExperimentRecorder recorder = recorder(enabled());
            recorder.pageServed(RankingVariant.CONTROL, 10);
            doThrow(new IllegalStateException("db down")).when(store).add(anyList(), any());

            recorder.flush();

            List<FeedExperimentRecorder.Delta> retained = recorder.drain();
            assertThat(retained).hasSize(1);
            assertThat(retained.getFirst().pages()).isEqualTo(1);
            assertThat(retained.getFirst().items()).isEqualTo(10);
        }

        @Test
        @DisplayName("with the experiment off nothing is counted and nothing is written")
        void offRecordsNothing() {
            FeedExperimentRecorder recorder = recorder(FeedPersonalisationProperties.defaults());
            recorder.pageServed(RankingVariant.CONTROL, 10);
            recorder.impressions(RankingVariant.CONTROL, 10);
            recorder.flush();
            verify(store, never()).add(anyList(), any());
        }

        @Test
        @DisplayName("the aggregate row a delta produces carries no user or post id")
        void deltaShape() {
            assertThat(FeedExperimentRecorder.Delta.class.getRecordComponents())
                    .extracting(java.lang.reflect.RecordComponent::getName)
                    .containsExactly("day", "variant", "pages", "items", "impressions", "hidePost", "hideAuthor",
                            "notInterested");
        }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }

    private static final class NoopTransactions implements PlatformTransactionManager {
        @Override
        public TransactionStatus getTransaction(TransactionDefinition definition) {
            return new SimpleTransactionStatus(true);
        }

        @Override
        public void commit(TransactionStatus status) {
        }

        @Override
        public void rollback(TransactionStatus status) {
        }
    }
}
