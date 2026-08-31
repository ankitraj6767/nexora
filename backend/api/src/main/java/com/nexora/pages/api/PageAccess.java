package com.nexora.pages.api;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may ask about a page.
 *
 * <p>Four callers: {@code posts} publishes as a page and renders one as an author, {@code feed} fans a page
 * post out to the page's followers, {@code creators} composes a creator dashboard across a person's pages, and
 * {@code recommendations} suggests pages to follow. None needs the contact details, the roster or the insights.
 *
 * <p>Nothing outside {@code pages} queries {@code pages_*} ({@code MODULE_BOUNDARIES.md} rule 1).
 */
public interface PageAccess {

    /** A page's bare facts. Empty when absent, deleted or still a draft. */
    Optional<Summary> summary(UUID pageId);

    /** Batch form. Ids that do not resolve are absent from the map. */
    Map<UUID, Summary> summaries(Collection<UUID> pageIds);

    /**
     * Whether an account may publish as this page, and if not, why not.
     *
     * <p>Exists so {@code posts} can set {@code posts_post.author_page_id} without importing this module's role
     * model. Called by {@code PostService.create}.
     *
     * <h2>Why this is not a boolean</h2>
     * It was one, and a boolean cannot carry the refusal this module owes the caller. {@code pages} distinguishes
     * three outcomes and the distinction is load-bearing in two different directions:
     *
     * <ul>
     *   <li>a page nobody may see is a {@code 404}, because a {@code DRAFT} page is secret — answering
     *       {@code 403} would confirm to anybody holding an id that the page exists, which is the one thing
     *       {@link PageState#DRAFT} is for;</li>
     *   <li>a visible page the caller holds no publish role on is a {@code 403}, because pretending it is absent
     *       would send somebody looking at the page to reload it;</li>
     *   <li>a page the caller genuinely may publish from but which is not published <em>itself</em> is neither —
     *       it is a fixable state, and the caller can fix it. Collapsed into "no" it reads as a permissions
     *       problem, and the person with permission goes looking for the wrong thing.</li>
     * </ul>
     *
     * <p>A boolean forced the caller to re-derive which of the three it was, from data this port deliberately
     * does not export. That is the second implementation of a rule this method exists to keep in one place.
     */
    PublishEligibility publishAs(UUID pageId, UUID userId);

    /**
     * Follower ids for fan-out, keyset-paged by user id.
     *
     * <p>For {@code feed}, which materialises a page post into its followers' timelines and must therefore be
     * able to walk them without loading them all. Paged by id rather than by follow time because a fan-out has
     * to visit every follower exactly once and follow times are not unique — two people who followed in the
     * same millisecond would let a page boundary drop one, and a dropped follower silently receives nothing.
     *
     * @param afterUserId null for the first page, otherwise the last id of the previous page
     * @return up to {@code limit} ids in ascending order; empty when the walk is done
     */
    java.util.List<UUID> followerIds(UUID pageId, UUID afterUserId, int limit);

    /**
     * Why a publish attempt was allowed or refused.
     *
     * <p>Deliberately not carrying the page's state or the caller's role: the caller needs to choose a refusal,
     * not to re-decide. Exporting either would put this module's role model back in the caller's hands.
     */
    enum PublishEligibility {

        /** The account holds {@code EDITOR} or better and the page accepts content. */
        ALLOWED,

        /**
         * No page this caller may see. Absent, deleted, or a draft they hold no role on.
         *
         * <p>The caller must answer {@code PAGE_NOT_FOUND}. Anything else discloses the page.
         */
        PAGE_NOT_VISIBLE,

        /** The page is visible to this caller but they hold no publish role on it. {@code 403}. */
        NOT_A_PUBLISHER,

        /**
         * The caller may publish from this page, but the page is a draft or has been unpublished.
         *
         * <p>Distinct from {@link #NOT_A_PUBLISHER} because the caller can act on it: the fix is in the page's
         * own settings and they have the role to make it. Only reachable for somebody who holds the role —
         * a draft page is {@link #PAGE_NOT_VISIBLE} to everybody else.
         */
        PAGE_NOT_PUBLISHED;

        public boolean isAllowed() {
            return this == ALLOWED;
        }
    }

    /** The account's roles across pages, for a creator dashboard. */
    Map<UUID, PageRole> rolesOf(UUID userId);

    /**
     * Pages this account holds a role on, newest first.
     *
     * <p>Bounded, because a person's page count is small by construction — an account administering hundreds of
     * pages is a support case, not a page to render.
     */
    java.util.List<Summary> pagesAdministeredBy(UUID userId, int limit);

    /** @param state as a name, so this port does not export the enum */
    record Summary(
            UUID pageId,
            String slug,
            String name,
            String category,
            UUID ownerUserId,
            UUID avatarMediaId,
            String state,
            boolean verified,
            int followerCount
    ) {
    }
}
