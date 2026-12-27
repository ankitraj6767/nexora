package com.nexora.pages.infrastructure;

import com.nexora.pages.api.PageRole;
import com.nexora.pages.domain.PageEntity;
import com.nexora.pages.domain.PageRoleEntity;
import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.persistence.TableEraser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Erases the account's page roles, follows and verification requests — and deals with the pages it owned.
 *
 * <h2>Owned pages are handed over where possible, and unpublished where not</h2>
 * The obvious implementation deletes them, and it is wrong for the same reason it is wrong for communities: a page
 * with other admins is other people's working surface, and a page with followers is an audience that did not ask
 * to lose it. So ownership transfers, in this order:
 *
 * <ol>
 *   <li>the longest-standing other admin, who has already been trusted with the page;</li>
 *   <li>failing that, the longest-standing editor, promoted to admin;</li>
 *   <li>failing that — nobody else can act on it — the page is <b>unpublished and soft-deleted</b>.</li>
 * </ol>
 *
 * <p>The third case differs from the community equivalent in one way that matters: the page is unpublished
 * <em>before</em> being soft-deleted, so it leaves discovery and search through the ordinary
 * {@code PageWithdrawn} path rather than only through the deleted flag. A page that is soft-deleted but still
 * {@code PUBLISHED} would be filtered out of every query by {@code deleted_at IS NULL} — so this is belt and
 * braces, and it is here because the two predicates are enforced by different indexes and only one of them is
 * partial.
 *
 * <h2>Idempotent</h2>
 * {@link PageRepository#recountFollowers} sets the count from the follower rows rather than adjusting it, so a
 * second pass gives the same answer. Ownership transfer is idempotent structurally: after it runs the account owns
 * nothing, so the second pass finds nothing to transfer.
 */
@Component
public class PagesAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(PagesAccountErasure.class);

    /** How far to look for a successor. Bounded because this runs inside a deletion transaction. */
    private static final Limit SUCCESSOR_SCAN = Limit.of(50);

    /** How many of the account's page follows are read for the recount. See {@link #followedPageIds}. */
    private static final Limit FOLLOW_SCAN = Limit.of(500);

    private final PageRepository pages;
    private final PageRoleRepository roles;
    private final PageFollowerRepository followers;
    private final TableEraser eraser;
    private final Clock clock;

    public PagesAccountErasure(PageRepository pages,
                               PageRoleRepository roles,
                               PageFollowerRepository followers,
                               TableEraser eraser,
                               Clock clock) {
        this.pages = pages;
        this.roles = roles;
        this.followers = followers;
        this.eraser = eraser;
        this.clock = clock;
    }

    @Override
    public String participantName() {
        return "pages";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("pages_page", "pages_role", "pages_follower", "pages_verification_request");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        Instant now = clock.instant();
        int removed = 0;
        List<Retention> retained = new ArrayList<>();

        // 1. Hand over or close the pages this account owns, before its role rows go. The successor search reads
        //    the roster and excludes this account by id, so its own row being present is harmless.
        Handover handover = handOverOwnedPages(userId, now);

        // 2. Every page the account followed, read BEFORE the rows are deleted so the counters can be recomputed
        //    afterwards. The eraser reports how many rows it removed and not which — so the ids have to be
        //    collected first, and getting that order wrong would leave every followed page's count one too high
        //    with nothing left to identify them by.
        Set<UUID> followed = new LinkedHashSet<>();
        pages.findAllLiveByIdIn(followedPageIds(userId)).forEach(page -> followed.add(page.getId()));
        removed += eraser.eraseBy("pages_follower", "user_id", userId);

        // 3. Verification requests it made. Removed rather than reattributed: requested_by is NOT NULL, so there
        //    is no anonymous requester to move them to, and the evidence is references the account supplied.
        removed += eraser.eraseBy("pages_verification_request", "requested_by", userId);

        // 4. Its roles, last among the account-keyed deletes, so nothing above can be interrupted in a state
        //    where the account has no role and still has rows attributable through one.
        removed += eraser.eraseBy("pages_role", "user_id", userId);

        // 5. Recompute, never decrement. Acquire the counter row first so the recount statement's
        // snapshot includes all earlier committed follower changes, rather than waiting with a stale count.
        // Stable ordering for the existing bounded set avoids opposite-order recount locks.
        for (UUID pageId : followed.stream().sorted().toList()) {
            if (!pages.lockFollowerCountPage(pageId).isEmpty()) {
                pages.recountFollowers(pageId);
            }
        }

        if (handover.transferred() > 0) {
            retained.add(new Retention(
                    "%d page you owned".formatted(handover.transferred()),
                    "Other people can still act on it and it has followers, so ownership passed to a "
                            + "long-standing admin or editor rather than the page being deleted.",
                    null));
        }

        log.info("Pages erasure removed {} row(s) for {}: {} page(s) transferred, {} closed",
                removed, userId, handover.transferred(), handover.closed());
        return Result.of(removed, retained);
    }

    /**
     * Pages the account follows.
     *
     * <p>Bounded by {@link #FOLLOW_SCAN}. An account following more pages than that leaves the tail's counters one
     * too high until something else recounts them — an over-count on a page the account no longer follows, which
     * is a cosmetic inaccuracy rather than a disclosure. The bound is here because this runs inside a deletion
     * transaction and an unbounded read of somebody's entire follow list is the one statement in this participant
     * that scales with how much they used the product.
     */
    private List<UUID> followedPageIds(UUID userId) {
        return followers.findByUser(userId, FOLLOW_SCAN).stream()
                .map(com.nexora.pages.domain.PageFollowerEntity::getPageId)
                .toList();
    }

    /** Transfers or closes every page the account owns. */
    private Handover handOverOwnedPages(UUID ownerId, Instant now) {
        int transferred = 0;
        int closed = 0;

        for (PageEntity page : pages.findOwnedBy(ownerId)) {
            Optional<PageRoleEntity> successor = findSuccessor(page.getId(), ownerId);
            if (successor.isPresent()) {
                PageRoleEntity heir = successor.get();
                heir.assignRole(PageRole.ADMIN);
                roles.save(heir);
                page.transferOwnership(heir.getUserId());
                pages.save(page);
                transferred++;
                log.info("Page {} ownership passed from erased account {} to {}",
                        page.getId(), ownerId, heir.getUserId());
            } else {
                // Nobody else can act on it. Unpublish first so it leaves discovery through the ordinary path,
                // then soft-delete. See the class comment.
                page.transitionTo(com.nexora.pages.api.PageState.UNPUBLISHED);
                page.softDelete(now);
                pages.save(page);
                closed++;
                log.info("Page {} closed: erased owner {} was its only role holder", page.getId(), ownerId);
            }
        }
        return new Handover(transferred, closed);
    }

    /**
     * The role holder who should inherit: longest-standing other admin, else longest-standing editor.
     *
     * <p>An {@code ANALYST} is deliberately never promoted. The role exists precisely so somebody can be given
     * read access without publishing rights, and turning that into full ownership because the owner closed their
     * account would hand a brand to a contractor who was trusted with a dashboard.
     */
    private Optional<PageRoleEntity> findSuccessor(UUID pageId, UUID excludeUserId) {
        List<PageRoleEntity> roster = roles.findRoster(pageId, SUCCESSOR_SCAN);

        Optional<PageRoleEntity> admin = roster.stream()
                .filter(row -> !row.getUserId().equals(excludeUserId))
                .filter(row -> row.getRole() == PageRole.ADMIN)
                .findFirst();
        if (admin.isPresent()) {
            return admin;
        }
        return roster.stream()
                .filter(row -> !row.getUserId().equals(excludeUserId))
                .filter(row -> row.getRole() == PageRole.EDITOR)
                .findFirst();
    }

    private record Handover(int transferred, int closed) {
    }
}
