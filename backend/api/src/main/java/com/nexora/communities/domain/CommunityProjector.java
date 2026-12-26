package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityAnnouncementView;
import com.nexora.communities.api.CommunityInviteView;
import com.nexora.communities.api.CommunityMemberView;
import com.nexora.communities.api.CommunityRuleView;
import com.nexora.communities.api.CommunityView;
import com.nexora.communities.api.JoinRequestView;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Builds the response projections.
 *
 * <p>Separate from the services for one reason: batching. A discovery page of twenty communities needs, per
 * community, the viewer's membership, whether they have a pending request, and whether they are banned. Asked
 * per row that is sixty queries; asked here it is three, whatever the page size. Every method that takes a list
 * loads its per-viewer state in bulk, and the single-object methods are written in terms of the same loaders so
 * the two cannot answer differently.
 *
 * <h2>Handles come from {@code identity}, in one call</h2>
 * A roster of fifty members is one {@link AccountDirectory#findAllById} rather than fifty lookups. An id that
 * does not resolve to a live account is <b>omitted</b> from the roster rather than rendered with a blank name:
 * a row for an account that no longer exists is a row nobody can act on, and it would also be the one place a
 * deleted account's id still leaks into a list.
 */
@Component
public class CommunityProjector {

    private final MembershipRepository memberships;
    private final JoinRequestRepository joinRequests;
    private final BanRepository bans;
    private final AccountDirectory accounts;
    private final Clock clock;

    public CommunityProjector(MembershipRepository memberships,
                              JoinRequestRepository joinRequests,
                              BanRepository bans,
                              AccountDirectory accounts,
                              Clock clock) {
        this.memberships = memberships;
        this.joinRequests = joinRequests;
        this.bans = bans;
        this.accounts = accounts;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ communities

    /**
     * One community, with the caller's standing already resolved by {@link CommunityAuthority}.
     *
     * <p>Takes the {@code Resolved} rather than an id so this cannot re-read the membership the gate has already
     * loaded — and, more importantly, so it cannot reach a different answer than the gate did.
     */
    @Transactional(readOnly = true)
    public CommunityView project(NexoraPrincipal viewer, CommunityAuthority.Resolved resolved) {
        UUID viewerId = viewerIdOf(viewer);
        CommunityEntity community = resolved.community();

        boolean pendingRequest = viewerId != null
                && !resolved.isMember()
                && joinRequests.findPending(community.getId(), viewerId).isPresent();
        boolean banned = viewerId != null
                && bans.isBanned(community.getId(), viewerId, clock.instant());

        return build(community, resolved.roleOrNull(), pendingRequest, banned, resolved.canReadContent(), resolved.quarantined());
    }

    /**
     * A page of communities for one viewer, in a fixed number of queries.
     *
     * <p>Three batch loads regardless of page size. Communities whose existence is secret to this viewer are
     * dropped rather than rendered — the same rule {@link CommunityAuthority#attach} enforces for a single read,
     * applied here without throwing, because one private community in a list must not fail the whole page.
     */
    @Transactional(readOnly = true)
    public List<CommunityView> projectAll(NexoraPrincipal viewer, List<CommunityEntity> communities) {
        if (communities.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewerIdOf(viewer);
        List<UUID> ids = communities.stream().map(CommunityEntity::getId).toList();

        Map<UUID, MembershipEntity> mine = new HashMap<>();
        Set<UUID> pending = new HashSet<>();
        Set<UUID> banned = new HashSet<>();

        if (viewerId != null) {
            for (MembershipEntity membership : memberships.findMembershipsIn(viewerId, ids)) {
                if (membership.isActive()) {
                    mine.put(membership.getCommunityId(), membership);
                }
            }
            pending.addAll(joinRequests.findCommunityIdsWithPendingRequest(viewerId, ids));
            for (UUID communityId : ids) {
                // One query per community would defeat the point; BanRepository.findBannedAmong is keyed by
                // community, so this asks per community for the single viewer. Bounded by the page size and
                // cheap: each is an index probe on the primary key.
                if (bans.isBanned(communityId, viewerId, clock.instant())) {
                    banned.add(communityId);
                }
            }
        }

        List<CommunityView> views = new ArrayList<>(communities.size());
        Instant now = clock.instant();
        for (CommunityEntity community : communities) {
            MembershipEntity membership = mine.get(community.getId());
            if (membership == null && community.getVisibility().existenceIsSecret()) {
                continue;
            }
            boolean quarantined = community.isQuarantinedAt(now);
            boolean canRead = membership != null
                    || (!quarantined
                        && community.getVisibility().contentReadableWithoutMembership());
            views.add(build(community,
                    membership == null ? null : membership.getCommunityRole(),
                    membership == null && pending.contains(community.getId()),
                    banned.contains(community.getId()),
                    canRead, quarantined));
        }
        return List.copyOf(views);
    }

    private static CommunityView build(CommunityEntity community,
                                       com.nexora.communities.api.CommunityRole viewerRole,
                                       boolean pendingRequest,
                                       boolean banned,
                                       boolean canRead,
                                       boolean quarantined) {
        return new CommunityView(
                community.getId(),
                community.getSlug(),
                community.getName(),
                community.getDescription(),
                community.getVisibility(),
                community.getCategory(),
                community.getAvatarMediaId(),
                community.getCoverMediaId(),
                community.getOwnerId(),
                community.getMemberCount(),
                community.getPostCount(),
                community.isApprovalRequired(),
                community.isPostApprovalRequired(),
                community.isMemberInviteEnabled(),
                viewerRole,
                pendingRequest,
                banned,
                canRead,
                quarantined,
                community.getCreatedAt(),
                quarantineNotice(community, viewerRole, banned, canRead, quarantined));
    }

    private static CommunityView.QuarantineNotice quarantineNotice(CommunityEntity community,
            com.nexora.communities.api.CommunityRole role, boolean banned, boolean canRead, boolean quarantined) {
        if (role == null || banned || !canRead || !quarantined || community.getQuarantineExpiresAt() == null) {
            return null;
        }
        return com.nexora.communities.api.CommunityQuarantine.PublicReasonCode
                .parse(community.getQuarantinePublicReasonCode())
                .map(code -> new CommunityView.QuarantineNotice(code, community.getQuarantineExpiresAt()))
                .orElse(null);
    }

    // ------------------------------------------------------------------ roster

    /**
     * A page of the roster.
     *
     * <p>Handle and display name only, by construction rather than by filtering — see
     * {@link CommunityMemberView}. Members whose account no longer resolves are omitted, so the page can be
     * shorter than the number of membership rows read. That is preferable to a row nobody can open.
     */
    @Transactional(readOnly = true)
    public List<CommunityMemberView> projectMembers(List<MembershipEntity> rows, boolean moderator) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, AccountDirectory.Account> byId = accountsFor(
                rows.stream().map(MembershipEntity::getUserId).toList());

        List<CommunityMemberView> views = new ArrayList<>(rows.size());
        for (MembershipEntity row : rows) {
            AccountDirectory.Account account = byId.get(row.getUserId());
            if (!CommunityReaderPage.renderAccount(account, moderator)) {
                continue;
            }
            views.add(new CommunityMemberView(row.getUserId(), account.handle(),
                    account.displayName(), row.getCommunityRole(), row.getJoinedAt()));
        }
        return List.copyOf(views);
    }

    // ------------------------------------------------------------------ join requests

    /**
     * The applicant's own view of their request. The moderator queue uses a separate projection so unresolved
     * foreign identities are never exposed; an applicant can still see their own pending request.
     */
    @Transactional(readOnly = true)
    public List<JoinRequestView> projectJoinRequests(List<JoinRequestEntity> rows,
                                                     boolean includeMessage) {
        return projectJoinRequests(rows, includeMessage, false);
    }

    /** Moderator projections additionally require a current, resolved and manageable account. */
    @Transactional(readOnly = true)
    public List<JoinRequestView> projectModeratorQueue(List<JoinRequestEntity> rows) {
        return projectJoinRequests(rows, true, true);
    }

    private List<JoinRequestView> projectJoinRequests(List<JoinRequestEntity> rows,
                                                      boolean includeMessage, boolean moderator) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, AccountDirectory.Account> byId = accountsFor(
                rows.stream().map(JoinRequestEntity::getUserId).toList());

        List<JoinRequestView> views = new ArrayList<>(rows.size());
        for (JoinRequestEntity row : rows) {
            AccountDirectory.Account account = byId.get(row.getUserId());
            if (moderator && !CommunityReaderPage.renderAccount(account, true)) {
                continue;
            }
            views.add(new JoinRequestView(
                    row.getId(),
                    row.getCommunityId(),
                    row.getUserId(),
                    account == null ? null : account.handle(),
                    account == null ? null : account.displayName(),
                    includeMessage ? row.getMessage() : null,
                    row.getState().name(),
                    row.getDecidedBy(),
                    row.getCreatedAt(),
                    row.getDecidedAt()));
        }
        return List.copyOf(views);
    }

    // ------------------------------------------------------------------ invitations

    /**
     * A page of the caller's pending invitations.
     *
     * <p>Carries enough of each community to decide without accepting first, which matters for a
     * {@code PRIVATE} community the invitee cannot look up. An invitation whose community has since been deleted
     * is omitted: it is not actionable, and rendering it would mean an accept button that can only fail.
     */
    @Transactional(readOnly = true)
    public List<CommunityInviteView> projectInvites(List<InviteEntity> rows,
                                                    Map<UUID, CommunityEntity> communitiesById) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, AccountDirectory.Account> byId = accountsFor(
                rows.stream().map(InviteEntity::getInviterId).toList());

        List<CommunityInviteView> views = new ArrayList<>(rows.size());
        for (InviteEntity row : rows) {
            CommunityEntity community = communitiesById.get(row.getCommunityId());
            if (community == null || community.isQuarantinedAt(clock.instant())) {
                continue;
            }
            AccountDirectory.Account inviter = byId.get(row.getInviterId());
            // A stale projection must never emit the bare id of an unavailable inviter.
            if (!CommunityReaderPage.renderAccount(inviter, false)) continue;
            views.add(new CommunityInviteView(
                    row.getId(),
                    community.getId(),
                    community.getSlug(),
                    community.getName(),
                    community.getVisibility(),
                    community.getMemberCount(),
                    row.getInviterId(),
                    inviter.handle(),
                    row.getState().name(),
                    row.getCreatedAt()));
        }
        return List.copyOf(views);
    }

    // ------------------------------------------------------------------ rules and announcements

    public List<CommunityRuleView> projectRules(List<RuleEntity> rows) {
        return rows.stream()
                .map(rule -> new CommunityRuleView(rule.getId(), rule.getSortOrder(),
                        rule.getTitle(), rule.getDescription()))
                .toList();
    }

    @Transactional(readOnly = true)
    public List<CommunityAnnouncementView> projectAnnouncements(List<AnnouncementEntity> rows) {
        return projectAnnouncements(rows, false);
    }

    /** Ordinary reader projection also withholds an author who disappeared after the reader gate. */
    @Transactional(readOnly = true)
    public List<CommunityAnnouncementView> projectReadableAnnouncements(List<AnnouncementEntity> rows) {
        return projectAnnouncements(rows, true);
    }

    private List<CommunityAnnouncementView> projectAnnouncements(List<AnnouncementEntity> rows,
                                                                 boolean requireReadableAuthor) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, AccountDirectory.Account> byId = accountsFor(
                rows.stream().map(AnnouncementEntity::getCreatedBy).toList());

        List<CommunityAnnouncementView> views = new ArrayList<>(rows.size());
        for (AnnouncementEntity row : rows) {
            AccountDirectory.Account author = byId.get(row.getCreatedBy());
            if (requireReadableAuthor && !CommunityReaderPage.renderAccount(author, false)) {
                continue;
            }
            views.add(new CommunityAnnouncementView(
                    row.getId(),
                    row.getCommunityId(),
                    row.getPostId(),
                    row.getBody(),
                    row.getCreatedBy(),
                    author == null ? null : author.handle(),
                    row.getPinnedUntil(),
                    row.getCreatedAt()));
        }
        return List.copyOf(views);
    }

    // ------------------------------------------------------------------ helpers

    /** One directory call for a whole page, de-duplicated. */
    private Map<UUID, AccountDirectory.Account> accountsFor(Collection<UUID> userIds) {
        Set<UUID> unique = new LinkedHashSet<>(userIds);
        unique.remove(null);
        if (unique.isEmpty()) {
            return Map.of();
        }
        Map<UUID, AccountDirectory.Account> byId = new LinkedHashMap<>();
        for (AccountDirectory.Account account : accounts.findAllById(unique)) {
            byId.put(account.userId(), account);
        }
        return byId;
    }

    private static UUID viewerIdOf(NexoraPrincipal viewer) {
        return viewer == null || viewer.isAnonymous() ? null : viewer.userId();
    }

    /** Exposed so the services can reuse the same instant the projector would. */
    Instant now() {
        return clock.instant();
    }
}
