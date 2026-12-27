package com.nexora.shortvideo.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostFeedHydration;
import com.nexora.posts.api.PostView;
import com.nexora.privacy.api.Audience;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.profiles.api.ProfileSummary;
import com.nexora.shortvideo.api.ShortVideoView;
import com.nexora.shortvideo.infrastructure.WatchProgressRepository;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Builds {@link ShortVideoView}s, using the companion post as the source of truth for everything social.
 *
 * <h2>Hydration is the gate</h2>
 * {@link PostFeedHydration#hydrate} applies the full privacy gate in batch and <b>omits</b> posts the viewer may
 * not see. So a candidate whose post does not come back is dropped here, and there is no separate filtering pass
 * — which means a video can never be rendered from a post the viewer was refused. The two cannot disagree
 * because there is only one of them.
 *
 * <p>That also gives the counts, the viewer's own reaction, the bookmark flag, the media renditions and the
 * hashtag spans for free, all already gated. A projector that read {@code shortvideo_item} for those would be
 * maintaining a second copy of five things.
 *
 * <h2>Fixed query count regardless of page size</h2>
 * One hydration call, one profile-summary call, one progress call, one relationship batch, and one media render
 * for the covers. Five, for a page of ten or a page of fifty.
 */
@Component
public class ShortVideoProjector {

    private final PostFeedHydration hydration;
    private final ProfileSummaries profiles;
    private final SocialGraph socialGraph;
    private final MediaAccess media;
    private final WatchProgressRepository progress;

    public ShortVideoProjector(PostFeedHydration hydration,
                               ProfileSummaries profiles,
                               SocialGraph socialGraph,
                               MediaAccess media,
                               WatchProgressRepository progress) {
        this.hydration = hydration;
        this.profiles = profiles;
        this.socialGraph = socialGraph;
        this.media = media;
        this.progress = progress;
    }

    /** One video, or null when the viewer may not see it. */
    @Transactional(readOnly = true)
    public ShortVideoView project(NexoraPrincipal viewer, ShortVideoEntity item) {
        List<ShortVideoView> projected = projectAll(viewer, List.of(item));
        return projected.isEmpty() ? null : projected.getFirst();
    }

    /**
     * A page of videos, gated and rendered.
     *
     * <p><b>The result may be shorter than the input.</b> Same contract as {@code PostFeedHydration}: a video
     * whose post the viewer may not see, or which was deleted between candidate selection and hydration, is
     * omitted. Callers must not infer end-of-feed from a short page — the cursor decides that.
     */
    @Transactional(readOnly = true)
    public List<ShortVideoView> projectAll(NexoraPrincipal viewer, List<ShortVideoEntity> items) {
        if (items.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();

        List<UUID> postIds = new ArrayList<>(items.size());
        items.forEach(item -> {
            if (item.getPostId() != null) {
                postIds.add(item.getPostId());
            }
        });
        Map<UUID, PostView> postsById = new LinkedHashMap<>();
        if (!postIds.isEmpty()) {
            hydration.hydrate(viewer, postIds).forEach(post -> postsById.put(post.id(), post));
        }

        Set<UUID> authorIds = new LinkedHashSet<>();
        Set<UUID> coverAssetIds = new LinkedHashSet<>();
        List<UUID> survivingItemIds = new ArrayList<>();
        for (ShortVideoEntity item : items) {
            if (item.getPostId() == null || !postsById.containsKey(item.getPostId())) {
                continue;
            }
            survivingItemIds.add(item.getId());
            authorIds.add(item.getAuthorId());
            if (item.getCoverMediaId() != null) {
                coverAssetIds.add(item.getCoverMediaId());
            }
        }
        if (survivingItemIds.isEmpty()) {
            return List.of();
        }

        Map<UUID, ProfileSummary> summaries = profiles.summariesOf(viewer, authorIds);
        Map<UUID, MediaView> covers = coverAssetIds.isEmpty()
                ? Map.of()
                : media.renderAll(coverAssetIds);
        Map<UUID, Relationship> relationships = viewerId == null
                ? Map.of()
                : socialGraph.relationships(viewerId, authorIds);
        Map<UUID, Integer> resume = viewerId == null
                ? Map.of()
                : resumeFor(viewerId, survivingItemIds);

        List<ShortVideoView> out = new ArrayList<>(survivingItemIds.size());
        for (ShortVideoEntity item : items) {
            PostView post = item.getPostId() == null ? null : postsById.get(item.getPostId());
            if (post == null) {
                continue;
            }
            ProfileSummary author = summaries.get(item.getAuthorId());
            Relationship relationship = relationships.get(item.getAuthorId());

            out.add(new ShortVideoView(
                    item.getId(),
                    item.getPostId(),
                    item.getAuthorId(),
                    // Handle and name come from the post rather than the profile summary when the summary is
                    // absent: hydration already decided the viewer may see this post, and a video with a blank
                    // author is unusable. The summary is preferred because it also carries the avatar.
                    author != null ? author.handle() : post.authorHandle(),
                    author != null ? author.displayName() : post.authorDisplayName(),
                    author == null ? null : author.avatarMediaId(),
                    relationship != null && relationship.viewerFollowsTarget(),
                    // The first attached asset is the video. `posts` claims exactly one for a companion post,
                    // so an empty list means the asset is still processing and the client shows a spinner
                    // rather than a missing frame.
                    post.media().isEmpty() ? null : post.media().getFirst(),
                    item.getCoverMediaId() == null ? null : covers.get(item.getCoverMediaId()),
                    // The caption is the post's body, so an edit to the post is reflected here. The copy on
                    // shortvideo_item is what the author first wrote and is not the one rendered.
                    post.body(),
                    hashtagsOf(post),
                    // The transcoder's measurement once the video is processed; the client's declaration before.
                    !post.media().isEmpty() && post.media().getFirst().durationMs() != null
                            ? post.media().getFirst().durationMs() : item.getDurationMs(),
                    // The companion's current effective visibility owns the wire audience.
                    Audience.valueOf(post.audience()),
                    item.getViewCount(),
                    item.getCompletionCount(),
                    post.reactionCount(),
                    post.commentCount(),
                    post.viewerReaction(),
                    post.viewerBookmarked(),
                    resume.get(item.getId()),
                    item.getCreatedAt()));
        }
        return List.copyOf(out);
    }

    private Map<UUID, Integer> resumeFor(UUID viewerId, List<UUID> itemIds) {
        Map<UUID, Integer> positions = new LinkedHashMap<>();
        progress.findForViewer(viewerId, itemIds)
                .forEach(row -> positions.put(row.getItemId(), row.getPositionMs()));
        return positions;
    }

    /**
     * Hashtags from the post's resolved spans.
     *
     * <p>Read from the spans rather than re-scanned from the caption, so what the client links to is what the
     * post actually recorded — a re-scan would find tags the extractor rejected and produce links to nothing.
     */
    private static List<String> hashtagsOf(PostView post) {
        List<String> tags = new ArrayList<>();
        for (PostView.EntitySpan span : post.entities()) {
            if ("HASHTAG".equals(span.kind()) && span.hashtag() != null) {
                tags.add(span.hashtag());
            }
        }
        return List.copyOf(tags);
    }
}
