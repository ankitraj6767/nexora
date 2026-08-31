package com.nexora.pages.api;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may ask about a page.
 *
 * <p>Two callers: {@code creators} composes a creator dashboard across a person's pages, and
 * {@code recommendations} suggests pages to follow. Neither needs the contact details, the roster or the
 * insights.
 *
 * <p>Nothing outside {@code pages} queries {@code pages_*} ({@code MODULE_BOUNDARIES.md} rule 1).
 */
public interface PageAccess {

    /** A page's bare facts. Empty when absent, deleted or still a draft. */
    Optional<Summary> summary(UUID pageId);

    /** Batch form. Ids that do not resolve are absent from the map. */
    Map<UUID, Summary> summaries(Collection<UUID> pageIds);

    /**
     * Whether an account may publish as this page.
     *
     * <p>Exists so {@code posts} could eventually set {@code posts_post.author_page_id} without importing this
     * module's role model. Nothing calls it yet — page posting goes through this module's own controller — and it
     * is here rather than added later because the alternative is that the caller re-derives the rule.
     */
    boolean canPublishAs(UUID pageId, UUID userId);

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
