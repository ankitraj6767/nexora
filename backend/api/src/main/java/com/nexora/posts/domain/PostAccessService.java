package com.nexora.posts.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * The {@code posts} side of {@link PostAccess}.
 *
 * <p>Uses the same {@link PostVisibility} gate as every read endpoint, so a module asking through this port
 * gets exactly the answer a direct read would have given.
 */
@Service
public class PostAccessService implements PostAccess {

    private final PostRepository posts;
    private final PostEntityRefRepository entities;
    private final PostVisibility visibility;

    public PostAccessService(PostRepository posts,
                             PostEntityRefRepository entities,
                             PostVisibility visibility) {
        this.posts = posts;
        this.entities = entities;
        this.visibility = visibility;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<PostFacts> resolveForActor(NexoraPrincipal actor, UUID postId) {
        // Not while scheduled. This resolves a post for somebody about to act on it — comment, react, report, signal —
        // and a scheduled post has not been posted yet, so there is no conversation to join, even for its author,
        // whose short-circuit through the gate would otherwise admit them. (A post held for a community's approval
        // keeps its existing behaviour: its author and moderators may act on it.)
        return posts.findLive(postId)
                .filter(post -> !post.isScheduled())
                .filter(post -> visibility.decide(actor, post).isAllowed())
                .map(post -> new PostFacts(post.getId(), post.getAuthorId(), post.getReplySettings()));
    }

    @Override
    @Transactional
    public void adjustCommentCount(UUID postId, int delta) {
        posts.adjustCommentCount(postId, delta);
    }

    /**
     * Whether an account is named in a post's resolved mentions.
     *
     * <p>Backs the {@code MENTIONED} reply scope. Reads the stored spans rather than re-scanning the body,
     * because the spans already record which mentions actually resolved — a mention the target's settings
     * declined is unresolved, and it must not grant them reply access it was never allowed to grant.
     */
    @Override
    @Transactional(readOnly = true)
    public boolean isMentioned(UUID postId, UUID userId) {
        if (userId == null) {
            return false;
        }
        return entities.findByPostId(postId).stream()
                .anyMatch(span -> span.getKind() == PostEntityRef.Kind.MENTION
                        && userId.equals(span.getTargetUserId()));
    }

    /**
     * The indexable facts about a post.
     *
     * <p>Notice what is absent: any call to {@link PostVisibility}. That is the one method on this class
     * that does not gate, and the reason is in {@link PostAccess#searchSnapshot}'s contract — the indexer is
     * not a viewer, so gating here would leave every non-public post unindexed and therefore unfindable even
     * by the people entitled to see it. The gate runs later, per viewer, over the candidates the index
     * returns.
     *
     * <p>Uses {@code findLive}, so a soft-deleted post yields empty. The caller treats that as "remove from
     * the index" rather than as a failure, which is what keeps deleted posts from occupying candidate slots
     * forever.
     */
    @Override
    @Transactional(readOnly = true)
    public Optional<PostSearchSnapshot> searchSnapshot(UUID postId) {
        return posts.findLive(postId).map(post -> new PostSearchSnapshot(
                post.getId(),
                post.getAuthorId(),
                post.getBody(),
                post.getAudience().name(),
                post.getCommunityId(),
                post.getLanguage(),
                entities.findByPostId(postId).stream()
                        .filter(span -> span.getKind() == PostEntityRef.Kind.HASHTAG)
                        .map(PostEntityRef::getHashtag)
                        .filter(java.util.Objects::nonNull)
                        .map(tag -> tag.toLowerCase(java.util.Locale.ROOT))
                        .distinct()
                        .toList(),
                post.getReactionCount() + post.getCommentCount(),
                post.getCreatedAt()));
    }

    /**
     * The post's engagement counts, ungated.
     *
     * <p>The second method here that does not gate, for the reason set out in
     * {@link PostAccess#engagementCounts}: the caller is the feed refreshing a ranking cache, not a viewer.
     *
     * <p>{@code findLive}, so a deleted post yields empty rather than zeros. The distinction matters to the
     * caller — writing zeros for a deleted post would overwrite the real counts on timeline rows that a purge
     * has not reached yet, and those rows are still ranked until it does.
     */
    @Override
    @Transactional(readOnly = true)
    public Optional<EngagementCounts> engagementCounts(UUID postId) {
        return posts.findLive(postId)
                .map(post -> new EngagementCounts(
                        Math.max(0, post.getReactionCount()),
                        Math.max(0, post.getCommentCount())));
    }
}
