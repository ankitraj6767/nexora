package com.nexora.posts.domain;

import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.infrastructure.PostEntityRefRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collection;
import java.util.Map;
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
    /** Attachments and their kinds, for {@link PostSearchSnapshot#mediaKind}. Null only in narrow unit tests. */
    private final com.nexora.posts.infrastructure.PostMediaRepository postMedia;
    private final com.nexora.media.api.MediaAccess media;

    @org.springframework.beans.factory.annotation.Autowired
    public PostAccessService(PostRepository posts,
                             PostEntityRefRepository entities,
                             PostVisibility visibility,
                             com.nexora.posts.infrastructure.PostMediaRepository postMedia,
                             com.nexora.media.api.MediaAccess media) {
        this.posts = posts;
        this.entities = entities;
        this.visibility = visibility;
        this.postMedia = postMedia;
        this.media = media;
    }

    /**
     * For unit tests that exercise the gate and archive paths only. The snapshot's {@code mediaKind} is then
     * derived from {@code posts_post.kind} alone, since there is no attachment source to read.
     */
    public PostAccessService(PostRepository posts,
                             PostEntityRefRepository entities,
                             PostVisibility visibility) {
        this(posts, entities, visibility, null, null);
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
    @Transactional(readOnly = true)
    public Optional<String> currentShortVideoAudience(UUID postId, UUID authorId) {
        return posts.currentShortVideoAudience(postId, authorId);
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
        // An archived post (V1060) is not findable by anybody but its author, who has the archive list for that —
        // so it answers empty, which the indexer treats as "remove". PostUnarchived re-indexes it.
        return posts.findLive(postId).filter(post -> !post.isArchived()).map(post -> new PostSearchSnapshot(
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
                post.getCreatedAt(),
                mediaKindOf(post),
                post.getEventId(),
                post.getAuthorPageId(),
                post.isPublished()));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, SearchCandidate> currentSearchCandidates(Collection<UUID> postIds) {
        if (postIds == null || postIds.isEmpty()) {
            return Map.of();
        }
        // One authoritative posts read per bounded index page. Never index a page's operator as its
        // author, and never admit event/community, pending/scheduled, archived or deleted content to
        // global discovery merely because a stale document describes it as public.
        return posts.findAllLiveByIdIn(postIds).stream()
                .filter(post -> !post.isDeleted() && !post.isArchived()
                        && PostAccess.globalSearchScope(post.getAudience().name(), post.getCommunityId(),
                                post.getEventId(), post.getAuthorPageId(), post.isPublished()))
                .collect(java.util.stream.Collectors.toUnmodifiableMap(PostEntity::getId,
                        post -> new SearchCandidate(post.getId(), post.getAuthorId(), post.getBody(),
                                post.getAudience().name())));
    }

    /**
     * What the search index records about a post's media.
     *
     * <p>From the attachments, not from {@code kind} alone: {@code PostService.kindFor} derives kind from the
     * attachment <em>count</em>, so a single-video post is stored as {@code IMAGE}. The companion post of a short
     * video is the one case where kind is authoritative, and it is checked first so the Videos tab can tell a
     * short video from a video post. The kinds come through {@code MediaAccess} — {@code media_asset} is the media
     * module's table.
     */
    private String mediaKindOf(PostEntity post) {
        if (post.getKind() == PostEntity.Kind.SHORT_VIDEO) {
            return "SHORT_VIDEO";
        }
        if (post.getKind() == PostEntity.Kind.VIDEO) {
            return "VIDEO";
        }
        if (postMedia == null || media == null) {
            return switch (post.getKind()) {
                case IMAGE, GALLERY, GIF -> "IMAGE";
                default -> null;
            };
        }
        java.util.List<UUID> assetIds = postMedia.findByPostIdOrdered(post.getId()).stream()
                .map(PostMediaEntity::getMediaAssetId)
                .toList();
        if (assetIds.isEmpty()) {
            return null;
        }
        java.util.Map<UUID, String> kinds = media.kindsOf(assetIds);
        if (kinds.isEmpty()) {
            // Every attachment has been deleted since the post was written: nothing left to show.
            return null;
        }
        return kinds.containsValue("VIDEO") ? "VIDEO" : "IMAGE";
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
