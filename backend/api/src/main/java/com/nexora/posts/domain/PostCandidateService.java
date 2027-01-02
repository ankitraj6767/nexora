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
    /** The recommended-post reads (brief §48). Public originals only; see the port. */
    private final com.nexora.posts.infrastructure.RecommendedPostCandidateStore recommended;

    public PostCandidateService(PostRepository posts, HashtagStore hashtags,
                                com.nexora.posts.infrastructure.RecommendedPostCandidateStore recommended) {
        this.posts = posts;
        this.hashtags = hashtags;
        this.recommended = recommended;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> publicPostsByAuthors(Collection<UUID> authorIds, Instant before, Instant since,
                                                int limit) {
        if (authorIds == null || authorIds.isEmpty() || !validWindow(before, since)) {
            return List.of();
        }
        return recommended.byAuthors(Set.copyOf(authorIds), before, since, bounded(limit));
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> publicPostsWithHashtags(Collection<String> tags, Instant before, Instant since,
                                                   int limit) {
        if (tags == null || tags.isEmpty() || !validWindow(before, since)) {
            return List.of();
        }
        return recommended.withHashtags(Set.copyOf(tags), before, since, bounded(limit));
    }

    @Override
    @Transactional(readOnly = true)
    public List<Candidate> publicCommunityPosts(Collection<UUID> communityIds, Instant before, Instant since,
                                                int limit) {
        if (communityIds == null || communityIds.isEmpty() || !validWindow(before, since)) {
            return List.of();
        }
        return recommended.inCommunities(Set.copyOf(communityIds), before, since, bounded(limit));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Set<String>> publicHashtagsOf(Collection<UUID> postIds) {
        if (postIds == null || postIds.isEmpty()) {
            return Map.of();
        }
        return recommended.publicHashtagsOf(Set.copyOf(postIds));
    }

    private static boolean validWindow(Instant before, Instant since) {
        return before != null && since != null && before.isAfter(since);
    }

    private static int bounded(int limit) {
        return Math.min(Math.max(limit, 1), MAX_LIMIT);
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
    public List<Candidate> communityPostsKeyset(Collection<UUID> communityIds, Instant before, UUID beforeId,
                                                int limit) {
        if (communityIds == null || communityIds.isEmpty()) {
            return List.of();
        }
        if (before == null || beforeId == null) {
            throw new IllegalArgumentException("A community continuation requires the complete tuple.");
        }
        return posts.findCommunitiesKeysetBefore(communityIds, before, beforeId, bounded(limit))
                .stream().map(PostCandidateService::candidateOf).toList();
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
                Math.max(0, post.getShareCount()), post.getLanguage());
    }
}
