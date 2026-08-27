package com.nexora.platform.security;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/**
 * The authenticated caller.
 *
 * <p>Constructed by {@code PrincipalLoader} from the database on every request — never deserialised
 * from a token claim. That is the whole point: a role revoked in the admin console stops working
 * within the principal cache TTL (30 s) rather than when a token happens to expire
 * ({@code adr/0007}).
 *
 * @param userId        the account id
 * @param sessionId     the session this request belongs to
 * @param roles         roles held right now, from {@code identity_user_role}
 * @param permissions   the expanded permission set for those roles
 * @param accountState  so a suspended or deleted account is caught before any handler runs
 * @param trustLevel    drives rate budgets and reach gates ({@code THREAT_MODEL.md} §7.1)
 * @param ageBand       drives age-gated content and minor protections
 * @param authMethods   AMR values (e.g. {@code pwd}, {@code otp}, {@code webauthn}) — what was
 *                      actually used to authenticate, which is what MFA and step-up checks read
 * @param lastStepUpAt  when a factor was last re-asserted; {@code null} means never
 * @param breakGlassSessionId non-null only inside an activated {@code SUPER_ADMIN} session
 */
public record NexoraPrincipal(
        UUID userId,
        UUID sessionId,
        Set<Role> roles,
        Set<String> permissions,
        AccountState accountState,
        TrustLevel trustLevel,
        AgeBand ageBand,
        Set<String> authMethods,
        Instant lastStepUpAt,
        UUID breakGlassSessionId
) {

    public enum AccountState {
        PENDING_VERIFICATION, ACTIVE, DEACTIVATED, SUSPENDED, BANNED, DELETION_PENDING, DELETED;

        /** Whether the account may perform write operations. */
        public boolean canWrite() {
            return this == ACTIVE;
        }

        /**
         * Whether the account may authenticate at all.
         *
         * <p>A suspended account <b>can</b> sign in — deliberately. Blocking login would make the
         * appeal right theoretical, and a suspended user must be able to read their notice, appeal,
         * and export their data ({@code MODERATION_SYSTEM.md} §7 rung 8).
         */
        public boolean canAuthenticate() {
            return this != BANNED && this != DELETED;
        }

        /** Whether the account is visible to other users. */
        public boolean isDiscoverable() {
            return this == ACTIVE;
        }
    }

    /** {@code THREAT_MODEL.md} §7.1. Never a substitute for an authorization check. */
    public enum TrustLevel {
        T0(0), T1(1), T2(2), T3(3), TR(-1);

        private final int level;

        TrustLevel(int level) {
            this.level = level;
        }

        public boolean atLeast(TrustLevel other) {
            return this != TR && this.level >= other.level;
        }

        public boolean isRestricted() {
            return this == TR;
        }
    }

    public enum AgeBand {
        MINOR_UNDER_13, MINOR_13_17, ADULT_18_PLUS;

        public boolean isMinor() {
            return this != ADULT_18_PLUS;
        }
    }

    /** Exact match, plus wildcard support so a future {@code posts:*} grant works without changes. */
    public boolean hasPermission(String permission) {
        if (permission == null || permission.isBlank()) {
            return false;
        }
        if (permissions.contains(permission)) {
            return true;
        }
        int idx = permission.length();
        while ((idx = permission.lastIndexOf(':', idx - 1)) > 0) {
            if (permissions.contains(permission.substring(0, idx) + ":*")) {
                return true;
            }
        }
        return permissions.contains("*");
    }

    public boolean hasAnyPermission(String... candidates) {
        for (String candidate : candidates) {
            if (hasPermission(candidate)) {
                return true;
            }
        }
        return false;
    }

    public boolean hasRole(Role role) {
        return roles.contains(role);
    }

    public boolean isStaff() {
        return roles.stream().anyMatch(Role::isStaff);
    }

    /** The highest-ranked role held, used for grant ceilings and reviewer floors. */
    public Role highestRole() {
        return roles.stream().max(java.util.Comparator.comparingInt(Role::rank)).orElse(Role.USER);
    }

    /** True when a second factor was actually used for this session. */
    public boolean mfaSatisfied() {
        return authMethods.contains("otp") || authMethods.contains("webauthn");
    }

    public boolean webauthnSatisfied() {
        return authMethods.contains("webauthn");
    }

    /** True when a factor was re-asserted inside {@code window}. */
    public boolean steppedUpWithin(java.time.Duration window, Instant now) {
        return lastStepUpAt != null && !lastStepUpAt.isBefore(now.minus(window));
    }

    public boolean isBreakGlassSession() {
        return breakGlassSessionId != null;
    }

    /**
     * The anonymous principal.
     *
     * <p>A real object rather than {@code null} so that a guard evaluating an unauthenticated caller
     * cannot NPE its way into an allow. Anonymous holds no permissions, so deny-by-default applies
     * naturally.
     */
    public static NexoraPrincipal anonymous() {
        return new NexoraPrincipal(
                null, null, Set.of(), Set.of(),
                AccountState.ACTIVE, TrustLevel.T0, AgeBand.ADULT_18_PLUS,
                Set.of(), null, null);
    }

    public boolean isAnonymous() {
        return userId == null;
    }

    /** Never prints permissions or session ids — this object ends up in log context. */
    @Override
    public String toString() {
        return "NexoraPrincipal[userId=%s, roles=%s, state=%s, trust=%s]"
                .formatted(userId, roles, accountState, trustLevel);
    }
}
