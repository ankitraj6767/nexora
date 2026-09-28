package com.nexora.socialgraph.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.InteractionLimitStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.EnumSet;
import java.util.LinkedHashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Owns interaction limits: the owner's PUT/DELETE, and the {@link InteractionLimits} check every enforcing module
 * calls. See the port for what is enforced where.
 */
@Service
public class InteractionLimitService implements InteractionLimits {

    private static final Logger log = LoggerFactory.getLogger(InteractionLimitService.class);

    /** A follow younger than this is a "recent follower". Brigades follow first and pile on second. */
    public static final Duration RECENT_FOLLOWER_WINDOW = Duration.ofDays(7);

    public static final int MIN_DAYS = 1;
    public static final int MAX_DAYS = 28;
    public static final int DEFAULT_DAYS = 7;

    private final InteractionLimitStore store;
    private final FollowRepository follows;
    private final FriendshipRepository friendships;
    private final Clock clock;

    public InteractionLimitService(InteractionLimitStore store, FollowRepository follows,
                                   FriendshipRepository friendships, Clock clock) {
        this.store = store;
        this.follows = follows;
        this.friendships = friendships;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ owner

    /**
     * Turns limits on, or replaces the current ones. The duration runs from now.
     *
     * @param days     1-28; null means {@link #DEFAULT_DAYS}
     * @param surfaces what to limit; null or empty means all three
     * @throws NexoraException {@code VALIDATION_FAILED} for a duration out of range or no audience
     */
    @Transactional
    public Limit set(NexoraPrincipal owner, Integer days, Set<Surface> surfaces, Boolean nonFollowers,
                     Boolean recentFollowers) {
        int duration = days == null ? DEFAULT_DAYS : days;
        if (duration < MIN_DAYS || duration > MAX_DAYS) {
            throw NexoraException.validation("durationDays", "OUT_OF_RANGE",
                    "Limits can last from %d to %d days.".formatted(MIN_DAYS, MAX_DAYS));
        }
        Set<Surface> covered = surfaces == null || surfaces.isEmpty()
                ? EnumSet.allOf(Surface.class)
                : EnumSet.copyOf(surfaces);
        boolean limitNonFollowers = nonFollowers == null || nonFollowers;
        boolean limitRecent = recentFollowers == null || recentFollowers;
        if (!limitNonFollowers && !limitRecent) {
            throw NexoraException.validation("nonFollowers", "REQUIRED",
                    "Choose who to limit: accounts that don't follow you, recent followers, or both.");
        }

        Instant now = clock.instant();
        InteractionLimitStore.Row row = new InteractionLimitStore.Row(owner.userId(), now,
                now.plus(Duration.ofDays(duration)),
                covered.contains(Surface.COMMENTS), covered.contains(Surface.MESSAGES),
                covered.contains(Surface.MENTIONS), limitNonFollowers, limitRecent);
        store.upsert(row);
        log.info("{} turned on interaction limits until {} ({})", owner.userId(), row.expiresAt(), covered);
        return Limit.of(row);
    }

    @Transactional
    public void clear(NexoraPrincipal owner) {
        if (store.delete(owner.userId()) > 0) {
            log.info("{} turned interaction limits off", owner.userId());
        }
    }

    /** The owner's active limit, if any. */
    @Transactional(readOnly = true)
    public Optional<Limit> current(NexoraPrincipal owner) {
        return store.findActive(owner.userId(), clock.instant()).map(Limit::of);
    }

    // ------------------------------------------------------------------ enforcement

    @Override
    @Transactional(readOnly = true)
    public boolean limits(UUID ownerId, UUID actorId, Surface surface) {
        if (ownerId == null || actorId == null || ownerId.equals(actorId) || surface == null) {
            return false;
        }
        Instant now = clock.instant();
        return store.findActive(ownerId, now)
                .filter(row -> covers(row, surface))
                .map(row -> inLimitedAudience(row, actorId, now))
                .orElse(false);
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> ownersLimiting(UUID actorId, Collection<UUID> ownerIds, Surface surface) {
        if (actorId == null || ownerIds == null || ownerIds.isEmpty() || surface == null) {
            return Set.of();
        }
        Set<UUID> candidates = new LinkedHashSet<>(ownerIds);
        candidates.remove(actorId);
        candidates.remove(null);
        if (candidates.isEmpty()) {
            return Set.of();
        }
        Instant now = clock.instant();
        Set<UUID> limiting = new LinkedHashSet<>();
        for (InteractionLimitStore.Row row : store.findActiveAmong(candidates, now)) {
            if (covers(row, surface) && inLimitedAudience(row, actorId, now)) {
                limiting.add(row.userId());
            }
        }
        return Set.copyOf(limiting);
    }

    private static boolean covers(InteractionLimitStore.Row row, Surface surface) {
        return switch (surface) {
            case COMMENTS -> row.comments();
            case MESSAGES -> row.messages();
            case MENTIONS -> row.mentions();
        };
    }

    /**
     * Whether the actor is somebody this limit is about.
     *
     * <p>Exempt first: the owner's friends and accounts the owner follows. Then the follow edge actor → owner
     * decides: none (or only pending) is a non-follower; an active one younger than
     * {@link #RECENT_FOLLOWER_WINDOW} is a recent follower. The edge's {@code created_at} is when it was
     * requested, so an approved request counts from the request — a week-old request approved today is not what
     * "recent follower" is protecting against.
     */
    private boolean inLimitedAudience(InteractionLimitStore.Row row, UUID actorId, Instant now) {
        UUID ownerId = row.userId();
        if (friendships.existsCanonical(FriendshipEntity.canonicalLow(ownerId, actorId),
                FriendshipEntity.canonicalHigh(ownerId, actorId))) {
            return false;
        }
        boolean ownerFollowsActor = follows.findByFollowerIdAndFolloweeId(ownerId, actorId)
                .map(FollowEntity::isActive).orElse(false);
        if (ownerFollowsActor) {
            return false;
        }
        Optional<FollowEntity> follow = follows.findByFollowerIdAndFolloweeId(actorId, ownerId)
                .filter(FollowEntity::isActive);
        if (follow.isEmpty()) {
            return row.nonFollowers();
        }
        boolean recent = follow.get().getCreatedAt().isAfter(now.minus(RECENT_FOLLOWER_WINDOW));
        return recent && row.recentFollowers();
    }

    /**
     * An owner's limit, as the owner sees it.
     *
     * @param surfaces what is limited
     */
    public record Limit(Instant enabledAt, Instant expiresAt, Set<Surface> surfaces, boolean nonFollowers,
                        boolean recentFollowers) {
        static Limit of(InteractionLimitStore.Row row) {
            Set<Surface> surfaces = EnumSet.noneOf(Surface.class);
            if (row.comments()) {
                surfaces.add(Surface.COMMENTS);
            }
            if (row.messages()) {
                surfaces.add(Surface.MESSAGES);
            }
            if (row.mentions()) {
                surfaces.add(Surface.MENTIONS);
            }
            return new Limit(row.enabledAt(), row.expiresAt(), Set.copyOf(surfaces), row.nonFollowers(),
                    row.recentFollowers());
        }
    }
}
