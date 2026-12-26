package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityModerationRecorder;
import com.nexora.communities.api.CommunityRole;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.CommunityRemovalReason;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("CommunityPostRemovalService: moderators remove a published community post")
class CommunityPostRemovalServiceTest {

    private static final Instant NOW = Instant.parse("2025-06-01T10:00:00Z");
    private static final UUID COMMUNITY = Uuid7.generate();
    private static final UUID OTHER_COMMUNITY = Uuid7.generate();
    private static final UUID OWNER = Uuid7.generate();
    private static final UUID MODERATOR = Uuid7.generate();
    private static final UUID CO_MODERATOR = Uuid7.generate();
    private static final UUID MEMBER = Uuid7.generate();
    private static final UUID OUTSIDER = Uuid7.generate();

    private final PostRepository posts = Mockito.mock(PostRepository.class);
    private final CommunityAccess communities = Mockito.mock(CommunityAccess.class);
    private final CommunityModerationRecorder moderationLog = Mockito.mock(CommunityModerationRecorder.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);

    private final CommunityPostRemovalService service = new CommunityPostRemovalService(
            posts, communities, moderationLog, socialGraph, events, Clock.fixed(NOW, ZoneOffset.UTC));

    @BeforeEach
    void community() {
        for (UUID reader : new UUID[]{OWNER, MODERATOR, CO_MODERATOR, MEMBER}) {
            when(communities.canReadContent(COMMUNITY, reader)).thenReturn(true);
        }
        when(communities.roleOf(COMMUNITY, OWNER)).thenReturn(Optional.of(CommunityRole.OWNER));
        when(communities.roleOf(COMMUNITY, MODERATOR)).thenReturn(Optional.of(CommunityRole.MODERATOR));
        when(communities.roleOf(COMMUNITY, CO_MODERATOR)).thenReturn(Optional.of(CommunityRole.MODERATOR));
        when(communities.roleOf(COMMUNITY, MEMBER)).thenReturn(Optional.of(CommunityRole.MEMBER));
    }

    @Nested
    @DisplayName("removing")
    class Removing {

        @Test
        @DisplayName("archives and marks the post, logs POST_REMOVED with the note, decrements, and publishes the event")
        void removes() {
            PostEntity post = published(MEMBER, COMMUNITY);

            boolean removed = service.remove(principal(MODERATOR), COMMUNITY, post.getId(),
                    CommunityRemovalReason.OFF_TOPIC, "  belongs in #sales  ");

            assertThat(removed).isTrue();
            assertThat(post.isRemovedByCommunity()).isTrue();
            assertThat(post.isArchived()).as("hidden by the archive rules").isTrue();
            assertThat(post.getCommunityRemovalReason()).isEqualTo(CommunityRemovalReason.OFF_TOPIC);
            assertThat(post.getCommunityRemovedAt()).isEqualTo(NOW);
            assertThat(post.unarchive()).as("the author cannot undo a removal").isFalse();
            assertThat(post.isArchived()).isTrue();
            verify(posts).save(post);
            verify(moderationLog).recordPostAction(COMMUNITY, MODERATOR,
                    CommunityModerationRecorder.PostAction.POST_REMOVED, post.getId(), "OFF_TOPIC: belongs in #sales");
            verify(communities).adjustPostCount(COMMUNITY, -1);

            ArgumentCaptor<DomainEvent> event = ArgumentCaptor.forClass(DomainEvent.class);
            verify(events).publish(event.capture());
            assertThat(event.getValue()).isInstanceOfSatisfying(PostEvents.PostRemovedByCommunity.class, e -> {
                assertThat(e.postId()).isEqualTo(post.getId());
                assertThat(e.authorId()).isEqualTo(MEMBER);
                assertThat(e.communityId()).isEqualTo(COMMUNITY);
                assertThat(e.removedBy()).isEqualTo(MODERATOR);
                assertThat(e.reason()).isEqualTo("OFF_TOPIC");
                assertThat(e.eventType()).isEqualTo(PostEvents.PostRemovedByCommunity.TYPE);
            });
        }

        @Test
        @DisplayName("with no note, the log carries the reason alone")
        void noNote() {
            PostEntity post = published(MEMBER, COMMUNITY);

            service.remove(principal(OWNER), COMMUNITY, post.getId(), CommunityRemovalReason.SPAM, "   ");

            verify(moderationLog).recordPostAction(COMMUNITY, OWNER,
                    CommunityModerationRecorder.PostAction.POST_REMOVED, post.getId(), "SPAM");
        }

        @Test
        @DisplayName("is idempotent: a second removal keeps the first reason and writes, logs and notifies nothing")
        void idempotent() {
            PostEntity post = published(MEMBER, COMMUNITY);
            service.remove(principal(MODERATOR), COMMUNITY, post.getId(), CommunityRemovalReason.SPAM, null);
            Mockito.clearInvocations(posts, moderationLog, events, communities);

            boolean again = service.remove(principal(CO_MODERATOR), COMMUNITY, post.getId(),
                    CommunityRemovalReason.HARASSMENT, "second look");

            assertThat(again).isFalse();
            assertThat(post.getCommunityRemovalReason()).isEqualTo(CommunityRemovalReason.SPAM);
            assertThat(post.getCommunityRemovedAt()).isEqualTo(NOW);
            verify(posts, never()).save(any());
            verify(moderationLog, never()).recordPostAction(any(), any(), any(), any(), any());
            verify(communities, never()).adjustPostCount(any(), anyInt());
            verify(events, never()).publish(any());
        }

        @Test
        @DisplayName("the entity refuses a second removal on its own, and a non-community post outright")
        void entityGuards() {
            PostEntity post = published(MEMBER, COMMUNITY);
            assertThat(post.removeFromCommunity(CommunityRemovalReason.SPAM, NOW)).isTrue();
            assertThat(post.removeFromCommunity(CommunityRemovalReason.OTHER, NOW.plusSeconds(60))).isFalse();
            assertThat(post.getCommunityRemovalReason()).isEqualTo(CommunityRemovalReason.SPAM);

            PostEntity personal = PostEntity.publish(Uuid7.generate(), MEMBER, PostEntity.Kind.TEXT, "hi",
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
            assertThatThrownBy(() -> personal.removeFromCommunity(CommunityRemovalReason.SPAM, NOW))
                    .isInstanceOf(IllegalStateException.class);
        }
    }

    @Nested
    @DisplayName("authorization")
    class Authorization {

        @Test
        @DisplayName("a plain member is refused with 403 and nothing changes")
        void memberRefused() {
            PostEntity post = published(OUTSIDER, COMMUNITY);

            assertCode(() -> service.remove(principal(MEMBER), COMMUNITY, post.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.FORBIDDEN);
            assertUntouched(post);
        }

        @Test
        @DisplayName("permission is rechecked after acquiring the scoped row lock")
        void moderatorPermissionRechecked() {
            PostEntity post = published(MEMBER, COMMUNITY);
            when(communities.roleOf(COMMUNITY, MODERATOR))
                    .thenReturn(Optional.of(CommunityRole.MODERATOR)).thenReturn(Optional.of(CommunityRole.MEMBER));
            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, post.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.FORBIDDEN);
            assertUntouched(post);
        }

        @Test
        @DisplayName("a community the caller cannot read is 404, not 403")
        void unreadableCommunity() {
            PostEntity post = published(MEMBER, COMMUNITY);

            assertCode(() -> service.remove(principal(OUTSIDER), COMMUNITY, post.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.COMMUNITY_NOT_FOUND);
            assertUntouched(post);
        }

        @Test
        @DisplayName("a moderator cannot remove a fellow moderator's or the owner's post")
        void mustOutrankTheAuthor() {
            PostEntity byModerator = published(CO_MODERATOR, COMMUNITY);
            PostEntity byOwner = published(OWNER, COMMUNITY);

            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, byModerator.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.FORBIDDEN);
            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, byOwner.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.FORBIDDEN);
            assertUntouched(byModerator);
            assertUntouched(byOwner);
        }

        @Test
        @DisplayName("the owner may remove a moderator's post, and a post by somebody who has left")
        void ownerOutranksModerators() {
            PostEntity byModerator = published(CO_MODERATOR, COMMUNITY);
            PostEntity byFormerMember = published(OUTSIDER, COMMUNITY);

            assertThat(service.remove(principal(OWNER), COMMUNITY, byModerator.getId(),
                    CommunityRemovalReason.BREAKS_RULES, null)).isTrue();
            assertThat(service.remove(principal(MODERATOR), COMMUNITY, byFormerMember.getId(),
                    CommunityRemovalReason.BREAKS_RULES, null)).isTrue();
        }

        @Test
        @DisplayName("another community's post is 404, whatever the moderator's standing there")
        void otherCommunity() {
            PostEntity elsewhere = published(MEMBER, OTHER_COMMUNITY);

            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, elsewhere.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.POST_NOT_FOUND);
            assertUntouched(elsewhere);
        }

        @Test
        @DisplayName("a held post is decided through reject, and an author-archived one is invisible: both 404")
        void onlyPublishedAndUnarchived() {
            PostEntity held = PostEntity.publishToCommunity(Uuid7.generate(), MEMBER, PostEntity.Kind.TEXT, "hi",
                    Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, COMMUNITY, true, NOW);
            when(posts.lockCommunityPost(COMMUNITY, held.getId())).thenReturn(List.of(held.getId()));
            when(posts.findLive(held.getId())).thenReturn(Optional.of(held));
            PostEntity archived = published(MEMBER, COMMUNITY);
            archived.archive(NOW);

            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, held.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.POST_NOT_FOUND);
            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, archived.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.POST_NOT_FOUND);
            assertThat(held.isRemovedByCommunity()).isFalse();
            assertThat(archived.isRemovedByCommunity()).isFalse();
            verify(events, never()).publish(any());
        }

        @Test
        @DisplayName("a missing post is 404")
        void missing() {
            UUID missing = Uuid7.generate();
            when(posts.findLive(missing)).thenReturn(Optional.empty());

            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, missing,
                    CommunityRemovalReason.SPAM, null), ErrorCode.POST_NOT_FOUND);
        }

        @Test
        @DisplayName("a reason is required and the note is capped")
        void validation() {
            PostEntity post = published(MEMBER, COMMUNITY);

            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, post.getId(), null, null),
                    ErrorCode.VALIDATION_FAILED);
            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, post.getId(),
                    CommunityRemovalReason.OTHER, "x".repeat(CommunityPostRemovalService.NOTE_MAX + 1)),
                    ErrorCode.VALIDATION_FAILED);
            assertUntouched(post);
        }
    }

    @Nested
    @DisplayName("blocks")
    class Blocks {

        @Test
        @DisplayName("a moderator in a block with the author, either way, gets the same 404 as a missing post")
        void blockedModerator() {
            PostEntity post = published(MEMBER, COMMUNITY);
            when(socialGraph.blockedEitherWay(MODERATOR, MEMBER)).thenReturn(true);
            UUID missing = Uuid7.generate();
            when(posts.findLive(missing)).thenReturn(Optional.empty());

            NexoraException blocked = catchNexora(() -> service.remove(principal(MODERATOR), COMMUNITY,
                    post.getId(), CommunityRemovalReason.HARASSMENT, null));
            NexoraException absent = catchNexora(() -> service.remove(principal(MODERATOR), COMMUNITY, missing,
                    CommunityRemovalReason.HARASSMENT, null));

            assertThat(blocked.code()).isEqualTo(ErrorCode.POST_NOT_FOUND).isEqualTo(absent.code());
            assertThat(blocked.getMessage()).isEqualTo(absent.getMessage());
            assertUntouched(post);
        }

        @Test
        @DisplayName("the block is checked before the idempotency short-circuit, so it does not reveal a removal")
        void blockBeforeIdempotency() {
            PostEntity post = published(MEMBER, COMMUNITY);
            service.remove(principal(CO_MODERATOR), COMMUNITY, post.getId(), CommunityRemovalReason.SPAM, null);
            when(socialGraph.blockedEitherWay(MODERATOR, MEMBER)).thenReturn(true);

            assertCode(() -> service.remove(principal(MODERATOR), COMMUNITY, post.getId(),
                    CommunityRemovalReason.SPAM, null), ErrorCode.POST_NOT_FOUND);
        }

        @Test
        @DisplayName("an unblocked co-moderator still decides it")
        void otherModeratorDecides() {
            PostEntity post = published(MEMBER, COMMUNITY);
            when(socialGraph.blockedEitherWay(MODERATOR, MEMBER)).thenReturn(true);

            assertThat(service.remove(principal(CO_MODERATOR), COMMUNITY, post.getId(),
                    CommunityRemovalReason.HARASSMENT, null)).isTrue();
        }
    }

    // ------------------------------------------------------------------ helpers

    private PostEntity published(UUID authorId, UUID communityId) {
        PostEntity post = PostEntity.publishToCommunity(Uuid7.generate(), authorId, PostEntity.Kind.TEXT, "hello",
                Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, communityId, false, NOW);
        when(posts.lockCommunityPost(communityId, post.getId())).thenReturn(List.of(post.getId()));
        when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
        return post;
    }

    private void assertUntouched(PostEntity post) {
        assertThat(post.isRemovedByCommunity()).isFalse();
        assertThat(post.isArchived()).isFalse();
        verify(posts, never()).save(post);
        verify(events, never()).publish(any());
        verify(moderationLog, never()).recordPostAction(any(), any(), any(), any(), any());
    }

    private static void assertCode(Runnable call, ErrorCode code) {
        assertThat(catchNexora(call).code()).isEqualTo(code);
    }

    private static NexoraException catchNexora(Runnable call) {
        try {
            call.run();
        } catch (NexoraException error) {
            return error;
        }
        throw new AssertionError("expected a NexoraException");
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
