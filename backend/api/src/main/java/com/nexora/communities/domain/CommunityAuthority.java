package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.Optional;
import java.util.Map;
import java.util.LinkedHashMap;
import java.util.Arrays;
import java.util.UUID;

/**
 * Resolves community authority, and refuses in one voice.
 *
 * <p>Its own collaborator rather than a private method on a service, because seven callers need it —
 * communities, membership, join requests, invitations, rules, announcements and the moderation log — and a
 * membership check that exists in seven copies is one that will eventually differ in seven ways. This is
 * modelled directly on {@code ConversationMembership}, which exists for the same reason.
 *
 * <h2>Denials are shaped by visibility, not uniformly</h2>
 * {@code ConversationMembership} answers {@code 404} for everything, because whether a conversation exists is
 * always private. A community is different, and flattening the difference would break the product:
 *
 * <ul>
 *   <li>{@link CommunityVisibility#PRIVATE} — {@code 404 COMMUNITY_NOT_FOUND} for a non-member, always.
 *       Guessing the slug of a private support group must be indistinguishable from guessing a slug that
 *       does not exist. A {@code 403} here would confirm the community, and that confirmation is the harm.</li>
 *   <li>{@link CommunityVisibility#RESTRICTED} — the community, its description and its rules are public on
 *       purpose, so a non-member reading its content gets an honest {@code 403}. Hiding it behind a
 *       {@code 404} would make its own join button undiscoverable, which is how communities die.</li>
 *   <li>{@link CommunityVisibility#PUBLIC} — readable by anyone, signed out included.</li>
 * </ul>
 *
 * <p>So the rule is the one stated on {@link CommunityVisibility#existenceIsSecret()}: shape the denial as a
 * {@code 404} only when the existence of the thing is itself secret. Anywhere else a {@code 403} is both safe
 * and more useful.
 *
 * <h2>No staff override, deliberately</h2>
 * No platform role reads a {@code RESTRICTED} or {@code PRIVATE} community by virtue of holding a role, and
 * nothing in this class consults {@link NexoraPrincipal}'s roles at all. Staff act on <em>reported</em> content
 * through a case's evidence window ({@code MODERATION_SYSTEM.md} §11.2), which is a different path with its own
 * audit trail. A staff member who wants to browse a private community joins it, and the roster shows that they
 * did — which is the accountability the override would remove.
 *
 * <h2>Quarantine narrows reads to members</h2>
 * A quarantined community stops being readable by non-members even when it is {@code PUBLIC}, because quarantine
 * exists to stop amplification to people who did not choose it. Its members keep reading it, which is the
 * difference between quarantine and deletion — and it matters, because the members are often the ones reporting
 * it.
 */
@Component
public class CommunityAuthority {

    private final CommunityRepository communities;
    private final MembershipRepository memberships;
    private final BanRepository bans;
    private final Clock clock;

    public CommunityAuthority(CommunityRepository communities,
                              MembershipRepository memberships,
                              BanRepository bans,
                              Clock clock) {
        this.communities = communities;
        this.memberships = memberships;
        this.bans = bans;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ resolution

    /**
     * Loads a community the caller is allowed to know exists, with their membership if they have one.
     *
     * <p>This is the entry point for every read. It does <b>not</b> assert that the caller may read the
     * community's contents — {@link Resolved#requireContentAccess()} does that, separately, because a
     * {@code RESTRICTED} community legitimately shows its shell to somebody who cannot see inside.
     *
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND} when the community is absent, deleted, or private to
     *         a caller who is not in it
     */
    @Transactional(readOnly = true)
    public Resolved resolve(NexoraPrincipal actor, UUID communityId) {
        CommunityEntity community = communities.findActiveById(communityId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        return attach(actor, community);
    }

    /** Same, addressed by slug. The form that appears in a link somebody shares. */
    @Transactional(readOnly = true)
    public Resolved resolveBySlug(NexoraPrincipal actor, String slug) {
        CommunityEntity community = communities.findBySlug(CommunityEntity.normaliseSlug(slug))
                .filter(found -> !found.isDeleted())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        return attach(actor, community);
    }

    /**
     * Attaches the caller's membership to an already-loaded community and applies the existence gate.
     *
     * <p>Used by list surfaces, which load their communities in one query and must not re-read each one. The
     * existence gate is applied here rather than by the caller so a list cannot accidentally include a private
     * community the viewer is not in.
     */
    @Transactional(readOnly = true)
    public Resolved attach(NexoraPrincipal actor, CommunityEntity community) {
        UUID viewerId = viewerIdOf(actor);
        MembershipEntity membership = viewerId == null
                ? null
                : memberships.findActive(community.getId(), viewerId).orElse(null);

        if (membership == null && community.getVisibility().existenceIsSecret()) {
            // Private, and the caller is not in it. Identical to a slug that was never registered.
            throw NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND);
        }
        return new Resolved(community, membership, community.isQuarantinedAt(clock.instant()));
    }

    /** Non-throwing form, for callers that legitimately treat absence as a value. */
    @Transactional(readOnly = true)
    public Optional<MembershipEntity> membership(NexoraPrincipal actor, UUID communityId) {
        UUID viewerId = viewerIdOf(actor);
        return viewerId == null
                ? Optional.empty()
                : memberships.findActive(communityId, viewerId);
    }

    // ------------------------------------------------------------------ the write gates

    /**
     * Requires active membership.
     *
     * @throws NexoraException {@code COMMUNITY_NOT_FOUND} for a private community, {@code FORBIDDEN} for a
     *         non-member of one whose existence is not secret
     */
    @Transactional(readOnly = true)
    public Resolved requireMember(NexoraPrincipal actor, UUID communityId) {
        Resolved resolved = resolve(actor, communityId);
        if (!resolved.isMember()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return resolved;
    }

    /**
     * Requires moderator or owner authority <em>in this community</em>.
     *
     * <p>A member who is not a moderator gets {@code FORBIDDEN} rather than {@code 404}: they already know the
     * community exists, so hiding it from them would be incoherent. Same distinction
     * {@code ConversationMembership.requireGroupAdmin} draws.
     */
    @Transactional(readOnly = true)
    public Resolved requireModerator(NexoraPrincipal actor, UUID communityId) {
        Resolved resolved = requireMember(actor, communityId);
        if (!resolved.membership().canModerate()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return resolved;
    }

    /**
     * Requires ownership.
     *
     * <p>Checks the membership row's role <b>and</b> {@code communities_community.owner_id}, and requires both.
     * They should never disagree; requiring both means that if they ever do — a bad migration, a manual fix, a
     * bug in ownership transfer — the failure is a refusal rather than a second account with owner powers.
     */
    @Transactional(readOnly = true)
    public Resolved requireOwner(NexoraPrincipal actor, UUID communityId) {
        Resolved resolved = requireMember(actor, communityId);
        boolean roleSaysOwner = resolved.membership().getCommunityRole() == CommunityRole.OWNER;
        boolean columnSaysOwner = resolved.community().isOwnedBy(actor.userId());
        if (!roleSaysOwner || !columnSaysOwner) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return resolved;
    }

    /** Bounded deterministic locks for the actor/target membership rows, never a roster scan. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public Map<UUID, String> lockMembershipsForMutation(UUID communityId, UUID... userIds) {
        Map<UUID, String> current = new LinkedHashMap<>();
        Arrays.stream(userIds).filter(java.util.Objects::nonNull).distinct().sorted().forEach(userId ->
                memberships.lockCurrentMembership(communityId, userId)
                        .ifPresent(value -> current.put(userId, value)));
        return Map.copyOf(current);
    }

    /**
     * Verify the snapshot after locking. A prior authorization or target lookup may have loaded a managed
     * entity before waiting, so it is not enough to acquire the lock while retaining that old role/status.
     */
    public void requireUnchangedMembership(MembershipEntity member, Map<UUID, String> locked) {
        String expected = member.getCommunityRole().name() + ":" + member.getStatus().name();
        if (!expected.equals(locked.get(member.getUserId()))) {
            throw new NexoraException(ErrorCode.CONFLICT, "The community membership changed. Review it again.");
        }
    }

    /** Current moderator authority followed by the shared live community row lock. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void requireCurrentModeratorForMutation(NexoraPrincipal actor, UUID communityId) {
        Resolved resolved = requireModerator(actor, communityId);
        var locked = lockMembershipsForMutation(communityId, actor.userId());
        requireUnchangedMembership(resolved.membership(), locked);
        UUID currentOwner = communities.lockCurrentOwner(communityId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        if (resolved.roleOrNull() == CommunityRole.OWNER && !currentOwner.equals(actor.userId())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    /** The actor's locked owner membership precedes this current community-owner lock. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void requireCurrentOwnerForMutation(Resolved resolved, boolean stopWhileQuarantined) {
        UUID communityId = resolved.community().getId();
        UUID ownerId = communities.lockCurrentOwner(communityId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        if (!ownerId.equals(resolved.membership().getUserId())) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
        if (stopWhileQuarantined) {
            requireGrowthOpen(communities, communityId, clock.instant());
        }
    }

    /**
     * Final current-state gate for growth writes (membership, requests, invitations, new posts). Call
     * after the operation's existing mutation rows have been acquired/flushed, in the same transaction.
     * A concurrent quarantine either commits first and rolls the operation back, or waits for it.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void requireGrowthOpenForUpdate(UUID communityId) {
        requireGrowthOpen(communities, communityId, clock.instant());
    }

    static void requireGrowthOpen(CommunityRepository communities, UUID communityId, java.time.Instant now) {
        boolean open = communities.lockGrowthOpen(communityId, now)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.COMMUNITY_NOT_FOUND));
        if (!open) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    // ------------------------------------------------------------------ bans

    /**
     * Refuses an account that is banned from this community.
     *
     * <p>Called on every path that would grant or restore membership — joining, requesting, accepting an
     * invitation. Not folded into {@link #requireMember}, because a ban is checked when somebody tries to
     * <em>get in</em>, and a banned account has no membership row for that check to hang off.
     *
     * @throws NexoraException {@code FORBIDDEN}
     */
    @Transactional(readOnly = true)
    public void refuseIfBanned(UUID communityId, UUID userId) {
        if (bans.isBanned(communityId, userId, clock.instant())) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
    }

    @Transactional(readOnly = true)
    public boolean isBanned(UUID communityId, UUID userId) {
        return userId != null && bans.isBanned(communityId, userId, clock.instant());
    }

    // ------------------------------------------------------------------ helpers

    private static UUID viewerIdOf(NexoraPrincipal actor) {
        return actor == null || actor.isAnonymous() ? null : actor.userId();
    }

    /**
     * A community and the caller's standing in it.
     *
     * @param membership the caller's active membership, or {@code null} for a non-member or a signed-out reader
     */
    public record Resolved(CommunityEntity community, MembershipEntity membership, boolean quarantined) {

        /** Newly created communities and legacy fixture snapshots. Existing reads use the clock-aware authority. */
        public Resolved(CommunityEntity community, MembershipEntity membership) {
            this(community, membership, community != null && community.isQuarantined());
        }

        public boolean isMember() {
            return membership != null && membership.isActive();
        }

        public CommunityRole roleOrNull() {
            return membership == null ? null : membership.getCommunityRole();
        }

        public boolean canModerate() {
            return membership != null && membership.canModerate();
        }

        /**
         * Whether the caller may read the community's contents — roster, announcements and, once it exists,
         * its posts.
         *
         * <p>Members always may. Non-members may only for a {@code PUBLIC} community that is not quarantined.
         */
        public boolean canReadContent() {
            if (isMember()) {
                return true;
            }
            return !quarantined
                    && community.getVisibility().contentReadableWithoutMembership();
        }

        /**
         * Asserts {@link #canReadContent()}.
         *
         * <p>{@code FORBIDDEN} rather than {@code 404}, and that is safe precisely because
         * {@link CommunityAuthority#attach} has already thrown a {@code 404} for anything whose existence is
         * secret. By the time a caller holds a {@code Resolved}, the community is one they are allowed to know
         * about — so the only question left is whether they may see inside, and that has an honest answer.
         */
        public void requireContentAccess() {
            if (!canReadContent()) {
                throw new NexoraException(ErrorCode.FORBIDDEN);
            }
        }
    }
}
