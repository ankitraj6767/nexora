package com.nexora.comments.domain;

import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.privacy.api.ContentLabel;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Ordinary-reader visibility for comment content and its ancestry. Privileged owner controls
 * (approval, hide and delete) intentionally use their own authorization rules instead.
 */
@Component
public class CommentReaderGate {

    private final CommentRepository comments;
    private final PostAccess posts;
    private final CommentSafety safety;
    private final SocialGraph socialGraph;

    public CommentReaderGate(CommentRepository comments, PostAccess posts,
                             CommentSafety safety, SocialGraph socialGraph) {
        this.comments = comments;
        this.posts = posts;
        this.safety = safety;
        this.socialGraph = socialGraph;
    }

    public record Resolved(CommentEntity comment, PostAccess.PostFacts post, CommentEntity parent) {
    }

    /**
     * Visual GIFs have no comment-specific safety interstitial/reveal protocol yet. Only issue visual media
     * for already authorized comment candidates with current labels that permit immediate display.
     * Existing text visibility and ordinary ancestry/block gates remain unchanged.
     */
    Set<UUID> immediateGifAmong(NexoraPrincipal viewer, Collection<CommentEntity> alreadyAuthorized) {
        Set<UUID> ids = alreadyAuthorized.stream().filter(c -> c.getGifMediaId() != null)
                .map(CommentEntity::getId).collect(java.util.stream.Collectors.toSet());
        if (ids.isEmpty()) return Set.of();
        Map<UUID, ContentLabel> labels = safety.labelsFor(ids, viewer == null ? null : viewer.countryCode());
        boolean adult = viewer != null && !viewer.isAnonymous()
                && viewer.ageBand() == NexoraPrincipal.AgeBand.ADULT_18_PLUS;
        return ids.stream().filter(id -> {
            ContentLabel label = labels.getOrDefault(id, ContentLabel.NONE);
            return !label.hidesContent() && !label.interstitial() && (!label.requiresAdult() || adult);
        }).collect(java.util.stream.Collectors.toUnmodifiableSet());
    }

    /** Direct reads share the post gate and the same comment rules as thread projections. */
    public Optional<Resolved> resolve(NexoraPrincipal reader, UUID commentId) {
        if (commentId == null) {
            return Optional.empty();
        }
        return comments.findLive(commentId)
                .flatMap(comment -> posts.resolveForActor(reader, comment.getPostId())
                        .flatMap(post -> resolveOnPost(reader, post, comment)));
    }

    /** When the caller already resolved the post through its ordinary reader gate. */
    public Optional<Resolved> resolveOnPost(NexoraPrincipal reader, PostAccess.PostFacts post, UUID commentId) {
        if (commentId == null) {
            return Optional.empty();
        }
        return comments.findLive(commentId).flatMap(comment -> resolveOnPost(reader, post, comment));
    }

    private Optional<Resolved> resolveOnPost(NexoraPrincipal reader, PostAccess.PostFacts post,
                                             CommentEntity target) {
        List<CommentEntity> chain = new ArrayList<>();
        Set<UUID> visited = new HashSet<>();
        CommentEntity current = target;
        while (current != null) {
            if (!post.postId().equals(current.getPostId())
                    || !visited.add(current.getId()) || chain.size() > CommentEntity.MAX_DEPTH) {
                return Optional.empty();
            }
            chain.add(current);
            UUID parentId = current.getParentCommentId();
            if (parentId == null) {
                break;
            }
            current = comments.findLive(parentId).orElse(null);
            if (current == null) {
                return Optional.empty();
            }
        }

        Set<UUID> visible = visibleAmong(reader, post.postId(), chain);
        if (!visible.contains(target.getId())) {
            return Optional.empty();
        }
        return Optional.of(new Resolved(target, post, chain.size() > 1 ? chain.get(1) : null));
    }

    /**
     * Batch visibility for rows of one already authorized post. A reply requires every ancestor
     * to be visible too; missing, deleted or withheld parents cannot expose orphan replies or IDs.
     */
    public Set<UUID> visibleAmong(NexoraPrincipal reader, UUID postId, Collection<CommentEntity> candidates) {
        UUID readerId = reader == null || reader.isAnonymous() ? null : reader.userId();
        List<CommentEntity> stateVisible = candidates.stream()
                .filter(c -> postId.equals(c.getPostId()) && c.isVisibleTo(readerId))
                .toList();
        if (stateVisible.isEmpty()) {
            return Set.of();
        }

        Set<UUID> ids = new LinkedHashSet<>();
        Set<UUID> authorIds = new LinkedHashSet<>();
        for (CommentEntity comment : stateVisible) {
            ids.add(comment.getId());
            if (!comment.getAuthorId().equals(readerId)) {
                authorIds.add(comment.getAuthorId());
            }
        }
        Set<UUID> blocked = readerId == null || authorIds.isEmpty()
                ? Set.of() : socialGraph.blockedAmong(readerId, authorIds);
        Map<UUID, ContentLabel> labels = safety.labelsFor(ids, reader == null ? null : reader.countryCode());
        boolean adult = readerId != null && reader.ageBand() == NexoraPrincipal.AgeBand.ADULT_18_PLUS;

        // Parent-before-child ordering is calculated from depth, not from request or database row order.
        Set<UUID> visible = new HashSet<>();
        for (CommentEntity comment : stateVisible.stream()
                .sorted(java.util.Comparator.comparingInt(CommentEntity::getDepth)).toList()) {
            ContentLabel label = labels.getOrDefault(comment.getId(), ContentLabel.NONE);
            if (blocked.contains(comment.getAuthorId()) || label.hidesContent()
                    || (label.requiresAdult() && !adult)) {
                continue;
            }
            if (comment.getDepth() == 0 && comment.getParentCommentId() == null
                    && comment.getRootCommentId() == null) {
                visible.add(comment.getId());
            } else if (comment.getDepth() > 0 && comment.getDepth() <= CommentEntity.MAX_DEPTH
                    && visible.contains(comment.getParentCommentId())
                    && visible.contains(comment.getRootCommentId())) {
                visible.add(comment.getId());
            }
        }
        return Set.copyOf(visible);
    }
}
