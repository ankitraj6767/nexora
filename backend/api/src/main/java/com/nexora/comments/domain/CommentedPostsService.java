package com.nexora.comments.domain;

import com.nexora.comments.api.CommentedPosts;
import com.nexora.comments.infrastructure.CommentedPostsStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** Implements {@link CommentedPosts}: the viewer's own recently commented post ids, nothing else. */
@Service
public class CommentedPostsService implements CommentedPosts {

    private final CommentedPostsStore store;

    public CommentedPostsService(CommentedPostsStore store) {
        this.store = store;
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> recentlyCommentedPostIds(UUID authorId, Instant since, int limit) {
        if (authorId == null || since == null) {
            return List.of();
        }
        return List.copyOf(store.recentPostIds(authorId, since, Math.min(Math.max(limit, 1), MAX_LIMIT)));
    }
}
