package com.nexora.search.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostEvents;
import com.nexora.profiles.api.ProfileDirectory;
import com.nexora.search.infrastructure.SearchDocumentRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/** {@code PostRemovedByCommunity} (V1078): a post its community's moderators removed stops being findable. */
@DisplayName("search indexer: community removal")
class SearchIndexerCommunityRemovalTest {

    private static final UUID POST = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bc01");
    private static final UUID AUTHOR = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a511");
    private static final UUID COMMUNITY = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4c511");
    private static final UUID MODERATOR = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4b511");
    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final SearchDocumentRepository documents = Mockito.mock(SearchDocumentRepository.class);
    private final PostAccess posts = Mockito.mock(PostAccess.class);
    private final SearchIndexer indexer = new SearchIndexer(documents, posts, Mockito.mock(ProfileDirectory.class),
            Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    @DisplayName("removes the post document without re-reading the post")
    void removes() {
        assertThat(indexer.handles()).contains(PostEvents.PostRemovedByCommunity.TYPE);
        PostEvents.PostRemovedByCommunity event = new PostEvents.PostRemovedByCommunity(UUID.randomUUID(), POST,
                AUTHOR, COMMUNITY, MODERATOR, "SPAM", NOW);
        JsonNode payload = json.valueToTree(event);

        indexer.handle(new OutboxEvent(UUID.randomUUID(), event.aggregateType(), event.aggregateId(),
                event.eventType(), 1, payload.toString(), event.actorId(), "test", NOW), payload);

        verify(documents).remove(SearchDocumentEntity.EntityType.POST.name(), POST);
        verifyNoInteractions(posts);
    }
}
