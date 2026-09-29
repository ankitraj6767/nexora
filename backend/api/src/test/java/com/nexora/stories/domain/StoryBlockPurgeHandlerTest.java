package com.nexora.stories.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.stories.infrastructure.StoryRepository;
import com.nexora.stories.infrastructure.StoryViewRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("stories: UserBlocked evicts both parties' views of each other's stories")
class StoryBlockPurgeHandlerTest {

    private static final UUID BLOCKER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final UUID BLOCKER_STORY = UUID.fromString("01998f42-0000-7000-8000-000000000001");
    private static final UUID BLOCKED_STORY = UUID.fromString("01998f42-0000-7000-8000-000000000002");
    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final StoryViewRepository views = Mockito.mock(StoryViewRepository.class);
    private final StoryRepository stories = Mockito.mock(StoryRepository.class);
    private final StoryBlockPurgeHandler handler = new StoryBlockPurgeHandler(views, stories);

    private void deliver(JsonNode payload) {
        handler.handle(new OutboxEvent(UUID.randomUUID(), "relationship", BLOCKER, GraphEvents.UserBlocked.TYPE, 1,
                payload.toString(), BLOCKER, "test", NOW), payload);
    }

    @Test
    @DisplayName("both directions are deleted and every touched story is recounted")
    void bothDirections() {
        assertThat(handler.handles()).containsExactly(GraphEvents.UserBlocked.TYPE);
        // The blocked account watched one of the blocker's stories, and the blocker watched one of theirs.
        when(views.findStoriesOfAuthorViewedBy(BLOCKER, BLOCKED)).thenReturn(List.of(BLOCKER_STORY));
        when(views.findStoriesOfAuthorViewedBy(BLOCKED, BLOCKER)).thenReturn(List.of(BLOCKED_STORY));
        when(views.deleteViewsOfAuthorBy(BLOCKER, BLOCKED)).thenReturn(1);
        when(views.deleteViewsOfAuthorBy(BLOCKED, BLOCKER)).thenReturn(1);

        deliver(json.valueToTree(new GraphEvents.UserBlocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW)));

        verify(views).deleteViewsOfAuthorBy(BLOCKER, BLOCKED);
        verify(views).deleteViewsOfAuthorBy(BLOCKED, BLOCKER);
        verify(stories).recountViews(BLOCKER_STORY);
        verify(stories).recountViews(BLOCKED_STORY);
    }

    @Test
    @DisplayName("nothing watched: no delete, no recount")
    void nothingWatched() {
        when(views.findStoriesOfAuthorViewedBy(BLOCKER, BLOCKED)).thenReturn(List.of());
        when(views.findStoriesOfAuthorViewedBy(BLOCKED, BLOCKER)).thenReturn(List.of());

        deliver(json.valueToTree(new GraphEvents.UserBlocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW)));

        verify(views, never()).deleteViewsOfAuthorBy(BLOCKER, BLOCKED);
        verify(views, never()).deleteViewsOfAuthorBy(BLOCKED, BLOCKER);
        verifyNoInteractions(stories);
    }

    @Test
    @DisplayName("a malformed payload touches nothing")
    void malformed() {
        deliver(json.createObjectNode().put("blockerId", BLOCKER.toString()).put("blockedId", "nope"));
        verifyNoInteractions(views, stories);
    }
}
