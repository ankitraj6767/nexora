package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The gated follower and following lists.
 *
 * <h2>Why this is a separate service from {@link SocialGraphService}</h2>
 * The gate needs {@link PrivacyDecisionService}, and {@code PrivacyDecisionServiceImpl} needs
 * {@link SocialGraph} — so putting these methods on {@code SocialGraphService} would close a bean cycle
 * through the one component the visibility algorithm depends on. A separate service sits <em>above</em> both:
 * {@code GraphListService → PrivacyDecisionService → SocialGraphService}, which is a chain rather than a cycle.
 *
 * <p>That constraint is worth stating because the obvious alternative — returning a raw list from the port and
 * filtering in the controller — was rejected for a reason. It works, and it makes the list one forgotten check
 * away from public. Gating inside a service means there is no ungated method for anybody to call.
 *
 * <h2>Two settings, not one</h2>
 * Followers and following are separately gated, and separately from the counts. Somebody can want the number
 * public and the names private: a count is a number, and a list is a map of their social circle. And who follows
 * you is largely other people's choice, while who you follow is entirely yours — which usually makes the
 * following list the more revealing of the two.
 *
 * <h2>A withheld list is a refusal, not an empty array</h2>
 * An empty array is a lie a client renders as "no followers", and it is indistinguishable from an account that
 * genuinely has none — so the reader draws a false conclusion about somebody instead of learning the information
 * is withheld. Hence {@code 403 FOLLOWERS_LIST_PRIVATE}.
 *
 * <p>Until this class existed, {@code USERS_FOLLOWERSLIST_READ} was granted, the settings gating it were
 * enforced by the counts endpoint, and {@code FollowRepository.findFollowers} existed — with nothing calling any
 * of them. The counts were readable and the lists behind them were not.
 */
@Service
public class GraphListService {

    private static final Logger log = LoggerFactory.getLogger(GraphListService.class);

    /**
     * Hard cap on a page, independent of what the caller asks for.
     *
     * <p>A follower list is the single most useful thing to scrape: it is the social graph, in order, for free.
     * The read budget bounds the total; this bounds one request, so a scraper cannot spend its whole budget in
     * two calls.
     */
    private static final int MAX_PAGE = 100;

    private final FollowRepository follows;
    private final PrivacyDecisionService privacy;
    private final AccountDirectory accounts;
    private final RateLimiter rateLimiter;

    public GraphListService(FollowRepository follows,
                            PrivacyDecisionService privacy,
                            AccountDirectory accounts,
                            RateLimiter rateLimiter) {
        this.follows = follows;
        this.privacy = privacy;
        this.accounts = accounts;
        this.rateLimiter = rateLimiter;
    }

    /**
     * An account's followers.
     *
     * @throws com.nexora.platform.error.NexoraException {@code USER_NOT_FOUND} when the profile itself is not
     *         visible, {@code FOLLOWERS_LIST_PRIVATE} when the profile is visible and the list is not
     */
    @Transactional(readOnly = true)
    public List<SocialGraph.GraphMember> followersOf(NexoraPrincipal viewer, UUID targetId, int limit) {
        return followersOf(viewer, targetId, null, null, limit);
    }

    /**
     * A page of an account's followers, newest edge first.
     *
     * <h2>The cursor is the last row, and hydration cannot move it</h2>
     * {@code before}/{@code beforeId} are the previous page's last {@code since} and {@code userId}. Rows whose
     * account no longer resolves are dropped by {@link #hydrate} after the fetch, so a page can be short; the last
     * row a client <em>received</em> is still a valid cursor, because the keyset is on the edge and every edge
     * between two served rows was either served or dropped. A short page therefore never means "no more" — only an
     * empty one does.
     *
     * @param before   exclusive upper bound on {@code since}; null for the first page
     * @param beforeId tiebreak for rows sharing {@code before}; null keeps the timestamp-only meaning
     */
    @Transactional(readOnly = true)
    public List<SocialGraph.GraphMember> followersOf(NexoraPrincipal viewer, UUID targetId,
                                                     Instant before, UUID beforeId, int limit) {
        gate(viewer, targetId, PrivacySetting.FOLLOWERS_LIST_VISIBILITY,
                ErrorCode.FOLLOWERS_LIST_PRIVATE);

        List<FollowEntity> edges = follows.findFollowers(targetId, before, beforeId, capped(limit));
        return hydrate(edges, FollowEntity::getFollowerId);
    }

    /** The accounts an account follows. */
    @Transactional(readOnly = true)
    public List<SocialGraph.GraphMember> followingOf(NexoraPrincipal viewer, UUID targetId, int limit) {
        return followingOf(viewer, targetId, null, null, limit);
    }

    /** A page of the accounts an account follows. Same cursor contract as {@link #followersOf}. */
    @Transactional(readOnly = true)
    public List<SocialGraph.GraphMember> followingOf(NexoraPrincipal viewer, UUID targetId,
                                                     Instant before, UUID beforeId, int limit) {
        gate(viewer, targetId, PrivacySetting.FOLLOWING_LIST_VISIBILITY,
                ErrorCode.FOLLOWING_LIST_PRIVATE);

        List<FollowEntity> edges = follows.findFollowing(targetId, before, beforeId, capped(limit));
        return hydrate(edges, FollowEntity::getFolloweeId);
    }

    // ------------------------------------------------------------------ internals

    /**
     * The profile gate, then the list gate.
     *
     * <p>In that order, and the order carries the disclosure. An invisible profile must yield
     * {@code USER_NOT_FOUND} — the same answer as an account that does not exist — because checking the list
     * setting first would answer {@code FOLLOWERS_LIST_PRIVATE} and thereby confirm the account is real.
     *
     * <p>The viewer's own lists are always readable: {@code canViewGraphList} treats self as satisfied, so a
     * user who has set their followers to {@code NO_ONE} can still see their own.
     */
    private void gate(NexoraPrincipal viewer, UUID targetId, PrivacySetting setting,
                      ErrorCode privateCode) {
        PrivacyDecision profileGate = privacy.canViewProfile(viewer, targetId);
        if (profileGate.isDenied()) {
            profileGate.enforce();
        }

        PrivacyDecision listGate = privacy.canViewGraphList(viewer, targetId, setting);
        if (listGate.isDenied()) {
            log.debug("Graph list {} withheld from {} for target {} by rule {}",
                    setting, viewer.userId(), targetId, listGate.rule());
            throw com.nexora.platform.error.NexoraException.forbidden(privateCode);
        }

        // Charged after the gates, so a refused read does not spend the caller's budget. Charging first would
        // let somebody exhaust their own budget probing accounts they cannot see.
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_GRAPH_LISTS,
                RateLimiter.userKey(viewer.userId()));
    }

    /**
     * Resolves handles and display names for a page of edges, in one query.
     *
     * <p>Accounts that no longer resolve are dropped rather than rendered as a blank row. A deleted account
     * leaves its follow edges behind until the deletion saga clears them, and a list of empty rows is worse than
     * a slightly short list.
     */
    private List<SocialGraph.GraphMember> hydrate(
            List<FollowEntity> edges,
            java.util.function.Function<FollowEntity, UUID> otherSide) {

        if (edges.isEmpty()) {
            return List.of();
        }

        List<UUID> userIds = edges.stream().map(otherSide).distinct().toList();
        Map<UUID, AccountDirectory.Account> resolved = accounts.findAllById(userIds).stream()
                .collect(java.util.stream.Collectors.toMap(
                        AccountDirectory.Account::userId, account -> account));

        return edges.stream()
                .map(edge -> {
                    AccountDirectory.Account account = resolved.get(otherSide.apply(edge));
                    if (account == null) {
                        return null;
                    }
                    return new SocialGraph.GraphMember(
                            account.userId(), account.handle(), account.displayName(),
                            edge.getCreatedAt());
                })
                .filter(java.util.Objects::nonNull)
                .toList();
    }

    private static int capped(int requested) {
        if (requested <= 0) {
            return 50;
        }
        return Math.min(requested, MAX_PAGE);
    }
}
