package com.nexora.platform.security;

import java.util.Set;

/**
 * The twelve roles. Exactly as defined in {@code docs/architecture/CANONICAL_DECISIONS.md} §5 and
 * {@code docs/security/RBAC_MATRIX.md} §2. No other role exists, and adding one requires changing
 * both documents first.
 *
 * <p>Roles are loaded from {@code identity_user_role} on every request. <b>No role or permission claim
 * exists in the JWT</b> — that is what makes a revocation take effect in 30 seconds rather than
 * waiting for a token to expire ({@code adr/0007}).
 */
public enum Role {

    // ---- product roles: self-service ----------------------------------------------------------
    USER(Kind.PRODUCT, 0),
    CREATOR(Kind.PRODUCT, 1),
    BUSINESS(Kind.PRODUCT, 1),

    // ---- trust & safety ladder ---------------------------------------------------------------
    SUPPORT(Kind.STAFF, 10),
    MODERATOR(Kind.STAFF, 20),
    SENIOR_MODERATOR(Kind.STAFF, 30),
    TRUST_SAFETY_ADMIN(Kind.STAFF, 40),

    // ---- other staff --------------------------------------------------------------------------
    ANALYST(Kind.STAFF, 15),
    OPERATIONS_ADMIN(Kind.STAFF, 35),
    ADMIN(Kind.STAFF, 50),

    // ---- break-glass --------------------------------------------------------------------------
    SUPER_ADMIN(Kind.BREAK_GLASS, 60),

    // ---- machine ------------------------------------------------------------------------------
    SERVICE_ACCOUNT(Kind.MACHINE, 0);

    public enum Kind {
        PRODUCT, STAFF, BREAK_GLASS, MACHINE
    }

    private final Kind kind;
    private final int rank;

    Role(Kind kind, int rank) {
        this.kind = kind;
        this.rank = rank;
    }

    public Kind kind() {
        return kind;
    }

    /**
     * Ordering used only for grant ceilings ({@code TargetRoleWithinGrantCeiling}) and for the
     * reviewer floor on a moderation case.
     *
     * <p>Rank is deliberately <b>not</b> a permission-inheritance mechanism. A higher rank does not
     * automatically confer a lower role's permissions — {@code ADMIN} outranks {@code MODERATOR} and
     * yet holds no enforcement permission at all, which is a separation-of-duties invariant
     * ({@code RBAC_MATRIX.md} §5.4). Inheriting by rank would silently break that.
     */
    public int rank() {
        return rank;
    }

    public boolean isStaff() {
        return kind == Kind.STAFF || kind == Kind.BREAK_GLASS;
    }

    public boolean isProduct() {
        return kind == Kind.PRODUCT;
    }

    /** Staff roles require a second factor. {@code RBAC_MATRIX.md} §2. */
    public boolean requiresMfa() {
        return isStaff();
    }

    /** These roles require a hardware-backed factor; TOTP is not accepted. */
    public boolean requiresWebauthn() {
        return this == TRUST_SAFETY_ADMIN || this == ADMIN || this == SUPER_ADMIN;
    }

    /** Roles that may act only inside an activated, time-boxed break-glass session. */
    public boolean isBreakGlass() {
        return kind == Kind.BREAK_GLASS;
    }

    /** Roles permitted to hold a personal, product-facing account. */
    public static Set<Role> productRoles() {
        return Set.of(USER, CREATOR, BUSINESS);
    }

    public static Set<Role> staffRoles() {
        return Set.of(SUPPORT, MODERATOR, SENIOR_MODERATOR, TRUST_SAFETY_ADMIN,
                ANALYST, OPERATIONS_ADMIN, ADMIN, SUPER_ADMIN);
    }

    /** The T&S ladder, used by {@code RoleDenyInvariantTest}. */
    public static Set<Role> trustAndSafetyLadder() {
        return Set.of(SUPPORT, MODERATOR, SENIOR_MODERATOR, TRUST_SAFETY_ADMIN);
    }

    /** Case-insensitive parse that never throws — an unknown value is simply not a role. */
    public static java.util.Optional<Role> parse(String value) {
        if (value == null || value.isBlank()) {
            return java.util.Optional.empty();
        }
        try {
            return java.util.Optional.of(Role.valueOf(value.trim().toUpperCase(java.util.Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return java.util.Optional.empty();
        }
    }
}
