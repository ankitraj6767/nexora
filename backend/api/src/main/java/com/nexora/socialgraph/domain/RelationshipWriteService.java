package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.socialgraph.api.MutedKeywordMatcher;
import com.nexora.socialgraph.infrastructure.BlockRepository;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Mutations to the social graph, plus the one read that has to sit beside them: the caller's own block
 * list.
 *
 * <p>That read lives here rather than on {@code SocialGraph} because it is not a cross-module question.
 * Nothing outside this module needs to enumerate somebody's blocks; the settings screen that manages them
 * does, and it is the counterpart to {@link #block} and {@link #unblock} on this class. Without it, blocking
 * is a one-way door — a blocked account's profile returns 404 to the blocker too, so there is no surface
 * left that could offer an unblock button.
 *
 * <h2>Blocking is a cascade, not a row</h2>
 * Creating a block deletes the follow edges in both directions, the friendship, and the close-friend
 * grants both ways. That is not tidiness. Leaving a friendship row in place would mean the blocked account
 * still satisfied a {@code FRIENDS} audience the instant the block were lifted, still appeared in the
 * friend count, and — depending on which surface asked — might still satisfy a check that ran before the
 * block test. Deleting the edges makes the block true rather than merely enforced.
 *
 * <p>It is also the reason blocking is not reversible into the previous state: unblocking does not restore
 * the follow. That is the correct product behaviour, and stating it plainly in the UI is part of the
 * feature.
 *
 * <h2>Follow churn</h2>
 * Follow-then-unfollow of the same account more than twice in seven days is refused. The behaviour exists
 * only to fire a follow-back notification and then reclaim the follow slot
 * ({@code THREAT_MODEL.md} T-18), and the person on the receiving end experiences it as harassment by
 * notification.
 */
@Service
public class RelationshipWriteService {

    private static final Logger log = LoggerFactory.getLogger(RelationshipWriteService.class);

    private static final Duration CHURN_WINDOW = Duration.ofDays(7);
    private static final int CHURN_CYCLES_ALLOWED = 2;

    private final FollowRepository follows;
    private final FriendshipRepository friendships;
    private final BlockRepository blocks;
    private final CloseFriendRepository closeFriends;
    private final MuteRepository mutes;
    private final RestrictRepository restricts;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final NexoraProperties.Limits limits;
    private final Clock clock;
    private final org.springframework.beans.factory.ObjectProvider<
            com.nexora.platform.security.signal.SecuritySignals> signals;

    /** The per-day follower movement counter (V1048), written when an ACTIVE edge goes. */
    private final com.nexora.socialgraph.infrastructure.FollowerDailyStore followerDaily;

    /** Follower / following / friend counters, adjusted in the edge's own transaction. */
    private final com.nexora.socialgraph.infrastructure.GraphCounterStore counters;

    public RelationshipWriteService(FollowRepository follows,
                                    FriendshipRepository friendships,
                                    BlockRepository blocks,
                                    CloseFriendRepository closeFriends,
                                    MuteRepository mutes,
                                    RestrictRepository restricts,
                                    AccountDirectory accounts,
                                    PrivacyDecisionService privacy,
                                    RateLimiter rateLimiter,
                                    DomainEventPublisher events,
                                    NexoraProperties properties,
                                    Clock clock,
                                    org.springframework.beans.factory.ObjectProvider<
                                            com.nexora.platform.security.signal.SecuritySignals> signals,
                                    com.nexora.socialgraph.infrastructure.FollowerDailyStore followerDaily,
                                    com.nexora.socialgraph.infrastructure.GraphCounterStore counters) {
        this.counters = counters;
        this.followerDaily = followerDaily;
        this.signals = signals;
        this.follows = follows;
        this.friendships = friendships;
        this.blocks = blocks;
        this.closeFriends = closeFriends;
        this.mutes = mutes;
        this.restricts = restricts;
        this.accounts = accounts;
        this.privacy = privacy;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.limits = properties.limits();
        this.clock = clock;
    }

    // ------------------------------------------------------------------ follow

    /**
     * Follows an account, or requests to.
     *
     * @return {@code true} when the edge is active, {@code false} when it is pending approval
     * @throws NexoraException {@code USER_NOT_FOUND} when the target is absent or invisible,
     *         {@code FOLLOW_CHURN_BLOCKED}, {@code ALREADY_FOLLOWING}
     */
    @Transactional
    public boolean follow(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);

        // Two budgets: hourly to blunt a burst, daily to bound total reach-building. Both fail open —
        // these are product limits, and denying every follow because Redis is unwell would be worse
        // than the abuse they prevent (adr/0003).
        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.FOLLOW_WRITE_HOURLY,
                        RateLimiter.userKey(actor.userId())),
                RateLimiter.Bucket.of(RateLimitPolicy.FOLLOW_WRITE_DAILY,
                        RateLimiter.userKey(actor.userId()))));

        // The privacy gate decides whether this account is even addressable. A blocked or invisible
        // target produces a 404, so following cannot be used to probe for existence.
        PrivacyDecision visible = privacy.canViewProfile(actor, targetId);
        if (visible.isDenied()) {
            visible.enforce();
        }

        Instant now = clock.instant();

        if (isChurning(actor.userId(), targetId, now)) {
            log.info("Follow refused for {} -> {}: churn limit", actor.userId(), targetId);
            reportChurn(actor.userId(), targetId, "refused", now);
            throw new NexoraException(ErrorCode.FOLLOW_CHURN_BLOCKED);
        }

        if (follows.findByFollowerIdAndFolloweeId(actor.userId(), targetId).isPresent()) {
            throw NexoraException.conflict(ErrorCode.ALREADY_FOLLOWING);
        }

        boolean approvalRequired = privacy.settingsOf(targetId)
                .flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED);
        FollowEntity.State state = approvalRequired
                ? FollowEntity.State.PENDING
                : FollowEntity.State.ACTIVE;

        try {
            follows.saveAndFlush(new FollowEntity(
                    Uuid7.generate(), actor.userId(), targetId, state, now));
        } catch (DataIntegrityViolationException e) {
            // Lost the race against a concurrent identical request. The unique index is the authority.
            throw NexoraException.conflict(ErrorCode.ALREADY_FOLLOWING);
        }
        if (!approvalRequired) {
            // After the flush, so a lost race above never counted. A pending edge counts on approval instead.
            counters.followActivated(actor.userId(), targetId);
        }

        events.publish(new GraphEvents.FollowCreated(
                Uuid7.generate(), actor.userId(), targetId, approvalRequired, now));

        log.info("{} now {} {}", actor.userId(),
                approvalRequired ? "has requested to follow" : "follows", targetId);
        return !approvalRequired;
    }

    /**
     * Unfollows.
     *
     * <p>Records a churn cycle. The record is what makes the third follow of the same account inside a week
     * refusable, and it is written on the unfollow rather than the follow because the cycle is only
     * complete here.
     */
    @Transactional
    public void unfollow(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);
        Instant now = clock.instant();

        // Locked, so a concurrent block of the same pair cannot also count this edge's removal.
        follows.findEdgeForUpdate(actor.userId(), targetId)
                .ifPresent(edge -> {
                    // getState() returns the stored String, not the enum — comparing against the enum
                    // constant directly compiles for `!=` on Object and is always true.
                    boolean wasPending =
                            !FollowEntity.State.ACTIVE.name().equals(edge.getState());
                    follows.delete(edge);
                    if (!wasPending) {
                        // A pending edge was never a follower, so only an active one is a loss.
                        followerDaily.recordRemoval(targetId, edge.getCreatedAt(), now);
                        counters.followDeactivated(actor.userId(), targetId);
                    }
                    follows.recordChurnCycle(actor.userId(), targetId, now,
                            now.minus(CHURN_WINDOW));
                    if (isChurning(actor.userId(), targetId, now)) {
                        // The cycle that reached the limit. The next follow of this account will be refused.
                        reportChurn(actor.userId(), targetId, "limit-reached", now);
                    }
                    // cascaded = false: this is a deliberate preference change, not a safety action. The
                    // distinction lets a consumer purge the timeline either way while leaving churn
                    // accounting to this method, which is the only place that knows the difference.
                    events.publish(new GraphEvents.FollowRemoved(
                            Uuid7.generate(), actor.userId(), targetId, wasPending, false, now));
                    log.info("{} unfollowed {}", actor.userId(), targetId);
                });
        // Absent edge is a no-op, not a 404: unfollowing something you do not follow has already
        // achieved what the caller wanted, and a 404 would make a double-tap look like an error.
    }

    // ------------------------------------------------------------------ block

    /**
     * Blocks an account and destroys every edge between the pair.
     *
     * <p>Not rate limited. Blocking is a safety action, and a user being harassed by many accounts must be
     * able to block all of them as fast as they can tap.
     */
    @Transactional
    public void block(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);

        // Existence is checked without the privacy gate: a user must be able to block an account that
        // has already blocked them, or made itself invisible. Requiring visibility here would mean the
        // person who most needs the block cannot apply it.
        if (accounts.findById(targetId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }

        Instant now = clock.instant();

        if (blocks.existsByBlockerIdAndBlockedId(actor.userId(), targetId)) {
            // Idempotent. Re-blocking is a no-op rather than a conflict, because a user tapping block
            // twice is asking for the same end state.
            return;
        }

        blocks.save(new BlockEntity(Uuid7.generate(), actor.userId(), targetId, now));

        // Read before the bulk delete below, which bypasses the persistence context: the creation day of each active
        // edge is what the follower-movement counter attributes the loss against. Only the captured values are used
        // afterwards — the loaded entities are stale the moment the delete runs.
        // Row-locked, so a concurrent unfollow of either edge cannot also count its removal (GraphCounterStore).
        List<FollowEntity> activeEdges = new java.util.ArrayList<>(2);
        follows.findEdgeForUpdate(actor.userId(), targetId).ifPresent(activeEdges::add);
        follows.findEdgeForUpdate(targetId, actor.userId()).ifPresent(activeEdges::add);
        activeEdges.removeIf(edge -> !FollowEntity.State.ACTIVE.name().equals(edge.getState()));
        List<java.time.Instant> blockerLostSince = activeEdges.stream()
                .filter(edge -> edge.getFolloweeId().equals(actor.userId())).map(FollowEntity::getCreatedAt).toList();
        List<java.time.Instant> targetLostSince = activeEdges.stream()
                .filter(edge -> edge.getFolloweeId().equals(targetId)).map(FollowEntity::getCreatedAt).toList();

        // The cascade. Each of these is load-bearing; see the class comment.
        int removedFollows = follows.deleteBothDirections(actor.userId(), targetId);
        blockerLostSince.forEach(since -> followerDaily.recordRemoval(actor.userId(), since, now));
        targetLostSince.forEach(since -> followerDaily.recordRemoval(targetId, since, now));
        // Counters for exactly the active edges the locked read found, which are the ones the delete removed.
        blockerLostSince.forEach(since -> counters.followDeactivated(targetId, actor.userId()));
        targetLostSince.forEach(since -> counters.followDeactivated(actor.userId(), targetId));
        int removedFriendship = friendships.deleteCanonical(
                FriendshipEntity.canonicalLow(actor.userId(), targetId),
                FriendshipEntity.canonicalHigh(actor.userId(), targetId));
        if (removedFriendship > 0) {
            counters.friendshipEnded(actor.userId(), targetId);
        }
        int removedCloseFriends = closeFriends.deleteBothDirections(actor.userId(), targetId);

        // The fan-out. This method used to end at the log line, which meant the edges above were destroyed
        // and nothing else in the system was told: timeline rows for the blocked author stayed in the
        // blocker's feed table, and notifications from each party stayed in the other's tray. Neither was a
        // disclosure — hydration filters blocked authors and the tray is re-checked on read — so the
        // symptom was a feed page short of items and a notification count that would not go down.
        //
        // Published inside the same transaction as the block row, which is what the outbox pattern buys:
        // either the block and its fan-out both commit, or neither does. PRIVACY_MODEL.md §4 says a block
        // "takes effect on every surface in the same transaction"; the surfaces this reaches asynchronously
        // are derived caches, and the authoritative read-time filter is already in place before this event
        // is drained. That ordering is what makes eventual consistency acceptable here.
        events.publish(new GraphEvents.UserBlocked(
                Uuid7.generate(), actor.userId(), targetId, now));

        // Emitted per destroyed edge as well, so consumers that care about the specific relationship do not
        // have to infer it from the block. `cascaded = true` distinguishes these from a deliberate
        // unfollow: a consumer must not, for instance, record a follow-churn cycle for an edge the user
        // never chose to drop.
        if (removedFollows > 0) {
            events.publish(new GraphEvents.FollowRemoved(
                    Uuid7.generate(), actor.userId(), targetId, false, true, now));
            events.publish(new GraphEvents.FollowRemoved(
                    Uuid7.generate(), targetId, actor.userId(), false, true, now));
        }
        if (removedFriendship > 0) {
            events.publish(new GraphEvents.FriendshipRemoved(
                    Uuid7.generate(), actor.userId(), targetId, true, now));
        }

        log.info("{} blocked {}; removed {} follow(s), {} friendship(s), {} close-friend grant(s)",
                actor.userId(), targetId, removedFollows, removedFriendship, removedCloseFriends);
    }

    /**
     * Unblocks.
     *
     * <p>Deliberately does <b>not</b> restore the follow or friendship the block destroyed. Restoring them
     * would mean unblocking silently re-established a connection the user may not want, and there is no
     * honest way to ask "did you also want them following you again?" in a toast.
     */
    @Transactional
    public void unblock(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);
        if (blocks.delete(actor.userId(), targetId) > 0) {
            // Published only when a block was actually removed, so a double-tap does not produce a second
            // invalidation for a state that did not change. Consumers must not restore anything from this —
            // see UserUnblocked's javadoc.
            events.publish(new GraphEvents.UserUnblocked(
                    Uuid7.generate(), actor.userId(), targetId, clock.instant()));
            log.info("{} unblocked {}", actor.userId(), targetId);
        }
    }

    // ------------------------------------------------------------------ follow approval

    /**
     * Follow requests awaiting the caller's approval.
     *
     * <p>Without this and {@link #approveFollowRequest}, switching
     * {@code FOLLOW_APPROVAL_REQUIRED} on was a trap: every new follow landed in {@code PENDING}, a pending
     * edge grants nothing, and no surface could list or approve one. The setting did not restrict who could
     * follow the account — it stopped anybody from following it at all, permanently and invisibly.
     */
    @Transactional(readOnly = true)
    public List<PendingFollow> pendingFollowRequests(NexoraPrincipal actor, Instant after, int limit) {
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        return follows.findPendingFollowers(actor.userId(), after, Limit.of(capped)).stream()
                .map(f -> new PendingFollow(f.getId(), f.getFollowerId(), f.getCreatedAt()))
                .toList();
    }

    @Transactional(readOnly = true)
    public long pendingFollowRequestCount(NexoraPrincipal actor) {
        return follows.countPendingFollowers(actor.userId());
    }

    /**
     * Approves a follow request, making the edge {@code ACTIVE}.
     *
     * <p>Re-checks that the requester is still reachable. A request can sit pending for weeks, and a block
     * applied in the meantime has to win — otherwise blocking somebody leaves them one stale approval away
     * from following the account that blocked them.
     */
    @Transactional
    public void approveFollowRequest(NexoraPrincipal actor, UUID followId) {
        FollowEntity edge = follows.findPendingFor(followId, actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));

        // canCompleteMutualAction, not canViewProfile, and the narrower one is what the javadoc above
        // actually describes. canViewProfile additionally applies the requester's discretionary
        // PROFILE_VISIBILITY, which made this method impossible to use for its purpose: a requester whose
        // visibility was FRIENDS could never be approved, because approving is the step that has not
        // happened yet. The block and account-state checks this comment is about are unchanged.
        PrivacyDecision reachable = privacy.canCompleteMutualAction(actor, edge.getFollowerId());
        if (reachable.isDenied()) {
            reachable.enforce();
        }

        // A conditional update, not edge.approve(): of two concurrent approvals exactly one matches the pending
        // row, so the new follower is counted once. The managed `edge` is stale after this and only its
        // immutable ids are read below.
        if (follows.activatePending(followId, actor.userId()) == 0) {
            log.debug("Follow request {} was no longer pending when approved", followId);
            return;
        }
        counters.followActivated(edge.getFollowerId(), actor.userId());
        events.publish(new GraphEvents.FollowRequestApproved(
                Uuid7.generate(), followId, edge.getFollowerId(), actor.userId(), clock.instant()));
        log.info("Follow request {} approved: {} now follows {}", followId, edge.getFollowerId(),
                actor.userId());
    }

    /**
     * Rejects a follow request by deleting the pending edge.
     *
     * <p>Deleted rather than kept in a {@code REJECTED} state, unlike a declined friend request. There is no
     * cooldown to support here — the account requires approval for everyone, so a re-request costs the
     * owner one more tap rather than being a way to pester them — and {@code FollowEntity.State} has no
     * rejected value to move to. The requester is not told; their client continues to show "Requested"
     * until it refetches, which is the same thing it shows while a request is genuinely pending.
     */
    @Transactional
    public void rejectFollowRequest(NexoraPrincipal actor, UUID followId) {
        follows.findPendingFor(followId, actor.userId())
                .ifPresentOrElse(edge -> {
                    follows.delete(edge);
                    log.info("Follow request {} rejected by {}", followId, actor.userId());
                }, () -> {
                    throw NexoraException.notFound(ErrorCode.NOT_FOUND);
                });
    }

    /**
     * One follow request awaiting approval.
     *
     * @param followId    the id to approve or reject
     * @param userId      who asked; hydrate through the profiles API
     * @param requestedAt also the {@code before} cursor for the next page
     */
    public record PendingFollow(UUID followId, UUID userId, Instant requestedAt) {
    }

    /**
     * The accounts this caller has blocked, newest first.
     *
     * <p>Returns ids and dates; the client hydrates names through the profiles API. That hydration is the
     * reason this endpoint has to exist at all — a blocked account's profile is a 404 on the normal path, so
     * the block list is the only place a blocker can recover the identity of somebody they blocked. It is
     * scoped to {@code actor} with no override: a block list is a list of people someone is avoiding, which
     * is among the most sensitive things this product stores.
     */
    @Transactional(readOnly = true)
    public List<Blocked> blockedByCaller(NexoraPrincipal actor, Instant before, UUID beforeId, int limit) {
        if (before == null && beforeId != null) {
            throw NexoraException.validation("beforeId", "REQUIRED_CURSOR_TIME",
                    "Supply the time with the blocked account cursor.");
        }
        int capped = Math.min(Math.max(limit, 1), limits.pageSizeMax());
        return blocks.findByBlocker(actor.userId(), before, beforeId, capped).stream()
                .map(b -> new Blocked(b.getBlockedId(), b.getCreatedAt()))
                .toList();
    }

    /**
     * One entry in the caller's block list.
     *
     * @param userId the blocked account; hydrate through the profiles API
     * @param since  when the block was applied; with userId this is the next page cursor
     */
    public record Blocked(UUID userId, Instant since) {
    }

    // ------------------------------------------------------------------ mute / restrict

    @Transactional
    public void muteUser(NexoraPrincipal actor, UUID targetId, MuteEntity.Scope scope,
                         Duration duration) {
        requireDistinct(actor, targetId);
        Instant now = clock.instant();
        Instant expiresAt = duration == null ? null : now.plus(duration);

        if (mutes.findMutedAmong(actor.userId(), List.of(targetId), now).isEmpty()) {
            // An expired row for the pair would collide with the unique index; it no longer applies, so it goes.
            mutes.deleteUserMute(actor.userId(), targetId);
            mutes.save(MuteEntity.ofUser(
                    Uuid7.generate(), actor.userId(), targetId, scope, expiresAt, now));
            events.publish(new GraphEvents.UserMuted(Uuid7.generate(), actor.userId(), targetId, now));
            log.info("{} muted {} (scope={}, until={})", actor.userId(), targetId, scope, expiresAt);
        }
    }

    @Transactional
    public void unmuteUser(NexoraPrincipal actor, UUID targetId) {
        if (mutes.deleteUserMute(actor.userId(), targetId) > 0) {
            events.publish(new GraphEvents.UserUnmuted(
                    Uuid7.generate(), actor.userId(), targetId, clock.instant()));
        }
    }

    // ------------------------------------------------------------------ keyword mutes

    /**
     * Mutes a word, phrase or hashtag.
     *
     * <p>Stored in {@link MutedKeywordMatcher#normalise normalised} form, so "Café", "cafe" and "#cafe" are one
     * mute rather than three rows that all match the same text, and so the unique index means what it says.
     * Capped at {@link MutedKeywordMatcher#MAX_KEYWORDS} per account: the cap is what bounds the cost of every
     * filter that reads them.
     *
     * <p>Publishes nothing. A keyword is user-authored text, and no event may carry it
     * ({@code EventPayloadPiiTest}); the consumers read the current list through {@code MutedKeywords}.
     *
     * @return the exact committed keyword receipt
     * @throws NexoraException {@code VALIDATION_FAILED} for an empty, over-long or over-cap keyword
     */
    @Transactional
    public MutedKeyword muteKeyword(NexoraPrincipal actor, String keyword, MuteEntity.Scope scope, Duration duration) {
        String stored = MutedKeywordMatcher.normalise(keyword);
        if (stored == null) {
            throw NexoraException.validation("keyword", "REQUIRED",
                    "Enter a word, phrase or hashtag to mute.");
        }
        if (stored.length() > MutedKeywordMatcher.MAX_KEYWORD_LENGTH) {
            throw NexoraException.validation("keyword", "TOO_LONG",
                    "Muted words can be up to %d characters.".formatted(MutedKeywordMatcher.MAX_KEYWORD_LENGTH));
        }
        // Serialize the canonical replacement and active count with every own keyword mutation.
        // The unique index handles equal words, not the cardinality of different active words.
        lockKeywordOwner(actor);
        // Match PostgreSQL's timestamp precision for the write receipt without another read transaction.
        Instant now = clock.instant().truncatedTo(java.time.temporal.ChronoUnit.MICROS);
        Instant expiresAt = duration == null ? null : now.plus(duration);
        MuteEntity.Scope effectiveScope = scope == null ? MuteEntity.Scope.ALL : scope;

        // Replace, so muting an existing word again changes its scope or expiry rather than conflicting.
        mutes.deleteKeywordMute(actor.userId(), stored);
        if (mutes.countActiveKeywords(actor.userId(), now) >= MutedKeywordMatcher.MAX_KEYWORDS) {
            throw NexoraException.validation("keyword", "TOO_MANY",
                    "You can mute up to %d words.".formatted(MutedKeywordMatcher.MAX_KEYWORDS));
        }
        mutes.save(MuteEntity.ofKeyword(Uuid7.generate(), actor.userId(), stored,
                effectiveScope, expiresAt, now));
        log.debug("{} muted a keyword (scope={}, until={})", actor.userId(), effectiveScope, expiresAt);
        return new MutedKeyword(stored, effectiveScope, expiresAt, now);
    }

    @Transactional
    public void unmuteKeyword(NexoraPrincipal actor, String keyword) {
        String stored = MutedKeywordMatcher.normalise(keyword);
        if (stored != null) {
            lockKeywordOwner(actor);
            mutes.deleteKeywordMute(actor.userId(), stored);
        }
    }

    private void lockKeywordOwner(NexoraPrincipal actor) {
        var state = accounts.lockStateForSecurityChange(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        if (!state.canWrite()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }
    }

    /** The caller's own active keyword mutes, newest first. */
    @Transactional(readOnly = true)
    public List<MutedKeyword> mutedKeywords(NexoraPrincipal actor) {
        return mutes.findActiveKeywordMutes(actor.userId(), clock.instant()).stream()
                .map(m -> new MutedKeyword(m.getKeyword(), MuteEntity.Scope.valueOf(m.getScope()),
                        m.getExpiresAt(), m.getCreatedAt()))
                .toList();
    }

    /** One keyword mute, as its owner sees it. */
    public record MutedKeyword(String keyword, MuteEntity.Scope scope, Instant expiresAt, Instant createdAt) {
    }

    /**
     * Restricts an account. The target is never told, which is the whole feature.
     *
     * <p>What it does is enforced where the interaction happens: their comments on the owner's posts are held
     * silently ({@code CommentService}), their direct messages go to the owner's message requests, and they stop
     * seeing the owner's read receipts and online status ({@code messaging}). {@code UserRestricted} carries only
     * the pair and has no consumer that could surface it.
     */
    @Transactional
    public void restrict(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);
        if (!restricts.exists(actor.userId(), targetId)) {
            Instant now = clock.instant();
            restricts.save(new RestrictEntity(actor.userId(), targetId, now));
            events.publish(new GraphEvents.UserRestricted(Uuid7.generate(), actor.userId(), targetId, now));
            log.info("{} restricted {}", actor.userId(), targetId);
        }
    }

    @Transactional
    public void unrestrict(NexoraPrincipal actor, UUID targetId) {
        if (restricts.delete(actor.userId(), targetId) > 0) {
            events.publish(new GraphEvents.UserUnrestricted(
                    Uuid7.generate(), actor.userId(), targetId, clock.instant()));
        }
    }

    // ------------------------------------------------------------------ close friends

    /**
     * Adds someone to the close-friends list.
     *
     * <p>Requires an existing friendship. A close-friends audience that could include a non-friend would
     * make the tier meaningless, and the name actively misleading.
     */
    @Transactional
    public void addCloseFriend(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);

        boolean areFriends = friendships.existsCanonical(
                FriendshipEntity.canonicalLow(actor.userId(), targetId),
                FriendshipEntity.canonicalHigh(actor.userId(), targetId));
        if (!areFriends) {
            throw NexoraException.validation("targetId", "NOT_A_FRIEND",
                    "You can only add friends to your close friends list.");
        }
        if (!closeFriends.exists(actor.userId(), targetId)) {
            Instant now = clock.instant();
            closeFriends.save(new CloseFriendEntity(actor.userId(), targetId, now));
            events.publish(new GraphEvents.CloseFriendAdded(Uuid7.generate(), actor.userId(), targetId, now));
        }
    }

    @Transactional
    public void removeCloseFriend(NexoraPrincipal actor, UUID targetId) {
        CloseFriendEntity.Key key = new CloseFriendEntity.Key(actor.userId(), targetId);
        if (closeFriends.existsById(key)) {
            closeFriends.deleteById(key);
            events.publish(new GraphEvents.CloseFriendRemoved(
                    Uuid7.generate(), actor.userId(), targetId, clock.instant()));
        }
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Whether this pair has churned too often inside the window.
     *
     * <p>Both conditions are required: enough cycles <em>and</em> recently. Counting cycles without the
     * window would make a single burst two years ago a permanent bar on ever following that account
     * again, which is a punishment nobody asked for.
     */
    private boolean isChurning(UUID followerId, UUID followeeId, Instant now) {
        return follows.findChurn(followerId, followeeId).stream()
                .findFirst()
                .map(row -> {
                    Instant lastAt = row.getLastAt();
                    boolean inWindow = lastAt != null && lastAt.isAfter(now.minus(CHURN_WINDOW));
                    return inWindow && row.getCycleCount() >= CHURN_CYCLES_ALLOWED;
                })
                .orElse(false);
    }

    /**
     * Reports follow churn to the security signal sink: the actor, never the target, and aggregated per actor per day
     * so one account cycling through many targets is one row with a count. The target is not in the detail — who was
     * being churned at is the victim's business, not the risk score's.
     */
    private void reportChurn(UUID actorId, UUID targetId, String stage, Instant now) {
        com.nexora.platform.security.signal.SecuritySignals sink = signals.getIfAvailable();
        if (sink == null) {
            return;
        }
        String day = now.toString().substring(0, 10);
        sink.record(com.nexora.platform.security.signal.SecuritySignals.Signal.about(
                com.nexora.platform.security.signal.SignalType.FOLLOW_CHURN, actorId,
                "refused".equals(stage) ? 0.5 : 0.3, "follow-churn",
                java.util.Map.of("stage", stage, "window", CHURN_WINDOW.toString()),
                "FOLLOW_CHURN:" + actorId + ":" + day));
    }

    private static void requireDistinct(NexoraPrincipal actor, UUID targetId) {
        if (targetId == null) {
            throw NexoraException.validation("targetId", "REQUIRED", "A target is required.");
        }
        if (actor.userId().equals(targetId)) {
            // Every table has a no-self check constraint, so this would be a 500 rather than a 400
            // without an explicit guard.
            throw NexoraException.validation("targetId", "SELF",
                    "You can't do that to your own account.");
        }
    }
}
