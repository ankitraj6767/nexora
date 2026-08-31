package com.nexora.pages.api;

/**
 * Who can do what on one page.
 *
 * <p>Container-scoped, exactly like {@code CommunityRole}: holding {@code ADMIN} here says nothing about any
 * other page and nothing at all about the platform. Mirrors {@code pages_role_valid}.
 *
 * <h2>Three roles, and the third is the one that matters</h2>
 * {@code ANALYST} exists so that "let the agency see the numbers" does not require handing over the ability to
 * post. That is the single most common way a brand account gets compromised — a contractor with publish rights
 * they never needed — and a role model with only admin-and-editor forces it.
 */
public enum PageRole {

    /** Everything, including roles, deletion and verification requests. */
    ADMIN,

    /** Publish and moderate as the page. Cannot change roles or delete the page. */
    EDITOR,

    /** Read insights. Cannot publish, cannot change anything. */
    ANALYST;

    public boolean canAdminister() {
        return this == ADMIN;
    }

    public boolean canPublish() {
        return this == ADMIN || this == EDITOR;
    }

    /** Everybody with a role can read insights; the distinction is what else they can do. */
    public boolean canReadInsights() {
        return true;
    }

    /**
     * Whether this role outranks another.
     *
     * <p>Used to stop an editor from demoting an admin. Deliberately not an ordinal comparison —
     * {@code ANALYST} declared last would otherwise outrank {@code ADMIN}, which is the shape of the
     * {@code TrustLevel} bug recorded in {@code TODO.md}.
     */
    public boolean outranks(PageRole other) {
        return rank() > other.rank();
    }

    private int rank() {
        return switch (this) {
            case ADMIN -> 3;
            case EDITOR -> 2;
            case ANALYST -> 1;
        };
    }
}
