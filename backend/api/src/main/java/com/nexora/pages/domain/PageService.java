package com.nexora.pages.domain;

import com.nexora.identity.api.CurrentRoleAuthority;
import com.nexora.platform.security.Role;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageAccess;
import com.nexora.pages.api.PageEvents;
import com.nexora.pages.api.PageMemberView;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.api.PageView;
import com.nexora.pages.infrastructure.OwnPageEdge;
import com.nexora.pages.infrastructure.PageFollowerRepository;
import com.nexora.pages.infrastructure.PageRepository;
import com.nexora.pages.infrastructure.PageRoleRepository;
import com.nexora.pages.infrastructure.VerificationRequestRepository;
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
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Creating, reading, publishing and administering pages, plus roles, followers and verification.
 *
 * <h2>Creating a page makes you its admin, in the same transaction</h2>
 * The page row and the founder's role row are written together. A page that exists with no admin is unreachable
 * by its own creator — every write gate requires a role — so the two writes must not be separable. Same invariant
 * {@code CommunityService.create} maintains, and for the same reason.
 *
 * <h2>The last admin cannot be removed or demoted</h2>
 * Enforced in {@link #assignRole} and {@link #removeRole}. A page with editors and no admin cannot change its own
 * roles, cannot be deleted and cannot request verification: it is permanently stuck, and the only remedy is a
 * support ticket. Refusing the action that would cause it is far cheaper than the recovery path.
 */
@Service
public class PageService implements PageAccess {

    private static final Logger log = LoggerFactory.getLogger(PageService.class);

    /**
     * How many live pages one account may own.
     *
     * <p>Not a technical limit. Creating pages is how somebody manufactures a plausible commercial surface to
     * message people from, and a daily rate limit slows that without bounding the total. An account that
     * genuinely needs more is a support case, not a higher constant.
     */
    public static final int MAX_OWNED_PER_ACCOUNT = 20;

    /** Role holders on one page. Beyond this the roster stops being administrable. */
    public static final int MAX_ROLE_HOLDERS = 50;

    /** Discovery and search page ceiling, independent of the caller's requested limit. */
    private static final int DISCOVERY_PAGE_MAX = 50;

    /** Role holders notified about one follow. Bounds a fan-out inside one drain pass. */
    private static final int MAX_FOLLOW_NOTIFY = 10;

    private static final String ENDPOINT_DISCOVERY = "pages.discover";
    private static final String ENDPOINT_MINE = "pages.mine";
    private static final String ENDPOINT_FOLLOWING = "pages.following";

    private final PageRepository pages;
    private final PageRoleRepository roles;
    private final PageFollowerRepository followers;
    private final VerificationRequestRepository verifications;
    private final PageAuthority authority;
    private final PageProjector projector;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final SignedCursor cursors;
    private final NexoraProperties.Limits limits;
    private final ObjectMapper json;
    private final java.time.Clock clock;
    private final CurrentRoleAuthority currentRoles;

    public PageService(PageRepository pages,
                       PageRoleRepository roles,
                       PageFollowerRepository followers,
                       VerificationRequestRepository verifications,
                       PageAuthority authority,
                       PageProjector projector,
                       RateLimiter rateLimiter,
                       DomainEventPublisher events,
                       SignedCursor cursors,
                       NexoraProperties properties,
                       ObjectMapper json,
                       java.time.Clock clock,
                       CurrentRoleAuthority currentRoles) {
        this.pages = pages;
        this.roles = roles;
        this.followers = followers;
        this.verifications = verifications;
        this.authority = authority;
        this.projector = projector;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.cursors = cursors;
        this.limits = properties.limits();
        this.json = json;
        this.clock = clock;
        this.currentRoles = currentRoles;
    }

    // ------------------------------------------------------------------ create

    /**
     * Creates a page in {@code DRAFT} and makes the caller its admin.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a bad slug, name or category,
     *         {@code SLUG_TAKEN} when the address is in use — including by a deleted page, whose slug is never
     *         released — and {@code CONFLICT} at {@link #MAX_OWNED_PER_ACCOUNT}
     */
    @Transactional
    public PageView create(NexoraPrincipal actor, CreateCommand command) {
        UUID ownerId = actor.userId();
        String slug = PageEntity.normaliseSlug(command.slug());
        String name = command.name() == null ? "" : command.name().trim();
        String category = command.category() == null ? "" : command.category().trim();

        if (!PageEntity.isValidSlug(slug)) {
            throw NexoraException.validation("slug", "INVALID",
                    "A page address is 3–60 characters of lower-case letters, numbers, hyphens and "
                            + "underscores, starting and ending with a letter or number.");
        }
        if (name.isEmpty() || name.length() > PageEntity.NAME_MAX) {
            throw NexoraException.validation("name", "INVALID",
                    "A page name is 1–%d characters.".formatted(PageEntity.NAME_MAX));
        }
        if (category.isEmpty() || category.length() > PageEntity.CATEGORY_MAX) {
            throw NexoraException.validation("category", "REQUIRED",
                    "Choose a category so people can find the page.");
        }
        if (command.description() != null && command.description().length() > PageEntity.DESCRIPTION_MAX) {
            throw NexoraException.validation("description", "TOO_LONG",
                    "A description is at most %d characters.".formatted(PageEntity.DESCRIPTION_MAX));
        }
        pages.lockCreationOwner(ownerId);
        if (pages.countOwnedBy(ownerId) >= MAX_OWNED_PER_ACCOUNT) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.PAGE_CREATE, RateLimiter.userKey(ownerId));

        // Read-then-write for a clean field error, with the unique constraint as the actual guarantee. The read
        // deliberately includes soft-deleted rows: a deleted page keeps its slug, because releasing it would let
        // somebody claim the address of a brand people already hold links to.
        if (pages.findBySlug(slug).isPresent()) {
            throw NexoraException.conflict(ErrorCode.SLUG_TAKEN);
        }

        Instant now = clock.instant();
        PageEntity page = PageEntity.create(Uuid7.generate(), slug, name, category,
                trimToNull(command.description()), ownerId, now);
        try {
            pages.saveAndFlush(page);
        } catch (DataIntegrityViolationException e) {
            // Somebody took the slug between the read and the write. Flushed here rather than at commit so the
            // violation surfaces as a field error the user can act on instead of a 500.
            log.debug("Page slug {} lost a creation race", slug);
            throw NexoraException.conflict(ErrorCode.SLUG_TAKEN);
        }

        // Same transaction. A page with no admin cannot be administered by anybody, including its creator.
        roles.save(PageRoleEntity.founder(page.getId(), ownerId, now));

        log.info("Page {} ({}) created by {} as DRAFT", page.getId(), slug, ownerId);
        return projector.project(actor, new PageAuthority.Resolved(page, PageRole.ADMIN));
    }

    // ------------------------------------------------------------------ read

    @Transactional(readOnly = true)
    public PageView get(NexoraPrincipal viewer, UUID pageId) {
        return projector.project(viewer, authority.resolve(viewer, pageId));
    }

    @Transactional(readOnly = true)
    public PageView getBySlug(NexoraPrincipal viewer, String slug) {
        return projector.project(viewer, authority.resolveBySlug(viewer, slug));
    }

    /**
     * Discovery: the most-followed published pages, optionally in one category.
     *
     * <p>Ordered by follower count for the reason recorded on {@code PageRepository}: size is the signal a
     * newcomer can use. Drafts are excluded in the query rather than filtered from the result, so a page cannot
     * come back silently short because the gate removed rows after the limit was applied.
     */
    @Transactional(readOnly = true)
    public Page<PageView> discover(NexoraPrincipal viewer, String category, Integer limit, String cursor) {
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        String filterHash = SignedCursor.filterHash(ENDPOINT_DISCOVERY, category);

        Integer afterCount = null;
        UUID afterId = null;
        Optional<Cursor> decoded = cursors.decode(cursor, viewerId, ENDPOINT_DISCOVERY, filterHash);
        if (decoded.isPresent()) {
            afterCount = (int) decoded.get().sortKeyAsDouble();
            afterId = decoded.get().lastId();
        }

        List<PageEntity> rows = pages.findDiscoverable(trimToNull(category), afterCount, afterId,
                Limit.of(size + 1));
        boolean more = rows.size() > size;
        List<PageEntity> window = more ? rows.subList(0, size) : rows;

        List<PageView> items = projector.projectAll(viewer, window);
        if (!more || window.isEmpty()) {
            return Page.last(items);
        }
        PageEntity last = window.getLast();
        return Page.of(items, cursors.encode(Cursor.ofScore(last.getFollowerCount(), last.getId(),
                viewerId, ENDPOINT_DISCOVERY, filterHash, clock.instant())));
    }

    /**
     * Search over name, description and slug prefix.
     *
     * <p>Two queries merged in memory rather than one {@code OR}: a trigram predicate and a tsvector predicate
     * cannot both use their index in a single statement, so the planner would pick one and sequentially scan for
     * the other. Full-text hits come first, because somebody who typed words wanted words.
     *
     * <p>Not paginated. Search is a jumping-off point, and a cursor would imply a stable ordering that a relevance
     * score does not have.
     */
    @Transactional(readOnly = true)
    public List<PageView> search(NexoraPrincipal viewer, String query, Integer limit) {
        String cleaned = query == null ? "" : query.trim();
        if (cleaned.length() < 2) {
            return List.of();
        }
        int size = Math.min(limit == null || limit <= 0 ? 20 : limit, DISCOVERY_PAGE_MAX);
        rateLimiter.consumeOrThrow(RateLimitPolicy.SEARCH, rateKey(viewer));

        List<PageEntity> merged = new ArrayList<>(pages.search(cleaned, size));
        Set<UUID> seen = new HashSet<>();
        merged.forEach(row -> seen.add(row.getId()));
        for (PageEntity row : pages.findBySlugPrefix(cleaned.toLowerCase(Locale.ROOT), size)) {
            if (merged.size() >= size) {
                break;
            }
            if (seen.add(row.getId())) {
                merged.add(row);
            }
        }
        return projector.projectAll(viewer, merged);
    }

    /** Pages the caller holds a role on, newest membership first. Includes drafts. */
    @Transactional(readOnly = true)
    public Page<PageView> mine(NexoraPrincipal actor, Integer limit, String cursor) {
        UUID viewerId = actor.userId();
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        return ownMembershipPage(actor, size, cursor, ENDPOINT_MINE,
                (after, fetch) -> after == null ? roles.findOwnPageFirst(viewerId, fetch)
                        : roles.findOwnPageAfter(viewerId, after.at(), after.id(), fetch),
                view -> view.viewerRole() != null);
    }

    /** Pages the caller follows, newest membership first. */
    @Transactional(readOnly = true)
    public Page<PageView> following(NexoraPrincipal actor, Integer limit, String cursor) {
        UUID viewerId = actor.userId();
        PageRequest request = PageRequest.of(limit, cursor, limits);
        int size = Math.min(request.limit(), DISCOVERY_PAGE_MAX);
        return ownMembershipPage(actor, size, cursor, ENDPOINT_FOLLOWING,
                (after, fetch) -> after == null ? followers.findOwnPageFirst(viewerId, fetch)
                        : followers.findOwnPageAfter(viewerId, after.at(), after.id(), fetch),
                PageView::viewerFollows);
    }

    private static final int OWN_PAGE_SCAN_MAX = 500;
    private static final int OWN_PAGE_SCAN_BATCH = 50;

    private record MembershipBoundary(Instant at, UUID id) {
    }

    private record MembershipView(PageView view, MembershipBoundary boundary) {
    }

    /** Read ordered own edges, then recheck the current projected role/follow and ordinary page visibility. */
    private Page<PageView> ownMembershipPage(NexoraPrincipal actor, int size, String cursor, String endpoint,
            java.util.function.BiFunction<MembershipBoundary, Limit, List<OwnPageEdge>> fetch,
            java.util.function.Predicate<PageView> belongs) {
        UUID viewerId = actor.userId();
        String filter = SignedCursor.filterHash(endpoint, "v2");
        MembershipBoundary after = cursors.decode(cursor, viewerId, endpoint, filter)
                .map(c -> new MembershipBoundary(CursorKeys.instant(c.sortKey()), c.lastId())).orElse(null);
        List<MembershipView> visible = new ArrayList<>(size + 1);
        int scanned = 0;
        while (scanned < OWN_PAGE_SCAN_MAX) {
            int take = Math.min(OWN_PAGE_SCAN_BATCH, OWN_PAGE_SCAN_MAX - scanned);
            List<OwnPageEdge> fetched = fetch.apply(after, Limit.of(take + 1));
            boolean more = fetched.size() > take;
            List<OwnPageEdge> window = more ? fetched.subList(0, take) : fetched;
            if (window.isEmpty()) {
                return Page.last(visible.stream().map(MembershipView::view).toList());
            }
            List<UUID> pageIds = window.stream().map(OwnPageEdge::getPageId).toList();
            Map<UUID, PageView> projected = new LinkedHashMap<>();
            projector.projectAll(actor, pages.findAllLiveByIdIn(pageIds))
                    .forEach(view -> projected.put(view.id(), view));
            // IN queries are unordered. Restore the owner's edge order, not the page's creation order.
            for (OwnPageEdge edge : window) {
                PageView view = projected.get(edge.getPageId());
                if (view != null && belongs.test(view)) {
                    visible.add(new MembershipView(view,
                            new MembershipBoundary(edge.getCreatedAt(), edge.getPageId())));
                    if (visible.size() > size) {
                        return ownMembershipContinuation(visible.subList(0, size), viewerId, endpoint, filter);
                    }
                }
            }
            if (!more) {
                return Page.last(visible.stream().map(MembershipView::view).toList());
            }
            OwnPageEdge last = window.getLast();
            after = new MembershipBoundary(last.getCreatedAt(), last.getPageId());
            scanned += window.size();
        }
        if (visible.isEmpty()) {
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        return ownMembershipContinuation(visible, viewerId, endpoint, filter);
    }

    private Page<PageView> ownMembershipContinuation(List<MembershipView> visible, UUID viewerId,
                                                      String endpoint, String filter) {
        MembershipBoundary last = visible.getLast().boundary();
        return Page.of(visible.stream().map(MembershipView::view).toList(), cursors.encode(
                new Cursor(last.at().toString(), last.id(), viewerId, endpoint, filter, clock.instant())));
    }

    /** The role roster. Role holders only. */
    @Transactional(readOnly = true)
    public List<PageMemberView> roster(NexoraPrincipal actor, UUID pageId) {
        PageAuthority.Resolved resolved = authority.require(actor, pageId, PageRole.ANALYST);
        return projector.projectRoster(actor,
                roles.findRoster(resolved.page().getId(), Limit.of(MAX_ROLE_HOLDERS)));
    }

    // ------------------------------------------------------------------ update

    /**
     * Changes presentation, contact details and the call to action. Admin only.
     *
     * <p>Every field is optional and null means "leave it". A PATCH that treated null as "clear it" would let a
     * client wipe a description by sending a form it did not populate, which is the most common way a
     * partial-update endpoint destroys data. Clearing is expressed by sending an empty string, which
     * {@link #trimToNull} turns into a null — so it is possible and it is deliberate.
     *
     * <p>The slug is deliberately absent: changing it breaks every shared link and the old address would become
     * claimable.
     */
    @Transactional
    public PageView update(NexoraPrincipal actor, UUID pageId, UpdateCommand command) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();

        if (command.name() != null) {
            String name = command.name().trim();
            if (name.isEmpty() || name.length() > PageEntity.NAME_MAX) {
                throw NexoraException.validation("name", "INVALID",
                        "A page name is 1–%d characters.".formatted(PageEntity.NAME_MAX));
            }
            page.rename(name);
        }
        if (command.description() != null) {
            if (command.description().length() > PageEntity.DESCRIPTION_MAX) {
                throw NexoraException.validation("description", "TOO_LONG",
                        "A description is at most %d characters.".formatted(PageEntity.DESCRIPTION_MAX));
            }
            page.describe(trimToNull(command.description()));
        }
        if (command.category() != null) {
            String category = command.category().trim();
            if (category.isEmpty() || category.length() > PageEntity.CATEGORY_MAX) {
                throw NexoraException.validation("category", "REQUIRED",
                        "A page needs a category.");
            }
            page.categorise(category);
        }
        // Contact details and links are rendered to every visitor as tappable targets, so each is shape-checked
        // before it is stored. See PageContactRules for why each rule exists.
        if (command.contactEmail() != null) {
            String email = trimToNull(command.contactEmail());
            if (email != null && !PageContactRules.isValidEmail(email)) {
                throw NexoraException.validation("contactEmail", "INVALID",
                        "Enter an email address like name@example.com.");
            }
            page.setContactEmail(email);
        }
        if (command.contactPhone() != null) {
            String phone = trimToNull(command.contactPhone());
            if (phone != null && !PageContactRules.isValidPhone(phone)) {
                throw NexoraException.validation("contactPhone", "INVALID",
                        "Enter a phone number with its country code, like +91 98765 43210.");
            }
            page.setContactPhone(phone);
        }
        if (command.contactAddress() != null) {
            String address = trimToNull(command.contactAddress());
            if (address != null && address.length() > PageContactRules.ADDRESS_MAX) {
                throw NexoraException.validation("contactAddress", "TOO_LONG",
                        "An address is at most %d characters.".formatted(PageContactRules.ADDRESS_MAX));
            }
            page.setContactAddress(address);
        }
        if (command.websiteUrl() != null) {
            String website = trimToNull(command.websiteUrl());
            if (website != null) {
                website = PageContactRules.websiteUrl(website).orElseThrow(() ->
                        NexoraException.validation("websiteUrl", "INVALID_URL",
                                "Enter the full address, starting with https://."));
            }
            page.setWebsiteUrl(website);
        }
        if (command.avatarMediaId() != null) {
            page.setAvatarMediaId(command.avatarMediaId());
        }
        if (command.coverMediaId() != null) {
            page.setCoverMediaId(command.coverMediaId());
        }
        if (command.ctaType() != null) {
            applyCallToAction(page, command.ctaType(), command.ctaUrl());
        } else if (("CALL".equals(page.getCtaType()) && command.contactPhone() != null)
                || ("EMAIL".equals(page.getCtaType()) && command.contactEmail() != null)) {
            // A sparse contact edit keeps the current CTA. Validate the merged state while holding
            // the same page lock, rather than silently clearing a selection another admin may have made.
            requireCtaContact(page, page.getCtaType());
        }

        pages.save(page);
        log.info("Page {} updated by admin {}", pageId, actor.userId());
        return projector.project(actor, resolved);
    }

    /**
     * Sets or clears the call to action.
     *
     * <p>An empty {@code ctaType} clears it. A type that needs a url and has none is refused rather than stored,
     * because the alternative is a button that renders and goes nowhere — a fake affordance, which brief §69
     * rules out explicitly.
     */
    private void applyCallToAction(PageEntity page, String ctaType, String ctaUrl) {
        String type = ctaType.trim();
        if (type.isEmpty()) {
            page.setCallToAction(null, null);
            return;
        }
        if (!PageEntity.isValidCallToAction(type)) {
            throw NexoraException.validation("ctaType", "UNSUPPORTED",
                    "That button type isn't available.");
        }
        PageEntity.CallToAction cta = PageEntity.CallToAction.valueOf(type);
        String url = trimToNull(ctaUrl);
        if (cta.needsUrl() && url == null) {
            throw NexoraException.validation("ctaUrl", "REQUIRED",
                    "That button needs a link, or nobody can use it.");
        }
        if (cta.needsUrl()) {
            // https only: a call-to-action carries the page's name and badge onto wherever it points.
            url = PageContactRules.ctaUrl(url).orElseThrow(() ->
                    NexoraException.validation("ctaUrl", "INVALID_URL",
                            "Button links must be a full https:// address."));
        }
        requireCtaContact(page, cta.name());
        page.setCallToAction(cta, url);
    }

    private static void requireCtaContact(PageEntity page, String type) {
        if ("CALL".equals(type) && page.getContactPhone() == null) {
            throw NexoraException.validation("ctaType", "NEEDS_CONTACT_PHONE",
                    "Add a contact number before using a Call button.");
        }
        if ("EMAIL".equals(type) && page.getContactEmail() == null) {
            throw NexoraException.validation("ctaType", "NEEDS_CONTACT_EMAIL",
                    "Add a contact address before using an Email button.");
        }
    }

    /**
     * Publishes or unpublishes. Admin only.
     *
     * <p>Publishing raises {@code PagePublished} and unpublishing raises {@code PageWithdrawn}, so the search
     * index and any recommendation candidate set follow. A page must have a category and a name to publish,
     * which the create path already requires — checked again here because a page created before a validation
     * change would otherwise become publishable with a gap.
     */
    @Transactional
    public PageView setState(NexoraPrincipal actor, UUID pageId, PageState next) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();
        PageState previous = page.getState();
        if (previous == next) {
            return projector.project(actor, resolved);
        }

        if (next == PageState.PUBLISHED
                && (page.getName() == null || page.getName().isBlank()
                    || page.getCategory() == null || page.getCategory().isBlank())) {
            throw NexoraException.validation("name", "INCOMPLETE",
                    "A page needs a name and a category before it can be published.");
        }

        Instant now = clock.instant();
        page.transitionTo(next);
        pages.save(page);

        if (next == PageState.PUBLISHED) {
            events.publish(new PageEvents.PagePublished(Uuid7.generate(), pageId,
                    page.getOwnerUserId(), page.getCategory(), now));
        } else if (previous == PageState.PUBLISHED) {
            events.publish(new PageEvents.PageWithdrawn(Uuid7.generate(), pageId,
                    page.getOwnerUserId(), false, now));
        }

        log.info("Page {} moved from {} to {} by {}", pageId, previous, next, actor.userId());
        return projector.project(actor, resolved);
    }

    /**
     * Deletes a page. Admin only.
     *
     * <p>Soft delete, and the slug is not released — reusing it would let somebody claim the address of a brand
     * people already hold links to. The followers and the roles survive the soft delete so a restore is possible;
     * they are removed by retention.
     */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID pageId) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();
        if (page.isDeleted()) {
            return;
        }
        Instant now = clock.instant();
        boolean wasPublished = page.getState().isPublic();
        page.softDelete(now);
        pages.save(page);

        if (wasPublished) {
            events.publish(new PageEvents.PageWithdrawn(Uuid7.generate(), pageId,
                    page.getOwnerUserId(), true, now));
        }
        log.info("Page {} deleted by admin {}", pageId, actor.userId());
    }

    // ------------------------------------------------------------------ roles

    /**
     * Grants or changes a role. Admin only.
     *
     * <p>Three refusals worth naming, because each protects against a different way a page becomes
     * unadministrable or unsafe:
     *
     * <ul>
     *   <li><b>The last admin cannot be demoted.</b> A page with editors and no admin is permanently stuck.</li>
     *   <li><b>An admin cannot change their own role.</b> Self-demotion is the same trap by another route, and
     *       self-promotion is impossible anyway since they are already the strongest role.</li>
     *   <li><b>The owner's role cannot be changed by anybody but the owner.</b> The owner is the account the page
     *       belongs to; an admin who could demote them could take the page.</li>
     * </ul>
     */
    @Transactional
    public List<PageMemberView> assignRole(NexoraPrincipal actor, UUID pageId, UUID userId,
                                           PageRole role) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();
        Instant now = clock.instant();

        if (userId == null || role == null) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        if (userId.equals(actor.userId())) {
            throw NexoraException.validation("userId", "SELF",
                    "You can't change your own role on a page.");
        }
        if (userId.equals(page.getOwnerUserId()) && !actor.userId().equals(page.getOwnerUserId())) {
            throw NexoraException.validation("userId", "OWNER",
                    "Only the page's owner can change the owner's role.");
        }

        Optional<PageRoleEntity> existing = roles.find(pageId, userId);
        if (existing.isPresent()) {
            PageRoleEntity row = existing.get();
            if (row.getRole() == PageRole.ADMIN && role != PageRole.ADMIN
                    && roles.countAdmins(pageId) <= 1) {
                throw NexoraException.validation("role", "LAST_ADMIN",
                        "A page needs at least one admin.");
            }
            row.assignRole(role);
            roles.save(row);
        } else {
            if (roles.findRoster(pageId, Limit.of(MAX_ROLE_HOLDERS + 1)).size() >= MAX_ROLE_HOLDERS) {
                throw NexoraException.conflict(ErrorCode.CONFLICT);
            }
            roles.save(PageRoleEntity.of(pageId, userId, role, actor.userId(), now));
        }

        log.info("Page {} role for {} set to {} by {}", pageId, userId, role, actor.userId());
        return projector.projectRoster(actor, roles.findRoster(pageId, Limit.of(MAX_ROLE_HOLDERS)));
    }

    /** Removes a role. Admin only, and never the last admin or the owner. */
    @Transactional
    public void removeRole(NexoraPrincipal actor, UUID pageId, UUID userId) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();

        if (userId.equals(page.getOwnerUserId())) {
            throw NexoraException.validation("userId", "OWNER",
                    "The page's owner can't be removed. Transfer the page first.");
        }
        PageRoleEntity row = roles.find(pageId, userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (row.getRole() == PageRole.ADMIN && roles.countAdmins(pageId) <= 1) {
            throw NexoraException.validation("userId", "LAST_ADMIN",
                    "A page needs at least one admin.");
        }
        roles.delete(row);
        log.info("Page {} role for {} removed by {}", pageId, userId, actor.userId());
    }

    /**
     * Transfers the page to another admin. Owner only.
     *
     * <p>The new owner must already hold page {@code ADMIN} and a current professional account grant: transferring to somebody outside the roster would hand a
     * brand to an account that has not agreed to hold it and that the existing admins have never seen. The
     * outgoing owner stays an admin rather than being demoted — they built it, and a page that loses its
     * founder's authority in the same action that changes its owner is a page with a sudden gap.
     */
    @Transactional
    public PageView transferOwnership(NexoraPrincipal actor, UUID pageId, UUID newOwnerId) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();
        if (!page.getOwnerUserId().equals(actor.userId())) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        if (newOwnerId == null || newOwnerId.equals(actor.userId())) {
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        PageRoleEntity heir = roles.find(pageId, newOwnerId)
                .orElseThrow(() -> NexoraException.validation("newOwnerId", "NOT_A_ROLE_HOLDER",
                        "Give them admin on the page first."));
        if (heir.getRole() != PageRole.ADMIN) {
            throw NexoraException.validation("newOwnerId", "NOT_AN_ADMIN",
                    "Only an admin of the page can become its owner.");
        }
        // The local ADMIN role alone does not grant any page-management endpoint. Prove an active
        // professional grant on the primary, while the page role and owner are locked, without
        // disclosing the candidate's account state or which grant is absent/expired.
        if (!currentRoles.lockCurrentRole(newOwnerId, Role.CREATOR)
                && !currentRoles.lockCurrentRole(newOwnerId, Role.BUSINESS)) {
            throw NexoraException.validation("newOwnerId", "OWNER_NOT_ELIGIBLE",
                    "Choose an admin who can currently manage pages.");
        }
        page.transferOwnership(newOwnerId);
        pages.save(page);
        log.info("Page {} ownership transferred from {} to {}", pageId, actor.userId(), newOwnerId);
        return projector.project(actor, authority.resolve(actor, pageId));
    }

    // ------------------------------------------------------------------ followers

    /**
     * Follows a page. Idempotent.
     *
     * <p>No approval, ever: a page is a public presence and gating who may follow it would be a setting with no
     * product meaning. A published page only — following a draft would let somebody detect an unlaunched brand.
     */
    @Transactional
    public PageView follow(NexoraPrincipal actor, UUID pageId) {
        if (!authority.resolve(actor, pageId).page().getState().isPublic()) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
        UUID userId = actor.userId();
        Instant now = clock.instant();
        if (followers.insertIfAbsent(pageId, userId, now) == 0) {
            PageAuthority.Resolved current = authority.resolve(actor, pageId);
            if (!current.page().getState().isPublic()) {
                throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
            }
            return projector.project(actor, current);
        }
        // A concurrent unpublish must roll back the new edge before budget or notification side effects.
        if (pages.incrementPublishedFollowerCount(pageId) != 1) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
        rateLimiter.consumeOrThrow(RateLimitPolicy.FOLLOW_WRITE_DAILY, RateLimiter.userKey(userId));

        List<UUID> notify = roles.findRoster(pageId, Limit.of(MAX_FOLLOW_NOTIFY)).stream()
                .map(PageRoleEntity::getUserId)
                .filter(id -> !id.equals(userId))
                .toList();
        events.publish(new PageEvents.PageFollowed(Uuid7.generate(), pageId, userId, notify, now));

        return projector.project(actor, authority.resolve(actor, pageId));
    }

    /** Unfollows. Idempotent. */
    @Transactional
    public PageView unfollow(NexoraPrincipal actor, UUID pageId) {
        authority.resolve(actor, pageId);
        if (followers.deleteOwn(pageId, actor.userId()) != 0) {
            pages.adjustFollowerCount(pageId, -1);
        }
        return projector.project(actor, authority.resolve(actor, pageId));
    }

    // ------------------------------------------------------------------ verification

    /**
     * Requests a verification badge. Admin only.
     *
     * <p>One pending request per page, enforced by a read rather than a constraint: the table has no partial
     * unique index on {@code state = 'PENDING'}, so a second request would be accepted and would sit in the queue
     * as a duplicate. Refused with {@code REQUEST_ALREADY_PENDING} so the caller knows their first one is still
     * being looked at rather than lost.
     *
     * <p>Only a published page may request one. A badge on a draft would be a claim about something nobody can
     * see, and the reviewer has nothing to look at.
     */
    @Transactional
    public VerificationRequestView requestVerification(NexoraPrincipal actor, UUID pageId,
                                                       List<String> evidence) {
        PageAuthority.Resolved resolved = lockedAdminPage(actor, pageId);
        PageEntity page = resolved.page();

        if (!page.getState().isPublic()) {
            throw NexoraException.validation("state", "NOT_PUBLISHED",
                    "Publish the page before requesting verification.");
        }
        if (page.isVerified()) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        if (verifications.findPending(pageId).isPresent()) {
            throw NexoraException.conflict(ErrorCode.REQUEST_ALREADY_PENDING);
        }

        Instant now = clock.instant();
        VerificationRequestEntity request = VerificationRequestEntity.open(Uuid7.generate(), pageId,
                actor.userId(), serialiseEvidence(evidence), now);
        verifications.save(request);
        log.info("Page {} requested verification (request {})", pageId, request.getId());
        return toView(request);
    }

    /** The page's own verification history. Admin only. */
    @Transactional(readOnly = true)
    public List<VerificationRequestView> verificationHistory(NexoraPrincipal actor, UUID pageId) {
        authority.requireAdmin(actor, pageId);
        return verifications.findByPage(pageId, Limit.of(20)).stream()
                .map(PageService::toView)
                .toList();
    }

    /** The staff review queue, oldest first. */
    @Transactional(readOnly = true)
    public List<VerificationRequestView> verificationQueue(int limit) {
        return verifications.findQueue(Limit.of(Math.min(Math.max(limit, 1), 100))).stream()
                .map(PageService::toView)
                .toList();
    }

    /**
     * Decides a verification request. Staff only.
     *
     * <p>Approving sets the badge; rejecting does not clear one, because a page can already be verified and have
     * an unrelated request rejected. Both raise {@code VerificationDecided} so the requester is told.
     */
    @Transactional
    public VerificationRequestView decideVerification(NexoraPrincipal staff, UUID requestId,
                                                      boolean approve, String note) {
        // The page is always locked before a verification row. Intake and public state changes take
        // that same page lock; terminal request state is read only after both locks are held.
        UUID pageId = verifications.findPageId(requestId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        lockStaffPage(pageId);
        if (verifications.lockRequest(requestId, pageId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        VerificationRequestEntity request = verifications.findById(requestId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.NOT_FOUND));
        if (!request.isPending()) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        Instant now = clock.instant();
        try {
            request.decide(approve ? VerificationRequestEntity.State.APPROVED
                    : VerificationRequestEntity.State.REJECTED, staff.userId(), note, now);
        } catch (IllegalArgumentException e) {
            throw NexoraException.validation("note", "REQUIRED",
                    "A rejection needs a reason the requester can act on.");
        }
        verifications.save(request);

        if (approve) {
            PageEntity page = pages.findAnyById(request.getPageId())
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND));
            page.setVerified(true);
            pages.save(page);
        }

        events.publish(new PageEvents.VerificationDecided(Uuid7.generate(), request.getPageId(),
                requestId, request.getRequestedBy(), approve, now));
        log.info("Verification request {} for page {} {} by {}", requestId, request.getPageId(),
                approve ? "approved" : "rejected", staff.userId());
        return toView(request);
    }

    /** Revokes a badge. Staff only, and separate from a rejection because it acts on a page rather than a request. */
    @Transactional
    public PageView revokeVerification(NexoraPrincipal staff, UUID pageId) {
        lockStaffPage(pageId);
        PageEntity page = pages.findAnyById(pageId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND));
        page.setVerified(false);
        pages.save(page);
        log.info("Verification revoked for page {} by {}", pageId, staff.userId());
        return projector.project(staff, new PageAuthority.Resolved(page, null));
    }

    /**
     * Lock before the PageEntity is loaded. Hibernate writes the full entity on save, so even an
     * unrelated admin text edit could otherwise restore an old publication state or verification badge.
     * Recheck the same authority gate after locking; a role changed while waiting cannot authorize
     * a stale mutation. A role-less caller never acquires the lock.
     */
    private PageAuthority.Resolved lockedAdminPage(NexoraPrincipal actor, UUID pageId) {
        if (pages.lockAdminPage(pageId, actor.userId()).isEmpty()) {
            // Preserve the existing 404 (not visible) versus 403 (visible but insufficient role).
            authority.requireAdmin(actor, pageId);
            // If a role was granted between these two statements, retry explicitly instead of
            // performing the mutation without having obtained the lock.
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
        return authority.requireAdmin(actor, pageId);
    }

    private void lockStaffPage(UUID pageId) {
        if (pages.lockAnyPage(pageId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.PAGE_NOT_FOUND);
        }
    }

    // ------------------------------------------------------------------ PageAccess

    @Override
    @Transactional(readOnly = true)
    public Optional<Summary> summary(UUID pageId) {
        return pages.findAnyById(pageId)
                .filter(PageEntity::isPubliclyVisible)
                .map(PageService::toSummary);
    }

    /**
     * {@inheritDoc}
     *
     * <p>The {@link PageEntity#isPubliclyVisible} filter is the same one {@link #summary} applies, and it was
     * missing here. That was a latent divergence rather than a harmless one: the two methods answer the same
     * question, so a caller that resolved one page at a time and a caller that batched would disagree about an
     * unpublished page — and the first surface to use both was a post byline, where it would have shown a page's
     * name in a feed and no name at all on the same post's own screen. Found by writing that caller; fixed here
     * rather than worked around there, because the contract this port documents is the one that was right.
     */
    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Summary> summaries(Collection<UUID> pageIds) {
        if (pageIds == null || pageIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Summary> byId = new LinkedHashMap<>();
        pages.findAllLiveByIdIn(Set.copyOf(pageIds)).stream()
                .filter(PageEntity::isPubliclyVisible)
                .forEach(page -> byId.put(page.getId(), toSummary(page)));
        return Map.copyOf(byId);
    }

    /**
     * {@inheritDoc}
     *
     * <p>Ordered so the secret is kept first. The role is resolved before the state is judged, because whether a
     * draft page is invisible or merely unpublished depends on whether this caller holds a role on it — the same
     * rule {@link PageAuthority#attach} applies, expressed here without throwing, because a port answers a
     * question and the caller owns the refusal.
     */
    @Override
    @Transactional(readOnly = true)
    public PublishEligibility publishAs(UUID pageId, UUID userId) {
        if (pageId == null || userId == null) {
            return PublishEligibility.PAGE_NOT_VISIBLE;
        }
        Optional<PageEntity> found = pages.findAnyById(pageId);
        if (found.isEmpty() || found.get().isDeleted()) {
            return PublishEligibility.PAGE_NOT_VISIBLE;
        }
        PageEntity page = found.get();
        PageRole role = roles.find(pageId, userId).map(PageRoleEntity::getRole).orElse(null);

        // A page nobody may see stays invisible even to a refusal. Mirrors PageAuthority.attach: a role holder
        // sees their own draft, everybody else gets nothing to distinguish "draft" from "never existed".
        if (!page.getState().isPublic() && role == null) {
            return PublishEligibility.PAGE_NOT_VISIBLE;
        }
        if (role == null || !role.canPublish()) {
            return PublishEligibility.NOT_A_PUBLISHER;
        }
        // Role first, state second. Reversing these would tell an ANALYST — who can never publish from this page
        // whatever its state — to go and publish the page, which is advice they cannot act on and which discloses
        // the state to somebody whose answer does not depend on it.
        if (!page.getState().acceptsContent()) {
            return PublishEligibility.PAGE_NOT_PUBLISHED;
        }
        return PublishEligibility.ALLOWED;
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> followerIds(UUID pageId, UUID afterUserId, int limit) {
        if (pageId == null) {
            return List.of();
        }
        return followers.findFollowerIds(pageId, afterUserId,
                Limit.of(Math.min(Math.max(limit, 1), 1000)));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, PageRole> rolesOf(UUID userId) {
        Map<UUID, PageRole> byPage = new LinkedHashMap<>();
        roles.findAllForUser(userId).forEach(row -> byPage.put(row.getPageId(), row.getRole()));
        return Map.copyOf(byPage);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Summary> pagesAdministeredBy(UUID userId, int limit) {
        List<UUID> ids = roles.findByUser(userId, Limit.of(Math.min(Math.max(limit, 1), 100))).stream()
                .map(PageRoleEntity::getPageId)
                .toList();
        if (ids.isEmpty()) {
            return List.of();
        }
        return pages.findAllLiveByIdIn(ids).stream().map(PageService::toSummary).toList();
    }

    // ------------------------------------------------------------------ helpers

    private static Summary toSummary(PageEntity page) {
        return new Summary(page.getId(), page.getSlug(), page.getName(), page.getCategory(),
                page.getOwnerUserId(), page.getAvatarMediaId(), page.getState().name(),
                page.isVerified(), page.getFollowerCount());
    }

    private static VerificationRequestView toView(VerificationRequestEntity request) {
        return new VerificationRequestView(request.getId(), request.getPageId(),
                request.getRequestedBy(), request.getState().name(), request.getDecisionNote(),
                request.getCreatedAt(), request.getDecidedAt());
    }

    /**
     * Serialises the evidence references.
     *
     * <p>Bounded and shape-checked here rather than trusted: the column is {@code jsonb}, so an unbounded array
     * would be an unbounded document, and a reviewer opening a request with four hundred links is a reviewer who
     * closes it.
     */
    private String serialiseEvidence(List<String> evidence) {
        if (evidence == null || evidence.isEmpty()) {
            return "[]";
        }
        if (evidence.size() > 10) {
            throw NexoraException.validation("evidence", "TOO_MANY",
                    "Up to 10 references. Pick the strongest ones.");
        }
        List<String> cleaned = new ArrayList<>(evidence.size());
        for (String reference : new LinkedHashSet<>(evidence)) {
            String trimmed = trimToNull(reference);
            if (trimmed == null) {
                continue;
            }
            if (trimmed.length() > 500) {
                throw NexoraException.validation("evidence", "TOO_LONG",
                        "A reference is at most 500 characters.");
            }
            cleaned.add(trimmed);
        }
        try {
            return json.writeValueAsString(cleaned);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw NexoraException.validation("evidence", "UNREADABLE", "We couldn't read that.");
        }
    }

    private static String rateKey(NexoraPrincipal actor) {
        return actor == null || actor.isAnonymous()
                ? RateLimiter.accountKey("anonymous")
                : RateLimiter.userKey(actor.userId());
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    // ------------------------------------------------------------------ commands

    public record CreateCommand(String slug, String name, String category, String description) {
    }

    /** Null means "leave it alone"; an empty string clears the field. */
    public record UpdateCommand(
            String name,
            String description,
            String category,
            String contactEmail,
            String contactPhone,
            String websiteUrl,
            String ctaType,
            String ctaUrl,
            UUID avatarMediaId,
            UUID coverMediaId,
            String contactAddress
    ) {
        /** The shape before the contact address (V1064): address left alone. */
        public UpdateCommand(String name, String description, String category, String contactEmail,
                             String contactPhone, String websiteUrl, String ctaType, String ctaUrl,
                             UUID avatarMediaId, UUID coverMediaId) {
            this(name, description, category, contactEmail, contactPhone, websiteUrl, ctaType, ctaUrl,
                    avatarMediaId, coverMediaId, null);
        }
    }

    /**
     * @param decisionNote present for a rejection, and only ever returned to the page's own admins or to staff
     */
    public record VerificationRequestView(
            UUID id,
            UUID pageId,
            UUID requestedBy,
            String state,
            String decisionNote,
            Instant createdAt,
            Instant decidedAt
    ) {
    }
}
