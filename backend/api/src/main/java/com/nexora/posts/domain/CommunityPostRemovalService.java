package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.communities.api.CommunityModerationRecorder;
import com.nexora.communities.api.CommunityRole;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.CommunityRemovalReason;
import com.nexora.posts.api.PostEvents;
import com.nexora.posts.infrastructure.PostRepository;
import com.nexora.socialgraph.api.SocialGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * A community's moderators remove a <b>published</b> post from the community (V1078).
 *
 * <p>Until this existed a community could approve or reject a held post and nothing else: once a post was live, only
 * its author ({@code DELETE /posts/{id}}) or platform moderation could take it down, so a community's own rules had no
 * enforcement after publication.
 *
 * <h2>What a removal is</h2>
 * Not a delete. The post is archived and marked removed ({@link PostEntity#removeFromCommunity}): every rule that hides
 * an archived post from everybody but its author hides it — the container stage, the listing queries, the feed purge,
 * the search removal — and the author, who still owns their words, opens it to read "Removed by community moderators"
 * and why ({@code PostView.communityRemoval}). They cannot unarchive it. The media stays attached, because the author
 * can still read it; the community's post count drops by one.
 *
 * <h2>Who, and the refusals, in order</h2>
 * <ol>
 *   <li>A moderator or the owner ({@link CommunityRole#canModerate()}): {@code 404 COMMUNITY_NOT_FOUND} when the
 *       community's existence is secret to the caller, {@code 403} when it is not — the shapes {@code communities}
 *       and {@link CommunityPinService} use.</li>
 *   <li>A live post of <em>this</em> community — the community is part of the lookup, so a moderator of one
 *       community cannot remove another's post by id — else {@code 404 POST_NOT_FOUND}.</li>
 *   <li>Not in a block with the author, either direction ({@code PRIVACY_MODEL.md} §4.1: the blocked party's
 *       moderation actions on the other's content are blocked). Refused with the same {@code 404 POST_NOT_FOUND} a
 *       missing post gets — the MembershipService rule, where a blocked target answers exactly as an absent one — and
 *       checked before anything else about the post, so the answer reveals neither the block nor the post's state.
 *       Another moderator decides it.</li>
 *   <li>Already removed: success, and nothing happens (idempotent — a second moderator's click neither rewrites the
 *       reason the author was told nor notifies them twice).</li>
 *   <li>Published and not archived, else {@code 404 POST_NOT_FOUND}: a held post is decided through reject, and a
 *       scheduled or author-archived post is already hidden from the moderator.</li>
 *   <li>The moderator outranks the author's role in the community, else {@code 403}: a moderator cannot remove a
 *       fellow moderator's or the owner's post, the rule {@code MembershipService} applies to removing the people.</li>
 * </ol>
 *
 * <h2>What is written</h2>
 * The community's moderation log ({@code POST_REMOVED}, with the reason and the moderator's note, for co-moderators
 * only), and {@link PostEvents.PostRemovedByCommunity}, from which {@code feed} and {@code search} drop the post and
 * {@code notifications} tells the author ({@code COMMUNITY_POST_REMOVED}) — without naming the moderator.
 */
@Service
public class CommunityPostRemovalService {

    private static final Logger log = LoggerFactory.getLogger(CommunityPostRemovalService.class);

    /** Longest note, leaving room in the log's 500-character reason column for the reason code in front of it. */
    public static final int NOTE_MAX = 400;

    private final PostRepository posts;
    private final CommunityAccess communities;
    private final CommunityModerationRecorder moderationLog;
    private final SocialGraph socialGraph;
    private final DomainEventPublisher events;
    private final Clock clock;

    public CommunityPostRemovalService(PostRepository posts,
                                       CommunityAccess communities,
                                       CommunityModerationRecorder moderationLog,
                                       SocialGraph socialGraph,
                                       DomainEventPublisher events,
                                       Clock clock) {
        this.posts = posts;
        this.communities = communities;
        this.moderationLog = moderationLog;
        this.socialGraph = socialGraph;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Removes a published post from its community. Idempotent.
     *
     * @param note optional, for co-moderators only (never shown to the author); trimmed, at most {@link #NOTE_MAX}
     * @return whether this call removed it (false when it had already been removed)
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND}, {@code FORBIDDEN}, {@code POST_NOT_FOUND},
     *         {@code VALIDATION_FAILED} for a missing reason or an over-long note
     */
    @Transactional
    public boolean remove(NexoraPrincipal moderator, UUID communityId, UUID postId,
                          CommunityRemovalReason reason, String note) {
        if (reason == null) {
            throw NexoraException.validation("reason", "REQUIRED", "Choose why this post is being removed.");
        }
        String trimmedNote = note == null || note.isBlank() ? null : note.strip();
        if (trimmedNote != null && trimmedNote.length() > NOTE_MAX) {
            throw NexoraException.validation("note", "TOO_LONG",
                    "A note can be up to %d characters.".formatted(NOTE_MAX));
        }

        requireModerator(moderator, communityId);
        // Serialize the terminal decision with other moderators and ordinary author edits/archive/delete.
        // The lock query is scoped to this community; the current row is read only after it has been acquired.
        if (posts.lockCommunityPost(communityId, postId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }
        CommunityRole actorRole = requireModerator(moderator, communityId);

        PostEntity post = posts.findLive(postId)
                .filter(candidate -> communityId.equals(candidate.getCommunityId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POST_NOT_FOUND));

        if (socialGraph.blockedEitherWay(moderator.userId(), post.getAuthorId())) {
            // Indistinguishable from a post that is not there, and checked before the post's state, so the refusal
            // tells the moderator nothing — not the block, not whether it was already removed.
            log.info("Removal of post {} in community {} by {} refused: a block is in place",
                    postId, communityId, moderator.userId());
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }

        if (post.isRemovedByCommunity()) {
            log.debug("Post {} in community {} was already removed", postId, communityId);
            return false;
        }
        if (!post.isPublished() || post.isArchived()) {
            throw NexoraException.notFound(ErrorCode.POST_NOT_FOUND);
        }

        CommunityRole authorRole = communities.roleOf(communityId, post.getAuthorId()).orElse(CommunityRole.MEMBER);
        if (!actorRole.outranks(authorRole)) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "A moderator can't remove a post by another moderator or the owner.");
        }

        Instant now = clock.instant();
        if (!post.removeFromCommunity(reason, now)) {
            return false;
        }
        posts.save(post);
        moderationLog.recordPostAction(communityId, moderator.userId(),
                CommunityModerationRecorder.PostAction.POST_REMOVED, postId,
                trimmedNote == null ? reason.name() : reason.name() + ": " + trimmedNote);
        communities.adjustPostCount(communityId, -1);
        events.publish(new PostEvents.PostRemovedByCommunity(
                Uuid7.generate(), postId, post.getAuthorId(), communityId, moderator.userId(), reason.name(), now));

        log.info("Post {} removed from community {} by {} ({})", postId, communityId, moderator.userId(), reason);
        return true;
    }

    private CommunityRole requireModerator(NexoraPrincipal actor, UUID communityId) {
        UUID actorId = actor == null || actor.isAnonymous() ? null : actor.userId();
        if (!communities.canReadContent(communityId, actorId)) {
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        Optional<CommunityRole> role = actorId == null ? Optional.empty()
                : communities.roleOf(communityId, actorId).filter(CommunityRole::canModerate);
        return role.orElseThrow(() -> new NexoraException(ErrorCode.FORBIDDEN));
    }
}
