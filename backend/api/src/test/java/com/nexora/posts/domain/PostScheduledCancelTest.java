package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.pages.api.PageRole;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostDeleted;
import com.nexora.posts.infrastructure.BookmarkRepository;
import com.nexora.posts.infrastructure.CustomAudienceMemberRepository;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.posts.infrastructure.LinkPreviewStore;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostMediaRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;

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
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class PostScheduledCancelTest {

    private static final Instant NOW = Instant.parse("2026-10-01T12:00:00Z");
    private static final UUID AUTHOR = Uuid7.generate();

    private final PostRepository posts = mock(PostRepository.class);
    private final MediaAccess media = mock(MediaAccess.class);
    private final PageAccess pages = mock(PageAccess.class);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final PostService service = service();

    @SuppressWarnings("unchecked")
    private PostService service() {
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        return new PostService(posts, mock(PostEntityRefRepository.class),
                mock(CustomAudienceMemberRepository.class), mock(PostMediaRepository.class),
                mock(PostEntityExtractor.class), mock(PrivacyDecisionService.class),
                new VisibilityEvaluator(), mock(PostVisibility.class), mock(AccountDirectory.class),
                mock(ViewerReactions.class), media, mock(RestrictionCheck.class), mock(BookmarkRepository.class),
                mock(PollService.class), mock(RateLimiter.class), events, mock(CommunityAccess.class), pages,
                clock, PropertiesFixture.defaults(), mock(EffectiveLimits.class), mock(HashtagStore.class),
                mock(SocialGraph.class), new SignedCursor(PropertiesFixture.defaults(), clock),
                new PostSchedulingProperties(true, null, null, 0, 0, null), mock(LinkGuard.class),
                mock(ObjectProvider.class), mock(LinkPreviewStore.class), mock(LinkPreviewEnqueuer.class));
    }

    @Test
    void removesOnlyTheStillScheduledOwnPostWithOrdinaryRetention() {
        PostEntity post = ordinaryPost();
        post.holdUntil(NOW.plusSeconds(900));
        UUID id = post.getId();
        when(posts.lockScheduled(id)).thenReturn(List.of(id)).thenReturn(List.of());
        when(posts.findLive(id)).thenReturn(Optional.of(post));

        service.cancelScheduled(principal(AUTHOR), id);
        assertUnavailable(id);
        assertThat(post.getDeletedAt()).isEqualTo(NOW);
        var order = inOrder(posts, media, events);
        order.verify(posts).lockScheduled(id);
        order.verify(posts).findLive(id);
        order.verify(posts).save(post);
        order.verify(media).detachAll(MediaAccess.AttachmentTarget.POST, id);
        var event = ArgumentCaptor.forClass(PostDeleted.class);
        order.verify(events).publish(event.capture());
        assertThat(event.getValue()).satisfies(deleted -> {
            assertThat(deleted.postId()).isEqualTo(id);
            assertThat(deleted.authorId()).isEqualTo(AUTHOR);
            assertThat(deleted.deletedBy()).isEqualTo(AUTHOR);
            assertThat(deleted.soft()).isTrue();
        });
        verify(posts).save(post);
        verify(media).detachAll(MediaAccess.AttachmentTarget.POST, id);
        verify(events).publish(any(PostDeleted.class));
    }

    @Test
    void aNormallyPublishedPostDoesNotMatchTheScheduledLock() {
        PostEntity published = ordinaryPost();
        UUID id = published.getId();
        when(posts.lockScheduled(id)).thenReturn(List.of());

        assertUnavailable(id);
        assertThat(published.isPublished()).isTrue();
        assertThat(published.getDeletedAt()).isNull();
        verify(posts, never()).findLive(id);
        verifyNoDeletion();
    }

    @Test
    void rejectsANonScheduledProjectionEvenWhenTheRowLockWasReturned() {
        PostEntity published = ordinaryPost();
        UUID id = published.getId();
        when(posts.lockScheduled(id)).thenReturn(List.of(id));
        when(posts.findLive(id)).thenReturn(Optional.of(published));

        assertUnavailable(id);
        assertThat(published.getDeletedAt()).isNull();
        verifyNoDeletion();
    }

    @Test
    void ordinaryPublishedDeleteStillWorksForItsAuthor() {
        PostEntity published = ordinaryPost();
        UUID id = published.getId();
        when(posts.findOwnedLiveForUpdate(id, AUTHOR)).thenReturn(Optional.of(published));

        service.delete(principal(AUTHOR), id);
        assertThat(published.getDeletedAt()).isEqualTo(NOW);
        verify(posts, never()).lockScheduled(id);
        verify(posts).save(published);
        verify(media).detachAll(MediaAccess.AttachmentTarget.POST, id);
    }

    @Test
    void ordinaryPageAdminCanStillRemoveAPublishedPagePost() {
        UUID page = Uuid7.generate();
        UUID admin = Uuid7.generate();
        PostEntity published = PostEntity.publishAsPage(Uuid7.generate(), AUTHOR, page,
                PostEntity.Kind.TEXT, "Synthetic page post", Audience.PUBLIC,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
        UUID id = published.getId();
        when(posts.findLivePageId(id)).thenReturn(Optional.of(page));
        when(posts.findPageLiveForUpdate(id, page)).thenReturn(Optional.of(published));
        when(pages.rolesOf(admin)).thenReturn(Map.of(page, PageRole.ADMIN));

        service.delete(principal(admin), id);
        assertThat(published.getDeletedAt()).isEqualTo(NOW);
        verify(posts, never()).lockScheduled(id);
        verify(posts).save(published);
    }

    private void assertUnavailable(UUID id) {
        assertThatThrownBy(() -> service.cancelScheduled(principal(AUTHOR), id))
                .isInstanceOfSatisfying(NexoraException.class,
                        error -> assertThat(error.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
    }

    private void verifyNoDeletion() {
        verify(posts, never()).save(any(PostEntity.class));
        verifyNoInteractions(media, events);
    }

    private static PostEntity ordinaryPost() {
        return PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "Synthetic post",
                Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
