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
 * @param locale        the account's stored language tag, e.g. {@code hi-IN}. Carried here rather than
 *                      fetched by {@code LocaleNegotiator} because the principal is already loaded and
 *                      cached once per request, so this is the one place the value is free. May be
 *                      {@code null} for the anonymous principal and for a row written before the
 *                      column existed; {@code SupportedLocale.parse} treats both as "no preference"
 * @param countryCode   the account's declared ISO-3166 alpha-2 country, or {@code null}. Carried here for
 *                      the same reason as {@code locale}: the principal is loaded and cached once per
 *                      request, so this is the one place the value is free.
 *                      <p>The alternative was for each gate to query the account. Four content modules
 *                      consume it — {@code posts}, {@code stories}, {@code comments}, {@code search} —
 *                      and four independent lookups is both a query per surface and how the four come to
 *                      disagree about a viewer's country.
 *                      <p>Frequently {@code null}: the column is written only for accounts that supplied
 *                      a country at registration, and an anonymous reader has no account at all. Callers
 *                      must handle that rather than defaulting. A geo restriction treats an unknown
 *                      country as potentially inside every restricted jurisdiction — see
 *                      {@code ContentSafety.Label.withheldIn}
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
        UUID breakGlassSessionId,
        String locale,
        String countryCode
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

        /**
         * Whether a move to {@code next} is legal.
         *
         * <p>The state machine lives on the enum rather than in the service that writes the column, because
         * more than one module has a reason to move an account: the owner deactivates or deletes, moderation
         * suspends or bans, and verification activates. If each of those carried its own idea of what is
         * legal, the illegal transition would be the one nobody wrote down — and the first symptom would be an
         * account in a state no code expects.
         *
         * <p>Same-state is legal. Every caller here is expressing an intent ("be deactivated") rather than a
         * delta, and refusing the second identical request would turn an idempotent operation into a conflict
         * for no gain.
         *
         * <p>{@link #DELETED} is the only terminal state. Everything else is reachable from everything else
         * with two deliberate exceptions:
         * <ul>
         *   <li>Nothing comes back from {@code DELETED}. The data is gone, so an {@code ACTIVE} row that once
         *       said {@code DELETED} would be an account with no content, no contact and no credential — which
         *       is not a restored account, it is a shell wearing somebody's handle.</li>
         *   <li>{@code PENDING_VERIFICATION} is not re-enterable. Verification is a one-way gate; sending an
         *       account back through it would be a way to strip an established account of its abilities
         *       without a moderation decision anybody could appeal.</li>
         * </ul>
         *
         * <p>{@code BANNED -> ACTIVE} <em>is</em> allowed, deliberately. A ban that cannot be reversed makes
         * the appeal process decorative.
         */
        public boolean canTransitionTo(AccountState next) {
            if (next == null) {
                return false;
            }
            if (next == this) {
                return true;
            }
            if (this == DELETED || next == PENDING_VERIFICATION) {
                return false;
            }
            return switch (this) {
                case PENDING_VERIFICATION ->
                    // An unverified account can be activated, banned outright (spam registration), or asked to
                    // be deleted. It cannot be *deactivated*: there is nothing yet to hide, and the state would
                    // be indistinguishable from "never finished signing up".
                        next == ACTIVE || next == SUSPENDED || next == BANNED
                                || next == DELETION_PENDING || next == DELETED;
                case ACTIVE, DEACTIVATED, SUSPENDED, BANNED, DELETION_PENDING -> true;
                case DELETED -> false;
            };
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
                // Locale is null rather than the default: "this caller has expressed no preference" and
                // "this caller prefers en-IN" are different facts, and LocaleNegotiator has to be able
                // to tell them apart to know whether Accept-Language should decide.
                // Country is null for the same reason, and it is load-bearing rather than incidental: an
                // anonymous reader cannot be placed outside a geo-restricted jurisdiction, so a geo
                // restriction withholds from them. Defaulting this to anything would quietly decide that
                // question the other way.
                Set.of(), null, null, null, null);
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
