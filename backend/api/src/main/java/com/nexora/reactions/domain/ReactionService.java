package com.nexora.reactions.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ReactableTarget;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.api.ReactionCreated;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.reactions.infrastructure.ReactionCounterStore;
import com.nexora.reactions.infrastructure.ReactionRepository;
import com.nexora.reactions.infrastructure.ReactionTypeRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Reactions.
 *
 * <h2>Idempotent replace, not append</h2>
 * {@link #react} is the implementation of an HTTP {@code PUT}: reacting when you already have a reaction
 * changes the type, and reacting with the type you already have is a no-op that still returns success. A
 * double-tap on a bad connection therefore converges rather than producing two rows or a conflict the user
 * has no way to resolve.
 *
 * <h2>Two counters, deliberately</h2>
 * The sharded table is authoritative and contention-free; the content row's own {@code reaction_count} is
 * the cheap read that a feed page uses. Both are updated in the same transaction. They can drift — a crashed
 * transaction, a manual repair — and the reconciliation job that fixes that is not built yet, which is
 * recorded rather than papered over.
 */
@Service
public class ReactionService implements ViewerReactions {

    private static final Logger log = LoggerFactory.getLogger(ReactionService.class);

    private static final int ACTORS_PAGE = 50;
    /** Bounded work even for a reader who may not see anybody in a large reaction list. */
    private static final int ACTORS_SCAN_BATCHES = 20;

    /** Binds a paged-actors cursor to this endpoint, so it cannot be replayed against another list. */
    private static final String ACTORS_ENDPOINT = "reactions.actors";

    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final ReactionRepository reactions;
    private final PrivacyDecisionService privacy;
    private final ReactionCounterStore counters;
    private final ReactionTypeRepository types;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;

    /** One resolver per implemented target type, wired by Spring from every {@link ReactableTarget}. */
    private final Map<ReactionTarget, ReactableTarget> resolvers;

    public ReactionService(ReactionRepository reactions,
                           ReactionCounterStore counters,
                           ReactionTypeRepository types,
                           RateLimiter rateLimiter,
                           DomainEventPublisher events,
                           Clock clock,
                           List<ReactableTarget> targetResolvers,
                           SignedCursor cursors,
                           NexoraProperties properties,
                           PrivacyDecisionService privacy) {
        this.cursors = cursors;
        this.limits = properties.limits();
        this.reactions = reactions;
        this.privacy = privacy;
        this.counters = counters;
        this.types = types;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;

        Map<ReactionTarget, ReactableTarget> byType = new EnumMap<>(ReactionTarget.class);
        for (ReactableTarget resolver : targetResolvers) {
            ReactableTarget previous = byType.put(resolver.targetType(), resolver);
            if (previous != null) {
                // Two resolvers for one target type would make visibility non-deterministic — whichever
                // Spring listed first would decide. Fail at startup rather than serve a coin flip.
                throw new IllegalStateException(
                        "Two ReactableTarget beans claim " + resolver.targetType() + ": "
                                + previous.getClass().getName() + " and "
                                + resolver.getClass().getName());
            }
        }
        this.resolvers = Map.copyOf(byType);
        log.info("ReactionService ready for target type(s): {}", this.resolvers.keySet());
    }

    /**
     * Sets or replaces the actor's reaction.
     *
     * @return the resulting state, including the fresh totals
     * @throws NexoraException {@code NOT_IMPLEMENTED} for a target type with no module,
     *         {@code VALIDATION_FAILED} for an unknown reaction type, or the target's own not-found code
     */
    @Transactional
    public ReactionState react(NexoraPrincipal actor, ReactionTarget targetType, UUID targetId,
                              String reactionType) {
        ReactableTarget resolver = resolverFor(targetType);

        // Fails open. Reacting is a product action, not a security boundary, and refusing every reaction
        // because Redis is unwell would be a worse outage than the abuse it prevents (adr/0003).
        rateLimiter.consumeOrThrow(RateLimitPolicy.REACTION_WRITE, RateLimiter.userKey(actor.userId()));

        if (!types.isActive(reactionType)) {
            // Covers both "no such type" and "retired type". A client sending a retired key is out of
            // date, and the meta endpoint is how it finds out.
            throw NexoraException.validation("reactionType", "UNKNOWN_REACTION",
                    "That reaction isn't available.");
        }

        ReactableTarget.Resolved target = resolver.resolveForActor(actor, targetId)
                .orElseThrow(() -> NexoraException.notFound(targetType.notFoundCode()));

        // Read the current own reaction only after any preceding desired-state PUT has committed.
        // That keeps both the edge and its per-type delta based on the same prior state.
        reactions.lockPut(targetType.name(), targetId, actor.userId());
        Optional<ReactionEntity> existing =
                reactions.findOwn(targetType.name(), targetId, actor.userId());

        short shard = ReactionCounterStore.shardFor(actor.userId());

        if (existing.isPresent()) {
            ReactionEntity current = existing.get();
            if (current.getReactionType().equals(reactionType)) {
                // Already in the requested state. Returning success rather than a conflict is what makes
                // the endpoint safely retryable.
                return stateOf(actor, targetType, targetId, reactionType);
            }

            // Move the count from the old type to the new one, on the same shard. Same shard because it is
            // this actor's arithmetic, and splitting it across shards is how a shard goes negative.
            counters.applyDelta(targetType.name(), targetId, current.getReactionType(), shard, -1);
            counters.applyDelta(targetType.name(), targetId, reactionType, shard, +1);

            current.changeType(reactionType);
            reactions.save(current);

            log.debug("Actor {} changed reaction on {}/{} to {}",
                    actor.userId(), targetType, targetId, reactionType);
            // The target's total is unchanged by a type switch, so its own counter is not touched.
            return stateOf(actor, targetType, targetId, reactionType);
        }

        reactions.save(new ReactionEntity(Uuid7.generate(), targetType, targetId, actor.userId(),
                reactionType, clock.instant()));
        counters.applyDelta(targetType.name(), targetId, reactionType, shard, +1);
        resolver.adjustCounter(targetId, +1);

        // Announced only for a new reaction, not for a type change and not for a removal. "X changed their
        // reaction" carries no information anybody wants, and "X un-reacted" is a small social injury for
        // none at all.
        events.publish(new ReactionCreated(
                Uuid7.generate(), targetType.name(), targetId, target.authorId(), actor.userId(),
                reactionType, clock.instant()));

        log.debug("Actor {} reacted {} to {}/{}", actor.userId(), reactionType, targetType, targetId);
        return stateOf(actor, targetType, targetId, reactionType);
    }

    /**
     * Removes the actor's reaction.
     *
     * <p>Absent reaction is a no-op returning the current state, not a {@code 404}. The caller asked for a
     * state and that state already holds; failing would make a double-tap look like an error.
     */
    @Transactional
    public ReactionState unreact(NexoraPrincipal actor, ReactionTarget targetType, UUID targetId) {
        ReactableTarget resolver = resolverFor(targetType);

        // Visibility is still checked. An actor who has lost access to a target should not be able to
        // discover that their old reaction is still there.
        resolver.resolveForActor(actor, targetId)
                .orElseThrow(() -> NexoraException.notFound(targetType.notFoundCode()));

        Optional<ReactionEntity> existing =
                reactions.findOwn(targetType.name(), targetId, actor.userId());
        if (existing.isEmpty()) {
            return stateOf(actor, targetType, targetId, null);
        }

        ReactionEntity current = existing.get();
        counters.applyDelta(targetType.name(), targetId, current.getReactionType(),
                ReactionCounterStore.shardFor(actor.userId()), -1);
        reactions.deleteOwn(targetType.name(), targetId, actor.userId());
        resolver.adjustCounter(targetId, -1);

        log.debug("Actor {} removed their reaction from {}/{}", actor.userId(), targetType, targetId);
        return stateOf(actor, targetType, targetId, null);
    }

    /** Totals per type plus the caller's own reaction. */
    @Transactional(readOnly = true)
    public ReactionState state(NexoraPrincipal viewer, ReactionTarget targetType, UUID targetId) {
        ReactableTarget resolver = resolverFor(targetType);
        resolver.resolveForActor(viewer, targetId)
                .orElseThrow(() -> NexoraException.notFound(targetType.notFoundCode()));

        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        var snapshot = counters.stateSnapshot(targetType.name(), targetId, viewerId);
        long total = snapshot.breakdown().values().stream().mapToLong(Long::longValue).sum();
        return new ReactionState(total, snapshot.breakdown(), snapshot.ownReaction());
    }

    /** Who reacted, filtered before returning identifiers — hydration is not an authorization boundary. */
    @Transactional(readOnly = true)
    public List<UUID> actors(NexoraPrincipal viewer, ReactionTarget targetType, UUID targetId,
                             String reactionType) {
        resolverFor(targetType).resolveForActor(viewer, targetId)
                .orElseThrow(() -> NexoraException.notFound(targetType.notFoundCode()));
        return scanVisibleActors(viewer, targetType, targetId, reactionType, null, ACTORS_PAGE)
                .rows().stream().map(ReactionEntity::getActorId).toList();
    }

    /** One already-authorized entry on the paged reactions sheet. */
    public record ReactionActor(UUID userId, String reactionType, Instant reactedAt) {
    }

    /**
     * Newest-first keyset on (created_at, actor_id). The target and each actor both go through their
     * reader gates; aggregate counts remain on the separate reaction state endpoint.
     * Signed cursors are readable, so their boundary is always a row actually returned to the viewer.
     */
    @Transactional(readOnly = true)
    public Page<ReactionActor> actorsPage(NexoraPrincipal viewer, ReactionTarget targetType, UUID targetId,
                                          String reactionType, String cursor, Integer limit) {
        resolverFor(targetType).resolveForActor(viewer, targetId)
                .orElseThrow(() -> NexoraException.notFound(targetType.notFoundCode()));

        PageRequest request = PageRequest.of(limit, cursor, limits);
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String filterHash = SignedCursor.filterHash(ACTORS_ENDPOINT, targetType.name(), targetId,
                reactionType == null ? "" : reactionType);
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ACTORS_ENDPOINT, filterHash);
        ActorScan scan = scanVisibleActors(viewer, targetType, targetId, reactionType,
                decoded.orElse(null), request.limit());

        List<ReactionActor> items = scan.rows().stream()
                .map(row -> new ReactionActor(row.getActorId(), row.getReactionType(), row.getCreatedAt()))
                .toList();
        String next = null;
        if (scan.more() && !scan.rows().isEmpty()) {
            ReactionEntity last = scan.rows().getLast();
            next = cursors.encode(new Cursor(last.getCreatedAt().toString(), last.getActorId(), viewerId,
                    ACTORS_ENDPOINT, filterHash, clock.instant()));
        }
        // The raw count is not a count of people this viewer can see. Keep this field null, rather than
        // expose a hidden actor count or perform an unbounded privacy scan for a cosmetic total.
        return Page.of(items, next);
    }

    private record ActorScan(List<ReactionEntity> rows, boolean more) {
    }

    private ActorScan scanVisibleActors(NexoraPrincipal viewer, ReactionTarget targetType, UUID targetId,
                                        String reactionType, Cursor after, int limit) {
        // No anonymous actor listing even if a future caller accidentally exposes it without auth.
        if (viewer == null || viewer.isAnonymous()) {
            return new ActorScan(List.of(), false);
        }
        int fetch = Math.max(ACTORS_PAGE, limit + 1);
        Instant before = after == null ? null : CursorKeys.instant(after.sortKey());
        UUID beforeId = after == null ? null : after.lastId();
        List<ReactionEntity> visible = new ArrayList<>(limit + 1);
        boolean exhausted = false;
        for (int batch = 0; batch < ACTORS_SCAN_BATCHES && visible.size() <= limit; batch++) {
            List<ReactionEntity> rows = before == null
                    ? reactions.findActorsFirst(targetType.name(), targetId, reactionType, fetch)
                    : reactions.findActorsBefore(targetType.name(), targetId, reactionType, before, beforeId, fetch);
            if (rows.isEmpty()) {
                exhausted = true;
                break;
            }
            List<UUID> candidates = rows.stream().map(ReactionEntity::getActorId).toList();
            Map<UUID, PrivacyDecision> decisions = privacy.canViewProfileBatch(viewer, candidates);
            for (ReactionEntity row : rows) {
                PrivacyDecision decision = decisions.get(row.getActorId());
                if (decision != null && decision.isAllowed()) {
                    visible.add(row);
                    if (visible.size() > limit) {
                        return new ActorScan(List.copyOf(visible.subList(0, limit)), true);
                    }
                }
            }
            if (rows.size() < fetch) {
                exhausted = true;
                break;
            }
            ReactionEntity tail = rows.getLast();
            before = tail.getCreatedAt();
            beforeId = tail.getActorId();
        }
        // If the bounded scan found no readable actor, stop rather than put an unreadable actor's
        // identifier or timestamp in a continuation. Otherwise any continuation is a visible row.
        return new ActorScan(List.copyOf(visible), !exhausted && !visible.isEmpty());
    }

    /**
     * The viewer's own reactions across a page of targets.
     *
     * <p>One query for the whole page. This is what lets a feed render "you reacted" without a query per
     * post, and it is called by the content modules rather than by a client.
     *
     * <p>Content modules reach this through {@link ViewerReactions} rather than through this class. The port is
     * the whole of what they need; this class additionally carries the write path, and handing a content module
     * {@code react} and {@code unreact} when it asked to render a page is how one module ends up mutating
     * another's aggregate.
     */
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, String> ownReactionsAmong(UUID actorId, ReactionTarget targetType,
                                               Set<UUID> targetIds) {
        if (actorId == null || targetIds == null || targetIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, String> own = new HashMap<>();
        for (Object[] row : reactions.findOwnAmong(targetType.name(), targetIds, actorId)) {
            own.put((UUID) row[0], (String) row[1]);
        }
        return Map.copyOf(own);
    }

    /** The active reaction catalogue, for {@code GET /api/v1/meta/reaction-types}. */
    @Transactional(readOnly = true)
    public List<ReactionTypeEntity> activeTypes() {
        return types.findActiveOrdered();
    }

    // ------------------------------------------------------------------ internals

    private ReactableTarget resolverFor(ReactionTarget targetType) {
        ReactableTarget resolver = resolvers.get(targetType);
        if (resolver == null) {
            // Valid in the schema, no owning module. 501 rather than a pretend success.
            throw NexoraException.notImplemented("reactions:" + targetType.name().toLowerCase());
        }
        return resolver;
    }

    private ReactionState stateOf(NexoraPrincipal viewer, ReactionTarget targetType, UUID targetId,
                                  String ownReaction) {
        Map<String, Long> breakdown = counters.breakdown(targetType.name(), targetId);
        long total = breakdown.values().stream().mapToLong(Long::longValue).sum();
        return new ReactionState(total, breakdown, ownReaction);
    }

    /**
     * @param total      across every type, summed from the shards
     * @param breakdown  per type, non-zero only
     * @param ownReaction the caller's own reaction key, or null
     */
    public record ReactionState(long total, Map<String, Long> breakdown, String ownReaction) {
    }
}
