package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * The caller's own muted, restricted and close-friends lists.
 *
 * <h2>Own lists only, by construction</h2>
 * Every method takes the principal and nothing else that names an owner. There is no {@code targetId}
 * parameter to forget to check, so there is no way to ask for somebody else's list — which matters more here
 * than anywhere else in the graph: who you have muted or restricted is a list of people you are quietly
 * avoiding, and a restriction in particular is invisible to its target by design.
 *
 * <h2>Rows are never dropped, names sometimes are</h2>
 * Unlike {@link GraphListService#followersOf}, a row whose account cannot be named is <em>kept</em>, with a null
 * handle and display name. The row exists so its owner can undo it: dropping it would leave a mute or a
 * restriction in force with no surface anywhere that could lift it — the same one-way door the block list
 * exists to prevent.
 *
 * <p>The name is withheld whenever the profile gate refuses the pair ({@link PrivacyDecisionService#canViewProfileBatch}),
 * which is the gate {@code GET /users/summaries} applies to the block list. In particular, somebody who has
 * since blocked the caller is not re-identified by the caller's own mute list: the list proves the row exists,
 * which the caller already knew, and says nothing new about the other account.
 *
 * <h2>Paging</h2>
 * Keyset, newest first, on {@code (since, userId)} — the same cursor contract as the follower lists
 * ({@link com.nexora.socialgraph.infrastructure.GraphKeyset}). Because nothing is dropped after the fetch, a short
 * page here really is the last one; an empty page is the end as everywhere else.
 */
@Service
public class OwnGraphListService {

    /** Hard cap on one page. These lists are the caller's own, so the cap is about response size, not scraping. */
    static final int MAX_PAGE = 100;

    /** The page size when the caller asks for none. */
    static final int DEFAULT_PAGE = 50;

    private final MuteRepository mutes;
    private final RestrictRepository restricts;
    private final CloseFriendRepository closeFriends;
    private final AccountDirectory accounts;
    private final PrivacyDecisionService privacy;
    private final Clock clock;

    public OwnGraphListService(MuteRepository mutes,
                               RestrictRepository restricts,
                               CloseFriendRepository closeFriends,
                               AccountDirectory accounts,
                               PrivacyDecisionService privacy,
                               Clock clock) {
        this.mutes = mutes;
        this.restricts = restricts;
        this.closeFriends = closeFriends;
        this.accounts = accounts;
        this.privacy = privacy;
        this.clock = clock;
    }

    /**
     * The caller's active account mutes. Keyword mutes are not here; they have their own list.
     *
     * <p>A mute whose expiry has passed is excluded in the query, so the list stops showing it at the instant it
     * stops applying.
     */
    @Transactional(readOnly = true)
    public List<MutedAccount> mutedAccounts(NexoraPrincipal actor, Instant before, UUID beforeId, int limit) {
        List<MuteEntity> rows = mutes.findUserMutes(actor.userId(), clock.instant(), before, beforeId,
                capped(limit));
        Map<UUID, Name> names = names(actor, rows.stream().map(MuteEntity::getMutedId).toList());
        return rows.stream()
                .map(row -> {
                    Name name = names.get(row.getMutedId());
                    return new MutedAccount(row.getMutedId(), handleOf(name), displayNameOf(name),
                            MuteEntity.Scope.valueOf(row.getScope()), row.getExpiresAt(), row.getCreatedAt());
                })
                .toList();
    }

    /** The accounts the caller has restricted. */
    @Transactional(readOnly = true)
    public List<ListedAccount> restrictedAccounts(NexoraPrincipal actor, Instant before, UUID beforeId,
                                                  int limit) {
        return listed(actor, restricts.findByOwner(actor.userId(), before, beforeId, capped(limit)),
                RestrictEntity::getTargetId, RestrictEntity::getCreatedAt);
    }

    /** The caller's close friends. */
    @Transactional(readOnly = true)
    public List<ListedAccount> closeFriends(NexoraPrincipal actor, Instant before, UUID beforeId, int limit) {
        return listed(actor, closeFriends.findByOwner(actor.userId(), before, beforeId, capped(limit)),
                CloseFriendEntity::getTargetId, CloseFriendEntity::getCreatedAt);
    }

    // ------------------------------------------------------------------ payloads

    /**
     * One account on one of the caller's own lists.
     *
     * @param userId      always present; the key for the undo action and, with {@code since}, the next cursor
     * @param handle      null when the profile gate withholds the account from the caller
     * @param displayName null when withheld, or when the account has none
     * @param since       when the row was created
     */
    public record ListedAccount(UUID userId, String handle, String displayName, Instant since) {
    }

    /**
     * One muted account.
     *
     * @param scope     where the mute applies
     * @param expiresAt null for an open-ended mute
     */
    public record MutedAccount(UUID userId, String handle, String displayName, MuteEntity.Scope scope,
                               Instant expiresAt, Instant since) {
    }

    // ------------------------------------------------------------------ internals

    private <T> List<ListedAccount> listed(NexoraPrincipal actor, List<T> rows, Function<T, UUID> target,
                                           Function<T, Instant> since) {
        Map<UUID, Name> names = names(actor, rows.stream().map(target).toList());
        return rows.stream()
                .map(row -> {
                    Name name = names.get(target.apply(row));
                    return new ListedAccount(target.apply(row), handleOf(name), displayNameOf(name),
                            since.apply(row));
                })
                .toList();
    }

    /**
     * Names for the ids the caller may see, in two queries whatever the page size: one privacy batch, one
     * directory batch. An id the gate refuses is simply absent from the result.
     */
    private Map<UUID, Name> names(NexoraPrincipal actor, List<UUID> ids) {
        if (ids.isEmpty()) {
            return Map.of();
        }
        List<UUID> distinct = ids.stream().distinct().toList();
        Map<UUID, PrivacyDecision> decisions = privacy.canViewProfileBatch(actor, distinct);
        List<UUID> visible = distinct.stream()
                .filter(id -> {
                    PrivacyDecision decision = decisions.get(id);
                    return decision != null && decision.isAllowed();
                })
                .toList();
        if (visible.isEmpty()) {
            return Map.of();
        }
        return accounts.findAllById(visible).stream()
                .collect(Collectors.toMap(AccountDirectory.Account::userId,
                        account -> new Name(account.handle(), account.displayName()),
                        (first, second) -> first));
    }

    private static String handleOf(Name name) {
        return name == null ? null : name.handle();
    }

    private static String displayNameOf(Name name) {
        return name == null ? null : name.displayName();
    }

    static int capped(int requested) {
        if (requested <= 0) {
            return DEFAULT_PAGE;
        }
        return Math.min(requested, MAX_PAGE);
    }

    private record Name(String handle, String displayName) {
    }
}
