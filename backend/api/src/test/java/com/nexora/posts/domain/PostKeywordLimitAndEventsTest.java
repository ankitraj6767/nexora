package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.CommunityGate;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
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
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The posts side: the {@code MutedKeywordFilter} port the feed will consume, mentions under interaction limits, and
 * the post events that were catalogued and unpublished.
 */
@DisplayName("posts: muted-keyword filter, mention limits, and PostUpdated / PostAudienceChanged")
class PostKeywordLimitAndEventsTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");
    private static final UUID AUTHOR = Uuid7.generate();
    private static final UUID VIEWER = Uuid7.generate();

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }

    @Nested
    @DisplayName("MutedKeywordFilter")
    class Filter {

        private final PostRepository posts = Mockito.mock(PostRepository.class);
        private final MutedKeywords keywords = Mockito.mock(MutedKeywords.class);
        private final MutedKeywordFilterService filter = new MutedKeywordFilterService(posts, keywords);

        @Test
        @DisplayName("returns the posts whose body matches the viewer's content-surface mutes, hashtags included")
        void matches() {
            UUID spoiler = Uuid7.generate();
            UUID hashtag = Uuid7.generate();
            UUID clean = Uuid7.generate();
            when(keywords.matcherFor(VIEWER, MutedKeywords.Surface.CONTENT))
                    .thenReturn(MutedKeywordMatcher.of(List.of("finale")));
            when(posts.findLiveBodiesExcludingAuthor(any(), eq(VIEWER))).thenReturn(List.of(
                    new Object[]{spoiler, "The FINALE was unreal"},
                    new Object[]{hashtag, "no words #Finale"},
                    new Object[]{clean, "finales are overrated"}));

            assertThat(filter.mutedAmong(VIEWER, List.of(spoiler, hashtag, clean)))
                    .containsExactlyInAnyOrder(spoiler, hashtag);
        }

        @Test
        @DisplayName("a viewer with no mutes costs one read and touches no post; anonymous costs nothing")
        void cheapWhenEmpty() {
            when(keywords.matcherFor(VIEWER, MutedKeywords.Surface.CONTENT)).thenReturn(MutedKeywordMatcher.NONE);
            assertThat(filter.mutedAmong(VIEWER, List.of(Uuid7.generate()))).isEmpty();
            assertThat(filter.mutedAmong(null, List.of(Uuid7.generate()))).isEmpty();
            verify(posts, never()).findLiveBodiesExcludingAuthor(any(), any());
        }
    }

    @Nested
    @DisplayName("mentions under interaction limits")
    class Mentions {

        @Test
        @DisplayName("a limited author's mention is stored as plain text and notifies nobody")
        void limitedMentionDoesNotResolve() {
            AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
            PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
            InteractionLimits limits = Mockito.mock(InteractionLimits.class);
            UUID target = Uuid7.generate();
            AccountDirectory.Account account = Mockito.mock(AccountDirectory.Account.class);
            when(account.userId()).thenReturn(target);
            when(accounts.findByHandle("alice")).thenReturn(Optional.of(account));
            when(privacy.canInteract(any(), eq(target), any(), any())).thenReturn(PrivacyDecision.allow());

            PostEntityExtractor extractor = new PostEntityExtractor(accounts, privacy, limits);
            UUID postId = Uuid7.generate();
            assertThat(extractor.extract(postId, "hey @alice", principal(AUTHOR)).notifiable()).containsExactly(target);

            when(limits.limits(target, AUTHOR, InteractionLimits.Surface.MENTIONS)).thenReturn(true);
            PostEntityExtractor.Extraction limited = extractor.extract(postId, "hey @alice", principal(AUTHOR));
            assertThat(limited.notifiable()).isEmpty();
            assertThat(limited.spans()).singleElement()
                    .satisfies(span -> assertThat(span.getTargetUserId()).isNull());
        }
    }

    @Nested
    @DisplayName("events")
    class Events {

        private final PostRepository posts = Mockito.mock(PostRepository.class);
        private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
        private final PostVisibility visibility = Mockito.mock(PostVisibility.class);
        private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
        private final PostEntityExtractor extractor = Mockito.mock(PostEntityExtractor.class);
        private final LinkGuard linkGuard = Mockito.mock(LinkGuard.class);
        private final com.nexora.media.api.MediaAccess media = Mockito.mock(com.nexora.media.api.MediaAccess.class);
        private final com.nexora.posts.infrastructure.PostMediaRepository postMedia =
                Mockito.mock(com.nexora.posts.infrastructure.PostMediaRepository.class);
        private final com.nexora.platform.config.EffectiveLimits limits =
                Mockito.mock(com.nexora.platform.config.EffectiveLimits.class);
        private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        private final PostService service;

        @SuppressWarnings("unchecked")
        Events() {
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
            when(visibility.communityGatesFor(anyCollection(), any())).thenAnswer(call -> {
                Map<UUID, CommunityGate> gates = new HashMap<>();
                ((Collection<PostEntity>) call.getArgument(0))
                        .forEach(p -> gates.put(p.getId(), CommunityGate.NOT_APPLICABLE));
                return gates;
            });
            when(linkGuard.check(any(), any(), any())).thenReturn(new LinkGuard.Result(false, List.of()));
            when(extractor.extract(any(), any(), any())).thenReturn(new PostEntityExtractor.Extraction(List.of(),
                    List.of()));
            service = new PostService(posts,
                    Mockito.mock(com.nexora.posts.infrastructure.PostEntityRefRepository.class),
                    Mockito.mock(com.nexora.posts.infrastructure.CustomAudienceMemberRepository.class),
                    postMedia,
                    extractor, privacy, new VisibilityEvaluator(), visibility,
                    Mockito.mock(AccountDirectory.class),
                    Mockito.mock(com.nexora.reactions.api.ViewerReactions.class),
                    media,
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

        @Test
        void staleMediaOnlySubmissionDoesNotPublishAnEmptyPost() {
            UUID asset = UUID.randomUUID();
            when(media.attach(eq(AUTHOR), eq(com.nexora.media.api.MediaAccess.AttachmentTarget.POST), any(), eq(List.of(asset))))
                    .thenReturn(List.of());
            var command = new PostService.CreatePostCommand(null, Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE,
                    true, "en", List.of(), List.of(asset), null, null, null, null);
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.create(principal(AUTHOR), command))
                    .isInstanceOfSatisfying(com.nexora.platform.error.NexoraException.class, failure -> {
                        assertThat(failure.code()).isEqualTo(com.nexora.platform.error.ErrorCode.VALIDATION_FAILED);
                        assertThat(failure.details()).singleElement().satisfies(detail -> {
                            assertThat(detail.field()).isEqualTo("body");
                            assertThat(detail.code()).isEqualTo("REQUIRED");
                        });
                    });
            verify(posts, never()).save(any());
            verify(events, never()).publish(any());
        }

        @Test
        void omittedShortVideoUsesExactMediaReceiptWithOrWithoutCaptionBeforeAnyWrite() {
            UUID asset = UUID.randomUUID();
            when(media.attach(eq(AUTHOR), eq(com.nexora.media.api.MediaAccess.AttachmentTarget.POST), any(), eq(List.of(asset))))
                    .thenReturn(List.of());
            var items = Mockito.mock(com.nexora.shortvideo.infrastructure.ShortVideoRepository.class);
            var projector = Mockito.mock(com.nexora.shortvideo.domain.ShortVideoProjector.class);
            var shortVideos = new com.nexora.shortvideo.domain.ShortVideoService(items,
                    Mockito.mock(com.nexora.shortvideo.infrastructure.WatchEventRepository.class),
                    Mockito.mock(com.nexora.shortvideo.infrastructure.WatchProgressRepository.class),
                    Mockito.mock(com.nexora.shortvideo.domain.ShortVideoVisibility.class), projector, service,
                    Mockito.mock(com.nexora.socialgraph.api.SocialGraph.class),
                    Mockito.mock(com.nexora.platform.ratelimit.RateLimiter.class), events,
                    new SignedCursor(PropertiesFixture.defaults(), clock), PropertiesFixture.defaults(), clock);
            for (String caption : java.util.Arrays.asList(null, "A real caption")) {
                var command = new com.nexora.shortvideo.domain.ShortVideoService.PublishCommand(
                        asset, null, caption, 5000, Audience.PUBLIC, "en");
                org.assertj.core.api.Assertions.assertThatThrownBy(() -> shortVideos.publish(principal(AUTHOR), command))
                        .isInstanceOfSatisfying(com.nexora.platform.error.NexoraException.class, failure -> {
                            assertThat(failure.code()).isEqualTo(com.nexora.platform.error.ErrorCode.VALIDATION_FAILED);
                            assertThat(failure.details()).singleElement().satisfies(detail -> {
                                assertThat(detail.field()).isEqualTo("mediaAssetId");
                                assertThat(detail.code()).isEqualTo("NOT_CLAIMABLE");
                            });
                            var response = new com.nexora.platform.error.ProblemMapper(new org.springframework.context.support.StaticMessageSource())
                                    .handleNexora(failure, new org.springframework.mock.web.MockHttpServletRequest("POST", "/api/v1/shortvideos"));
                            assertThat(response.getStatusCode().value()).isEqualTo(400);
                            com.fasterxml.jackson.databind.JsonNode json = new com.nexora.platform.PlatformConfiguration()
                                    .nexoraObjectMapper().valueToTree(response.getBody());
                            assertThat(json.at("/error/details/0/field").asText()).isEqualTo("mediaAssetId");
                            assertThat(json.at("/error/details/0/code").asText()).isEqualTo("NOT_CLAIMABLE");
                        });
            }
            verify(posts, never()).save(any());
            verify(postMedia, never()).save(any());
            verify(items, never()).save(any());
            verify(events, never()).publish(any());
            Mockito.verifyNoInteractions(projector);
        }

        @Test
        void claimedVideoCompanionStillPublishesWithExactMediaAndKind() {
            UUID asset = UUID.randomUUID();
            when(media.attach(eq(AUTHOR), eq(com.nexora.media.api.MediaAccess.AttachmentTarget.POST), any(), eq(List.of(asset))))
                    .thenReturn(List.of(asset));
            when(media.kindsOf(List.of(asset))).thenReturn(Map.of(asset, "VIDEO"));
            UUID postId = service.publishCompanion(principal(AUTHOR), new com.nexora.posts.api.PostComposition.CompanionPost(
                    com.nexora.posts.api.PostComposition.CompanionPost.Kind.SHORT_VIDEO, null, Audience.PUBLIC, asset, "en"));
            ArgumentCaptor<PostEntity> saved = ArgumentCaptor.forClass(PostEntity.class);
            verify(posts).save(saved.capture());
            assertThat(saved.getValue().getId()).isEqualTo(postId);
            assertThat(saved.getValue().getKind()).isEqualTo(PostEntity.Kind.SHORT_VIDEO);
            verify(postMedia).save(any());
            assertThat(published()).singleElement().isInstanceOf(com.nexora.posts.api.PostCreated.class);
        }

        @Test
        void omittedMediaKeepsWrittenCaptionAndConfirmedMediaAllowsPhotoOnly() {
            UUID asset = UUID.randomUUID();
            when(media.attach(eq(AUTHOR), eq(com.nexora.media.api.MediaAccess.AttachmentTarget.POST), any(), eq(List.of(asset))))
                    .thenReturn(List.of());
            var caption = new PostService.CreatePostCommand("My caption", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE,
                    true, "en", List.of(), List.of(asset), null, null, null, null);
            var written = service.create(principal(AUTHOR), caption);
            assertThat(written.body()).isEqualTo("My caption");
            assertThat(written.kind()).isEqualTo("TEXT");
            verify(postMedia, never()).save(any());

            when(media.attach(eq(AUTHOR), eq(com.nexora.media.api.MediaAccess.AttachmentTarget.POST), any(), eq(List.of(asset))))
                    .thenReturn(List.of(asset));
            when(media.kindsOf(List.of(asset))).thenReturn(Map.of(asset,"IMAGE"));
            var photo = new PostService.CreatePostCommand(null, Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE,
                    true, "en", List.of(), List.of(asset), null, null, null, null);
            assertThat(service.create(principal(AUTHOR),photo).kind()).isEqualTo("IMAGE");
            verify(postMedia).save(any());
        }

        private PostEntity post(Audience audience) {
            PostEntity post = PostEntity.publish(Uuid7.generate(), AUTHOR, PostEntity.Kind.TEXT, "hello", audience,
                    PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
            when(posts.findOwnedLiveForUpdate(post.getId(), AUTHOR)).thenReturn(Optional.of(post));
            return post;
        }

        private List<DomainEvent> published() {
            ArgumentCaptor<DomainEvent> captor = ArgumentCaptor.forClass(DomainEvent.class);
            verify(events, Mockito.atLeast(0)).publish(captor.capture());
            return captor.getAllValues();
        }

        @Test
        @DisplayName("narrowing the audience publishes PostAudienceChanged with both values; no change publishes none")
        void audience() {
            PostEntity post = post(Audience.PUBLIC);
            service.changeAudience(principal(AUTHOR), post.getId(), Audience.FRIENDS, List.of());
            assertThat(published()).singleElement().isInstanceOfSatisfying(PostEvents.PostAudienceChanged.class, e -> {
                assertThat(e.previousAudience()).isEqualTo(Audience.PUBLIC);
                assertThat(e.newAudience()).isEqualTo(Audience.FRIENDS);
                assertThat(e.postId()).isEqualTo(post.getId());
            });

            Mockito.clearInvocations(events);
            service.changeAudience(principal(AUTHOR), post.getId(), Audience.FRIENDS, List.of());
            assertThat(published()).isEmpty();
        }

        @Test
        @DisplayName("an edit publishes PostUpdated with what changed, never the text")
        void edit() {
            PostEntity post = post(Audience.PUBLIC);
            service.edit(principal(AUTHOR), post.getId(), "hello, edited");
            assertThat(published()).singleElement().isInstanceOfSatisfying(PostEvents.PostUpdated.class, e -> {
                assertThat(e.textChanged()).isTrue();
                assertThat(e.locationChanged()).isFalse();
                assertThat(e.published()).isTrue();
            });
        }
    }
}
