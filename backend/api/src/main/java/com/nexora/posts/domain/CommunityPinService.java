package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityModerationRecorder;
import com.nexora.communities.api.CommunityRole;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.CommunityPinRepository;
import com.nexora.posts.infrastructure.PostRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.List;
import java.util.UUID;

/**
 * Posts pinned to the top of a community (brief §22, V1063).
 *
 * <h2>Who</h2>
 * A community's moderators and its owner — {@link CommunityRole#canModerate()}. The refusal shapes mirror
 * {@code communities}: {@code 404 COMMUNITY_NOT_FOUND} when the community's existence is secret to the caller,
 * {@code 403} when they can see it but do not moderate it.
 *
 * <h2>What</h2>
 * Only a live, published post that belongs to <em>this</em> community. The community is part of the lookup rather
 * than compared afterwards, so a moderator of one community cannot pin another's post by id — and a post from
 * elsewhere answers {@code 404}, never "that post is in a different community".
 *
 * <h2>How many</h2>
 * At most {@link CommunityPinProperties#maxPerCommunity()} (three by default). Pinning past the cap is refused
 * rather than silently evicting the oldest pin: a moderator who pinned the rules would not expect them to vanish
 * because a colleague pinned an event notice. Archiving a post releases its pin; restoring the post never
 * pins it again automatically. A moderator may choose to pin the restored post explicitly.
 *
 * <h2>Reading</h2>
 * Anybody the community admits, through {@link PostService#hydrateOrdered}, so every pinned post still passes the
 * ordinary per-post gate — a pin never widens who can read a post, and a pinned post whose author blocked the
 * viewer is simply not in their list.
 *
 * <p>Pin and unpin are idempotent and both are written to the community's moderation log, which is where
 * co-moderators see who changed the top of their community.
 */
@Service
@EnableConfigurationProperties(CommunityPinProperties.class)
public class CommunityPinService {

    private static final Logger log = LoggerFactory.getLogger(CommunityPinService.class);

    private final CommunityPinRepository pins;
    private final PostRepository posts;
    private final PostService postService;
    private final CommunityAccess communities;
    private final CommunityModerationRecorder moderationLog;
    private final CommunityPinProperties properties;
    private final Clock clock;

    public CommunityPinService(CommunityPinRepository pins,
                               PostRepository posts,
                               PostService postService,
                               CommunityAccess communities,
                               CommunityModerationRecorder moderationLog,
                               CommunityPinProperties properties,
                               Clock clock) {
        this.pins = pins;
        this.posts = posts;
        this.postService = postService;
        this.communities = communities;
        this.moderationLog = moderationLog;
        this.properties = properties;
        this.clock = clock;
    }

    /** The community's pinned posts, most recently pinned first, as this viewer may see them. */
    @Transactional(readOnly = true)
    public List<PostView> pinned(NexoraPrincipal viewer, UUID communityId) {
        UUID viewerId = viewerIdOf(viewer);
        if (!communities.canReadContent(communityId, viewerId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        return postService.hydrateOrdered(viewer, pins.findLivePinnedPostIds(communityId));
    }

    /**
     * Pins a post. Moderator or owner. Idempotent: pinning a pinned post changes nothing and logs nothing.
     *
     * @return the community's pinned posts after the change
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND}, {@code FORBIDDEN}, {@code POST_NOT_FOUND}, or
     *         {@code VALIDATION_FAILED} ({@code TOO_MANY_PINS}) at the cap
     */
    @Transactional
    public List<PostView> pin(NexoraPrincipal actor, UUID communityId, UUID postId) {
        requireModerator(actor, communityId);
        // Post first, then actor membership and live community row, matching other post mutations.
        // The shared community lock serializes the live pin cap across distinct posts as well.
        if (posts.lockCommunityPost(communityId, postId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        communities.requireCurrentModeratorForPostMutation(communityId, actor.userId());

        PostEntity post = posts.findLive(postId)
                .filter(candidate -> communityId.equals(candidate.getCommunityId()))
                .filter(PostEntity::isPublished)
                .filter(candidate -> !candidate.isArchived())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        if (pins.find(communityId, post.getId()).isEmpty()) {
            int max = properties.maxPerCommunity();
            if (pins.countLive(communityId) >= max) {
                throw NexoraException.validation("postId", "TOO_MANY_PINS",
                        "A community can pin up to %d posts. Unpin one first.".formatted(max));
            }
            pins.save(CommunityPinEntity.of(communityId, post.getId(), actor.userId(), clock.instant()));
            moderationLog.recordPostAction(communityId, actor.userId(),
                    CommunityModerationRecorder.PostAction.POST_PINNED, post.getId());
            log.info("Post {} pinned in community {} by {}", post.getId(), communityId, actor.userId());
        }
        return pinned(actor, communityId);
    }

    /**
     * Unpins a post. Moderator or owner. Idempotent: unpinning a post that is not pinned is not an error — two
     * moderators tidying the same list must not see a failure for reaching the same state.
     */
    @Transactional
    public void unpin(NexoraPrincipal actor, UUID communityId, UUID postId) {
        requireModerator(actor, communityId);
        communities.requireCurrentModeratorForPostMutation(communityId, actor.userId());
        pins.find(communityId, postId).ifPresent(pin -> {
            pins.delete(pin);
            moderationLog.recordPostAction(communityId, actor.userId(),
                    CommunityModerationRecorder.PostAction.POST_UNPINNED, postId);
            log.info("Post {} unpinned in community {} by {}", postId, communityId, actor.userId());
        });
    }

    private void requireModerator(NexoraPrincipal actor, UUID communityId) {
        UUID actorId = viewerIdOf(actor);
        if (!communities.canReadContent(communityId, actorId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        boolean moderates = actorId != null
                && communities.roleOf(communityId, actorId).filter(CommunityRole::canModerate).isPresent();
        if (!moderates) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    private static UUID viewerIdOf(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }
}
