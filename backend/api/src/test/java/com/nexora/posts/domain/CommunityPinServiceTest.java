package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityModerationRecorder;
import com.nexora.communities.api.CommunityRole;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.CommunityPinRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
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
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("CommunityPinService: who may pin, what, and how many")
class CommunityPinServiceTest {

    private static final Instant NOW = Instant.parse("2025-06-01T10:00:00Z");
    private static final UUID COMMUNITY = Uuid7.generate();
    private static final UUID MODERATOR = Uuid7.generate();
    private static final UUID MEMBER = Uuid7.generate();

    private final CommunityPinRepository pins = Mockito.mock(CommunityPinRepository.class);
    private final PostRepository posts = Mockito.mock(PostRepository.class);
    private final PostService postService = Mockito.mock(PostService.class);
    private final CommunityAccess communities = Mockito.mock(CommunityAccess.class);
    private final CommunityModerationRecorder moderationLog = Mockito.mock(CommunityModerationRecorder.class);

    private CommunityPinService service(int max) {
        return new CommunityPinService(pins, posts, postService, communities, moderationLog,
                new CommunityPinProperties(max), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @BeforeEach
    void readableCommunity() {
        when(communities.canReadContent(COMMUNITY, MODERATOR)).thenReturn(true);
        when(communities.canReadContent(COMMUNITY, MEMBER)).thenReturn(true);
        when(communities.roleOf(COMMUNITY, MODERATOR)).thenReturn(Optional.of(CommunityRole.MODERATOR));
        when(communities.roleOf(COMMUNITY, MEMBER)).thenReturn(Optional.of(CommunityRole.MEMBER));
        when(postService.hydrateOrdered(any(), anyList())).thenReturn(List.of());
    }

    @Nested
    @DisplayName("the cap")
    class Cap {

        @Test
        @DisplayName("defaults to three and is clamped to 1-10")
        void defaultsAndClamps() {
            assertThat(new CommunityPinProperties(0).maxPerCommunity()).isEqualTo(3);
            assertThat(new CommunityPinProperties(-4).maxPerCommunity()).isEqualTo(3);
            assertThat(new CommunityPinProperties(50).maxPerCommunity()).isEqualTo(10);
            assertThat(new CommunityPinProperties(5).maxPerCommunity()).isEqualTo(5);
        }

        @Test
        @DisplayName("pinning past the cap is refused rather than evicting an older pin")
        void refusedAtTheCap() {
            PostEntity post = communityPost(COMMUNITY);
            when(posts.lockCommunityPost(COMMUNITY, post.getId())).thenReturn(List.of(post.getId()));
            when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
            when(pins.find(COMMUNITY, post.getId())).thenReturn(Optional.empty());
            when(pins.countLive(COMMUNITY)).thenReturn(3L);

            assertThatThrownBy(() -> service(3).pin(principal(MODERATOR), COMMUNITY, post.getId()))
                    .isInstanceOfSatisfying(NexoraException.class, error -> {
                        assertThat(error.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                        assertThat(error.details()).singleElement().satisfies(field -> {
                            assertThat(field.code()).isEqualTo("TOO_MANY_PINS");
                            assertThat(field.message()).contains("3");
                        });
                    });
            verify(pins, never()).save(any());
            verify(pins, never()).delete(any());
            verify(moderationLog, never()).recordPostAction(any(), any(), any(), any());
        }

        @Test
        @DisplayName("below the cap the pin is saved and written to the moderation log")
        void savedBelowTheCap() {
            PostEntity post = communityPost(COMMUNITY);
            when(posts.lockCommunityPost(COMMUNITY, post.getId())).thenReturn(List.of(post.getId()));
            when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
            when(pins.find(COMMUNITY, post.getId())).thenReturn(Optional.empty());
            when(pins.countLive(COMMUNITY)).thenReturn(2L);

            service(3).pin(principal(MODERATOR), COMMUNITY, post.getId());

            verify(pins).save(any(CommunityPinEntity.class));
            verify(moderationLog).recordPostAction(COMMUNITY, MODERATOR,
                    CommunityModerationRecorder.PostAction.POST_PINNED, post.getId());
        }

        @Test
        @DisplayName("re-pinning a pinned post is a no-op even at the cap")
        void idempotentAtTheCap() {
            PostEntity post = communityPost(COMMUNITY);
            when(posts.lockCommunityPost(COMMUNITY, post.getId())).thenReturn(List.of(post.getId()));
            when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
            when(pins.find(COMMUNITY, post.getId()))
                    .thenReturn(Optional.of(CommunityPinEntity.of(COMMUNITY, post.getId(), MODERATOR, NOW)));
            when(pins.countLive(COMMUNITY)).thenReturn(3L);

            service(3).pin(principal(MODERATOR), COMMUNITY, post.getId());

            verify(pins, never()).save(any());
            verify(moderationLog, never()).recordPostAction(any(), any(), any(), any());
        }
    }

    @Nested
    @DisplayName("authorization")
    class Authorization {

        @Test
        @DisplayName("an ordinary member gets 403 and nothing is written")
        void memberForbidden() {
            UUID postId = Uuid7.generate();
            assertThatThrownBy(() -> service(3).pin(principal(MEMBER), COMMUNITY, postId))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThatThrownBy(() -> service(3).unpin(principal(MEMBER), COMMUNITY, postId))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            verify(pins, never()).save(any());
            verify(pins, never()).delete(any());
        }

        @Test
        @DisplayName("a community the caller cannot read is 404, not 403")
        void unreadableIsNotFound() {
            UUID outsider = Uuid7.generate();
            when(communities.canReadContent(COMMUNITY, outsider)).thenReturn(false);
            assertThatThrownBy(() -> service(3).pin(principal(outsider), COMMUNITY, Uuid7.generate()))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.COMMUNITY_NOT_FOUND));
            assertThatThrownBy(() -> service(3).pinned(principal(outsider), COMMUNITY))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.COMMUNITY_NOT_FOUND));
        }

        @Test
        @DisplayName("the owner may pin")
        void ownerMayPin() {
            UUID owner = Uuid7.generate();
            when(communities.canReadContent(COMMUNITY, owner)).thenReturn(true);
            when(communities.roleOf(COMMUNITY, owner)).thenReturn(Optional.of(CommunityRole.OWNER));
            PostEntity post = communityPost(COMMUNITY);
            when(posts.lockCommunityPost(COMMUNITY, post.getId())).thenReturn(List.of(post.getId()));
            when(posts.findLive(post.getId())).thenReturn(Optional.of(post));
            when(pins.find(COMMUNITY, post.getId())).thenReturn(Optional.empty());

            service(3).pin(principal(owner), COMMUNITY, post.getId());

            verify(pins).save(any(CommunityPinEntity.class));
        }

        @Test
        @DisplayName("a moderator cannot pin another community's post by id")
        void otherCommunityPostIsNotFound() {
            PostEntity elsewhere = communityPost(Uuid7.generate());
            when(posts.findLive(elsewhere.getId())).thenReturn(Optional.of(elsewhere));

            assertThatThrownBy(() -> service(3).pin(principal(MODERATOR), COMMUNITY, elsewhere.getId()))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
            verify(pins, never()).save(any());
        }

        @Test
        @DisplayName("a post held for approval cannot be pinned")
        void heldPostIsNotFound() {
            PostEntity held = PostEntity.publishToCommunity(Uuid7.generate(), MEMBER, PostEntity.Kind.TEXT,
                    "waiting", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                    COMMUNITY, true, NOW);
            when(posts.lockCommunityPost(COMMUNITY, held.getId())).thenReturn(List.of(held.getId()));
            when(posts.findLive(held.getId())).thenReturn(Optional.of(held));

            assertThatThrownBy(() -> service(3).pin(principal(MODERATOR), COMMUNITY, held.getId()))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
        }
    }

    @Nested
    @DisplayName("unpin")
    class Unpin {

        @Test
        @DisplayName("removes the pin and logs it")
        void removesAndLogs() {
            UUID postId = Uuid7.generate();
            CommunityPinEntity pin = CommunityPinEntity.of(COMMUNITY, postId, MODERATOR, NOW);
            when(pins.find(COMMUNITY, postId)).thenReturn(Optional.of(pin));

            service(3).unpin(principal(MODERATOR), COMMUNITY, postId);

            verify(pins).delete(pin);
            verify(moderationLog).recordPostAction(COMMUNITY, MODERATOR,
                    CommunityModerationRecorder.PostAction.POST_UNPINNED, postId);
        }

        @Test
        @DisplayName("unpinning something that is not pinned is not an error and logs nothing")
        void idempotent() {
            UUID postId = Uuid7.generate();
            when(pins.find(COMMUNITY, postId)).thenReturn(Optional.empty());

            service(3).unpin(principal(MODERATOR), COMMUNITY, postId);

            verify(pins, never()).delete(any());
            verify(moderationLog, never()).recordPostAction(any(), any(), any(), any());
        }
    }

    private static PostEntity communityPost(UUID communityId) {
        return PostEntity.publishToCommunity(Uuid7.generate(), MEMBER, PostEntity.Kind.TEXT, "hello",
                Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, communityId, false, NOW);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
