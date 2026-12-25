package com.nexora.posts.domain;

import com.nexora.posts.api.PostAccess;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.privacy.api.Audience;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("authoritative global-search candidate scope")
class CurrentSearchCandidatesTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final UUID author = UUID.randomUUID();
    private final PostRepository posts = mock(PostRepository.class);
    private final PostEntityRefRepository refs = mock(PostEntityRefRepository.class);
    private final PostAccessService access = new PostAccessService(posts, refs, mock(PostVisibility.class));

    @Test
    void ordinaryPublishedCandidatesAreReadInOneBatchAndEverythingElseIsWithheld() {
        var publicPost = post(Audience.PUBLIC);
        var friends = post(Audience.FRIENDS);
        var followers = post(Audience.FOLLOWERS);
        var narrowed = post(Audience.PUBLIC);
        narrowed.changeAudience(Audience.PRIVATE);
        var custom = post(Audience.CUSTOM);
        var closeFriends = post(Audience.CLOSE_FRIENDS);
        var archived = post(Audience.PUBLIC);
        archived.archive(NOW);
        var deleted = post(Audience.PUBLIC);
        deleted.softDelete(NOW);
        var scheduled = post(Audience.PUBLIC);
        scheduled.holdUntil(NOW.plusSeconds(3600));
        var community = PostEntity.publishToCommunity(UUID.randomUUID(), author, PostEntity.Kind.TEXT,
                "community body", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                UUID.randomUUID(), false, NOW);
        var pending = PostEntity.publishToCommunity(UUID.randomUUID(), author, PostEntity.Kind.TEXT,
                "pending body", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                UUID.randomUUID(), true, NOW);
        var event = PostEntity.publishToEvent(UUID.randomUUID(), author, PostEntity.Kind.TEXT,
                "event discussion", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                UUID.randomUUID(), NOW);
        var page = PostEntity.publishAsPage(UUID.randomUUID(), author, UUID.randomUUID(), PostEntity.Kind.TEXT,
                "page post", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);

        List<PostEntity> rows = List.of(publicPost, friends, followers, narrowed, custom, closeFriends,
                archived, deleted, scheduled, community, pending, event, page);
        List<UUID> ids = rows.stream().map(PostEntity::getId).toList();
        when(posts.findAllLiveByIdIn(ids)).thenReturn(rows);

        var candidates = access.currentSearchCandidates(ids);
        assertThat(candidates).containsOnlyKeys(publicPost.getId(), friends.getId(), followers.getId());
        assertThat(candidates.get(friends.getId()))
                .isEqualTo(new PostAccess.SearchCandidate(friends.getId(), author, "fixture body", "FRIENDS"));
        verify(posts).findAllLiveByIdIn(ids);
        verifyNoInteractions(refs);
    }

    @Test
    void snapshotStillServesFeedAudiencePurgeWithoutMakingPrivateOrContainerPostsGloballySearchable() {
        var narrowed = post(Audience.PRIVATE);
        when(posts.findLive(narrowed.getId())).thenReturn(Optional.of(narrowed));
        var snapshot = access.searchSnapshot(narrowed.getId()).orElseThrow();

        assertThat(snapshot.audience()).isEqualTo("PRIVATE");
        assertThat(snapshot.globallySearchable()).isFalse();

        var page = PostEntity.publishAsPage(UUID.randomUUID(), author, UUID.randomUUID(), PostEntity.Kind.TEXT,
                "fixture page", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
        var event = PostEntity.publishToEvent(UUID.randomUUID(), author, PostEntity.Kind.TEXT,
                "fixture event", Audience.PUBLIC, PostEntity.ReplySettings.EVERYONE, true, "en", null,
                UUID.randomUUID(), NOW);
        when(posts.findLive(page.getId())).thenReturn(Optional.of(page));
        when(posts.findLive(event.getId())).thenReturn(Optional.of(event));
        assertThat(access.searchSnapshot(page.getId()).orElseThrow().globallySearchable()).isFalse();
        assertThat(access.searchSnapshot(event.getId()).orElseThrow().globallySearchable()).isFalse();
    }

    private PostEntity post(Audience audience) {
        return PostEntity.publish(UUID.randomUUID(), author, PostEntity.Kind.TEXT, "fixture body",
                audience, PostEntity.ReplySettings.EVERYONE, true, "en", null, NOW);
    }
}
