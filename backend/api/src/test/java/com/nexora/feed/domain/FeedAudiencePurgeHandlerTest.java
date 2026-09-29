package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostEvents;
import com.nexora.privacy.api.Audience;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.domain.Limit;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("feed: PostAudienceChanged purges timeline rows the narrowed audience no longer admits")
class FeedAudiencePurgeHandlerTest {

    private static final UUID POST = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final UUID AUTHOR = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID FRIEND = UUID.fromString("01998f42-0000-7000-8000-000000000001");
    private static final UUID FOLLOWER = UUID.fromString("01998f42-0000-7000-8000-000000000002");
    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final TimelineEntryRepository timeline = Mockito.mock(TimelineEntryRepository.class);
    private final PostAccess posts = Mockito.mock(PostAccess.class);
    private final SocialGraph socialGraph = Mockito.mock(SocialGraph.class);
    private final FeedAudiencePurgeHandler handler = new FeedAudiencePurgeHandler(timeline, posts, socialGraph);

    private void deliver(Audience previous, Audience next) {
        PostEvents.PostAudienceChanged event =
                new PostEvents.PostAudienceChanged(UUID.randomUUID(), POST, AUTHOR, previous, next, NOW);
        JsonNode payload = json.valueToTree(event);
        handler.handle(new OutboxEvent(event.eventId(), event.aggregateType(), event.aggregateId(),
                event.eventType(), 1, payload.toString(), event.actorId(), "test", NOW), payload);
    }

    private void currentAudience(String audience) {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.of(new PostAccess.PostSearchSnapshot(
                POST, AUTHOR, "text", audience, null, "en", List.of(), 0, NOW, null)));
    }

    private static Relationship fromAuthor(UUID holder, boolean holderFollowsAuthor, boolean friends) {
        return new Relationship(AUTHOR, holder, false, false, false, holderFollowsAuthor, friends, false, false,
                false, -1);
    }

    @Test
    @DisplayName("only narrowing to an audience it can evaluate counts")
    void narrowedRules() {
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.PUBLIC, Audience.FRIENDS)).isTrue();
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.FOLLOWERS, Audience.PRIVATE)).isTrue();
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.CUSTOM, Audience.FRIENDS)).isTrue();
        assertThat(FeedAudiencePurgeHandler.narrowed(null, Audience.CLOSE_FRIENDS)).isTrue();
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.FRIENDS, Audience.FOLLOWERS)).isFalse();
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.FRIENDS, Audience.PUBLIC)).isFalse();
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.PUBLIC, Audience.CUSTOM)).isFalse();
        assertThat(FeedAudiencePurgeHandler.narrowed(Audience.FRIENDS, Audience.FRIENDS)).isFalse();
    }

    @Test
    @DisplayName("PUBLIC → FRIENDS evicts followers who are not friends and keeps friends")
    void friendsKeepsFriends() {
        currentAudience("FRIENDS");
        when(timeline.findHoldersOfPost(eq(POST), eq(AUTHOR), any(), any(Limit.class)))
                .thenReturn(List.of(FRIEND, FOLLOWER));
        when(socialGraph.relationships(eq(AUTHOR), anyCollection())).thenReturn(Map.of(
                FRIEND, fromAuthor(FRIEND, true, true),
                FOLLOWER, fromAuthor(FOLLOWER, true, false)));

        deliver(Audience.PUBLIC, Audience.FRIENDS);

        verify(timeline).deleteByPostForViewers(POST, List.of(FOLLOWER));
    }

    @Test
    @DisplayName("→ FOLLOWERS keeps holders who follow the author")
    void followersKeepsFollowers() {
        currentAudience("FOLLOWERS");
        when(timeline.findHoldersOfPost(eq(POST), eq(AUTHOR), any(), any(Limit.class)))
                .thenReturn(List.of(FRIEND, FOLLOWER));
        when(socialGraph.relationships(eq(AUTHOR), anyCollection())).thenReturn(Map.of(
                FRIEND, fromAuthor(FRIEND, false, true),
                FOLLOWER, fromAuthor(FOLLOWER, true, false)));

        deliver(Audience.PUBLIC, Audience.FOLLOWERS);

        verify(timeline).deleteByPostForViewers(POST, List.of(FRIEND));
    }

    @Test
    @DisplayName("→ PRIVATE evicts every holder but the author, without resolving relationships")
    void privateEvictsAll() {
        currentAudience("PRIVATE");
        when(timeline.findHoldersOfPost(eq(POST), eq(AUTHOR), any(), any(Limit.class)))
                .thenReturn(List.of(FRIEND, FOLLOWER));

        deliver(Audience.FRIENDS, Audience.PRIVATE);

        verify(timeline).deleteByPostForViewers(POST, List.of(FRIEND, FOLLOWER));
        verifyNoInteractions(socialGraph);
    }

    @Test
    @DisplayName("a late event after the author widened again purges nothing: current state decides")
    void rewidenedIsNoop() {
        currentAudience("PUBLIC");
        deliver(Audience.PUBLIC, Audience.FRIENDS);
        verify(timeline, never()).findHoldersOfPost(any(), any(), any(), any());
        verify(timeline, never()).deleteByPostForViewers(any(), any());
    }

    @Test
    @DisplayName("a deleted post and a malformed payload are skipped")
    void deletedAndMalformed() {
        when(posts.searchSnapshot(POST)).thenReturn(Optional.empty());
        deliver(Audience.PUBLIC, Audience.FRIENDS);

        JsonNode payload = json.createObjectNode().put("postId", "nope");
        handler.handle(new OutboxEvent(UUID.randomUUID(), "post", POST, PostEvents.PostAudienceChanged.TYPE, 1,
                payload.toString(), AUTHOR, "test", NOW), payload);

        verifyNoInteractions(timeline, socialGraph);
    }
}
