package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.infrastructure.CustomAudienceMemberRepository;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.CommunityGate;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

/**
 * Post archive (V1060): hidden from everybody but the author, not deleted.
 *
 * <p>The visibility rule is the half that matters. It lives in {@link PostVisibility}'s container stage, which runs
 * after the author short-circuit — so these tests assert both directions through the real evaluator: a stranger (even
 * one who could read the post a moment ago) is denied an archived PUBLIC post as a 404, and the author still reads it.
 */
@DisplayName("posts: archive")
class PostArchiveTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID VIEWER = Uuid7.generate();

    private static PostEntity publicPost() {
        return PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "hello", Audience.PUBLIC,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    private static AccountDirectory.Account account(UUID userId) {
        return new AccountDirectory.Account(userId, "author", "Author", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", null, false, false);
    }

    @Nested
    @DisplayName("PostEntity")
    class Entity {

        @Test
        @DisplayName("archive and unarchive report whether they changed anything, and keep the first timestamp")
        void idempotent() {
            PostEntity post = publicPost();
            assertThat(post.isArchived()).isFalse();

            assertThat(post.archive(NOW)).isTrue();
            assertThat(post.archive(NOW.plusSeconds(60))).isFalse();
            assertThat(post.getArchivedAt()).isEqualTo(NOW);
            assertThat(post.isArchived()).isTrue();
            // Still published and not deleted: archive is not a lifecycle state.
            assertThat(post.isPublished()).isTrue();
            assertThat(post.isDeleted()).isFalse();

            assertThat(post.unarchive()).isTrue();
            assertThat(post.unarchive()).isFalse();
            assertThat(post.getArchivedAt()).isNull();
        }
    }

    @Nested
    @DisplayName("the visibility rule")
    class Visibility {

        private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
        private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
        private final com.nexora.moderation.api.ContentSafety safety =
                Mockito.mock(com.nexora.moderation.api.ContentSafety.class);
        private final com.nexora.communities.api.CommunityAccess communities =
                Mockito.mock(com.nexora.communities.api.CommunityAccess.class);
        private final PostVisibility visibility = new PostVisibility(privacy, new VisibilityEvaluator(), accounts,
                Mockito.mock(CustomAudienceMemberRepository.class), safety, communities);

        Visibility() {
            when(accounts.findById(AUTHOR)).thenReturn(Optional.of(account(AUTHOR)));
            when(privacy.settingsOf(AUTHOR)).thenReturn(PrivacySettings.defaults(AUTHOR, false));
            when(safety.labelFor(any(), any())).thenReturn(Optional.empty());
            when(privacy.relationshipFor(any(), eq(AUTHOR))).thenAnswer(call -> {
                NexoraPrincipal viewer = call.getArgument(0);
                return viewer.userId().equals(AUTHOR)
                        ? Relationship.ownAccount(AUTHOR)
                        : Relationship.none(viewer.userId(), AUTHOR);
            });
        }

        @Test
        @DisplayName("a stranger reads a PUBLIC post until it is archived, then gets a 404-shaped denial")
        void strangerLosesAccess() {
            PostEntity post = publicPost();
            assertThat(visibility.decide(principal(VIEWER), post).isAllowed()).isTrue();

            post.archive(NOW);
            PrivacyDecision decision = visibility.decide(principal(VIEWER), post);
            assertThat(decision.isDenied()).isTrue();
            assertThat(decision.rule()).isEqualTo(PrivacyDecision.Rule.CONTAINER);
            assertThatThrownBy(decision::enforce)
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
        }

        @Test
        @DisplayName("an anonymous reader is denied an archived PUBLIC post")
        void anonymousDenied() {
            PostEntity post = publicPost();
            post.archive(NOW);
            when(privacy.relationshipFor(eq(null), eq(AUTHOR))).thenReturn(Relationship.anonymous(AUTHOR));
            assertThat(visibility.decide(null, post).isDenied()).isTrue();
        }

        @Test
        @DisplayName("the author still reads their own archived post")
        void authorKeepsAccess() {
            PostEntity post = publicPost();
            post.archive(NOW);
            assertThat(visibility.decide(principal(AUTHOR), post).isAllowed()).isTrue();
        }

        @Test
        @DisplayName("unarchiving restores the audience's access")
        void unarchiveRestores() {
            PostEntity post = publicPost();
            post.archive(NOW);
            post.unarchive();
            assertThat(visibility.decide(principal(VIEWER), post).isAllowed()).isTrue();
        }

        @Test
        @DisplayName("the batch gate used by feeds and tabs withholds archived posts and leaves the rest alone")
        void batchGate() {
            PostEntity archived = publicPost();
            archived.archive(NOW);
            PostEntity live = publicPost();

            Map<UUID, CommunityGate> gates = visibility.communityGatesFor(List.of(archived, live), VIEWER);
            assertThat(gates.get(archived.getId())).isEqualTo(CommunityGate.WITHHELD);
            assertThat(gates.get(live.getId())).isEqualTo(CommunityGate.NOT_APPLICABLE);
            // An archived post is withheld before any community lookup, so none happens for it.
            Mockito.verifyNoInteractions(communities);
        }
    }

    @Nested
    @DisplayName("search snapshot")
    class Search {

        @Test
        @DisplayName("an archived post has no search snapshot, which the indexer treats as a removal")
        void noSnapshot() {
            PostRepository posts = Mockito.mock(PostRepository.class);
            PostEntityRefRepository refs = Mockito.mock(PostEntityRefRepository.class);
            PostAccessService access = new PostAccessService(posts, refs, Mockito.mock(PostVisibility.class));
            PostEntity post = publicPost();
            when(posts.findLive(post.getId())).thenReturn(Optional.of(post));

            assertThat(access.searchSnapshot(post.getId())).isPresent();
            post.archive(NOW);
            assertThat(access.searchSnapshot(post.getId())).isEmpty();
        }
    }

    @Nested
    @DisplayName("PostService")
    class Service {

        private final PostRepository posts = Mockito.mock(PostRepository.class);
        private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
        private final PostVisibility visibility = Mockito.mock(PostVisibility.class);
        private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
        private final com.nexora.platform.config.EffectiveLimits limits =
                Mockito.mock(com.nexora.platform.config.EffectiveLimits.class);
        private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        private final PostService service;

        @SuppressWarnings("unchecked")
        Service() {
            when(limits.current()).thenReturn(PropertiesFixture.limits());
            when(privacy.settingsOf(any(UUID.class))).thenAnswer(call ->
                    PrivacySettings.defaults(call.getArgument(0), false));
            when(privacy.settingsOf(anyCollection())).thenAnswer(call -> {
                Map<UUID, PrivacySettings> byAuthor = new HashMap<>();
                ((Collection<UUID>) call.getArgument(0))
                        .forEach(id -> byAuthor.put(id, PrivacySettings.defaults(id, false)));
                return byAuthor;
            });
            when(visibility.labelsFor(anyCollection())).thenReturn(Map.of());
            LinkGuard linkGuard = Mockito.mock(LinkGuard.class);
            when(linkGuard.check(any(), any(), any())).thenReturn(new LinkGuard.Result(false, List.of()));
            service = new PostService(posts,
                    Mockito.mock(PostEntityRefRepository.class),
                    Mockito.mock(CustomAudienceMemberRepository.class),
                    Mockito.mock(com.nexora.posts.infrastructure.PostMediaRepository.class),
                    Mockito.mock(PostEntityExtractor.class), privacy, new VisibilityEvaluator(), visibility,
                    Mockito.mock(AccountDirectory.class),
                    Mockito.mock(com.nexora.reactions.api.ViewerReactions.class),
                    Mockito.mock(com.nexora.media.api.MediaAccess.class),
                    Mockito.mock(com.nexora.moderation.api.RestrictionCheck.class),
                    Mockito.mock(com.nexora.posts.infrastructure.BookmarkRepository.class),
                    Mockito.mock(PollService.class),
                    Mockito.mock(com.nexora.platform.ratelimit.RateLimiter.class),
                    events,
                    Mockito.mock(com.nexora.communities.api.CommunityAccess.class),
                    Mockito.mock(com.nexora.pages.api.PageAccess.class),
                    clock, PropertiesFixture.defaults(), limits, Mockito.mock(HashtagStore.class),
                    Mockito.mock(com.nexora.socialgraph.api.SocialGraph.class),
                    new SignedCursor(PropertiesFixture.defaults(), clock),
                    new PostSchedulingProperties(true, null, null, 0, 0, null),
                    linkGuard,
                    Mockito.mock(org.springframework.beans.factory.ObjectProvider.class),
                    Mockito.mock(com.nexora.posts.infrastructure.LinkPreviewStore.class),
                    Mockito.mock(LinkPreviewEnqueuer.class));
        }

        private PostEntity stored(PostEntity post) {
            when(posts.findOwnedLiveForUpdate(post.getId(), AUTHOR)).thenReturn(Optional.of(post));
            return post;
        }

        private List<DomainEvent> published() {
            ArgumentCaptor<DomainEvent> captor = ArgumentCaptor.forClass(DomainEvent.class);
            Mockito.verify(events, Mockito.atLeast(0)).publish(captor.capture());
            return captor.getAllValues();
        }

        @Test
        @DisplayName("archiving publishes PostArchived once; a repeat is a no-op; the view carries archivedAt")
        void archivePublishesOnce() {
            PostEntity post = stored(publicPost());

            assertThat(service.archive(principal(AUTHOR), post.getId()).archivedAt()).isEqualTo(NOW);
            service.archive(principal(AUTHOR), post.getId());

            assertThat(published()).singleElement().isInstanceOfSatisfying(PostEvents.PostArchived.class, e -> {
                assertThat(e.postId()).isEqualTo(post.getId());
                assertThat(e.authorId()).isEqualTo(AUTHOR);
            });
        }

        @Test
        @DisplayName("unarchiving publishes PostUnarchived and clears archivedAt")
        void unarchive() {
            PostEntity post = stored(publicPost());
            post.archive(NOW);

            assertThat(service.unarchive(principal(AUTHOR), post.getId()).archivedAt()).isNull();
            service.unarchive(principal(AUTHOR), post.getId());
            assertThat(published()).singleElement().isInstanceOf(PostEvents.PostUnarchived.class);
        }

        @Test
        @DisplayName("somebody else's post is a 404 and is not archived")
        void ownerOnly() {
            PostEntity post = stored(publicPost());

            assertThatThrownBy(() -> service.archive(principal(VIEWER), post.getId()))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.POST_NOT_FOUND));
            assertThatThrownBy(() -> service.unarchive(principal(VIEWER), post.getId()))
                    .isInstanceOf(NexoraException.class);
            assertThat(post.isArchived()).isFalse();
            assertThat(published()).isEmpty();
        }

        @Test
        @DisplayName("a post that is not published cannot be archived")
        void onlyPublished() {
            PostEntity post = stored(PostEntity.publishToCommunity(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT,
                    "held", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                    Uuid7.generate(), true, NOW));

            assertThatThrownBy(() -> service.archive(principal(AUTHOR), post.getId()))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.CONFLICT));
            assertThat(post.isArchived()).isFalse();
        }
    }
}
