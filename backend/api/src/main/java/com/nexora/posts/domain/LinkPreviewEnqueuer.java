package com.nexora.posts.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.text.LinkHosts;
import com.nexora.posts.api.PostCreated;
import com.nexora.posts.infrastructure.LinkPreviewStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Queues a post's first link for unfurling once the post is published.
 *
 * <h2>Why the fetch is not done here</h2>
 * This runs on the outbox drain, which is the right trigger — after commit, at-least-once, and on every publication
 * path ({@code create}, a community approval, a scheduled post going live, a companion post), because they all raise
 * {@link PostCreated}. It is the wrong place to <em>wait on a third party</em>: the drain holds its batch's row locks
 * while handlers run, so a slow site would stall every other event behind it. So this only writes a {@code PENDING}
 * row — two indexed statements — and {@link LinkPreviewWorker} does the network part on its own schedule.
 *
 * <h2>Idempotent</h2>
 * Both writes are upserts on natural keys ({@code url_hash}, {@code post_id}); a redelivered event changes nothing.
 * A post that has since been deleted still gets its row, harmlessly — the read path only joins live posts, and a
 * hard delete cascades it away.
 *
 * <p>Registered whatever {@code nexora.posts.link-previews.enabled} says, and a no-op when it is off, so the edit
 * path can call {@link #replace} unconditionally.
 */
@Component
@EnableConfigurationProperties(LinkPreviewProperties.class)
public class LinkPreviewEnqueuer implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(LinkPreviewEnqueuer.class);

    private final LinkPreviewStore store;
    private final LinkPreviewProperties properties;
    private final Clock clock;

    public LinkPreviewEnqueuer(LinkPreviewStore store, LinkPreviewProperties properties, Clock clock) {
        this.store = store;
        this.properties = properties;
        this.clock = clock;
    }

    @Override
    public Set<String> handles() {
        return Set.of(PostCreated.TYPE);
    }

    @Override
    public String handlerName() {
        return "posts-link-preview-enqueuer";
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        if (!properties.enabled()) {
            return;
        }
        UUID postId = uuid(payload, "postId");
        if (postId == null) {
            return;
        }
        store.firstLinkOf(postId).ifPresent(url -> enqueue(postId, url));
    }

    /**
     * After an edit: forgets the post's old preview and queues its new first link, if any. Runs inside the edit's
     * transaction, which is fine because nothing here touches the network.
     *
     * @param firstLink the edited body's first link span, or null when it no longer has one
     */
    public void replace(UUID postId, String firstLink) {
        store.detach(postId);
        if (properties.enabled() && firstLink != null) {
            enqueue(postId, firstLink);
        }
    }

    private void enqueue(UUID postId, String rawUrl) {
        Optional<String> normalized = LinkPreviewUrls.normalise(rawUrl);
        Optional<String> domain = normalized.flatMap(LinkHosts::hostOf);
        if (normalized.isEmpty() || domain.isEmpty()) {
            // The scanner accepted it as a link and it is still not something to fetch — a URL with credentials in
            // it, say. Nothing to queue, and not an error: the post is fine without a card.
            log.debug("Post {} has a first link that is not fetchable; no preview queued", postId);
            return;
        }
        String url = normalized.get();
        store.attach(postId, Uuid7.generate(), url, LinkPreviewUrls.hash(url),
                truncate(domain.get(), 255), clock.instant());
    }

    private static String truncate(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max);
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            return UUID.fromString(value.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
