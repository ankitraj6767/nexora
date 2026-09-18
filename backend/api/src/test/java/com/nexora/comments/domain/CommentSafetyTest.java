package com.nexora.comments.domain;

import com.nexora.moderation.api.ContentSafety;
import com.nexora.platform.id.Uuid7;
import com.nexora.privacy.api.ContentLabel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.when;

/**
 * The label stage that comment reads never had.
 *
 * <h2>The defect this class closes</h2>
 * {@code ContentSafety.ContentType} has listed {@code COMMENT} since moderation was built and the enforcement
 * ladder wrote {@code moderation_safety_label} rows against comment ids. Nothing read them:
 * {@code CommentService.thread} filtered on the post's gate and on the comment's own {@code state}, and
 * {@code state} is the post author's control ({@code PUBLISHED}/{@code HELD}/{@code HIDDEN}), not moderation's.
 *
 * <p>So a reviewer removed a comment, the case closed, the strike applied, and the comment stayed visible to
 * everybody. Every signal in the console said otherwise. These tests exist so that cannot silently return.
 */
class CommentSafetyTest {

    private final ContentSafety contentSafety = Mockito.mock(ContentSafety.class);
    private final CommentSafety safety = new CommentSafety(contentSafety);

    private static ContentSafety.Label label(boolean hides, boolean adult, boolean interstitial) {
        return new ContentSafety.Label("POLICY", hides, interstitial, adult, List.of(), "reason");
    }

    @Nested
    @DisplayName("asking for the right content type")
    class ContentType {

        /**
         * {@code COMMENT}, not {@code POST}.
         *
         * <p>Worth an explicit assertion because the adapter was written by mirroring {@code PostVisibility},
         * and a copied {@code ContentType.POST} would make every method here return "no label" for every
         * comment — silently restoring the exact bug this class exists to fix, while looking entirely correct.
         */
        @Test
        void asksAboutCommentsRatherThanPosts() {
            UUID commentId = Uuid7.generate();
            when(contentSafety.labelFor(any(), any())).thenReturn(java.util.Optional.empty());

            safety.labelFor(commentId);

            Mockito.verify(contentSafety).labelFor(ContentSafety.ContentType.COMMENT, commentId);
        }

        @Test
        void asksInBatchForAPageOfComments() {
            UUID a = Uuid7.generate();
            UUID b = Uuid7.generate();
            when(contentSafety.labelsFor(any(), anyCollection())).thenReturn(Map.of());

            safety.labelsFor(List.of(a, b));

            Mockito.verify(contentSafety)
                    .labelsFor(org.mockito.ArgumentMatchers.eq(ContentSafety.ContentType.COMMENT),
                            anyCollection());
        }

        /** An empty page must not produce a query. The thread path calls this on every read. */
        @Test
        void doesNotQueryForAnEmptyOrNullPage() {
            assertThat(safety.labelsFor(List.of())).isEmpty();
            assertThat(safety.labelsFor(null)).isEmpty();
            assertThat(safety.withheldAmong(List.of())).isEmpty();

            Mockito.verify(contentSafety, Mockito.never()).labelsFor(any(), anyCollection());
        }
    }

    @Nested
    @DisplayName("translation")
    class Translation {

        @Test
        void carriesTheThreeBooleansTheEvaluatorNeeds() {
            UUID commentId = Uuid7.generate();
            when(contentSafety.labelFor(any(), any()))
                    .thenReturn(java.util.Optional.of(label(true, true, false)));

            ContentLabel translated = safety.labelFor(commentId);

            assertThat(translated.hidesContent()).isTrue();
            assertThat(translated.requiresAdult()).isTrue();
            assertThat(translated.interstitial()).isFalse();
        }

        /**
         * An unlabelled comment is {@link ContentLabel#NONE}, not null.
         *
         * <p>The evaluator's label stage takes a {@code ContentLabel}, and a null there is a branch every caller
         * has to remember. {@code NONE} makes the common case indistinguishable in shape from the rare one.
         */
        @Test
        void anUnlabelledCommentIsNoneRatherThanNull() {
            when(contentSafety.labelFor(any(), any())).thenReturn(java.util.Optional.empty());

            assertThat(safety.labelFor(Uuid7.generate()))
                    .isNotNull()
                    .satisfies(l -> assertThat(l.isNone()).isTrue());
        }

        /** Absent keys mean no label, so the map is only the labelled minority. */
        @Test
        void labelsForReturnsOnlyTheLabelledComments() {
            UUID labelled = Uuid7.generate();
            UUID plain = Uuid7.generate();
            when(contentSafety.labelsFor(any(), anyCollection()))
                    .thenReturn(Map.of(labelled, label(true, false, false)));

            Map<UUID, ContentLabel> result = safety.labelsFor(List.of(labelled, plain));

            assertThat(result).containsOnlyKeys(labelled);
        }
    }

    @Nested
    @DisplayName("withheldAmong is only the labels that hide")
    class Withheld {

        @Test
        void includesARemovedComment() {
            UUID removed = Uuid7.generate();
            when(contentSafety.labelsFor(any(), anyCollection()))
                    .thenReturn(Map.of(removed, label(true, false, false)));

            assertThat(safety.withheldAmong(List.of(removed))).containsExactly(removed);
        }

        /**
         * An interstitial is a warning, not a refusal, and must not be collapsed into "hidden".
         *
         * <p>This is the assertion that keeps the enforcement ladder's middle rungs meaningful. Treating an
         * interstitial as withheld would silently upgrade "label this, let people click through" into "remove
         * this" for every comment — a different and more severe outcome than the reviewer chose, applied
         * platform-wide by a one-word mistake in this class.
         */
        @Test
        void excludesAnInterstitialBecauseThatIsAWarningNotARemoval() {
            UUID warned = Uuid7.generate();
            when(contentSafety.labelsFor(any(), anyCollection()))
                    .thenReturn(Map.of(warned, label(false, false, true)));

            assertThat(safety.withheldAmong(List.of(warned))).isEmpty();
        }

        /**
         * An adult gate is per-viewer and belongs to the evaluator, which knows the viewer's age band.
         *
         * <p>Excluding it here is correct for the same reason as the interstitial: withholding adult-labelled
         * content from everybody, including adults, is not the decision that was made.
         */
        @Test
        void excludesAnAdultGateBecauseThatDependsOnTheViewer() {
            UUID adultOnly = Uuid7.generate();
            when(contentSafety.labelsFor(any(), anyCollection()))
                    .thenReturn(Map.of(adultOnly, label(false, true, false)));

            assertThat(safety.withheldAmong(List.of(adultOnly))).isEmpty();
        }

        @Test
        void separatesTheHiddenFromTheMerelyLabelledInOnePage() {
            UUID removed = Uuid7.generate();
            UUID warned = Uuid7.generate();
            UUID plain = Uuid7.generate();
            when(contentSafety.labelsFor(any(), anyCollection())).thenReturn(Map.of(
                    removed, label(true, false, false),
                    warned, label(false, false, true)));

            Set<UUID> withheld = safety.withheldAmong(List.of(removed, warned, plain));

            assertThat(withheld).containsExactly(removed);
        }
    }

    @Nested
    @DisplayName("fail closed")
    class FailClosed {

        /**
         * A moderation-module failure must fail the read, not return "no label".
         *
         * <p>{@code ContentSafety}'s own contract says so, and the reason is the blast radius: an adapter that
         * caught this and answered {@link ContentLabel#NONE} would un-remove every removed comment on the
         * platform for the duration of the outage, simultaneously, with nothing in the logs to say so.
         *
         * <p>So this class adds no try/catch, and this test is what stops one being added later by somebody
         * making the thread view "more resilient".
         */
        @Test
        void aFailureToReadLabelsPropagates() {
            when(contentSafety.labelsFor(any(), anyCollection()))
                    .thenThrow(new RuntimeException("moderation unavailable"));

            assertThatThrownBy(() -> safety.withheldAmong(List.of(Uuid7.generate())))
                    .isInstanceOf(RuntimeException.class)
                    .hasMessageContaining("moderation unavailable");
        }

        @Test
        void aFailureToReadASingleLabelPropagates() {
            when(contentSafety.labelFor(any(), any()))
                    .thenThrow(new RuntimeException("moderation unavailable"));

            assertThatThrownBy(() -> safety.labelFor(Uuid7.generate()))
                    .isInstanceOf(RuntimeException.class);
        }
    }
}
