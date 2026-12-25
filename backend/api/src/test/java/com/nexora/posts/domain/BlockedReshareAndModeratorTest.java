package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityRole;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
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
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Two block rules from {@code PRIVACY_MODEL.md} §4.1 that live in {@code posts}: third-party pure reposts of a blocked
 * author are dropped from list surfaces, and a community moderator in a block with a pending post's author cannot
 * decide it by id.
 */
@DisplayName("posts: blocked-author reshares and blocked community moderators")
class BlockedReshareAndModeratorTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID RESHARER = Uuid7.generate();
    private static final UUID BLOCKED_AUTHOR = Uuid7.generate();
    private static final UUID OPEN_AUTHOR = Uuid7.generate();
    private static final UUID COMMUNITY = Uuid7.generate();

    private final PostRepository posts = Mockito.mock(PostRepository.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final CommunityAccess communities = Mockito.mock(CommunityAccess.class);
    private final com.nexora.platform.config.EffectiveLimits limits =
            Mockito.mock(com.nexora.platform.config.EffectiveLimits.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private PostService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        when(limits.current()).thenReturn(PropertiesFixture.limits());
        service = new PostService(
                posts,
                Mockito.mock(com.nexora.posts.infrastructure.PostEntityRefRepository.class),
                Mockito.mock(com.nexora.posts.infrastructure.CustomAudienceMemberRepository.class),
                Mockito.mock(com.nexora.posts.infrastructure.PostMediaRepository.class),
                Mockito.mock(PostEntityExtractor.class),
                Mockito.mock(PrivacyDecisionService.class),
                new VisibilityEvaluator(),
                Mockito.mock(PostVisibility.class),
                Mockito.mock(AccountDirectory.class),
                Mockito.mock(com.nexora.reactions.api.ViewerReactions.class),
                Mockito.mock(com.nexora.media.api.MediaAccess.class),
                Mockito.mock(com.nexora.moderation.api.RestrictionCheck.class),
                Mockito.mock(com.nexora.posts.infrastructure.BookmarkRepository.class),
                Mockito.mock(PollService.class),
                Mockito.mock(com.nexora.platform.ratelimit.RateLimiter.class),
                Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class),
                communities,
                Mockito.mock(com.nexora.pages.api.PageAccess.class),
                clock,
                PropertiesFixture.defaults(),
                limits,
                Mockito.mock(HashtagStore.class),
                socialGraph,
                new SignedCursor(PropertiesFixture.defaults(), clock),
                new PostSchedulingProperties(true, null, null, 0, 0, null),
                Mockito.mock(com.nexora.platform.security.LinkGuard.class),
                Mockito.mock(org.springframework.beans.factory.ObjectProvider.class),
                Mockito.mock(com.nexora.posts.infrastructure.LinkPreviewStore.class),
                Mockito.mock(LinkPreviewEnqueuer.class));
    }

    // ------------------------------------------------------------------ reshares

    @Test
    @DisplayName("a third party's pure repost of a blocked author is dropped; quotes and other reposts stay")
    void blockedAuthorRepostDropped() {
        PostEntity blockedOriginal = original(BLOCKED_AUTHOR);
        PostEntity openOriginal = original(OPEN_AUTHOR);
        PostEntity repostOfBlocked = share(RESHARER, PostEntity.Kind.REPOST, blockedOriginal, null);
        PostEntity quoteOfBlocked = share(RESHARER, PostEntity.Kind.QUOTE, blockedOriginal, "my words");
        PostEntity repostOfOpen = share(RESHARER, PostEntity.Kind.REPOST, openOriginal, null);
        when(posts.findOriginalsByIdIn(anyCollection())).thenReturn(List.of(blockedOriginal, openOriginal));
        when(socialGraph.blockedAmong(eq(VIEWER), anyCollection())).thenReturn(Set.of(BLOCKED_AUTHOR));

        Set<UUID> dropped = service.resharesOfBlockedAuthors(VIEWER,
                List.of(repostOfBlocked, quoteOfBlocked, repostOfOpen));

        assertThat(dropped).containsExactly(repostOfBlocked.getId());
    }

    @Test
    @DisplayName("no reposts on the page, an anonymous reader, or the viewer's own repost: nothing is queried")
    void noWorkWhenNothingToCheck() {
        PostEntity plain = PostEntity.publish(Uuid7.generate(), RESHARER, PostEntity.Kind.TEXT, "hi",
                Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
        PostEntity ownRepost = share(VIEWER, PostEntity.Kind.REPOST, original(BLOCKED_AUTHOR), null);

        assertThat(service.resharesOfBlockedAuthors(VIEWER, List.of(plain, ownRepost))).isEmpty();
        assertThat(service.resharesOfBlockedAuthors(null,
                List.of(share(RESHARER, PostEntity.Kind.REPOST, original(BLOCKED_AUTHOR), null)))).isEmpty();
        verifyNoInteractions(socialGraph);
        verify(posts, never()).findOriginalsByIdIn(any());
    }

    // ------------------------------------------------------------------ community moderators

    @Test
    @DisplayName("a moderator in a block with the author cannot approve or reject the held post by id")
    void blockedModeratorRefused() {
        PostEntity held = PostEntity.publishToCommunity(Uuid7.generate(), BLOCKED_AUTHOR, PostEntity.Kind.TEXT,
                "held", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, COMMUNITY, true, NOW);
        when(communities.canReadContent(COMMUNITY, VIEWER)).thenReturn(true);
        when(communities.roleOf(COMMUNITY, VIEWER)).thenReturn(Optional.of(CommunityRole.MODERATOR));
        when(posts.lockCommunityPost(COMMUNITY, held.getId())).thenReturn(List.of(held.getId()));
        when(posts.findLive(held.getId())).thenReturn(Optional.of(held));
        when(socialGraph.blockedEitherWay(VIEWER, BLOCKED_AUTHOR)).thenReturn(true);

        assertThatThrownBy(() -> service.approveCommunityPost(principal(), COMMUNITY, held.getId()))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> service.rejectCommunityPost(principal(), COMMUNITY, held.getId()))
                .isInstanceOf(NexoraException.class);
        verify(socialGraph, times(2)).blockedEitherWay(VIEWER, BLOCKED_AUTHOR);
        verify(posts, never()).save(any());
        assertThat(held.isPendingApproval()).isTrue();
    }

    @Test
    @DisplayName("a held post whose every moderator is in a block with its author is detected, by whose block it is")
    void heldPostWithNoAvailableModerator() {
        PostEntity held = PostEntity.publishToCommunity(Uuid7.generate(), BLOCKED_AUTHOR, PostEntity.Kind.TEXT,
                "held", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, COMMUNITY, true, NOW);
        UUID owner = Uuid7.generate();
        List<UUID> moderators = List.of(owner, VIEWER);
        when(communities.moderatorIds(eq(COMMUNITY), anyInt())).thenReturn(moderators);

        // One moderator free: reviewable, and the block sets are not both needed.
        when(socialGraph.blockedAmong(BLOCKED_AUTHOR, moderators)).thenReturn(Set.of(VIEWER));
        assertThat(service.communityReviewRoute(held)).isEqualTo(CommunityModerationRouter.Route.REVIEWABLE);
        verify(socialGraph, never()).blockedByAmong(any(), anyCollection());

        // Every moderator in a block, all placed by the author: surfaced to the author.
        when(socialGraph.blockedAmong(BLOCKED_AUTHOR, moderators)).thenReturn(Set.of(owner, VIEWER));
        when(socialGraph.blockedByAmong(BLOCKED_AUTHOR, moderators)).thenReturn(Set.of(owner, VIEWER));
        assertThat(service.communityReviewRoute(held))
                .isEqualTo(CommunityModerationRouter.Route.AUTHOR_BLOCKED_ALL);

        // The owner blocked the author: just as stuck, but not something the author may learn.
        when(socialGraph.blockedByAmong(BLOCKED_AUTHOR, moderators)).thenReturn(Set.of(VIEWER));
        assertThat(service.communityReviewRoute(held)).isEqualTo(CommunityModerationRouter.Route.UNREVIEWABLE);

        // A published post, or one outside a community, is never routed.
        PostEntity published = original(BLOCKED_AUTHOR);
        assertThat(service.communityReviewRoute(published)).isEqualTo(CommunityModerationRouter.Route.REVIEWABLE);
    }

    // ------------------------------------------------------------------ fixtures

    private static PostEntity original(UUID author) {
        return PostEntity.publish(Uuid7.generate(), author, PostEntity.Kind.TEXT, "original", Audience.PUBLIC,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static PostEntity share(UUID author, PostEntity.Kind kind, PostEntity original, String body) {
        return PostEntity.share(Uuid7.generate(), author, kind, original.getId(), body, Audience.PUBLIC,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(VIEWER, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
