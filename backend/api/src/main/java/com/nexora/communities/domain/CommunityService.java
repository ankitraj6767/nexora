package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityEvents;
import com.nexora.communities.api.CommunityView;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.identity.api.CurrentRoleAuthority;
import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.PageRequest;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Creating, reading, changing and closing communities.
 *
 * <p>Membership lives in {@link MembershipService}, requests in {@link JoinRequestService}, invitations in
 * {@link InviteService}. The split is by lifecycle rather than by table: this class owns the community as an
 * object, and the others own the ways somebody comes to be in one.
 *
 * <h2>Creating one makes you its first member in the same transaction</h2>
 * The community row, the owner's membership row and the member count are written together. A community that
 * exists with no members is unreachable by its own creator — there is no path back in, because every write gate
 * requires membership — so the two writes must not be separable.
 */
@Service
public class CommunityService {

    private static final Logger log = LoggerFactory.getLogger(CommunityService.class);

    /**
     * How many live communities one account may own.
     *
     * <p>Not a technical limit. Creating communities is how a spammer manufactures a plausible surface to invite
     * people into, and the daily rate limit only slows that down rather than bounding the total. A person who
     * genuinely needs more than this is a case for support, not for a higher constant.
     */
    public static final int MAX_OWNED_PER_ACCOUNT = 20;

    /** Discovery and search page ceiling, independent of the caller's requested limit. */
    private static final int DISCOVERY_PAGE_MAX = 50;

    private static final String ENDPOINT_DISCOVERY = "communities.discover";
    private static final String ENDPOINT_MINE = "communities.mine";

    private final CommunityRepository communities;
    private final MembershipRepository memberships;
    private final CommunityAuthority authority;
    private final CommunityProjector projector;
    private final CommunityModerationLog moderationLog;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final java.time.Clock clock;
    private final CurrentRoleAuthority currentRoles;

    public CommunityService(CommunityRepository communities,
                            MembershipRepository memberships,
                            CommunityAuthority authority,
                            CommunityProjector projector,
                            CommunityModerationLog moderationLog,
                            RateLimiter rateLimiter,
                            DomainEventPublisher events,
                            SignedCursor cursors,
                            NexoraProperties properties,
                            java.time.Clock clock,
                            CurrentRoleAuthority currentRoles) {
        this.communities = communities;
        this.memberships = memberships;
        this.authority = authority;
        this.projector = projector;
        this.moderationLog = moderationLog;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.clock = clock;
        this.currentRoles = currentRoles;
    }

    // ------------------------------------------------------------------ create

    /**
     * Creates a community and makes the caller its owner.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a bad slug or name, {@code SLUG_TAKEN} when the
     *         address is in use — including by a closed community, whose slug is never released — and
     *         {@code CONFLICT} when the caller is at {@link #MAX_OWNED_PER_ACCOUNT}
     */
    @Transactional
    public CommunityView create(NexoraPrincipal actor, CreateCommand command) {
        UUID ownerId = actor.userId();
        String slug = CommunityEntity.normaliseSlug(command.slug());
        String name = command.name() == null ? "" : command.name().trim();

        validateSlug(slug);
        validateName(name);
        validateDescription(command.description());

        communities.lockCreationOwner(ownerId);
        if (communities.countOwnedBy(ownerId) >= MAX_OWNED_PER_ACCOUNT) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.COMMUNITY_CREATE, RateLimiter.userKey(ownerId));

        // Read-then-write for a clean field error, with the unique constraint as the actual guarantee. The read
        // deliberately includes soft-deleted rows: a closed community keeps its slug, because releasing it would
        // let somebody claim the address of a community people already hold links to.
        if (communities.findBySlug(slug).isPresent()) {
            throw NexoraException.conflict(ErrorCode.SLUG_TAKEN);
        }

        Instant now = clock.instant();
        CommunityEntity community = CommunityEntity.create(
                Uuid7.generate(), slug, name, trimToNull(command.description()),
                command.visibility() == null ? CommunityVisibility.PUBLIC : command.visibility(),
                trimToNull(command.category()), ownerId,
                command.approvalRequired(), command.postApprovalRequired(),
                command.memberInviteEnabled(), now);

        try {
            communities.saveAndFlush(community);
        } catch (DataIntegrityViolationException e) {
            // Somebody took the slug between the read and the write. Flushed here rather than at commit so the
            // violation surfaces as a field error the user can act on instead of a 500.
            log.debug("Community slug {} lost a creation race", slug);
            throw NexoraException.conflict(ErrorCode.SLUG_TAKEN);
        }

        // Same transaction. A community with no members cannot be administered by anybody, including its creator.
        memberships.save(MembershipEntity.owner(community.getId(), ownerId, now));

        events.publish(new CommunityEvents.CommunityCreated(
                Uuid7.generate(), community.getId(), ownerId,
                community.getVisibility().name(), now));
        events.publish(new CommunityEvents.MemberJoined(
                Uuid7.generate(), community.getId(), ownerId,
                CommunityEvents.MemberJoined.Via.FOUNDED.name(), now));

        log.info("Community {} ({}) created by {} as {}", community.getId(), slug, ownerId,
                community.getVisibility());

        return projector.project(actor,
                new CommunityAuthority.Resolved(community,
                        MembershipEntity.owner(community.getId(), ownerId, now)));
    }

    // ------------------------------------------------------------------ read

    @Transactional(readOnly = true)
    public CommunityView get(NexoraPrincipal actor, UUID communityId) {
        return projector.project(actor, authority.resolve(actor, communityId));
    }

    /** By slug, the form that appears in a shared link. */
    @Transactional(readOnly = true)
    public CommunityView getBySlug(NexoraPrincipal actor, String slug) {
        return projector.project(actor, authority.resolveBySlug(actor, slug));
    }

    /**
     * Discovery: the largest public and restricted communities, optionally in one category.
     *
     * <p>Ordered by member count rather than by recency, which is a deliberate product choice with a real cost.
     * Size is the signal a newcomer can actually use, and a recency ordering would put every community created
     * this morning ahead of every established one. The cost is that it entrenches the biggest — which is a
     * ranking problem for the recommendation work, not something to fix by shuffling the list here.
     *
     * <p>Quarantined and private communities never appear. That is enforced in the query rather than by
     * filtering the result, so a page cannot be silently short because the gate removed rows after the limit was
     * applied.
     */
    @Transactional(readOnly = true)
    public Page<CommunityView> discover(NexoraPrincipal actor, String category, Integer limit,
                                        String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        UUID viewerId = actor == null || actor.isAnonymous() ? null : actor.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_DISCOVERY, category);

        Integer afterCount = null;
        UUID afterId = null;
        var decoded = cursors.decode(cursor, viewerId, ENDPOINT_DISCOVERY, filterHash);
        if (decoded.isPresent()) {
            afterCount = (int) decoded.get().sortKeyAsDouble();
            afterId = decoded.get().lastId();
        }

        List<CommunityEntity> rows = communities.findDiscoverable(
                trimToNull(category), afterCount, afterId, clock.instant(), Limit.of(size + 1));

        return pageOf(actor, rows, size, ENDPOINT_DISCOVERY, filterHash, viewerId);
    }

    /**
     * Search by name and description, plus a slug-prefix pass.
     *
     * <p>Two queries merged in memory rather than one {@code OR}: a trigram predicate and a tsvector predicate
     * cannot both use their index in a single statement, so the planner would pick one and sequentially scan for
     * the other. Merged in insertion order with the full-text hits first, because somebody who typed words
     * wanted words.
     *
     * <p>Not paginated. Search is a jumping-off point rather than a list to walk, and an unpaginated bounded
     * result is honest about that — a cursor here would imply a stable ordering that a relevance score does not
     * have.
     */
    @Transactional(readOnly = true)
    public List<CommunityView> search(NexoraPrincipal actor, String query, Integer limit) {
        String cleaned = query == null ? "" : query.trim();
        if (cleaned.length() < 2) {
            // One character matches most of the table and is never a real query. Refusing beats returning a
            // page that looks like a result set.
            return List.of();
        }
        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, DISCOVERY_PAGE_MAX);

        rateLimiter.consumeOrThrow(RateLimitPolicy.SEARCH, rateKey(actor));

        Instant now = clock.instant();
        List<CommunityEntity> merged = new ArrayList<>(communities.search(cleaned, now, size));
        java.util.Set<UUID> seen = new java.util.HashSet<>();
        merged.forEach(row -> seen.add(row.getId()));
        for (CommunityEntity row : communities.findBySlugPrefix(
                cleaned.toLowerCase(Locale.ROOT), now, size)) {
            if (merged.size() >= size) {
                break;
            }
            if (seen.add(row.getId())) {
                merged.add(row);
            }
        }
        return projector.projectAll(actor, merged);
    }

    /** The caller's own live communities, exact newest membership keyset. */
    @Transactional
    public Page<CommunityView> mine(NexoraPrincipal actor, Integer limit, String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        UUID viewerId = actor.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_MINE);

        // Use the primary transaction for the caller's current membership. The V1059 partial index
        // already serves this order; no global community scan or inferred membership count is needed.
        var decoded = cursors.decode(cursor, viewerId, ENDPOINT_MINE, filterHash);
        var fetched = decoded.isEmpty()
                ? memberships.findOwnMineFirst(viewerId, Limit.of(size + 1))
                : memberships.findOwnMineAfter(viewerId, CursorKeys.instant(decoded.get().sortKey()),
                        decoded.get().lastId(), Limit.of(size + 1));
        boolean more = fetched.size() > size;
        var rows = more ? fetched.subList(0, size) : fetched;
        if (rows.isEmpty()) return Page.empty();

        List<UUID> ids = rows.stream().map(MembershipRepository.OwnMineRow::getCommunityId).toList();
        Map<UUID, CommunityEntity> byId = communities.findAllActiveByIdIn(ids).stream()
                .collect(Collectors.toMap(CommunityEntity::getId, Function.identity()));
        List<CommunityEntity> ordered = ids.stream().map(byId::get).filter(java.util.Objects::nonNull).toList();
        var items = projector.projectAll(actor, ordered);

        // A current leave/rejoin, role change or closure between reads must not create a cursor
        // for a row that is no longer in this caller's own current list.
        Map<UUID, MembershipRepository.OwnMineRow> current = memberships.findOwnMineCurrentIn(viewerId, ids)
                .stream().collect(Collectors.toMap(MembershipRepository.OwnMineRow::getCommunityId, Function.identity()));
        if (items.size() != rows.size() || current.size() != rows.size()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        for (int i = 0; i < rows.size(); i++) {
            var row = rows.get(i);
            var item = items.get(i);
            var latest = current.get(row.getCommunityId());
            if (latest == null || !row.getJoinedAt().equals(latest.getJoinedAt())
                    || !row.getRole().equals(latest.getRole()) || !item.id().equals(row.getCommunityId())
                    || item.viewerRole() == null || !item.viewerRole().name().equals(latest.getRole())) {
                throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
            }
        }
        String next = null;
        if (more) {
            var last = rows.getLast();
            next = cursors.encode(new Cursor(last.getJoinedAt().toString(), last.getCommunityId(), viewerId,
                    ENDPOINT_MINE, filterHash, clock.instant()));
        }
        return Page.of(items, next);
    }

    // ------------------------------------------------------------------ update

    /**
     * Changes a community's presentation and settings. Owner only.
     *
     * <p>Every field is optional and null means "leave it". A PATCH that treated null as "clear it" would let a
     * client wipe a description by sending a form it did not populate, which is the single most common way a
     * partial-update endpoint destroys data.
     *
     * <p>The slug is deliberately <b>not</b> updatable. Changing it breaks every link anybody has shared, and the
     * old address would either 404 or — worse — become claimable by somebody else. A community that needs a
     * different name changes its name.
     */
    @Transactional
    public CommunityView update(NexoraPrincipal actor, UUID communityId, UpdateCommand command) {
        CommunityAuthority.Resolved resolved = authority.requireOwner(actor, communityId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId());
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireCurrentOwnerForMutation(resolved, false);
        CommunityEntity community = resolved.community();

        if (command.name() != null) {
            String name = command.name().trim();
            validateName(name);
            community.rename(name);
        }
        if (command.description() != null) {
            validateDescription(command.description());
            community.describe(trimToNull(command.description()));
        }
        if (command.category() != null) {
            community.categorise(trimToNull(command.category()));
        }
        if (command.visibility() != null) {
            community.changeVisibility(command.visibility());
        }
        if (command.approvalRequired() != null) {
            if (!command.approvalRequired() && community.getVisibility() == CommunityVisibility.PRIVATE) {
                // Refuse rather than silently ignore. A setting that reports success and does not apply is
                // worse than one that says no: the owner believes the door is open and never checks.
                throw NexoraException.validation("approvalRequired", "NOT_PERMITTED",
                        "A private community always reviews join requests.");
            }
            community.setApprovalRequired(command.approvalRequired());
        }
        if (command.postApprovalRequired() != null) {
            community.setPostApprovalRequired(command.postApprovalRequired());
        }
        if (command.memberInviteEnabled() != null) {
            community.setMemberInviteEnabled(command.memberInviteEnabled());
        }
        if (command.avatarMediaId() != null) {
            community.setAvatarMediaId(command.avatarMediaId());
        }
        if (command.coverMediaId() != null) {
            community.setCoverMediaId(command.coverMediaId());
        }

        communities.save(community);
        moderationLog.record(communityId, actor.userId(),
                ModerationLogEntity.Action.SETTINGS_UPDATED,
                ModerationLogEntity.TargetType.COMMUNITY, communityId, null);

        log.info("Community {} updated by owner {}", communityId, actor.userId());
        return projector.project(actor, resolved);
    }

    /**
     * Hands a community to another member. Owner only.
     *
     * <p>The new owner must already be an active member, which is not a formality: transferring to somebody
     * outside the community would hand administrative control to an account that has not agreed to be there and
     * that the members have never seen. The outgoing owner stays as a moderator rather than being demoted to
     * member — they built it, and a community that loses its founder's moderation authority in the same action
     * that changes its owner is a community with a sudden gap.
     */
    @Transactional
    public CommunityView transferOwnership(NexoraPrincipal actor, UUID communityId, UUID newOwnerId) {
        CommunityAuthority.Resolved resolved = authority.requireOwner(actor, communityId);
        if (newOwnerId == null || newOwnerId.equals(actor.userId())) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }

        MembershipEntity heir = memberships.findActive(communityId, newOwnerId)
                .orElseThrow(() -> NexoraException.validation("newOwnerId", "NOT_A_MEMBER",
                        "Only a member of the community can become its owner."));

        var locked = authority.lockMembershipsForMutation(communityId, actor.userId(), newOwnerId);
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireUnchangedMembership(heir, locked);
        // Quarantine is applied to a specific owner/decision. Do not hand it to a different person during
        // the active decision; expiry is checked at the same row lock, not from the initial read.
        authority.requireCurrentOwnerForMutation(resolved, true);
        // A local membership alone does not prove the account can administer the community. Keep the
        // target's current primary ACTIVE proof through commit without requiring a professional role.
        if (!currentRoles.lockCurrentActiveAccount(newOwnerId)) {
            throw NexoraException.validation("newOwnerId", "OWNER_NOT_ELIGIBLE",
                    "Choose an eligible active community member.");
        }

        heir.assignRole(com.nexora.communities.api.CommunityRole.OWNER);
        memberships.save(heir);

        resolved.membership().assignRole(com.nexora.communities.api.CommunityRole.MODERATOR);
        memberships.save(resolved.membership());

        resolved.community().transferOwnership(newOwnerId);
        communities.save(resolved.community());

        moderationLog.record(communityId, actor.userId(),
                ModerationLogEntity.Action.OWNERSHIP_TRANSFERRED,
                ModerationLogEntity.TargetType.MEMBER, newOwnerId, null);

        log.info("Community {} ownership transferred from {} to {}", communityId, actor.userId(),
                newOwnerId);
        return projector.project(actor, authority.resolve(actor, communityId));
    }

    /**
     * Closes a community. Owner only.
     *
     * <p>Soft delete, and the slug is not released. The moderation log and any reports filed against the
     * community's content have to survive the appeal window ({@code MODERATION_SYSTEM.md} §7.1), and a hard
     * delete would cascade them away — so the row stays and every read path filters it.
     *
     * <p>Membership rows are left as they are. Nothing can reach them: every gate resolves the community first
     * and a deleted community is a {@code 404}. Deleting them would be a large write on the closing path for no
     * behavioural difference, and it would destroy the record of who was in a community whose content is still
     * inside an appeal window.
     */
    @Transactional
    public void close(NexoraPrincipal actor, UUID communityId) {
        CommunityAuthority.Resolved resolved = authority.requireOwner(actor, communityId);
        var locked = authority.lockMembershipsForMutation(communityId, actor.userId());
        authority.requireUnchangedMembership(resolved.membership(), locked);
        authority.requireCurrentOwnerForMutation(resolved, false);
        resolved.community().softDelete(clock.instant());
        communities.save(resolved.community());
        log.info("Community {} closed by owner {}", communityId, actor.userId());
    }

    // ------------------------------------------------------------------ helpers

    private Page<CommunityView> pageOf(NexoraPrincipal actor, List<CommunityEntity> rows, int size,
                                       String endpointId, String filterHash, UUID viewerId) {
        boolean hasMore = rows.size() > size;
        List<CommunityEntity> page = hasMore ? rows.subList(0, size) : rows;

        String nextCursor = null;
        if (hasMore) {
            CommunityEntity last = page.get(page.size() - 1);
            nextCursor = cursors.encode(Cursor.ofScore(last.getMemberCount(), last.getId(),
                    viewerId, endpointId, filterHash, clock.instant()));
        }
        return Page.of(projector.projectAll(actor, page), nextCursor);
    }

    private static void validateSlug(String slug) {
        if (slug.isBlank()) {
            throw NexoraException.validation("slug", "REQUIRED", "Choose an address for the community.");
        }
        if (!CommunityEntity.SLUG_PATTERN.matcher(slug).matches()) {
            // Rejected rather than repaired. Silently rewriting somebody's chosen address means the community
            // ends up at a URL they did not pick and cannot predict.
            throw NexoraException.validation("slug", "INVALID",
                    "Use 3 to 60 characters: lowercase letters, numbers, hyphens and underscores, "
                            + "starting and ending with a letter or number.");
        }
    }

    private static void validateName(String name) {
        if (name.isBlank()) {
            throw NexoraException.validation("name", "REQUIRED", "Give the community a name.");
        }
        if (name.length() > CommunityEntity.NAME_MAX) {
            throw NexoraException.validation("name", "TOO_LONG",
                    "Names can be up to %d characters.".formatted(CommunityEntity.NAME_MAX));
        }
    }

    private static void validateDescription(String description) {
        if (description != null && description.length() > CommunityEntity.DESCRIPTION_MAX) {
            throw NexoraException.validation("description", "TOO_LONG",
                    "Descriptions can be up to %d characters.".formatted(
                            CommunityEntity.DESCRIPTION_MAX));
        }
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    /**
     * The search-budget key, matching {@code SearchService.consumeBudget}.
     *
     * <p>One shared anonymous bucket rather than a per-IP one, which is the same choice {@code search} makes.
     * {@link RateLimitPolicy#SEARCH} fails open, so the worst case of the shared bucket is that anonymous
     * community search is throttled as a whole — and community search is a far smaller scraping surface than
     * people search, which already sets the precedent.
     */
    private static String rateKey(NexoraPrincipal actor) {
        return actor == null || actor.isAnonymous()
                ? RateLimiter.accountKey("anonymous")
                : RateLimiter.userKey(actor.userId());
    }

    // ------------------------------------------------------------------ commands

    /**
     * @param visibility defaults to {@link CommunityVisibility#PUBLIC} when absent
     */
    public record CreateCommand(
            String slug,
            String name,
            String description,
            CommunityVisibility visibility,
            String category,
            boolean approvalRequired,
            boolean postApprovalRequired,
            boolean memberInviteEnabled
    ) {
    }

    /** Every field optional; null means "leave it alone", never "clear it". */
    public record UpdateCommand(
            String name,
            String description,
            String category,
            CommunityVisibility visibility,
            Boolean approvalRequired,
            Boolean postApprovalRequired,
            Boolean memberInviteEnabled,
            UUID avatarMediaId,
            UUID coverMediaId
    ) {
    }
}
