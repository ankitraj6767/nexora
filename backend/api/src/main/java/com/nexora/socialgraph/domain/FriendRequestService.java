package com.nexora.socialgraph.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.FriendRequestRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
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
 * Friend requests and friendships.
 *
 * <p>This is the write path that makes the {@code FRIENDS} audience mean anything. Until it existed the
 * {@code socialgraph_friendship} table had no producer outside a manual insert, so every {@code FRIENDS}
 * audience and every {@code FRIENDS}-level privacy setting evaluated correctly against a graph that could
 * never contain a friendship.
 *
 * <h2>A decline and a refusal are the same 403</h2>
 * {@link #send} returns {@link ErrorCode#FRIEND_REQUEST_NOT_PERMITTED} for two unrelated reasons: the
 * target's {@code WHO_CAN_SEND_FRIEND_REQUEST} setting excludes the caller, or the target declined this
 * caller within the last {@value #DECLINE_COOLDOWN_DAYS} days. Deliberately indistinguishable.
 *
 * <p>The alternative — a distinct code for the cooldown — turns declining into a notification. The requester
 * sends again, gets {@code RECENTLY_DECLINED}, and now knows a specific person looked at their request and
 * said no. For someone declining a request from a person they are trying to avoid, that inference is the
 * entire harm the decline was meant to prevent. One code for both means the requester learns only "not
 * right now", which is all they are entitled to know.
 *
 * <p>Neither refusal writes a row. What the cooldown consults is the retained {@code DECLINED} row from the
 * original request, which is why {@link FriendRequestEntity} keeps terminal rows instead of deleting them.
 *
 * <h2>Friending does not follow</h2>
 * Accepting a request creates a friendship and nothing else. It does not create follow edges. {@code FRIENDS}
 * and {@code FOLLOWERS} are separate audiences in this product, {@code Relationship} models them as separate
 * fields in both directions, and the block cascade removes them separately. Making accept quietly create two
 * follows would mean a user who wanted the {@code FRIENDS} tier also silently widened their
 * {@code FOLLOWERS} tier, which is a privacy change nobody consented to.
 */
@Service
public class FriendRequestService {

    private static final Logger log = LoggerFactory.getLogger(FriendRequestService.class);

    /**
     * How long a decline suppresses further requests from the same account.
     *
     * <p>Long enough that re-requesting is not a viable way to pester someone, short enough that a decline
     * is not a permanent bar — people reconsider, and a lifetime block is what the block button is for.
     */
    static final int DECLINE_COOLDOWN_DAYS = 30;

    private static final Duration DECLINE_COOLDOWN = Duration.ofDays(DECLINE_COOLDOWN_DAYS);

    /** Column is {@code varchar(300)}; rejected in the service so the caller gets a 400, not a 500. */
    private static final int MAX_MESSAGE_LENGTH = 300;

    private final FriendRequestRepository requests;
    private final FriendshipRepository friendships;
    private final CloseFriendRepository closeFriends;
    private final PrivacyDecisionService privacy;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final NexoraProperties.Limits limits;
    private final Clock clock;
    /** Friend counters, adjusted in the friendship's own transaction. */
    private final com.nexora.socialgraph.infrastructure.GraphCounterStore counters;

    public FriendRequestService(FriendRequestRepository requests,
                               FriendshipRepository friendships,
                               CloseFriendRepository closeFriends,
                               PrivacyDecisionService privacy,
                               RateLimiter rateLimiter,
                               DomainEventPublisher events,
                               NexoraProperties properties,
                               Clock clock,
                               com.nexora.socialgraph.infrastructure.GraphCounterStore counters) {
        this.counters = counters;
        this.requests = requests;
        this.friendships = friendships;
        this.closeFriends = closeFriends;
        this.privacy = privacy;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.limits = properties.limits();
        this.clock = clock;
    }

    /**
     * Sends a friend request, or accepts the target's outstanding one.
     *
     * @return the resulting state — {@code PENDING} normally, {@code ACCEPTED} when this call completed a
     *         mutual request
     * @throws NexoraException {@code USER_NOT_FOUND} when the target is absent, blocked or invisible;
     *         {@code ALREADY_FRIENDS}; {@code REQUEST_ALREADY_PENDING};
     *         {@code FRIEND_REQUEST_NOT_PERMITTED} for both a setting refusal and a recent decline
     */
    @Transactional
    public Outcome send(NexoraPrincipal actor, UUID targetId, String message) {
        requireDistinct(actor, targetId);
        String note = normaliseMessage(message);

        rateLimiter.consumeAllOrThrow(List.of(
                RateLimiter.Bucket.of(RateLimitPolicy.FRIEND_REQUEST,
                        RateLimiter.userKey(actor.userId()))));

        // Existence and reachability first, as a 404. A friend request must not be usable to probe whether
        // an account exists or has blocked the caller.
        PrivacyDecision reachable = privacy.canViewProfile(actor, targetId);
        if (reachable.isDenied()) {
            reachable.enforce();
        }

        Instant now = clock.instant();

        if (areFriends(actor.userId(), targetId)) {
            throw NexoraException.conflict(ErrorCode.ALREADY_FRIENDS);
        }

        // The target already asked us. Both sides now want this, so complete it rather than creating a
        // second row that would leave two pending requests describing one mutual intention.
        var reverse = requests.findPending(targetId, actor.userId());
        if (reverse.isPresent()) {
            FriendRequestEntity theirs = reverse.get();
            theirs.decide(FriendRequestEntity.State.ACCEPTED, now);
            createFriendship(theirs.getRequesterId(), theirs.getAddresseeId(),
                    theirs.getRequesterId(), now);
            events.publish(new GraphEvents.FriendshipCreated(
                    Uuid7.generate(), theirs.getRequesterId(), actor.userId(), now));

            log.info("Friend request {} accepted by reciprocal send from {}", theirs.getId(),
                    actor.userId());
            return new Outcome(theirs.getId(), FriendRequestEntity.State.ACCEPTED);
        }

        if (requests.findPending(actor.userId(), targetId).isPresent()) {
            throw NexoraException.conflict(ErrorCode.REQUEST_ALREADY_PENDING);
        }

        // Setting refusal and cooldown share one error code on purpose; see the class comment.
        PrivacyDecision permitted = privacy.canInteract(actor, targetId,
                PrivacySetting.WHO_CAN_SEND_FRIEND_REQUEST, ErrorCode.FRIEND_REQUEST_NOT_PERMITTED);
        if (permitted.isDenied()) {
            permitted.enforce();
        }

        if (requests.declinedSince(actor.userId(), targetId, now.minus(DECLINE_COOLDOWN))) {
            // Logged at debug, not info: this line names a person who declined a request, and it should not
            // sit in a log that a wide audience reads.
            log.debug("Friend request from {} to {} suppressed by decline cooldown",
                    actor.userId(), targetId);
            throw NexoraException.forbidden(ErrorCode.FRIEND_REQUEST_NOT_PERMITTED);
        }

        FriendRequestEntity request =
                new FriendRequestEntity(Uuid7.generate(), actor.userId(), targetId, note, now);
        try {
            requests.saveAndFlush(request);
        } catch (DataIntegrityViolationException e) {
            // Lost a race with an identical concurrent send. The partial unique index is the authority.
            throw NexoraException.conflict(ErrorCode.REQUEST_ALREADY_PENDING);
        }

        events.publish(new GraphEvents.FriendRequestCreated(
                Uuid7.generate(), request.getId(), actor.userId(), targetId, now));

        log.info("Friend request {} sent by {} to {}", request.getId(), actor.userId(), targetId);
        return new Outcome(request.getId(), FriendRequestEntity.State.PENDING);
    }

    /**
     * Accepts a request addressed to the caller.
     *
     * <p>Re-checks reachability. A request can sit pending for weeks, and a block placed in the meantime must
     * win — otherwise blocking someone leaves them one stale accept away from a friendship.
     */
    @Transactional
    public void accept(NexoraPrincipal actor, UUID requestId) {
        FriendRequestEntity request = requireAddressed(actor, requestId);
        Instant now = clock.instant();

        // canCompleteMutualAction, NOT canViewProfile. The distinction is load-bearing: the requester has
        // already disclosed themselves to this account by asking, so their standing PROFILE_VISIBILITY must
        // not decide whether the addressee may say yes.
        //
        // This was a real defect. With canViewProfile, an account whose visibility was FRIENDS could send
        // requests that nobody could ever accept — the addressee is not yet a friend, so the gate denied
        // with USER_NOT_FOUND and the friendship could never form. Every negative test still passed.
        // A block or a suspension applied while the request sat pending is still enforced, which is what
        // this check was for in the first place.
        PrivacyDecision reachable = privacy.canCompleteMutualAction(actor, request.getRequesterId());
        if (reachable.isDenied()) {
            reachable.enforce();
        }

        if (areFriends(request.getRequesterId(), request.getAddresseeId())) {
            // Already friends by some other path. Settle the row so it stops appearing in the tray, and
            // report success: the caller's intent is satisfied.
            request.decide(FriendRequestEntity.State.ACCEPTED, now);
            return;
        }

        request.decide(FriendRequestEntity.State.ACCEPTED, now);
        createFriendship(request.getRequesterId(), request.getAddresseeId(),
                request.getRequesterId(), now);

        // Notifies the requester, who has been waiting. The accepter performed the action and needs no
        // telling.
        events.publish(new GraphEvents.FriendshipCreated(
                Uuid7.generate(), request.getRequesterId(), actor.userId(), now));

        log.info("Friend request {} accepted by {}", requestId, actor.userId());
    }

    /**
     * Declines a request addressed to the caller.
     *
     * <p>The row is retained as {@code DECLINED} rather than deleted. That retained row is the entire
     * mechanism behind the re-request cooldown, and the requester is never told the decline happened.
     */
    @Transactional
    public void decline(NexoraPrincipal actor, UUID requestId) {
        FriendRequestEntity request = requireAddressed(actor, requestId);
        Instant now = clock.instant();
        request.decide(FriendRequestEntity.State.DECLINED, now);
        // Ids only, and nothing consumes it to tell the requester: a decline is silent.
        events.publish(new GraphEvents.FriendRequestDeclined(Uuid7.generate(), request.getId(),
                request.getRequesterId(), request.getAddresseeId(), now));
        log.info("Friend request {} declined", requestId);
    }

    /**
     * Withdraws a request the caller sent.
     *
     * <p>Recorded as {@code CANCELLED}, which does <b>not</b> start a cooldown. Nobody refused the requester
     * here, and barring them for a month over their own mis-tap would be a punishment with no author.
     */
    @Transactional
    public void cancel(NexoraPrincipal actor, UUID requestId) {
        FriendRequestEntity request = requests.findById(requestId)
                .filter(FriendRequestEntity::isPending)
                .filter(r -> r.getRequesterId().equals(actor.userId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.FRIEND_REQUEST_NOT_FOUND));

        Instant now = clock.instant();
        request.decide(FriendRequestEntity.State.CANCELLED, now);
        events.publish(new GraphEvents.FriendRequestCancelled(Uuid7.generate(), request.getId(),
                request.getRequesterId(), request.getAddresseeId(), now));
        log.info("Friend request {} cancelled by requester", requestId);
    }

    /**
     * Ends a friendship.
     *
     * <p>Also drops the close-friend grants in both directions. {@code addCloseFriend} refuses to add a
     * non-friend, so leaving a grant behind would create a state the write path forbids: a close friend who
     * is not a friend, still receiving {@code CLOSE_FRIENDS} posts.
     *
     * <p>A missing friendship is a no-op rather than a 404. Unfriending someone you are not friends with has
     * already achieved what the caller asked for.
     *
     * <h2>{@code cascaded = false}</h2>
     * The block cascade in {@code RelationshipWriteService} publishes the same event with {@code cascaded = true}.
     * The flag is the only thing separating "I chose to end this" from "a safety action ended it", and consumers
     * are entitled to treat those differently — the same distinction {@code FollowRemoved} draws so that a
     * cascaded removal does not get recorded as a follow-churn cycle the user never performed.
     *
     * <p>This publish was missing, and its absence was invisible in the way this module's defects usually are:
     * the friendship row went, every read-time privacy check gave the right answer immediately, and the only
     * symptom was {@code FRIEND}-sourced timeline rows that outlived the friendship that put them there.
     */
    @Transactional
    public void unfriend(NexoraPrincipal actor, UUID targetId) {
        requireDistinct(actor, targetId);

        int removed = friendships.deleteCanonical(
                FriendshipEntity.canonicalLow(actor.userId(), targetId),
                FriendshipEntity.canonicalHigh(actor.userId(), targetId));
        if (removed > 0) {
            counters.friendshipEnded(actor.userId(), targetId);
            int grants = closeFriends.deleteBothDirections(actor.userId(), targetId);

            // Published only when a row was actually removed, so unfriending a non-friend stays a true no-op
            // rather than fanning out a purge for a relationship that did not exist. Same guard as `unblock`.
            events.publish(new GraphEvents.FriendshipRemoved(
                    Uuid7.generate(), actor.userId(), targetId, false, clock.instant()));

            log.info("{} unfriended {}; removed {} close-friend grant(s)",
                    actor.userId(), targetId, grants);
        }
    }

    // ------------------------------------------------------------------ reads

    @Transactional(readOnly = true)
    public List<FriendRequestEntity> incoming(NexoraPrincipal actor, Instant after, int limit) {
        return requests.findIncoming(actor.userId(), after, Limit.of(cap(limit)));
    }

    @Transactional(readOnly = true)
    public List<FriendRequestEntity> outgoing(NexoraPrincipal actor, Instant after, int limit) {
        return requests.findOutgoing(actor.userId(), after, Limit.of(cap(limit)));
    }

    /**
     * Friends of an account, newest friendship first.
     *
     * <p>Gated by the target's {@code FRIENDS_LIST_VISIBILITY}. Returns ids and the date the friendship was
     * formed; callers hydrate names and avatars through the profiles API. Joining profile data in here would
     * make {@code socialgraph} depend on {@code profiles}, and the dependency between those two modules runs
     * the other way.
     */
    @Transactional(readOnly = true)
    public List<Friend> friendsOf(NexoraPrincipal viewer, UUID targetId, int limit) {
        return friendsOf(viewer, targetId, null, null, limit);
    }

    /**
     * A page of an account's friends, newest friendship first, keyset on {@code (since, userId)} of the previous
     * page's last row.
     *
     * <p>Capped at {@code nexora.limits.page-size-max} (50) like every other list here — raising it for this route
     * alone would make the friends list the cheapest way to walk somebody's circle.
     *
     * @param before   exclusive upper bound on {@code since}; null for the first page
     * @param beforeId tiebreak for friendships formed at exactly {@code before}; null keeps the timestamp-only
     *                 meaning
     */
    @Transactional(readOnly = true)
    public List<Friend> friendsOf(NexoraPrincipal viewer, UUID targetId, Instant before, UUID beforeId,
                                  int limit) {
        PrivacyDecision reachable = privacy.canViewProfile(viewer, targetId);
        if (reachable.isDenied()) {
            reachable.enforce();
        }

        PrivacyDecision listVisible = privacy.canViewGraphList(viewer, targetId,
                PrivacySetting.FRIENDS_LIST_VISIBILITY);
        if (listVisible.isDenied()) {
            listVisible.enforce();
        }

        return friendships.findByUser(targetId, before, beforeId, cap(limit)).stream()
                .map(f -> new Friend(f.otherThan(targetId), f.getCreatedAt()))
                .toList();
    }

    private int cap(int limit) {
        return Math.min(Math.max(limit, 1), limits.pageSizeMax());
    }

    @Transactional(readOnly = true)
    public long incomingCount(NexoraPrincipal actor) {
        return requests.countIncoming(actor.userId());
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Loads a pending request the caller is the addressee of, or 404s.
     *
     * <p>Wrong-addressee and absent collapse to the same {@code FRIEND_REQUEST_NOT_FOUND}. A 403 for
     * "that request is not yours" would confirm that a given request id exists, which is enough to learn
     * that two other people are talking to each other.
     */
    private FriendRequestEntity requireAddressed(NexoraPrincipal actor, UUID requestId) {
        return requests.findById(requestId)
                .filter(FriendRequestEntity::isPending)
                .filter(r -> r.getAddresseeId().equals(actor.userId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.FRIEND_REQUEST_NOT_FOUND));
    }

    private boolean areFriends(UUID one, UUID other) {
        return friendships.existsCanonical(
                FriendshipEntity.canonicalLow(one, other),
                FriendshipEntity.canonicalHigh(one, other));
    }

    /**
     * Writes the friendship row, treating a unique-index collision as success.
     *
     * <p>Two people accepting each other's requests at the same instant both reach here. The index decides
     * which insert lands; the loser's goal — these two are friends — is already true, so raising a conflict
     * would fail a call that achieved exactly what it asked for.
     */
    private void createFriendship(UUID one, UUID other, UUID initiatedBy, Instant now) {
        try {
            friendships.saveAndFlush(
                    FriendshipEntity.between(Uuid7.generate(), one, other, initiatedBy, now));
        } catch (DataIntegrityViolationException e) {
            log.debug("Friendship between {} and {} already existed", one, other);
            return;
        }
        // Only after the flush succeeded: the insert that lost the race formed nothing and counts nothing.
        counters.friendshipFormed(one, other);
    }

    private static String normaliseMessage(String message) {
        if (message == null) {
            return null;
        }
        String trimmed = message.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        if (trimmed.length() > MAX_MESSAGE_LENGTH) {
            throw NexoraException.validation("message", "TOO_LONG",
                    "A friend request note can be at most " + MAX_MESSAGE_LENGTH + " characters.");
        }
        return trimmed;
    }

    private static void requireDistinct(NexoraPrincipal actor, UUID targetId) {
        if (targetId == null) {
            throw NexoraException.validation("targetId", "REQUIRED", "A target is required.");
        }
        if (actor.userId().equals(targetId)) {
            // socialgraph_friend_request_no_self would make this a 500 rather than a 400.
            throw NexoraException.validation("targetId", "SELF",
                    "You can't send yourself a friend request.");
        }
    }

    /**
     * What a send produced.
     *
     * @param requestId the row that is now live or was just accepted
     * @param state     {@code PENDING}, or {@code ACCEPTED} when the send completed a mutual request
     */
    public record Outcome(UUID requestId, FriendRequestEntity.State state) {
    }

    /**
     * One entry in a friends list.
     *
     * @param userId  the friend; hydrate through the profiles API
     * @param since   when the friendship was formed
     */
    public record Friend(UUID userId, Instant since) {
    }
}
