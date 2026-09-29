package com.nexora.notifications.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.feed.domain.FeedPurgeHandler;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.id.Uuid7;
import com.nexora.posts.api.PostEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * {@code COMMUNITY_POST_REMOVED} (V1078): the category's flags and copy, the author-only, actor-less notification the
 * handler writes from {@code PostRemovedByCommunity}, and the feed purge that drops the post.
 */
@DisplayName("COMMUNITY_POST_REMOVED notification")
class CommunityPostRemovedNotificationTest {

    private static final Instant NOW = Instant.parse("2026-10-02T18:00:00Z");
    private static final UUID POST = UUID.fromString("01998f50-0000-7000-8000-00000000a101");
    private static final UUID COMMUNITY = UUID.fromString("01998f50-0000-7000-8000-00000000c101");
    private static final UUID AUTHOR = UUID.fromString("01998f50-0000-7000-8000-000000000a13");
    private static final UUID MODERATOR = UUID.fromString("01998f50-0000-7000-8000-000000000b13");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();

    private JsonNode removal() {
        return json.valueToTree(new PostEvents.PostRemovedByCommunity(Uuid7.generate(), POST, AUTHOR, COMMUNITY,
                MODERATOR, "OFF_TOPIC", NOW));
    }

    private static OutboxEvent outbox(JsonNode payload) {
        return new OutboxEvent(UUID.randomUUID(), "post", POST, PostEvents.PostRemovedByCommunity.TYPE, 1,
                payload.toString(), MODERATOR, "test", NOW);
    }

    @Test
    @DisplayName("is discretionary, not grouped, and emails nobody by default")
    void flags() {
        NotificationCategory category = NotificationCategory.COMMUNITY_POST_REMOVED;
        assertThat(category.isCritical()).isFalse();
        assertThat(category.isGroupable()).isFalse();
        assertThat(category.isEmailByDefault()).isFalse();
        assertThat(category.hasOwnEmail()).isFalse();
    }

    @Test
    @DisplayName("has copy in both locales that names no moderator, and opens the post")
    void copy() {
        for (String locale : new String[]{"en", "hi"}) {
            NotificationCopy.Copy copy = NotificationCopy.of(NotificationCategory.COMMUNITY_POST_REMOVED, null,
                    "SENDER_ONLY", locale, "Nexora", "POST", POST);
            assertThat(copy.body()).as(locale).isNotBlank().doesNotContain("Someone").doesNotContain("कोई");
            assertThat(copy.path()).isEqualTo("/p/" + POST);
        }
    }

    @Test
    @DisplayName("tells the author, with no actor, about the post")
    void notifiesAuthorWithoutActor() {
        NotificationService service = Mockito.mock(NotificationService.class);
        NotificationEventHandler handler = new NotificationEventHandler(service);
        assertThat(handler.handles()).contains(PostEvents.PostRemovedByCommunity.TYPE);

        JsonNode payload = removal();
        handler.handle(outbox(payload), payload);

        ArgumentCaptor<NotificationService.Notify> sent = ArgumentCaptor.forClass(NotificationService.Notify.class);
        verify(service).notify(sent.capture());
        assertThat(sent.getValue().recipientId()).isEqualTo(AUTHOR);
        assertThat(sent.getValue().category()).isEqualTo(NotificationCategory.COMMUNITY_POST_REMOVED);
        assertThat(sent.getValue().actorId()).as("the moderator is never named").isNull();
        assertThat(sent.getValue().targetType()).isEqualTo("POST");
        assertThat(sent.getValue().targetId()).isEqualTo(POST);
    }

    @Test
    @DisplayName("a malformed payload notifies nobody")
    void malformed() {
        NotificationService service = Mockito.mock(NotificationService.class);
        NotificationEventHandler handler = new NotificationEventHandler(service);
        JsonNode payload = json.createObjectNode().put("postId", "nope");
        handler.handle(outbox(payload), payload);
        verifyNoInteractions(service);
    }

    @Test
    @DisplayName("the feed purges the post's timeline rows")
    void feedPurges() {
        TimelineEntryRepository timeline = Mockito.mock(TimelineEntryRepository.class);
        FeedPurgeHandler purge = new FeedPurgeHandler(timeline);
        assertThat(purge.handles()).contains(PostEvents.PostRemovedByCommunity.TYPE);

        JsonNode payload = removal();
        purge.handle(outbox(payload), payload);

        verify(timeline).deleteByPost(POST);
    }
}
