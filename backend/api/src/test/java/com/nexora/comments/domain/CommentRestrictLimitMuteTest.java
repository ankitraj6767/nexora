package com.nexora.comments.domain;

import com.nexora.comments.api.CommentCreated;
import com.nexora.comments.api.CommentEvents;
import com.nexora.comments.api.CommentView;
import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Restrict and interaction limits hold a comment silently; keyword mutes collapse it for the muting viewer only.
 */
@DisplayName("comments: restrict, interaction limits and keyword mutes")
class CommentRestrictLimitMuteTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final UUID postId = Uuid7.generate();
    private final UUID author = Uuid7.generate();
    private final UUID commenter = Uuid7.generate();

    private final CommentRepository comments = Mockito.mock(CommentRepository.class);
    private final CommentControlRepository controls = Mockito.mock(CommentControlRepository.class);
    private final PostAccess posts = Mockito.mock(PostAccess.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final CommentSafety safety = Mockito.mock(CommentSafety.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final ViewerReactions reactions = Mockito.mock(ViewerReactions.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final EffectiveLimits limits = Mockito.mock(EffectiveLimits.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final InteractionLimits interactionLimits = Mockito.mock(InteractionLimits.class);
    private final MutedKeywords mutedKeywords = Mockito.mock(MutedKeywords.class);

    private final CommentService service = new CommentService(comments, controls, posts, privacy, new CommentReaderGate(comments, posts, safety, socialGraph), accounts,
            reactions, Mockito.mock(RateLimiter.class), events, Clock.fixed(NOW, ZoneOffset.UTC),
            PropertiesFixture.defaults(), limits, Mockito.mock(SignedCursor.class),
            Mockito.mock(LinkGuard.class), interactionLimits, mutedKeywords);

    CommentRestrictLimitMuteTest() {
        when(accounts.lockStateForSecurityChange(any())).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
        when(comments.findLivePostId(any())).thenAnswer(call ->
                comments.findLive(call.getArgument(0)).map(CommentEntity::getPostId));
        when(limits.current()).thenReturn(PropertiesFixture.defaults().limits());
        when(posts.resolveForActor(any(), eq(postId))).thenReturn(Optional.of(
                new PostAccess.PostFacts(postId, author, PostEntity.ReplySettings.EVERYONE)));
        when(controls.findById(any())).thenReturn(Optional.empty());
        when(mutedKeywords.matcherFor(any(), any())).thenReturn(MutedKeywordMatcher.NONE);
        relationship(false);
    }

    private void relationship(boolean authorRestrictsCommenter) {
        when(privacy.relationshipFor(any(), eq(author))).thenReturn(new Relationship(commenter, author, false, false,
                false, false, false, false, false, authorRestrictsCommenter, -1));
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    private CommentEntity saved() {
        ArgumentCaptor<CommentEntity> captor = ArgumentCaptor.forClass(CommentEntity.class);
        verify(comments).save(captor.capture());
        return captor.getValue();
    }

    @Nested
    @DisplayName("silent holds")
    class SilentHolds {

        @Test
        @DisplayName("a restricted commenter's comment is held, announced to nobody, and looks published to them")
        void restricted() {
            relationship(true);
            CommentView view = service.create(principal(commenter), postId, null, "first!");

            CommentEntity comment = saved();
            assertThat(comment.getState()).isEqualTo(CommentEntity.State.HELD);
            assertThat(comment.getHeldReason()).isEqualTo(CommentEntity.HeldReason.RESTRICTED);
            // The restricted account must not be able to tell.
            assertThat(view.state()).isEqualTo("PUBLISHED");
            assertThat(view.pendingReview()).isFalse();
            verify(events, never()).publish(any(CommentCreated.class));
            verify(events, never()).publish(any(CommentEvents.CommentHeldForReview.class));
            verify(posts, never()).adjustCommentCount(any(), anyInt());
        }

        @Test
        @DisplayName("a commenter the post author's limits cover is held the same silent way")
        void limited() {
            when(interactionLimits.limits(author, commenter, InteractionLimits.Surface.COMMENTS)).thenReturn(true);
            CommentView view = service.create(principal(commenter), postId, null, "hello");

            assertThat(saved().getHeldReason()).isEqualTo(CommentEntity.HeldReason.LIMITED);
            assertThat(view.state()).isEqualTo("PUBLISHED");
            assertThat(view.pendingReview()).isFalse();
        }

        @Test
        @DisplayName("the post author sees the silently held comment as HELD in the approval queue")
        void restrictorSeesItHeld() {
            CommentEntity held = CommentEntity.topLevel(Uuid7.generate(), postId, commenter, "hi",
                    CommentEntity.HeldReason.RESTRICTED, NOW);
            when(comments.findHeld(eq(postId), any())).thenReturn(List.of(held));

            List<CommentView> queue = service.heldForReview(principal(author), postId);
            assertThat(queue).singleElement().satisfies(v -> {
                assertThat(v.state()).isEqualTo("HELD");
                assertThat(v.canModerate()).isTrue();
            });
        }

        @Test
        @DisplayName("approval publishes it and clears the reason; the post author's controls still label their holds")
        void approvalAndControls() {
            CommentEntity held = CommentEntity.topLevel(Uuid7.generate(), postId, commenter, "hi",
                    CommentEntity.HeldReason.LIMITED, NOW);
            when(comments.findLive(held.getId())).thenReturn(Optional.of(held));
            service.approve(principal(author), held.getId());
            assertThat(held.isPublished()).isTrue();
            assertThat(held.getHeldReason()).isNull();
            verify(posts).adjustCommentCount(postId, 1);

            Mockito.clearInvocations(comments, events);
            CommentControlEntity control = new CommentControlEntity(author);
            control.update(null, PrivacyLevel.FOLLOWERS, null);
            when(controls.findById(author)).thenReturn(Optional.of(control));
            CommentView view = service.create(principal(commenter), postId, null, "hello");
            assertThat(saved().getHeldReason()).isEqualTo(CommentEntity.HeldReason.CONTROLS);
            assertThat(view.pendingReview()).as("an ordinary hold is labelled, as before").isTrue();
            verify(events).publish(any(CommentEvents.CommentHeldForReview.class));
        }
    }

    @Nested
    @DisplayName("keyword mutes in threads")
    class KeywordMutes {

        private final UUID reader = Uuid7.generate();

        private void thread(CommentEntity... roots) {
            when(comments.findTopLevel(eq(postId), any(), any())).thenReturn(List.of(roots));
            when(comments.findRepliesForRoots(any())).thenReturn(List.of());
            when(safety.labelsFor(any(), any())).thenReturn(java.util.Map.of());
            when(socialGraph.blockedAmong(any(), any())).thenReturn(Set.of());
            when(accounts.findAllById(any())).thenReturn(List.of());
            when(reactions.ownReactionsAmong(any(), any(), any())).thenReturn(Map.of());
            when(mutedKeywords.matcherFor(reader, MutedKeywords.Surface.CONTENT))
                    .thenReturn(MutedKeywordMatcher.of(List.of("spoilers")));
        }

        @Test
        @DisplayName("a matching comment is collapsed with its body withheld; showMuted reveals it, still flagged")
        void collapses() {
            CommentEntity muted = CommentEntity.topLevel(Uuid7.generate(), postId, commenter, "Big SPOILERS below",
                    (CommentEntity.HeldReason) null, NOW);
            CommentEntity fine = CommentEntity.topLevel(Uuid7.generate(), postId, commenter, "spoiler-free zone",
                    (CommentEntity.HeldReason) null, NOW);
            thread(muted, fine);

            List<CommentView> page = service.thread(principal(reader), postId, NOW.minusSeconds(3600), 20, false);
            assertThat(page).hasSize(2);
            assertThat(page.get(0).collapsed()).isTrue();
            assertThat(page.get(0).body()).isNull();
            assertThat(page.get(1).collapsed()).isFalse();
            assertThat(page.get(1).body()).isEqualTo("spoiler-free zone");

            List<CommentView> revealed = service.thread(principal(reader), postId, NOW.minusSeconds(3600), 20, true);
            assertThat(revealed.get(0).collapsed()).isTrue();
            assertThat(revealed.get(0).body()).isEqualTo("Big SPOILERS below");
        }

        @Test
        @DisplayName("the reader's own comment is never collapsed")
        void ownNeverCollapsed() {
            CommentEntity own = CommentEntity.topLevel(Uuid7.generate(), postId, reader, "no spoilers from me",
                    (CommentEntity.HeldReason) null, NOW);
            thread(own);
            assertThat(service.thread(principal(reader), postId, NOW.minusSeconds(3600), 20, false))
                    .singleElement().satisfies(v -> assertThat(v.collapsed()).isFalse());
        }
    }

    @Test
    @DisplayName("a delete publishes CommentDeleted with who deleted it and whether it had been published")
    void deleteEvent() {
        CommentEntity comment = CommentEntity.topLevel(Uuid7.generate(), postId, commenter, "bye",
                (CommentEntity.HeldReason) null, NOW);
        when(comments.findLive(comment.getId())).thenReturn(Optional.of(comment));
        service.delete(principal(author), comment.getId());

        ArgumentCaptor<CommentEvents.CommentDeleted> event = ArgumentCaptor.forClass(CommentEvents.CommentDeleted.class);
        verify(events).publish(event.capture());
        assertThat(event.getValue().deletedBy()).isEqualTo(author);
        assertThat(event.getValue().wasPublished()).isTrue();
    }
}
