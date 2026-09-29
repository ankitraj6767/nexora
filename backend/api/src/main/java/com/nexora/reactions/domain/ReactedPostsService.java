package com.nexora.reactions.domain;

import com.nexora.reactions.api.ReactedPosts;
import com.nexora.reactions.infrastructure.ReactedPostsStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** Implements {@link ReactedPosts}: the viewer's own recently reacted post ids, nothing else. */
@Service
public class ReactedPostsService implements ReactedPosts {

    private final ReactedPostsStore store;

    public ReactedPostsService(ReactedPostsStore store) {
        this.store = store;
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> recentlyReactedPostIds(UUID actorId, Instant since, int limit) {
        if (actorId == null || since == null) {
            return List.of();
        }
        return List.copyOf(store.recentPostIds(actorId, since, Math.min(Math.max(limit, 1), MAX_LIMIT)));
    }
}
