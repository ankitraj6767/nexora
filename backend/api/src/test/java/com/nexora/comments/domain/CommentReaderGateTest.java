package com.nexora.comments.domain;

import com.nexora.comments.infrastructure.CommentControlRepository;
import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class CommentReaderGateTest {

    private static final Instant NOW = Instant.parse("2026-12-25T10:00:00Z");
    private static final UUID POST = UUID.randomUUID();
    private static final UUID OWNER = UUID.randomUUID();
    private static final UUID ROOT_AUTHOR = UUID.randomUUID();
    private static final UUID MID_AUTHOR = UUID.randomUUID();
    private static final UUID READER = UUID.randomUUID();
    private static final NexoraPrincipal VIEWER = principal(READER, NexoraPrincipal.AgeBand.ADULT_18_PLUS);
    private final CommentRepository comments = mock(CommentRepository.class);
    private final PostAccess posts = mock(PostAccess.class);
    private final CommentSafety safety = mock(CommentSafety.class);
    private final SocialGraph graph = mock(SocialGraph.class);
    private final CommentReaderGate gate = new CommentReaderGate(comments, posts, safety, graph);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final CommentService service;
    private final CommentReactableTarget reactable = new CommentReactableTarget(comments, gate);
    private final CommentTextService text = new CommentTextService(
            (reader, id) -> serviceFacts(reader, id), comments);
    private final PostAccess.PostFacts post =
            new PostAccess.PostFacts(POST, OWNER, PostEntity.ReplySettings.EVERYONE);
    private final CommentEntity root = CommentEntity.topLevel(UUID.randomUUID(), POST, ROOT_AUTHOR, "root",
            CommentEntity.State.PUBLISHED, NOW);
    private final CommentEntity middle = CommentEntity.reply(UUID.randomUUID(), root, MID_AUTHOR, "middle",
            CommentEntity.State.PUBLISHED, NOW.plusSeconds(1));
    private final CommentEntity leaf = CommentEntity.reply(UUID.randomUUID(), middle, READER, "leaf",
            CommentEntity.State.PUBLISHED, NOW.plusSeconds(2));

    CommentReaderGateTest() {
        EffectiveLimits limits = mock(EffectiveLimits.class);
        when(limits.current()).thenReturn(PropertiesFixture.defaults().limits());
        PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
        when(privacy.relationshipFor(any(), eq(OWNER))).thenReturn(new Relationship(READER, OWNER, false,
                false, false, false, false, false, false, false, -1));
        var accounts = mock(AccountDirectory.class);
        when(accounts.lockStateForSecurityChange(any())).thenReturn(Optional.of(NexoraPrincipal.AccountState.ACTIVE));
        when(comments.findLivePostId(any())).thenAnswer(call ->
                comments.findLive(call.getArgument(0)).map(CommentEntity::getPostId));
        service = new CommentService(comments, mock(CommentControlRepository.class), posts, privacy, gate,
                accounts, mock(ViewerReactions.class), mock(RateLimiter.class), events,
                Clock.fixed(NOW, ZoneOffset.UTC), PropertiesFixture.defaults(), limits,
                mock(SignedCursor.class), mock(LinkGuard.class), mock(InteractionLimits.class),
                mock(MutedKeywords.class));
        when(posts.resolveForActor(any(), eq(POST))).thenReturn(Optional.of(post));
        when(safety.labelsFor(any(), any())).thenReturn(Map.of());
        when(graph.blockedAmong(any(), any())).thenReturn(Set.of());
        for (CommentEntity c : List.of(root, middle, leaf)) {
            when(comments.findLive(c.getId())).thenReturn(Optional.of(c));
        }
    }

    private Optional<com.nexora.comments.api.CommentAccess.CommentFacts> serviceFacts(
            NexoraPrincipal reader, UUID id) {
        return service.resolveForReader(reader, id);
    }

    @Test
    void blockEitherDirectionHidesAncestorAndEveryDirectSurfaceWithoutRemovingOwnedDelete() {
        when(graph.blockedAmong(eq(READER), any())).thenReturn(Set.of(MID_AUTHOR));
        assertThat(gate.visibleAmong(VIEWER, POST, List.of(leaf, middle, root))).containsExactly(root.getId());
        assertThat(service.resolveForReader(VIEWER, leaf.getId())).isEmpty();
        assertThat(text.readableBy(VIEWER, leaf.getId())).isEmpty();
        assertThat(reactable.resolveForActor(VIEWER, leaf.getId())).isEmpty();
        assertThatThrownBy(() -> service.create(VIEWER, POST, leaf.getId(), "reply"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.COMMENT_NOT_FOUND));
        verify(comments, never()).save(any());
        verify(events, never()).publish(any());

        // Own erasure remains available even when ordinary-reader access to the ancestry is lost.
        service.delete(VIEWER, leaf.getId());
        assertThat(leaf.isDeleted()).isTrue();
        verify(comments).save(leaf);
    }

    @Test
    void moderationAndAbsentAncestorApplyToThreadAndDirectTarget() {
        when(safety.labelsFor(any(), eq("IN"))).thenReturn(Map.of(root.getId(),
                new ContentLabel(true, false, false)));
        assertThat(gate.visibleAmong(VIEWER, POST, List.of(root, middle, leaf))).isEmpty();
        assertThat(service.resolveForReader(VIEWER, leaf.getId())).isEmpty();
        assertThat(reactable.resolveForActor(VIEWER, leaf.getId())).isEmpty();
        when(safety.labelsFor(any(), eq("IN"))).thenReturn(Map.of());
        when(comments.findLive(middle.getId())).thenReturn(Optional.empty());
        assertThat(gate.visibleAmong(VIEWER, POST, List.of(root, leaf))).containsExactly(root.getId());
        assertThat(gate.resolve(VIEWER, leaf.getId())).isEmpty();
    }

    @Test
    void adultRuleIsConsistentAndInterstitialRemainsReadable() {
        when(safety.labelsFor(any(), eq("IN"))).thenReturn(Map.of(root.getId(),
                new ContentLabel(false, true, true)));
        NexoraPrincipal minor = principal(READER, NexoraPrincipal.AgeBand.MINOR_13_17);
        assertThat(gate.visibleAmong(minor, POST, List.of(root, middle, leaf))).isEmpty();
        assertThat(gate.resolve(minor, leaf.getId())).isEmpty();
        assertThat(gate.resolve(VIEWER, leaf.getId())).isPresent();
        when(safety.labelsFor(any(), any())).thenReturn(Map.of(root.getId(),
                new ContentLabel(false, false, true)));
        assertThat(gate.resolve(minor, leaf.getId())).isPresent();
    }

    @Test
    void ordinaryVisibleRepliesRetainAuthorizedParentFactsAndOwnHeldIsNotReactable() {
        assertThat(service.resolveForReader(VIEWER, leaf.getId())).get()
                .satisfies(facts -> assertThat(facts.replyToAuthorId()).isEqualTo(MID_AUTHOR));
        assertThat(text.readableBy(VIEWER, leaf.getId())).isPresent();
        assertThat(reactable.resolveForActor(VIEWER, leaf.getId())).isPresent();
        CommentEntity held = CommentEntity.topLevel(UUID.randomUUID(), POST, READER, "held",
                CommentEntity.State.HELD, NOW);
        when(comments.findLive(held.getId())).thenReturn(Optional.of(held));
        assertThat(gate.resolve(VIEWER, held.getId())).isPresent();
        assertThat(reactable.resolveForActor(VIEWER, held.getId())).isEmpty();
        assertThat(gate.resolve(principal(OWNER, NexoraPrincipal.AgeBand.ADULT_18_PLUS), held.getId()))
                .isEmpty();
    }

    private static NexoraPrincipal principal(UUID id, NexoraPrincipal.AgeBand band) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, band, Set.of("pwd"), null, null, "en", "IN");
    }
}
