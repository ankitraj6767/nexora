package com.nexora.communities.api;

/**
 * Authority <em>inside one community</em>. Never a platform role.
 *
 * <p>Mirrors the {@code communities_membership_role_valid} check constraint. The distinction from
 * {@link com.nexora.platform.security.Role} is the reason this type exists rather than reusing that one:
 *
 * <ul>
 *   <li>A community {@link #MODERATOR} can remove a post from <b>their</b> community and ban somebody from
 *       <b>their</b> community. They cannot see a platform account's email, sessions, reports, strikes or
 *       any other community's contents ({@code RBAC_MATRIX.md} §5.4).</li>
 *   <li>Conversely a platform {@code MODERATOR} holds no community authority. Staff enforcement acts on
 *       content and accounts, not by joining a community and moderating it.</li>
 * </ul>
 *
 * <p>Container-scoped authority is therefore checked by loading the caller's membership row for the
 * community in question, not by reading their roles. {@code communities:*:moderator} permissions gate
 * <em>which kind of action exists</em>; this enum gates <em>where</em> they may be used.
 */
public enum CommunityRole {

    MEMBER,

    /** Can moderate content and membership. Cannot change the community's settings or delete it. */
    MODERATOR,

    /**
     * Exactly one per community, and it is {@code communities_community.owner_id}.
     *
     * <p>Ownership is not a rank a moderator can be promoted into by another moderator — transferring it is a
     * deliberate act by the owner. Otherwise two moderators could promote each other and race for control of
     * a community neither created.
     */
    OWNER;

    /** Whether this role may moderate content, membership and bans. */
    public boolean canModerate() {
        return this == MODERATOR || this == OWNER;
    }

    /** Whether this role may change settings, rules, roles and the community's existence. */
    public boolean canAdminister() {
        return this == OWNER;
    }

    /** Ordering used only to refuse a lateral action, e.g. a moderator acting on a moderator. */
    public int rank() {
        return switch (this) {
            case MEMBER -> 0;
            case MODERATOR -> 1;
            case OWNER -> 2;
        };
    }

    public boolean outranks(CommunityRole other) {
        return other != null && rank() > other.rank();
    }

    public static java.util.Optional<CommunityRole> parse(String value) {
        if (value == null || value.isBlank()) {
            return java.util.Optional.empty();
        }
        try {
            return java.util.Optional.of(valueOf(value.trim().toUpperCase(java.util.Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return java.util.Optional.empty();
        }
    }
}
