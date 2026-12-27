package com.nexora.shortvideo.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.api.PostEvents;
import com.nexora.privacy.api.Audience;
import com.nexora.shortvideo.infrastructure.ShortVideoRepository;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Refreshes the immersive feed's candidate mirror after an ordinary companion audience change.
 * The outbox event is only a wake-up: the author's current post, never the event's old value, decides.
 * An event may run more than once or out of order. The read-time post gate and PUBLIC check still control
 * what a viewer sees before this asynchronous refresh; no historical repair is performed here.
 */
@Component
public class ShortVideoAudienceHandler implements DomainEventHandler {

    private final ShortVideoRepository items;
    private final PostAccess posts;

    public ShortVideoAudienceHandler(ShortVideoRepository items, PostAccess posts) {
        this.items = items;
        this.posts = posts;
    }

    @Override
    public Set<String> handles() {
        return Set.of(PostEvents.PostAudienceChanged.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID postId = event.getAggregateId();
        UUID authorId = event.getActorId();
        if (postId == null || authorId == null || !"post".equals(event.getAggregateType())
                || !PostEvents.PostAudienceChanged.TYPE.equals(event.getEventType())) {
            return;
        }
        // Avoid even searching the reel owner's candidate rows for ordinary non-reel posts.
        if (posts.currentShortVideoAudience(postId, authorId).isEmpty()) {
            return;
        }
        var paired = items.lockCompanionMirror(postId, authorId);
        if (paired.size() != 1) {
            return;
        }
        // After waiting for another mirror refresh, read the canonical current post again.
        posts.currentShortVideoAudience(postId, authorId).flatMap(Audience::parse)
                .ifPresent(audience -> items.refreshCompanionMirror(paired.getFirst(), postId, authorId,
                        audience.name()));
    }
}
