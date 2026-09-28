package com.nexora.posts.domain;

import com.nexora.posts.api.MutedKeywordFilter;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.api.MutedKeywords;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;

/** Implements {@link MutedKeywordFilter} over {@code posts_post.body}. */
@Service
public class MutedKeywordFilterService implements MutedKeywordFilter {

    private final PostRepository posts;
    private final MutedKeywords mutedKeywords;

    public MutedKeywordFilterService(PostRepository posts, MutedKeywords mutedKeywords) {
        this.posts = posts;
        this.mutedKeywords = mutedKeywords;
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> mutedAmong(UUID viewerId, Collection<UUID> postIds) {
        if (viewerId == null || postIds == null || postIds.isEmpty()) {
            return Set.of();
        }
        MutedKeywordMatcher muted = mutedKeywords.matcherFor(viewerId, MutedKeywords.Surface.CONTENT);
        if (muted.isEmpty()) {
            return Set.of();
        }
        Set<UUID> ids = new LinkedHashSet<>();
        for (UUID id : postIds) {
            if (id != null && ids.size() < MAX_POSTS_PER_CALL) {
                ids.add(id);
            }
        }
        if (ids.isEmpty()) {
            return Set.of();
        }
        Set<UUID> matched = new LinkedHashSet<>();
        for (Object[] row : posts.findLiveBodiesExcludingAuthor(ids, viewerId)) {
            if (muted.matches((String) row[1])) {
                matched.add((UUID) row[0]);
            }
        }
        return Set.copyOf(matched);
    }
}
