package com.nexora.posts.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.CommunityGate;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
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
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code GET /hashtags/{tag}/posts} shows exactly what the ordinary gate admits, per viewer.
 *
 * <p>Runs {@link PostService#hashtagTimeline} against the real {@link VisibilityEvaluator} with the repositories
 * mocked, so every decision below is the evaluator's — audience, block, label — reached through the same batched
 * {@code project} path every other post list uses. The point of the test is that a tag is not a side door: nothing
 * is visible under {@code #x} that would not be visible on its author's own timeline.
 */
@SuppressWarnings("unchecked")
class HashtagTimelineVisibilityTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final String TAG = "cricket";

    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID STRANGER = Uuid7.generate();
    private static final UUID FRIEND = Uuid7.generate();
    private static final UUID BLOCKER = Uuid7.generate();

    private final PostRepository posts = Mockito.mock(PostRepository.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final PostVisibility visibility = Mockito.mock(PostVisibility.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final HashtagStore hashtags = Mockito.mock(HashtagStore.class);
    private final com.nexora.platform.config.EffectiveLimits limits =
            Mockito.mock(com.nexora.platform.config.EffectiveLimits.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final Map<UUID, ContentLabel> labels = new HashMap<>();
    private PostService service;

    @BeforeEach
    void setUp() {
        when(limits.current()).thenReturn(PropertiesFixture.limits());
        when(hashtags.isBlocked(TAG)).thenReturn(false);
        when(accounts.findAllById(any())).thenAnswer(call -> ((Collection<UUID>) call.getArgument(0)).stream()
                .map(HashtagTimelineVisibilityTest::account).toList());
        when(privacy.settingsOf(anyCollection())).thenAnswer(call -> {
            Map<UUID, PrivacySettings> byAuthor = new HashMap<>();
            ((Collection<UUID>) call.getArgument(0)).forEach(id -> byAuthor.put(id, PrivacySettings.defaults(id, false)));
            return byAuthor;
        });
        when(privacy.relationshipFor(any(), any())).thenAnswer(call -> {
            NexoraPrincipal viewer = call.getArgument(0);
            UUID author = call.getArgument(1);
            if (viewer == null || viewer.isAnonymous()) {
                return Relationship.anonymous(author);
            }
            if (author.equals(FRIEND)) {
                return new Relationship(VIEWER, author, false, false, false, false, true, false, false, false, -1);
            }
            if (author.equals(BLOCKER)) {
                return new Relationship(VIEWER, author, false, true, false, false, false, false, false, false, -1);
            }
            return Relationship.none(VIEWER, author);
        });
        when(visibility.labelsFor(anyCollection())).thenAnswer(call -> Map.copyOf(labels));
        when(visibility.communityGatesFor(anyCollection(), any())).thenAnswer(call -> {
            Map<UUID, CommunityGate> gates = new HashMap<>();
            ((Collection<PostEntity>) call.getArgument(0))
                    .forEach(p -> gates.put(p.getId(), CommunityGate.NOT_APPLICABLE));
            return gates;
        });
        // PostService.project reads containerGatesFor (community + event stages, V1062). No post here is in a
        // container, so every gate is NOT_APPLICABLE and the audience, block and label stages decide.
        when(visibility.containerGatesFor(anyCollection(), any())).thenAnswer(call -> {
            Map<UUID, CommunityGate> gates = new HashMap<>();
            ((Collection<PostEntity>) call.getArgument(0))
                    .forEach(p -> gates.put(p.getId(), CommunityGate.NOT_APPLICABLE));
            return gates;
        });

        service = new PostService(
                posts,
                Mockito.mock(com.nexora.posts.infrastructure.PostEntityRefRepository.class),
                Mockito.mock(com.nexora.posts.infrastructure.CustomAudienceMemberRepository.class),
                Mockito.mock(com.nexora.posts.infrastructure.PostMediaRepository.class),
                Mockito.mock(PostEntityExtractor.class),
                privacy,
                new VisibilityEvaluator(),
                visibility,
                accounts,
                Mockito.mock(com.nexora.reactions.api.ViewerReactions.class),
                Mockito.mock(com.nexora.media.api.MediaAccess.class),
                Mockito.mock(com.nexora.moderation.api.RestrictionCheck.class),
                Mockito.mock(com.nexora.posts.infrastructure.BookmarkRepository.class),
                Mockito.mock(PollService.class),
                Mockito.mock(com.nexora.platform.ratelimit.RateLimiter.class),
                Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class),
                Mockito.mock(com.nexora.communities.api.CommunityAccess.class),
                Mockito.mock(com.nexora.pages.api.PageAccess.class),
                clock,
                PropertiesFixture.defaults(),
                limits,
                hashtags,
                Mockito.mock(com.nexora.socialgraph.api.SocialGraph.class),
                new SignedCursor(PropertiesFixture.defaults(), clock),
                new PostSchedulingProperties(true, null, null, 0, 0, null),
                Mockito.mock(com.nexora.platform.security.LinkGuard.class),
                Mockito.mock(org.springframework.beans.factory.ObjectProvider.class),
                Mockito.mock(com.nexora.posts.infrastructure.LinkPreviewStore.class),
                Mockito.mock(LinkPreviewEnqueuer.class));
    }

    @Test
    @DisplayName("an anonymous reader's candidates are PUBLIC only, in the query itself")
    void anonymousCandidatesArePublicOnly() {
        // Mirrors /posts/public: the gate would drop a FRIENDS post for an anonymous reader anyway, but the query
        // never selecting it is what keeps it safe if the gate were ever bypassed.
        when(posts.findTaggedWithFirstPage(eq(TAG), anyCollection(), any())).thenReturn(List.of());

        service.hashtagTimeline(NexoraPrincipal.anonymous(), "#Cricket", null, 20);

        ArgumentCaptor<Collection<String>> audiences = ArgumentCaptor.forClass(Collection.class);
        verify(posts).findTaggedWithFirstPage(eq(TAG), audiences.capture(), any());
        assertThat(audiences.getValue()).containsExactly("PUBLIC");
    }

    @Test
    @DisplayName("a signed-in reader's candidates span every audience, and the gate decides")
    void signedInCandidatesSpanAudiences() {
        assertThat(PostService.candidateAudiences(principal(VIEWER)))
                .containsExactlyInAnyOrderElementsOf(
                        java.util.Arrays.stream(Audience.values()).map(Audience::name).toList());
    }

    @Test
    @DisplayName("a friends-only post shows to a friend, not to a stranger")
    void audienceIsEnforcedPerViewer() {
        PostEntity byFriend = post(FRIEND, Audience.FRIENDS);
        PostEntity byStranger = post(STRANGER, Audience.FRIENDS);
        when(posts.findTaggedWithFirstPage(eq(TAG), anyCollection(), any()))
                .thenReturn(List.of(byFriend, byStranger));

        Page<PostView> page = service.hashtagTimeline(principal(VIEWER), TAG, null, 20);

        assertThat(page.items()).extracting(PostView::id).containsExactly(byFriend.getId());
    }

    @Test
    @DisplayName("a public post by somebody in a block with the viewer is withheld")
    void blocksAreEnforced() {
        PostEntity blocked = post(BLOCKER, Audience.PUBLIC);
        PostEntity open = post(STRANGER, Audience.PUBLIC);
        when(posts.findTaggedWithFirstPage(eq(TAG), anyCollection(), any())).thenReturn(List.of(blocked, open));

        Page<PostView> page = service.hashtagTimeline(principal(VIEWER), TAG, null, 20);

        assertThat(page.items()).extracting(PostView::id).containsExactly(open.getId());
    }

    @Test
    @DisplayName("a post a safety label hides is withheld, for signed-in and anonymous readers alike")
    void labelsAreEnforced() {
        PostEntity removed = post(STRANGER, Audience.PUBLIC);
        PostEntity open = post(STRANGER, Audience.PUBLIC);
        labels.put(removed.getId(), new ContentLabel(true, false, false));
        when(posts.findTaggedWithFirstPage(eq(TAG), anyCollection(), any())).thenReturn(List.of(removed, open));

        assertThat(service.hashtagTimeline(principal(VIEWER), TAG, null, 20).items())
                .extracting(PostView::id).containsExactly(open.getId());
        assertThat(service.hashtagTimeline(NexoraPrincipal.anonymous(), TAG, null, 20).items())
                .extracting(PostView::id).containsExactly(open.getId());
    }

    @Test
    @DisplayName("withheld rows still advance the cursor, so a short or empty page is not the end")
    void cursorAdvancesPastWithheldRows() {
        // Limit 2, three fetched: the page is the first two, both withheld, and the cursor must still point past
        // them — otherwise the next request would fetch the same two and the reader would never get further.
        PostEntity hiddenA = post(STRANGER, Audience.FRIENDS);
        PostEntity hiddenB = post(STRANGER, Audience.FRIENDS);
        PostEntity beyond = post(STRANGER, Audience.PUBLIC);
        when(posts.findTaggedWithFirstPage(eq(TAG), anyCollection(), any()))
                .thenReturn(List.of(hiddenA, hiddenB, beyond));

        Page<PostView> page = service.hashtagTimeline(principal(VIEWER), TAG, null, 2);

        assertThat(page.items()).isEmpty();
        assertThat(page.nextCursor()).isNotNull();
    }

    @Test
    @DisplayName("a blocked tag is 404 and no candidate query runs")
    void blockedTagIsNotFound() {
        when(hashtags.isBlocked(TAG)).thenReturn(true);

        assertThatThrownBy(() -> service.hashtagTimeline(principal(VIEWER), TAG, null, 20))
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code())
                .isEqualTo(ErrorCode.NOT_FOUND);
        verify(posts, never()).findTaggedWithFirstPage(any(), anyCollection(), any());
    }

    @Test
    @DisplayName("something that is not a hashtag is a validation error")
    void invalidTagIsRefused() {
        assertThatThrownBy(() -> service.hashtagTimeline(principal(VIEWER), "not a tag", null, 20))
                .isInstanceOf(NexoraException.class)
                .extracting(e -> ((NexoraException) e).code())
                .isEqualTo(ErrorCode.VALIDATION_FAILED);
    }

    // ------------------------------------------------------------------ fixtures

    private static PostEntity post(UUID author, Audience audience) {
        return PostEntity.publish(Uuid7.generate(), author, PostEntity.Kind.TEXT, "#cricket", audience,
                PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }

    private static AccountDirectory.Account account(UUID userId) {
        return new AccountDirectory.Account(userId, "u" + userId.toString().substring(0, 6), "User",
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW",
                null, false, false);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
