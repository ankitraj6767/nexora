package com.nexora.posts.domain;

import com.nexora.posts.api.CreatorContent;
import com.nexora.posts.infrastructure.CreatorContentStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Implements {@link CreatorContent}. See the port for why it takes an author id and what it counts. */
@Service
public class CreatorContentService implements CreatorContent {

    private final CreatorContentStore store;

    public CreatorContentService(CreatorContentStore store) {
        this.store = store;
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> recentOwnPostIds(UUID authorId, int limit) {
        return List.copyOf(store.recentOwnPostIds(authorId, Math.min(Math.max(limit, 1), MAX_POSTS)));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<LocalDate, Long> sharesByDay(Collection<UUID> postIds, LocalDate from, LocalDate to) {
        if (postIds == null || postIds.isEmpty() || to.isBefore(from)) {
            return Map.of();
        }
        return Map.copyOf(store.sharesByDay(postIds, from, to));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<LocalDate, Long> impressionsByDay(UUID authorId, LocalDate from, LocalDate to) {
        if (to.isBefore(from)) {
            return Map.of();
        }
        return Map.copyOf(store.impressionsByDay(authorId, from, to));
    }
}
