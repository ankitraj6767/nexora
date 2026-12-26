package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityView;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * The communities a person belongs to, as a given viewer may see them: the profile's Communities tab.
 *
 * <h2>Three gates, in this order</h2>
 * <ol>
 *   <li>The profile gate ({@code canViewProfile}). An invisible profile — private to this viewer, blocked in
 *       either direction, or gone — is {@code 404 USER_NOT_FOUND}, the same answer as an account that does not
 *       exist. It runs first so the next gate cannot confirm the account is real.</li>
 *   <li>{@link PrivacySetting#PROFILE_COMMUNITIES_VISIBILITY}, through {@code canViewGraphList}, which treats the
 *       owner as always satisfied. A withheld tab is {@code 403 COMMUNITIES_LIST_PRIVATE}, never an empty page —
 *       an empty page is a lie a client renders as "not in any communities".</li>
 *   <li>Per community, in the query ({@link MembershipRepository#findProfileCommunities}): the owner sees every
 *       live community they are in; anybody else sees {@code PUBLIC} ones, {@code RESTRICTED} ones only when they
 *       are an active member too, and {@code PRIVATE} ones never. Quarantined communities are left off another
 *       person's profile for the reason discovery leaves them out: a profile is a distribution surface.</li>
 * </ol>
 *
 * <p>Filtering in the query rather than after it is what keeps a page honest: a post-filter would return short
 * pages that a client cannot tell from the end.
 *
 * <h2>The cursor</h2>
 * Opaque and signed, like every cursor in this module, and bound to the caller, the endpoint and the profile being
 * read — a cursor issued for one profile is {@code INVALID_CURSOR} on another. Its sort key is the last row's
 * {@code joined_at} at full precision rather than {@link Cursor#ofInstant}'s milliseconds: the column is
 * microsecond-precise, and a truncated key would skip every membership that shared the boundary millisecond.
 */
@Service
public class ProfileCommunitiesService {

    static final String ENDPOINT = "communities.profile";

    /** Hard cap on one page, matching discovery. */
    static final int PAGE_MAX = 50;

    private final MembershipRepository memberships;
    private final CommunityRepository communities;
    private final CommunityProjector projector;
    private final PrivacyDecisionService privacy;
    private final RateLimiter rateLimiter;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final Clock clock;

    public ProfileCommunitiesService(MembershipRepository memberships,
                                     CommunityRepository communities,
                                     CommunityProjector projector,
                                     PrivacyDecisionService privacy,
                                     RateLimiter rateLimiter,
                                     SignedCursor cursors,
                                     NexoraProperties properties,
                                     Clock clock) {
        this.memberships = memberships;
        this.communities = communities;
        this.projector = projector;
        this.privacy = privacy;
        this.rateLimiter = rateLimiter;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.clock = clock;
    }

    /**
     * One page of {@code userId}'s communities, newest membership first.
     *
     * @throws NexoraException {@code USER_NOT_FOUND} when the profile is not visible to the viewer,
     *         {@code COMMUNITIES_LIST_PRIVATE} when the profile is visible and the tab is not,
     *         {@code INVALID_CURSOR} for a cursor issued to anybody, anywhere, else
     */
    @Transactional(readOnly = true)
    public Page<CommunityView> communitiesOf(NexoraPrincipal viewer, UUID userId, Integer limit, String cursor) {
        gate(viewer, userId);

        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), PAGE_MAX);
        UUID viewerId = viewer.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT, userId);

        Instant before = null;
        UUID beforeId = null;
        var decoded = cursors.decode(cursor, viewerId, ENDPOINT, filterHash);
        if (decoded.isPresent()) {
            before = sortKeyOf(decoded.get());
            beforeId = decoded.get().lastId();
        }

        List<MembershipEntity> rows = memberships.findProfileCommunities(
                userId, viewerId, before, beforeId, clock.instant(), Limit.of(size + 1));
        boolean hasMore = rows.size() > size;
        List<MembershipEntity> page = hasMore ? rows.subList(0, size) : rows;
        if (page.isEmpty()) {
            return Page.empty();
        }

        String nextCursor = null;
        if (hasMore) {
            MembershipEntity last = page.get(page.size() - 1);
            nextCursor = cursors.encode(new Cursor(last.getJoinedAt().toString(), last.getCommunityId(),
                    viewerId, ENDPOINT, filterHash, clock.instant()));
        }
        return Page.of(projector.projectAll(viewer, inMembershipOrder(page)), nextCursor);
    }

    // ------------------------------------------------------------------ internals

    private void gate(NexoraPrincipal viewer, UUID userId) {
        PrivacyDecision profileGate = privacy.canViewProfile(viewer, userId);
        if (profileGate.isDenied()) {
            profileGate.enforce();
        }
        PrivacyDecision tabGate = privacy.canViewGraphList(viewer, userId,
                PrivacySetting.PROFILE_COMMUNITIES_VISIBILITY);
        if (tabGate.isDenied()) {
            throw NexoraException.forbidden(ErrorCode.COMMUNITIES_LIST_PRIVATE);
        }
        // After the gates, so a refused read does not spend the caller's budget. A person's affiliations are as
        // much a map of them as their followers are, so this shares that budget rather than being free.
        rateLimiter.consumeOrThrow(RateLimitPolicy.READ_BUDGET_GRAPH_LISTS,
                RateLimiter.userKey(viewer.userId()));
    }

    /**
     * The communities for a page of memberships, in the memberships' order. The batch read has no order of its
     * own, and a community closed between the two reads is simply absent.
     */
    private List<CommunityEntity> inMembershipOrder(List<MembershipEntity> page) {
        List<UUID> ids = page.stream().map(MembershipEntity::getCommunityId).toList();
        Map<UUID, CommunityEntity> byId = communities.findAllActiveByIdIn(ids).stream()
                .collect(Collectors.toMap(CommunityEntity::getId, Function.identity(), (a, b) -> a));
        List<CommunityEntity> ordered = new ArrayList<>(ids.size());
        for (UUID id : ids) {
            CommunityEntity community = byId.get(id);
            if (community != null) {
                ordered.add(community);
            }
        }
        return ordered;
    }

    private static Instant sortKeyOf(Cursor cursor) {
        try {
            return Instant.parse(cursor.sortKey());
        } catch (DateTimeParseException | NullPointerException e) {
            // Signed by us, so this is a cursor from an older shape rather than a forgery. Refused the same way.
            throw new NexoraException(ErrorCode.INVALID_CURSOR);
        }
    }
}
