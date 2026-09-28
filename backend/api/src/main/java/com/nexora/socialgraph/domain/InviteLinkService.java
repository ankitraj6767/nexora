package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.crypto.Hashing;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.socialgraph.api.InviteEvents;
import com.nexora.socialgraph.api.Invites;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.InviteStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Invite links: minting, the owner's list, revocation, and redemption.
 *
 * <h2>Redemption is two steps</h2>
 * Registration records a <em>pending</em> redemption; email verification completes it. Only completion counts a use,
 * creates the follow and tells the inviter. Doing it all at registration would let anybody who holds a forwarded
 * link attach unverified accounts to the inviter's follower list and tray, and would let bogus sign-ups use a
 * {@code max_uses} link up.
 *
 * <h2>Follow, or ask to</h2>
 * The new account follows the inviter when the inviter's account is open, and sends a follow <em>request</em> when
 * it needs approval ({@code FOLLOW_APPROVAL_REQUIRED}). Minting a link is an invitation to join, not consent to be
 * followed by whoever it was forwarded to, so a private account keeps its approval step. Blocks either way, or an
 * inviter who is no longer active, skip the follow entirely. The system follow is not charged to the new account's
 * follow budget: it is one edge, bounded by the link itself.
 */
@Service
public class InviteLinkService implements Invites {

    private static final Logger log = LoggerFactory.getLogger(InviteLinkService.class);

    static final String ENDPOINT = "invites.mine";
    static final int MAX_USES_CEILING = 1000;
    static final Duration MIN_LIFETIME = Duration.ofHours(1);
    static final Duration MAX_LIFETIME = Duration.ofDays(365);
    /** How long after joining the inviter is offered as a suggestion when the follow did not stick. */
    static final Duration SUGGESTION_WINDOW = Duration.ofDays(30);
    /** 16 random bytes, base64url without padding. Anything else cannot be one of ours. */
    static final int TOKEN_LENGTH = 22;

    private final InviteStore store;
    private final FollowRepository follows;
    private final SocialGraph graph;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final RateLimiter rateLimiter;
    private final SignedCursor cursors;
    private final DomainEventPublisher events;
    private final Clock clock;
    /** The redemption follow is an edge like any other, so it counts like one. */
    private final com.nexora.socialgraph.infrastructure.GraphCounterStore counters;

    public InviteLinkService(InviteStore store, FollowRepository follows, SocialGraph graph, AccountDirectory accounts,
                         PrivacyDecisionService privacy, RateLimiter rateLimiter, SignedCursor cursors,
                         DomainEventPublisher events, Clock clock,
                         com.nexora.socialgraph.infrastructure.GraphCounterStore counters) {
        this.counters = counters;
        this.store = store;
        this.follows = follows;
        this.graph = graph;
        this.accounts = accounts;
        this.privacy = privacy;
        this.rateLimiter = rateLimiter;
        this.cursors = cursors;
        this.events = events;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ owner

    /**
     * Mints a link. The token is in the result and nowhere else — only its SHA-256 is stored.
     *
     * @param maxUses   1–1000, or null for unlimited
     * @param expiresAt between an hour and a year from now, or null for no expiry
     */
    @Transactional
    public CreatedInvite create(NexoraPrincipal actor, Integer maxUses, Instant expiresAt) {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MILLIS);
        if (maxUses != null && (maxUses < 1 || maxUses > MAX_USES_CEILING)) {
            throw NexoraException.validation("maxUses", "OUT_OF_RANGE",
                    "An invite can be used between 1 and %d times.".formatted(MAX_USES_CEILING));
        }
        if (expiresAt != null && (expiresAt.isBefore(now.plus(MIN_LIFETIME)) || expiresAt.isAfter(now.plus(MAX_LIFETIME)))) {
            throw NexoraException.validation("expiresAt", "OUT_OF_RANGE",
                    "An invite can expire between an hour and a year from now.");
        }
        rateLimiter.consumeOrThrow(RateLimitPolicy.INVITE_CREATE, RateLimiter.userKey(actor.userId()));

        String token = Hashing.randomToken(16);
        UUID id = Uuid7.generate();
        store.insert(id, actor.userId(), Hashing.sha256(token), maxUses, expiresAt, now);
        log.info("Invite {} created by {}", id, actor.userId());
        return new CreatedInvite(token, view(new InviteStore.Row(id, actor.userId(), maxUses, 0, expiresAt, null, now),
                now));
    }

    @Transactional(readOnly = true)
    public Page<InviteView> list(NexoraPrincipal actor, String cursor, Integer limit) {
        int capped = Math.clamp(limit == null ? 20 : limit, 1, 50);
        String filter = SignedCursor.filterHash();
        Optional<Cursor> decoded = cursors.decode(cursor, actor.userId(), ENDPOINT, filter);
        Instant now = clock.instant();
        List<InviteStore.Row> rows = store.listOwned(actor.userId(),
                decoded.map(Cursor::sortKeyAsInstant).orElse(null), decoded.map(Cursor::lastId).orElse(null),
                capped + 1);
        String next = null;
        if (rows.size() > capped) {
            rows = rows.subList(0, capped);
            InviteStore.Row last = rows.getLast();
            next = cursors.encode(Cursor.ofInstant(last.createdAt(), last.id(), actor.userId(), ENDPOINT, filter, now));
        }
        return Page.of(rows.stream().map(row -> view(row, now)).toList(), next);
    }

    /** Revokes one of the caller's links. Idempotent; somebody else's link is a 404. */
    @Transactional
    public void revoke(NexoraPrincipal actor, UUID inviteId) {
        if (store.findOwned(inviteId, actor.userId()).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        store.revoke(inviteId, actor.userId(), clock.instant());
        log.info("Invite {} revoked by {}", inviteId, actor.userId());
    }

    // ------------------------------------------------------------------ Invites port

    @Override
    @Transactional(readOnly = true)
    public Optional<UUID> inviterFor(String token) {
        return live(token).map(InviteStore.Row::inviterId);
    }

    @Override
    @Transactional
    public void recordRegistration(String token, UUID inviteeId) {
        Optional<InviteStore.Row> invite = live(token);
        if (invite.isEmpty() || invite.get().inviterId().equals(inviteeId)) {
            log.debug("Registration carried an invite token that is not live; ignored");
            return;
        }
        if (store.insertPendingRedemption(inviteeId, invite.get().id(), invite.get().inviterId(), clock.instant())) {
            log.info("Account {} registered through invite {}", inviteeId, invite.get().id());
        }
    }

    @Override
    @Transactional
    public void completeRegistration(UUID inviteeId) {
        Optional<InviteStore.Redemption> pending = store.findPendingRedemption(inviteeId);
        if (pending.isEmpty()) {
            return;
        }
        InviteStore.Redemption redemption = pending.get();
        Instant now = clock.instant();

        if (!store.claimUse(redemption.inviteId(), now)) {
            // Revoked, expired or used up between registration and verification. The account joins as anybody
            // else would; the link it came through no longer speaks for its owner.
            store.deleteRedemption(inviteeId);
            log.info("Invite {} is no longer live; redemption by {} dropped", redemption.inviteId(), inviteeId);
            return;
        }

        String followState = followInviter(inviteeId, redemption.inviterId(), now);
        store.completeRedemption(inviteeId, followState, now);
        events.publish(new InviteEvents.InviteAccepted(Uuid7.generate(), redemption.inviteId(),
                redemption.inviterId(), inviteeId, followState, now));
        log.info("Invite {} redeemed by {} (follow {})", redemption.inviteId(), inviteeId, followState);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<UUID> inviterToSuggest(UUID inviteeId) {
        return store.completedInviterSince(inviteeId, clock.instant().minus(SUGGESTION_WINDOW))
                .filter(inviterId -> follows.findByFollowerIdAndFolloweeId(inviteeId, inviterId).isEmpty())
                .filter(inviterId -> !graph.blockedEitherWay(inviteeId, inviterId))
                .filter(inviterId -> privacy.settingsOf(inviterId).flag(PrivacySetting.PROFILE_SUGGEST_TO_OTHERS));
    }

    // ------------------------------------------------------------------ internals

    private Optional<InviteStore.Row> live(String token) {
        if (!isWellFormed(token)) {
            return Optional.empty();
        }
        return store.findLive(Hashing.sha256(token), clock.instant());
    }

    /** Base64url of the right length. Checked by hand, not by regex, because the input is anybody's. */
    static boolean isWellFormed(String token) {
        if (token == null || token.length() != TOKEN_LENGTH) {
            return false;
        }
        for (int i = 0; i < token.length(); i++) {
            char c = token.charAt(i);
            if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) {
                return false;
            }
        }
        return true;
    }

    /** Creates the invitee → inviter edge; returns what the redemption did to the graph. */
    private String followInviter(UUID inviteeId, UUID inviterId, Instant now) {
        boolean inviterActive = accounts.findById(inviterId)
                .map(account -> account.state() == NexoraPrincipal.AccountState.ACTIVE)
                .orElse(false);
        if (!inviterActive || graph.blockedEitherWay(inviteeId, inviterId)) {
            return "SKIPPED";
        }
        Optional<FollowEntity> existing = follows.findByFollowerIdAndFolloweeId(inviteeId, inviterId);
        if (existing.isPresent()) {
            return existing.get().getState();
        }
        boolean approvalRequired = privacy.settingsOf(inviterId).flag(PrivacySetting.FOLLOW_APPROVAL_REQUIRED);
        follows.save(new FollowEntity(Uuid7.generate(), inviteeId, inviterId,
                approvalRequired ? FollowEntity.State.PENDING : FollowEntity.State.ACTIVE, now));
        if (!approvalRequired) {
            counters.followActivated(inviteeId, inviterId);
        }
        events.publish(new GraphEvents.FollowCreated(Uuid7.generate(), inviteeId, inviterId, approvalRequired, now));
        return approvalRequired ? "PENDING" : "ACTIVE";
    }

    private static InviteView view(InviteStore.Row row, Instant now) {
        String status;
        if (row.revokedAt() != null) {
            status = "REVOKED";
        } else if (row.expiresAt() != null && !row.expiresAt().isAfter(now)) {
            status = "EXPIRED";
        } else if (row.maxUses() != null && row.useCount() >= row.maxUses()) {
            status = "EXHAUSTED";
        } else {
            status = "ACTIVE";
        }
        return new InviteView(row.id(), row.maxUses(), row.useCount(), row.expiresAt(), row.revokedAt(),
                row.createdAt(), status);
    }

    // ------------------------------------------------------------------ types

    /**
     * One of the caller's links. Never carries the token.
     *
     * @param useCount accounts that joined through it and verified
     * @param status   {@code ACTIVE}, {@code REVOKED}, {@code EXPIRED} or {@code EXHAUSTED}
     */
    public record InviteView(UUID id, Integer maxUses, int useCount, Instant expiresAt, Instant revokedAt,
                             Instant createdAt, String status) {
    }

    /** A freshly minted link. {@code token} is shown this once. */
    public record CreatedInvite(String token, InviteView invite) {

        @Override
        public String toString() {
            return "CreatedInvite[invite=%s, token withheld]".formatted(invite.id());
        }
    }
}
