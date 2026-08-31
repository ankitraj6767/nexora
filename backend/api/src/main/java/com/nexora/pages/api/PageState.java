package com.nexora.pages.api;

/**
 * A page's publication state. Mirrors {@code pages_page_state_valid}.
 *
 * <h2>A page starts as a draft, and that is a product decision rather than a workflow</h2>
 * Creating a page and having it immediately appear in search and discovery would mean every half-filled
 * experiment is a live business presence. {@code DRAFT} lets somebody set up a name, a category and a cover
 * before anybody can find it, and it is the reason the create endpoint does not need a "are you sure" step.
 */
public enum PageState {

    /** Visible only to its own roles. Not discoverable, not searchable, not followable. */
    DRAFT,

    /** Live. Discoverable, searchable, followable. */
    PUBLISHED,

    /**
     * Taken down by its own admins.
     *
     * <p>Distinct from deletion: the slug is held, the followers survive, and republishing restores it. A brand
     * that goes quiet for a season should not have to rebuild its audience, and deleting is the only alternative
     * a two-state model offers.
     */
    UNPUBLISHED;

    /** Whether a non-role-holder may see the page at all. */
    public boolean isPublic() {
        return this == PUBLISHED;
    }

    /** Whether the page may be posted from. An unpublished page accepts no new content. */
    public boolean acceptsContent() {
        return this == PUBLISHED;
    }
}
