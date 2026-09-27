package com.nexora.posts.domain;

import com.nexora.posts.api.PostCandidates;
import com.nexora.posts.infrastructure.HashtagStore;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code posts} side of {@link PostCandidates}. Reads only; gates nothing — see the port for why that is
 * safe and what the caller owes in return.
 */
@Service
public class PostCandidateService implements PostCandidates {

    /** A hard ceiling whatever a caller asks for, so a candidate read can never become a table scan. */
    private static final int MAX_LIMIT = 500;

    private final PostRepository posts;
    private final HashtagStore hashtags;

    public PostCandidateService(PostRepository posts, HashtagStore hashtags) {
        this.posts = posts;
        this.hashtags = hashtags;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> communityPosts(Collection<UUID> communityIds, Instant before, int limit) {
        if (communityIds == null || communityIds.isEmpty()) {
            return List.of();
        }
        Limit bounded = Limit.of(Math.min(Math.max(limit, 1), MAX_LIMIT));
        List<PostEntity> rows = before == null
                ? posts.findCommunitiesFirstPage(communityIds, bounded)
                : posts.findCommunitiesBefore(communityIds, before, bounded);
        return rows.stream().map(PostCandidateService::candidateOf).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> discoverPosts(Instant before, Instant since, int limit) {
        if (before == null || since == null || !before.isAfter(since)) {
            return List.of();
        }
        return posts.findDiscoverCandidates(before, since, Limit.of(Math.min(Math.max(limit, 1), MAX_LIMIT)))
                .stream()
                .map(PostCandidateService::candidateOf)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Set<String>> hashtagsOf(Collection<UUID> postIds) {
        return hashtags.hashtagsOf(postIds);
    }

    @Override
    @org.springframework.transaction.annotation.Transactional(readOnly = true)
    public Set<UUID> suspiciousLinkAmong(Collection<UUID> postIds) {
        if (postIds == null || postIds.isEmpty()) {
            return Set.of();
        }
        return new java.util.HashSet<>(posts.findLinkSuspiciousAmong(postIds));
    }

    private static Candidate candidateOf(PostEntity post) {
        return new Candidate(post.getId(), post.getAuthorId(), post.getCreatedAt(),
                Math.max(0, post.getReactionCount()), Math.max(0, post.getCommentCount()),
                Math.max(0, post.getShareCount()));
    }
}
