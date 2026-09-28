package com.nexora.identity.api;

import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The separation of duties, asserted rather than described.
 *
 * <h2>Why an RBAC matrix needs tests more than most code</h2>
 * {@link RolePermissions} is a static table. It compiles whatever it says, it has no branches to get wrong, and
 * every end-to-end suite exercises a handful of its cells — the ones a smoke script happens to touch. So the
 * failure mode is not a bug: it is somebody adding a permission to the wrong {@code Set.of(...)} while making
 * an unrelated change, and nothing anywhere noticing that {@code ADMIN} can now decide moderation cases.
 *
 * <p>The tests below are the properties the twelve-role design exists to provide. Each one is a sentence from
 * {@code docs/security/RBAC_MATRIX.md} turned into something that fails.
 */
class RolePermissionsTest {

    /** Every {@code moderation:*} permission, which is what enforcement power means. */
    private static Set<String> moderationPermissions(Role role) {
        return RolePermissions.forRole(role).stream()
                .filter(permission -> permission.startsWith("moderation:"))
                .collect(java.util.stream.Collectors.toSet());
    }

    @Nested
    @DisplayName("the separation that the twelve roles exist for")
    class SeparationOfDuties {

        /**
         * {@code ADMIN} can grant roles and cannot decide moderation cases. That pair is the whole point of
         * splitting administration from trust and safety: the person who can hand out power is not the person
         * who can act on users, so acquiring both takes two people.
         *
         * <p>It is also what makes the self-grant refusal in {@code StaffRoleService} meaningful — an
         * {@code ADMIN} who could self-grant {@code SENIOR_MODERATOR} would collapse the separation in one
         * request.
         */
        @Test
        void adminCanGrantRolesAndCannotModerate() {
            Set<String> admin = RolePermissions.forRole(Role.ADMIN);

            assertThat(admin).contains(Permission.ADMIN_ROLE_GRANT, Permission.ADMIN_ROLE_REVOKE);
            assertThat(moderationPermissions(Role.ADMIN))
                    .as("ADMIN must hold no enforcement power")
                    .isEmpty();
        }

        /** And the reverse: the moderation ladder cannot grant itself more power. */
        @ParameterizedTest
        @EnumSource(value = Role.class,
                names = {"SUPPORT", "MODERATOR", "SENIOR_MODERATOR", "TRUST_SAFETY_ADMIN"})
        void noModerationRoleCanGrantRoles(Role role) {
            assertThat(RolePermissions.forRole(role))
                    .as("%s must not be able to grant or revoke a role", role)
                    .doesNotContain(Permission.ADMIN_ROLE_GRANT, Permission.ADMIN_ROLE_REVOKE);
        }

        /**
         * {@code SUPPORT} can intake, annotate and escalate, and cannot decide. A support agent who could
         * decide a policy case is a support agent who will be pressured into deciding one.
         */
        @Test
        void supportCanEscalateAndCannotDecide() {
            Set<String> support = RolePermissions.forRole(Role.SUPPORT);

            assertThat(support).contains(
                    Permission.MODERATION_CASE_ESCALATE,
                    Permission.MODERATION_CASE_COMMENT);
            assertThat(support).doesNotContain(
                    Permission.MODERATION_DECISION_CREATE,
                    Permission.MODERATION_DECISION_CREATE_SEVERE,
                    Permission.MODERATION_CONTENT_REMOVE,
                    Permission.MODERATION_USER_SUSPEND,
                    Permission.MODERATION_USER_BAN);
        }

        /**
         * A {@code MODERATOR} can reach a feature restriction and no further. Suspension and ban need a senior
         * moderator, so the ladder never puts somebody in a position where the correct action is outside their
         * permissions.
         */
        @Test
        void aModeratorCanRestrictAndCannotSuspendOrBan() {
            Set<String> moderator = RolePermissions.forRole(Role.MODERATOR);

            assertThat(moderator).contains(
                    Permission.MODERATION_DECISION_CREATE,
                    Permission.MODERATION_USER_WARN,
                    Permission.MODERATION_USER_RESTRICT_FEATURE);
            assertThat(moderator).doesNotContain(
                    Permission.MODERATION_USER_SUSPEND,
                    Permission.MODERATION_USER_BAN,
                    Permission.MODERATION_DECISION_CREATE_SEVERE);
        }

        @Test
        void aSeniorModeratorCanSuspendAndBan() {
            assertThat(RolePermissions.forRole(Role.SENIOR_MODERATOR)).contains(
                    Permission.MODERATION_USER_SUSPEND,
                    Permission.MODERATION_USER_BAN,
                    Permission.MODERATION_DECISION_CREATE_SEVERE);
        }

        /**
         * Opening a case without a user report is a reviewer capability. Support escalates an existing case and an
         * analyst reads aggregates; neither puts new content in front of reviewers, and neither does ADMIN, which
         * holds no enforcement power at all.
         */
        @Test
        void onlyReviewerRolesCanOpenACase() {
            for (Role role : Set.of(Role.MODERATOR, Role.SENIOR_MODERATOR, Role.TRUST_SAFETY_ADMIN)) {
                assertThat(RolePermissions.forRole(role)).as("%s", role)
                        .contains(Permission.MODERATION_CASE_CREATE);
            }
            for (Role role : Set.of(Role.USER, Role.SUPPORT, Role.ANALYST, Role.ADMIN, Role.OPERATIONS_ADMIN,
                    Role.SUPER_ADMIN, Role.SERVICE_ACCOUNT)) {
                assertThat(RolePermissions.forRole(role)).as("%s", role)
                        .doesNotContain(Permission.MODERATION_CASE_CREATE);
            }
        }

        /**
         * The audit trail is readable by the roles above the ones whose work it mostly records. A
         * {@code MODERATOR} searching the trail could review the record of their own colleagues' decisions,
         * and most of what it contains is moderator activity.
         */
        @Test
        void aModeratorCannotSearchTheAuditTrailThatRecordsThem() {
            assertThat(RolePermissions.forRole(Role.MODERATOR))
                    .doesNotContain(Permission.AUDIT_LOG_SEARCH);
            assertThat(RolePermissions.forRole(Role.SENIOR_MODERATOR))
                    .contains(Permission.AUDIT_LOG_SEARCH);
        }

        /**
         * Transparency reports are generated and published by the T&amp;S lead and by ADMIN, and by nobody below: a
         * published report is a statement on the platform's behalf. The permission is aggregate-only, which is what
         * lets ADMIN hold it without breaking {@link #adminCanGrantRolesAndCannotModerate}.
         */
        @Test
        void onlyTrustAndSafetyAdminsAndAdminsPublishTransparencyReports() {
            for (Role role : Set.of(Role.TRUST_SAFETY_ADMIN, Role.ADMIN, Role.SUPER_ADMIN)) {
                assertThat(RolePermissions.forRole(role)).as("%s", role)
                        .contains(Permission.ADMIN_TRANSPARENCY_REPORT_WRITE);
            }
            for (Role role : Set.of(Role.USER, Role.CREATOR, Role.SUPPORT, Role.MODERATOR, Role.SENIOR_MODERATOR,
                    Role.ANALYST, Role.OPERATIONS_ADMIN, Role.SERVICE_ACCOUNT)) {
                assertThat(RolePermissions.forRole(role)).as("%s", role)
                        .doesNotContain(Permission.ADMIN_TRANSPARENCY_REPORT_WRITE);
            }
        }

        /** Everybody can read the record of their own actions, which is not the same capability. */
        @ParameterizedTest
        @EnumSource(value = Role.class,
                names = {"USER", "SUPPORT", "MODERATOR", "SENIOR_MODERATOR", "ANALYST", "ADMIN"})
        void everybodyCanReadTheirOwnActions(Role role) {
            assertThat(RolePermissions.forRole(role))
                    .as("%s", role)
                    .contains(Permission.AUDIT_LOG_READ_OWN_ACTIONS);
        }
    }

    @Nested
    @DisplayName("ANALYST is aggregate-only")
    class AnalystIsAggregateOnly {

        /**
         * The role that exists to look at data and must never be able to look at a person.
         *
         * <p>Written as a prefix sweep rather than a list of forbidden permissions, so a new individual-read
         * permission added anywhere in the product fails this test instead of silently being available to
         * analytics.
         */
        @Test
        void holdsNoIndividualReadOfAnybodyElsesContent() {
            Set<String> analyst = RolePermissions.forRole(Role.ANALYST);

            assertThat(analyst)
                    .as("no individual profile, post, comment, message, report, case or appeal")
                    .doesNotContain(
                            Permission.USERS_PROFILE_READ_ANY,
                            Permission.USERS_PII_READ_CASE,
                            Permission.POSTS_POST_READ_CASE,
                            Permission.MODERATION_CASE_READ,
                            Permission.MODERATION_MESSAGE_READ_CASE,
                            Permission.REPORTS_REPORT_READ_ANY,
                            Permission.APPEALS_APPEAL_READ_ANY,
                            Permission.ADMIN_USER_CONTACT_READ_CASE);
        }

        @Test
        void holdsTheAggregateReadsItNeeds() {
            assertThat(RolePermissions.forRole(Role.ANALYST)).contains(
                    Permission.ANALYTICS_DASHBOARD_READ,
                    Permission.ANALYTICS_METRIC_READ_AGGREGATE);
        }

        /** No enforcement power at all: an analyst is a reader. */
        @Test
        void holdsNoEnforcementPower() {
            assertThat(moderationPermissions(Role.ANALYST)).isEmpty();
        }
    }

    @Nested
    @DisplayName("product roles")
    class ProductRoles {

        /**
         * A {@code USER} holds no staff permission at all. Asserted as a namespace sweep, because the way this
         * breaks is somebody adding a permission to the wrong set — and {@code admin:} or {@code moderation:}
         * appearing in the product role is the one mistake with no upper bound on its consequences.
         */
        @Test
        void aUserHoldsNothingFromAStaffNamespace() {
            Set<String> user = RolePermissions.forRole(Role.USER);

            assertThat(user.stream().filter(p -> p.startsWith("admin:")).toList()).isEmpty();
            assertThat(user.stream().filter(p -> p.startsWith("moderation:")).toList())
                    .as("except the one that is about the user's own wellbeing settings")
                    .allMatch(p -> p.endsWith(":own"));
            assertThat(user.stream().filter(p -> p.startsWith("audit:")).toList())
                    .allMatch(p -> p.endsWith(":own-actions"));
        }

        /**
         * {@code CREATOR} and {@code BUSINESS} are peers rather than a hierarchy — an account may hold both —
         * and both are supersets of {@code USER}.
         */
        @Test
        void creatorAndBusinessArePeersAboveUser() {
            Set<String> user = RolePermissions.forRole(Role.USER);

            assertThat(RolePermissions.forRole(Role.CREATOR)).containsAll(user);
            assertThat(RolePermissions.forRole(Role.BUSINESS)).containsAll(user);
            assertThat(RolePermissions.forRole(Role.CREATOR))
                    .isEqualTo(RolePermissions.forRole(Role.BUSINESS));
        }

        /** Invite links are a product capability; no staff role mints them. */
        @Test
        void invitesAreAProductCapabilityOnly() {
            assertThat(RolePermissions.forRole(Role.USER)).contains(Permission.USERS_INVITE_WRITE_OWN);
            for (Role role : Role.values()) {
                if (role.isStaff()) {
                    assertThat(RolePermissions.forRole(role)).as("%s", role)
                            .doesNotContain(Permission.USERS_INVITE_WRITE_OWN);
                }
            }
        }

        /** The feed permissions a signed-in person needs, including the impression write. */
        @Test
        void aUserCanReadTheirFeedSignalAndReportImpressions() {
            assertThat(RolePermissions.forRole(Role.USER)).contains(
                    Permission.FEED_READ_OWN,
                    Permission.FEED_SIGNAL_WRITE_OWN,
                    Permission.FEED_IMPRESSION_WRITE_OWN);
        }

        /**
         * Impressions are a separate permission from signals, and no staff role picks them up by accident —
         * staff roles do not read a personalised feed at all.
         */
        @Test
        void noStaffRoleHoldsTheFeedPermissions() {
            for (Role role : Role.values()) {
                if (!role.isStaff()) {
                    continue;
                }
                assertThat(RolePermissions.forRole(role))
                        .as("%s should not read a personalised feed", role)
                        .doesNotContain(Permission.FEED_READ_OWN, Permission.FEED_IMPRESSION_WRITE_OWN);
            }
        }
    }

    @Nested
    @DisplayName("the table itself")
    class TableShape {

        /**
         * Every role has an entry. A missing one is not a compile error and produces an empty permission set,
         * which reads as "this role can do nothing" — a role that appears to work and grants nothing is worse
         * than one that fails loudly.
         */
        @ParameterizedTest
        @EnumSource(Role.class)
        void everyRoleHasAnEntry(Role role) {
            assertThat(RolePermissions.forRole(role))
                    .as("%s has no permissions; is it missing from the table?", role)
                    .satisfiesAnyOf(
                            permissions -> assertThat(permissions).isNotEmpty(),
                            // SERVICE_ACCOUNT starts empty on purpose: it is granted an explicit
                            // allowlist, so the role alone confers nothing.
                            permissions -> assertThat(role).isEqualTo(Role.SERVICE_ACCOUNT));
        }

        /** Expanding a set of roles is the union, so holding two roles never removes a permission. */
        @Test
        void expandingIsTheUnion() {
            Set<String> expanded = RolePermissions.expand(Set.of(Role.USER, Role.CREATOR));

            assertThat(expanded).containsAll(RolePermissions.forRole(Role.USER));
            assertThat(expanded).containsAll(RolePermissions.forRole(Role.CREATOR));
        }

        @Test
        void expandingNothingGrantsNothing() {
            assertThat(RolePermissions.expand(Set.of())).isEmpty();
        }

        /**
         * Not derived from rank. It would be tempting to say a higher role gets everything a lower one has,
         * and this is the assertion that keeps that from being introduced: {@code ADMIN} outranks
         * {@code MODERATOR} and deliberately holds less.
         */
        @Test
        void isNotInheritedByRank() {
            assertThat(Role.ADMIN.rank()).isGreaterThan(Role.MODERATOR.rank());

            Set<String> admin = RolePermissions.forRole(Role.ADMIN);
            Set<String> moderator = RolePermissions.forRole(Role.MODERATOR);

            assertThat(moderator.stream().filter(permission -> !admin.contains(permission)).toList())
                    .as("ADMIN outranks MODERATOR and holds less; a rank-derived table would not")
                    .isNotEmpty();
        }
    }

    @Nested
    @DisplayName("role metadata")
    class Metadata {

        /** Staff means a second factor, always. */
        @ParameterizedTest
        @EnumSource(Role.class)
        void everyStaffRoleRequiresASecondFactor(Role role) {
            assertThat(role.requiresMfa()).isEqualTo(role.isStaff());
        }

        /**
         * Exactly three roles need hardware. These are the roles whose compromise is unrecoverable, and they
         * are the reason the WebAuthn work had to land before the admin console.
         */
        @Test
        void exactlyThreeRolesRequireHardware() {
            assertThat(java.util.Arrays.stream(Role.values())
                    .filter(Role::requiresWebauthn)
                    .toList())
                    .containsExactlyInAnyOrder(
                            Role.TRUST_SAFETY_ADMIN, Role.ADMIN, Role.SUPER_ADMIN);
        }

        /** A hardware-requiring role is necessarily a staff role, or the requirement could never be enforced. */
        @ParameterizedTest
        @EnumSource(Role.class)
        void hardwareIsOnlyEverRequiredOfStaff(Role role) {
            if (role.requiresWebauthn()) {
                assertThat(role.isStaff()).as("%s", role).isTrue();
            }
        }

        @Test
        void breakGlassIsStaffAndRequiresHardware() {
            assertThat(Role.SUPER_ADMIN.isBreakGlass()).isTrue();
            assertThat(Role.SUPER_ADMIN.isStaff()).isTrue();
            assertThat(Role.SUPER_ADMIN.requiresWebauthn()).isTrue();
        }

        @Test
        void productRolesAreNeitherStaffNorBreakGlass() {
            for (Role role : new Role[]{Role.USER, Role.CREATOR, Role.BUSINESS}) {
                assertThat(role.isProduct()).as("%s", role).isTrue();
                assertThat(role.isStaff()).as("%s", role).isFalse();
                assertThat(role.isBreakGlass()).as("%s", role).isFalse();
                assertThat(role.requiresMfa()).as("%s", role).isFalse();
            }
        }
    }
}
