package com.nexora.communities.api;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code communities} module's read surface for other modules.
 *
 * <p>Nothing outside {@code communities} queries {@code communities_*} directly
 * ({@code MODULE_BOUNDARIES.md} rule 1). Every module that needs to know "is this person in that
 * community" or "may this viewer read that community's content" asks here, so the three-way visibility
 * rule and the ban check live in one place instead of being re-derived — and eventually got wrong — at
 * each call site. That is the same reason {@code socialgraph} exposes {@link
 * com.nexora.socialgraph.api.SocialGraph} rather than letting callers read its tables.
 *
 * <h2>This port exists before its main consumer does, deliberately</h2>
 * {@code posts_post.community_id} is in the schema ({@code V1005}) and no endpoint writes it yet: posting
 * into a community needs a migration and a documented change to the closed audience set in
 * {@code CANONICAL_DECISIONS.md} §4, which is its own piece of work. The port is shaped for that
 * integration now — {@link #canReadContent} is exactly the question {@code PostVisibility} will need to ask,
 * and {@link #activeMemberIds} is exactly what feed fan-out will need — so wiring it later is one change in
 * {@code posts} rather than a redesign here.
 *
 * <p>Nothing in this file pretends the integration exists. See {@code TODO.md} for the open item.
 */
public interface CommunityAccess {

    /**
     * Basic facts about one community, with no viewer gating applied.
     *
     * <p>Ungated on purpose: this is the raw row, and the caller is another module that is about to make its
     * own decision. Anything user-facing must go through {@link #canReadContent} or through the module's own
     * projector — returning a pre-gated summary here would mean choosing a viewer, and there is not always
     * one (a worker, a fan-out job, a reconciliation loop).
     */
    Optional<Summary> summary(UUID communityId);

    /** A report about the visible community shell, not its contents. Returns only the active current owner. */
    Optional<UUID> reportableShellOwner(UUID communityId, UUID viewerId);

    /**
     * Current shell/owner proof in the report transaction, after the moderation target/case lock.
     * Locks the expected owner and viewer memberships, then the live community row, in lifecycle order.
     */
    Optional<UUID> lockReportableShellOwner(UUID communityId, UUID viewerId, UUID expectedOwnerId);

    /** Batch form for list surfaces. Every requested id that exists appears; missing ids are absent. */
    Map<UUID, Summary> summaries(Collection<UUID> communityIds);

    /**
     * Whether this account is currently a member.
     *
     * <p>{@code ACTIVE} only. A {@code LEFT} or {@code REMOVED} row grants nothing — that is the whole reason
     * the status column exists rather than the row being deleted, and a caller that reads the row itself
     * would have to remember the distinction.
     */
    boolean isActiveMember(UUID communityId, UUID userId);

    /**
     * The caller's role, or empty when they are not an active member.
     *
     * <p>Used by anything that needs to distinguish a moderator from a member, e.g. showing a moderation
     * affordance. Never used to grant a platform capability.
     */
    Optional<CommunityRole> roleOf(UUID communityId, UUID userId);

    /**
     * Whether this viewer may read the community's <em>contents</em> — its posts, roster and announcements.
     *
     * <p>{@code null} means signed out, which is a real case for a {@link CommunityVisibility#PUBLIC}
     * community and never permitted for the other two.
     *
     * <p>A quarantined community answers {@code false} for a non-member even when it is {@code PUBLIC}:
     * quarantine exists to stop a community being amplified to people who did not choose it, while leaving
     * the existing members able to read it and wind it down.
     */
    boolean canReadContent(UUID communityId, UUID viewerId);

    /**
     * Recheck the current moderator/owner under membership then live community row locks in the caller's
     * transaction. A post mutation that needs a post row lock obtains it before calling this method.
     * Call only after ordinary community visibility and moderator authorization have succeeded.
     */
    void requireCurrentModeratorForPostMutation(UUID communityId, UUID actorId);

    /**
     * Locks current community growth standing in the caller's transaction, after its own mutation rows
     * are acquired. Refuses deleted or currently quarantined communities; no authority is granted by this
     * method. Callers must separately check membership, visibility and posting permissions.
     */
    void requireGrowthOpenForUpdate(UUID communityId);

    /**
     * The subset of {@code candidateIds} that are active members.
     *
     * <p>One query whatever the size. Exists so a caller can filter a candidate set — a feed page, a mention
     * list — without calling {@link #isActiveMember} in a loop, which is the N+1 that
     * {@code QueryCountAssertion} fails the build over.
     */
    Set<UUID> activeMembersAmong(UUID communityId, Collection<UUID> candidateIds);

    /**
     * Active member ids for fan-out, keyset-paged.
     *
     * <p>Bounded and paged for the same reason {@link
     * com.nexora.socialgraph.api.SocialGraph#activeFollowerIds} is: a large community must never be loadable
     * as one list, even if a threshold is misconfigured somewhere else.
     *
     * @param afterUserId exclusive cursor, {@code null} for the first page
     */
    List<UUID> activeMemberIds(UUID communityId, UUID afterUserId, int limit);

    /**
     * The viewer's currently recommendable PUBLIC candidates from a bounded page. Excludes deleted,
     * actively quarantined, private/restricted, already joined and banned communities. Distribution only.
     */
    Set<UUID> recommendableAmong(UUID viewerId, Collection<UUID> candidateIds);

    /** Communities this account is an active member of. Bounded. For the communities feed and discovery. */
    List<UUID> membershipsOf(UUID userId, int limit);

    /**
     * The active moderators and owner of a community — everyone who can decide a held post — oldest first.
     *
     * <p>For {@code posts} to tell whether a held post can be reviewed at all: when every one of these is in a block
     * with the author, no moderator can see or decide it ({@code PRIVACY_MODEL.md} §4.1, communities row). Bounded
     * by {@code limit} (clamped to 1–500); a caller that receives exactly {@code limit} ids must treat the list as
     * possibly incomplete.
     */
    List<UUID> moderatorIds(UUID communityId, int limit);

    /**
     * Moves a community's post counter.
     *
     * <p>The one write on this port, and it is here rather than being inferred from an event for a reason worth
     * stating. {@code MODULE_BOUNDARIES.md} rule 3 permits a cross-module write either through the other
     * module's {@code api} or through a domain event, and the event route looks cleaner — {@code communities}
     * could consume {@code PostCreated} and own the counter entirely. It was rejected because registering for
     * that event means importing {@code com.nexora.posts.api.PostCreated} for its {@code TYPE} constant, which
     * would make {@code communities → posts} a real import and close a cycle against the {@code posts →
     * communities} direction that community posting needs. A method here keeps the dependency one-way.
     *
     * <p>Clamped at zero by the implementation, for the same reason {@code adjustMemberCount} is:
     * {@code communities_community_counters_non_negative} would refuse a negative value and take the whole
     * transaction down — which on a delete path means somebody cannot delete their post because a counter is
     * already wrong.
     *
     * <p>Called only for a post that has actually become visible. A post held for a community's approval does
     * not count until it is approved, because the number is shown to members as "how much is here".
     *
     * @param delta +1 when a post becomes visible in the community, -1 when one is removed
     */
    void adjustPostCount(UUID communityId, int delta);

    /**
     * Whether this account is banned from this community right now.
     *
     * <p>Separate from membership rather than folded into it because the two answer different questions and a
     * ban outlives a membership: somebody who was banned has no membership row to inspect, and re-joining
     * must stay refused. An expired ban answers {@code false} — expiry is evaluated at query time because an
     * index predicate cannot contain {@code now()}.
     */
    boolean isBanned(UUID communityId, UUID userId);

    /**
     * Whether this account may attach to the community's realtime channel ({@code community:{id}}).
     *
     * <p>The grant is active membership, matching {@code IsCommunityMember} on the WebSocket
     * subscription in {@code RBAC_MATRIX.md}. Visibility still decides the REST read of a
     * {@code PUBLIC} community; the live channel is members-only, the same way writing is.
     * A banned account is refused even if a stale membership row were present. A missing or
     * deleted community answers {@code false} rather than throwing, so a subscription refusal
     * looks the same as a refusal for a community that does not exist.
     */
    boolean canSubscribeRealtime(UUID communityId, UUID userId);

    /**
     * The facts other modules may see.
     *
     * @param quarantined set when staff have quarantined the community. Callers must treat it as
     *                    "do not amplify" rather than "does not exist"
     */
    record Summary(
            UUID id,
            String slug,
            String name,
            CommunityVisibility visibility,
            UUID ownerId,
            long memberCount,
            boolean quarantined,
            boolean postApprovalRequired
    ) {
    }
}
