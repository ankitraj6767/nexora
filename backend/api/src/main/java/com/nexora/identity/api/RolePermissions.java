package com.nexora.identity.api;

import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;

import java.util.EnumMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * The role → permission expansion. The code half of {@code docs/security/RBAC_MATRIX.md} §4.
 *
 * <h2>Why this is a static table and not inheritance</h2>
 * It would be tempting to derive permissions from {@link Role#rank()} — a higher role gets everything
 * a lower one has. That is wrong here, and the wrongness is the point:
 *
 * <ul>
 *   <li>{@code ADMIN} outranks {@code MODERATOR} and yet holds <b>no</b> enforcement permission at all.
 *       The role that manages staff must not also be able to act against users, or one compromised
 *       account can both create a moderator and behave as one.</li>
 *   <li>{@code ANALYST} sits mid-ladder and can read nothing about an individual.</li>
 *   <li>{@code SUPER_ADMIN} is the highest rank and is explicitly <b>denied</b> message content.
 *       Break-glass exists to restore platform function, not to read private conversations.</li>
 * </ul>
 *
 * Rank-based inheritance would silently grant all three. An explicit table makes each of those
 * decisions visible and testable, which is why {@code RoleDenyInvariantTest} can assert them.
 *
 * <p>Staff roles hold <b>no product permissions</b>. A staff account cannot post, follow or message —
 * staff work happens from a staff account, personal activity from a personal one, and the two are
 * never the same identity ({@code RBAC_MATRIX.md} §4).
 */
public final class RolePermissions {

    private static final Map<Role, Set<String>> TABLE = build();

    private RolePermissions() {
    }

    /** Expands a set of roles to the union of their permissions. */
    public static Set<String> expand(Set<Role> roles) {
        Set<String> permissions = new HashSet<>();
        for (Role role : roles) {
            permissions.addAll(TABLE.getOrDefault(role, Set.of()));
        }
        return Set.copyOf(permissions);
    }

    /** The permission set for exactly one role. Used by the invariant tests. */
    public static Set<String> forRole(Role role) {
        return TABLE.getOrDefault(role, Set.of());
    }

    private static Map<Role, Set<String>> build() {
        Map<Role, Set<String>> table = new EnumMap<>(Role.class);

        // ------------------------------------------------------------------ USER
        // Everything a person needs to use the product. Note that ownership is NOT
        // decided here: holding posts:post:update:own does not identify which post -
        // IsPostAuthor does that (adr/0007).
        Set<String> user = Set.of(
                Permission.AUTH_SESSION_CREATE,
                Permission.AUTH_SESSION_REFRESH,
                Permission.AUTH_SESSION_LIST_OWN,
                Permission.AUTH_SESSION_REVOKE_OWN,
                Permission.AUTH_PASSWORD_CHANGE_OWN,
                Permission.AUTH_MFA_ENROLL_OWN,
                Permission.AUTH_MFA_REMOVE_OWN,
                Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN,
                Permission.AUTH_STEPUP_PERFORM,

                Permission.USERS_PROFILE_READ_PUBLIC,
                Permission.USERS_PROFILE_WRITE_OWN,
                Permission.USERS_ACCOUNT_READ_OWN,
                Permission.USERS_ACCOUNT_DEACTIVATE_OWN,
                Permission.USERS_ACCOUNT_DELETE_OWN,
                Permission.USERS_ACCOUNT_EXPORT_OWN,
                Permission.USERS_CONTACT_CHANGE_OWN,
                Permission.USERS_HANDLE_CHANGE_OWN,
                Permission.USERS_CONTACT_VERIFY_OWN,
                Permission.USERS_PRIVACY_READ_OWN,
                Permission.USERS_PRIVACY_WRITE_OWN,
                Permission.USERS_BLOCK_READ_OWN,
                Permission.USERS_BLOCK_WRITE_OWN,
                Permission.USERS_MUTE_WRITE_OWN,
                Permission.USERS_RESTRICT_WRITE_OWN,
                Permission.USERS_FOLLOW_WRITE_OWN,
                Permission.USERS_FRIEND_REQUEST_WRITE_OWN,
                Permission.USERS_CLOSEFRIENDS_WRITE_OWN,
                Permission.USERS_FRIENDLIST_READ,
                Permission.USERS_FOLLOWINGLIST_READ,
                Permission.USERS_FOLLOWERSLIST_READ,
                Permission.USERS_DISCOVERY_CONTACTS,
                Permission.USERS_INVITE_WRITE_OWN,
                Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN,

                Permission.POSTS_POST_CREATE,
                Permission.POSTS_POST_READ,
                Permission.POSTS_POST_UPDATE_OWN,
                Permission.POSTS_POST_AUDIENCE_WRITE_OWN,
                Permission.POSTS_POST_DELETE_OWN,
                Permission.POSTS_POST_PIN_OWN,
                Permission.POSTS_DRAFT_WRITE_OWN,
                Permission.POSTS_REACTION_WRITE,
                Permission.POSTS_SHARE_WRITE,
                Permission.POSTS_BOOKMARK_WRITE_OWN,
                Permission.POSTS_INSIGHTS_READ_OWN,
                Permission.POSTS_HASHTAG_FOLLOW_OWN,

                Permission.POSTS_STORY_CREATE,
                Permission.POSTS_STORY_READ,
                Permission.POSTS_STORY_VIEWERS_READ_OWN,
                Permission.POSTS_STORY_DELETE_OWN,

                Permission.POSTS_SHORTVIDEO_CREATE,
                Permission.POSTS_SHORTVIDEO_READ,

                Permission.FEED_READ_OWN,
                Permission.FEED_SIGNAL_WRITE_OWN,
                Permission.FEED_IMPRESSION_WRITE_OWN,

                Permission.NOTIFICATIONS_READ_OWN,
                Permission.NOTIFICATIONS_WRITE_OWN,

                Permission.COMMENTS_COMMENT_CREATE,
                Permission.COMMENTS_COMMENT_READ,
                Permission.COMMENTS_COMMENT_UPDATE_OWN,
                Permission.COMMENTS_COMMENT_DELETE_OWN,
                Permission.COMMENTS_COMMENT_DELETE_ON_OWN_CONTENT,
                Permission.COMMENTS_COMMENT_HIDE_ON_OWN_CONTENT,
                Permission.COMMENTS_COMMENT_PIN_ON_OWN_CONTENT,
                Permission.COMMENTS_CONTROLS_WRITE_OWN,
                Permission.COMMENTS_APPROVAL_MANAGE_OWN,
                Permission.COMMENTS_REACTION_WRITE,

                Permission.MEDIA_UPLOAD_TICKET_CREATE,
                Permission.MEDIA_ASSET_READ,
                Permission.MEDIA_ALT_TEXT_WRITE_OWN,
                Permission.MEDIA_ASSET_DELETE_OWN,

                Permission.USERS_SEARCH_HISTORY_READ_OWN,
                Permission.USERS_SEARCH_HISTORY_CLEAR_OWN,

                Permission.MESSAGING_CONVERSATION_CREATE,
                Permission.MESSAGING_CONVERSATION_READ_MEMBER,
                Permission.MESSAGING_CONVERSATION_LIST_OWN,
                Permission.MESSAGING_CONVERSATION_LEAVE_MEMBER,
                Permission.MESSAGING_CONVERSATION_MUTE_MEMBER,
                Permission.MESSAGING_MESSAGE_SEND_MEMBER,
                Permission.MESSAGING_MESSAGE_READ_MEMBER,
                Permission.MESSAGING_MESSAGE_DELETE_OWN,
                Permission.MESSAGING_MESSAGE_DELETE_FOR_SELF,
                Permission.MESSAGING_RECEIPT_WRITE_OWN,
                Permission.MESSAGING_TYPING_WRITE_OWN,
                Permission.MESSAGING_REQUEST_MANAGE_OWN,
                Permission.MESSAGING_GROUP_MANAGE_ADMIN,
                Permission.MESSAGING_CONVERSATION_REPORT_MEMBER,

                Permission.COMMUNITIES_COMMUNITY_CREATE,
                Permission.COMMUNITIES_COMMUNITY_READ,
                Permission.COMMUNITIES_COMMUNITY_UPDATE_OWNER,
                Permission.COMMUNITIES_COMMUNITY_DELETE_OWNER,
                Permission.COMMUNITIES_MEMBERSHIP_JOIN,
                Permission.COMMUNITIES_MEMBERSHIP_LEAVE,
                Permission.COMMUNITIES_MEMBERSHIP_APPROVE_MODERATOR,
                Permission.COMMUNITIES_MEMBERSHIP_REMOVE_MODERATOR,
                Permission.COMMUNITIES_BAN_WRITE_MODERATOR,
                Permission.COMMUNITIES_ROLE_ASSIGN_OWNER,
                Permission.COMMUNITIES_POST_MODERATE_MODERATOR,
                Permission.COMMUNITIES_RULE_WRITE_MODERATOR,
                Permission.COMMUNITIES_INVITE_WRITE_MEMBER,
                Permission.COMMUNITIES_REPORT_READ_MODERATOR,

                // Reading a page is an ordinary product read; creating and administering one is not, and those
                // are added to CREATOR/BUSINESS below. RBAC_MATRIX.md §4.8.
                Permission.PAGES_PAGE_READ,

                Permission.EVENTS_EVENT_CREATE,
                Permission.EVENTS_EVENT_READ,
                Permission.EVENTS_EVENT_UPDATE_HOST,
                Permission.EVENTS_EVENT_CANCEL_HOST,
                Permission.EVENTS_COHOST_ASSIGN_HOST,
                Permission.EVENTS_RSVP_WRITE,
                Permission.EVENTS_INVITE_WRITE_HOST,
                Permission.EVENTS_ATTENDEE_READ_HOST,

                Permission.RECOMMENDATIONS_READ_OWN,
                Permission.RECOMMENDATIONS_FEEDBACK_WRITE_OWN,

                Permission.REPORTS_REPORT_CREATE,
                Permission.REPORTS_REPORT_READ_OWN,
                Permission.REPORTS_REPORT_WITHDRAW_OWN,
                Permission.APPEALS_APPEAL_CREATE_OWN,
                Permission.APPEALS_APPEAL_READ_OWN,

                Permission.AUDIT_LOG_READ_OWN_ACTIONS
        );
        table.put(Role.USER, user);

        // CREATOR / BUSINESS are peers, not a hierarchy. An account may hold both.
        Set<String> creator = new HashSet<>(user);
        creator.add(Permission.MEDIA_LIMITS_ELEVATED);
        creator.add(Permission.ANALYTICS_CREATOR_INSIGHTS_READ_OWN);
        creator.add(Permission.POSTS_SCHEDULE_WRITE_OWN);
        // Pages are a creator/business surface and a page is not something an ordinary account creates.
        // RBAC_MATRIX.md §4.8: every `pages:*` row is ❌ for USR and ✅ for CRE and BUS. The `:admin` rows are
        // granted to the role and decided per page by PageAuthority, exactly as the community `:owner` rows are.
        creator.add(Permission.PAGES_PAGE_CREATE);
        creator.add(Permission.PAGES_PAGE_UPDATE_ADMIN);
        creator.add(Permission.PAGES_PAGE_DELETE_ADMIN);
        creator.add(Permission.PAGES_ROLE_ASSIGN_ADMIN);
        creator.add(Permission.PAGES_POST_PUBLISH_ADMIN);
        creator.add(Permission.PAGES_INSIGHTS_READ_ADMIN);
        creator.add(Permission.PAGES_VERIFICATION_REQUEST_ADMIN);
        table.put(Role.CREATOR, Set.copyOf(creator));
        table.put(Role.BUSINESS, Set.copyOf(creator));

        // ------------------------------------------------------------------ SUPPORT
        // Can intake, annotate and escalate. CANNOT decide any policy case.
        table.put(Role.SUPPORT, Set.of(
                Permission.AUTH_SESSION_CREATE, Permission.AUTH_SESSION_REFRESH,
                Permission.AUTH_SESSION_LIST_OWN, Permission.AUTH_SESSION_REVOKE_OWN,
                Permission.AUTH_PASSWORD_CHANGE_OWN, Permission.AUTH_MFA_ENROLL_OWN,
                Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN, Permission.AUTH_STEPUP_PERFORM,
                Permission.USERS_ACCOUNT_READ_OWN, Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN,
                Permission.AUDIT_LOG_READ_OWN_ACTIONS,
                Permission.ADMIN_USER_SEARCH, Permission.ADMIN_USER_READ,
                Permission.ADMIN_PERMISSION_READ,
                Permission.REPORTS_REPORT_READ_ANY,
                Permission.APPEALS_APPEAL_READ_ANY,
                Permission.MODERATION_CASE_ESCALATE, Permission.MODERATION_CASE_COMMENT,
                Permission.MODERATION_WELLBEING_OPTOUT_OWN,
                Permission.ANALYTICS_DASHBOARD_READ,
                Permission.FLAGS_READ, Permission.CONFIG_READ,
                Permission.SECURITY_INCIDENT_DECLARE,
                // The incident log is about the platform, not a person: every staff role reads it.
                Permission.ADMIN_INCIDENT_READ,
                // Container reads only. Staff can open a page or an event to see what a report is about; they
                // hold no write, no roster read and no insights. RBAC_MATRIX.md §4.7, §4.8.
                Permission.COMMUNITIES_COMMUNITY_READ, Permission.PAGES_PAGE_READ,
                Permission.EVENTS_EVENT_READ
        ));

        // ------------------------------------------------------------------ MODERATOR
        // Can reach FEATURE_RESTRICTION. Suspension and ban require SENIOR_MODERATOR.
        Set<String> moderator = new HashSet<>(Set.of(
                Permission.AUTH_SESSION_CREATE, Permission.AUTH_SESSION_REFRESH,
                Permission.AUTH_SESSION_LIST_OWN, Permission.AUTH_SESSION_REVOKE_OWN,
                Permission.AUTH_PASSWORD_CHANGE_OWN, Permission.AUTH_MFA_ENROLL_OWN,
                Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN, Permission.AUTH_STEPUP_PERFORM,
                Permission.USERS_ACCOUNT_READ_OWN, Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN,
                Permission.AUDIT_LOG_READ_OWN_ACTIONS,
                Permission.ADMIN_USER_SEARCH, Permission.ADMIN_USER_READ,
                Permission.ADMIN_PERMISSION_READ,
                Permission.MODERATION_QUEUE_READ, Permission.MODERATION_CASE_READ,
                Permission.MODERATION_CASE_ASSIGN_SELF, Permission.MODERATION_CASE_RELEASE,
                Permission.MODERATION_CASE_ESCALATE, Permission.MODERATION_CASE_COMMENT,
                // Staff-raised cases. Inherited by SENIOR_MODERATOR and TRUST_SAFETY_ADMIN through the copies
                // below; deliberately not SUPPORT (escalates, does not open) and not ANALYST.
                Permission.MODERATION_CASE_CREATE,
                Permission.MODERATION_DECISION_CREATE,
                Permission.MODERATION_CONTENT_REMOVE, Permission.MODERATION_CONTENT_LABEL,
                Permission.MODERATION_CONTENT_RESTRICT_REACH,
                Permission.MODERATION_USER_WARN, Permission.MODERATION_USER_RESTRICT_FEATURE,
                Permission.MODERATION_WELLBEING_OPTOUT_OWN,
                Permission.POSTS_POST_READ_CASE, Permission.MEDIA_ASSET_READ_CASE,
                Permission.MODERATION_MESSAGE_READ_CASE,
                Permission.REPORTS_REPORT_READ_ANY, Permission.REPORTS_REPORT_TRIAGE,
                Permission.APPEALS_APPEAL_DECIDE,
                Permission.ANALYTICS_DASHBOARD_READ,
                Permission.FLAGS_READ, Permission.CONFIG_READ,
                Permission.SECURITY_INCIDENT_DECLARE,
                Permission.ADMIN_INCIDENT_READ,
                Permission.COMMUNITIES_COMMUNITY_READ, Permission.PAGES_PAGE_READ,
                Permission.EVENTS_EVENT_READ
        ));
        table.put(Role.MODERATOR, Set.copyOf(moderator));

        // ------------------------------------------------------------------ SENIOR_MODERATOR
        Set<String> seniorModerator = new HashSet<>(moderator);
        seniorModerator.addAll(Set.of(
                Permission.MODERATION_CASE_ASSIGN_ANY, Permission.MODERATION_CASE_REASSIGN,
                Permission.MODERATION_DECISION_CREATE_SEVERE,
                Permission.MODERATION_USER_SUSPEND, Permission.MODERATION_USER_BAN,
                Permission.MODERATION_USER_UNBAN, Permission.MODERATION_STRIKE_ADJUST,
                Permission.APPEALS_APPEAL_ASSIGN, Permission.APPEALS_APPEAL_READ_ANY,
                Permission.APPEALS_APPEAL_DECIDE_SEVERE,
                Permission.USERS_PROFILE_READ_ANY, Permission.USERS_PII_READ_CASE,
                Permission.SECURITY_SESSION_READ_ANY, Permission.SECURITY_SESSION_REVOKE_ANY,
                Permission.SECURITY_ALERT_READ, Permission.SECURITY_ALERT_TRIAGE,
                Permission.SECURITY_TRUST_LEVEL_OVERRIDE,
                Permission.AUDIT_LOG_READ, Permission.AUDIT_LOG_SEARCH,
                Permission.ANALYTICS_METRIC_READ_AGGREGATE,
                Permission.ANALYTICS_COHORT_READ_AGGREGATE
        ));
        table.put(Role.SENIOR_MODERATOR, Set.copyOf(seniorModerator));

        // ------------------------------------------------------------------ TRUST_SAFETY_ADMIN
        Set<String> tsa = new HashSet<>(seniorModerator);
        tsa.addAll(Set.of(
                Permission.MODERATION_POLICY_WRITE,
                Permission.COMMUNITIES_COMMUNITY_QUARANTINE_ANY,
                Permission.ADMIN_USER_CONTACT_READ_CASE,
                Permission.ADMIN_USER_STATE_WRITE,
                Permission.ADMIN_DATA_REQUEST_EXECUTE,
                Permission.ADMIN_APPROVAL_GRANT,
                Permission.SECURITY_BLOCKLIST_WRITE,
                Permission.AUDIT_INTEGRITY_VERIFY,
                // Verification is a T&S decision, not a growth one: the badge is an identity claim the platform
                // is making on somebody's behalf, so the role that can revoke it is the role that investigates
                // impersonation. RBAC_MATRIX.md §4.8.
                Permission.PAGES_VERIFICATION_DECIDE_ANY,
                // Transparency reports: suppressed aggregates the T&S function is accountable for publishing.
                // Not SENIOR_MODERATOR or below — publishing is a statement on the platform's behalf.
                Permission.ADMIN_TRANSPARENCY_REPORT_WRITE
        ));
        table.put(Role.TRUST_SAFETY_ADMIN, Set.copyOf(tsa));

        // ------------------------------------------------------------------ ANALYST
        // Aggregate-only. No individual profile, post, comment, message, report, case or
        // appeal. Asserted by AnalystAggregateOnlyTest.
        table.put(Role.ANALYST, Set.of(
                Permission.AUTH_SESSION_CREATE, Permission.AUTH_SESSION_REFRESH,
                Permission.AUTH_SESSION_LIST_OWN, Permission.AUTH_SESSION_REVOKE_OWN,
                Permission.AUTH_PASSWORD_CHANGE_OWN, Permission.AUTH_MFA_ENROLL_OWN,
                Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN, Permission.AUTH_STEPUP_PERFORM,
                Permission.USERS_ACCOUNT_READ_OWN, Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN,
                Permission.AUDIT_LOG_READ_OWN_ACTIONS,
                Permission.ADMIN_PERMISSION_READ,
                Permission.ANALYTICS_DASHBOARD_READ,
                Permission.ANALYTICS_METRIC_READ_AGGREGATE,
                Permission.ANALYTICS_COHORT_READ_AGGREGATE,
                Permission.FLAGS_READ, Permission.CONFIG_READ,
                Permission.SECURITY_INCIDENT_DECLARE,
                Permission.ADMIN_INCIDENT_READ
        ));

        // ------------------------------------------------------------------ OPERATIONS_ADMIN
        // Flags, configuration, announcements. No access to an individual's data.
        table.put(Role.OPERATIONS_ADMIN, Set.of(
                Permission.AUTH_SESSION_CREATE, Permission.AUTH_SESSION_REFRESH,
                Permission.AUTH_SESSION_LIST_OWN, Permission.AUTH_SESSION_REVOKE_OWN,
                Permission.AUTH_PASSWORD_CHANGE_OWN, Permission.AUTH_MFA_ENROLL_OWN,
                Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN, Permission.AUTH_STEPUP_PERFORM,
                Permission.USERS_ACCOUNT_READ_OWN, Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN,
                Permission.AUDIT_LOG_READ_OWN_ACTIONS,
                Permission.ADMIN_PERMISSION_READ, Permission.ADMIN_ANNOUNCEMENT_WRITE,
                Permission.FLAGS_READ, Permission.FLAGS_WRITE,
                Permission.FLAGS_TARGETING_WRITE, Permission.FLAGS_KILLSWITCH_WRITE,
                Permission.CONFIG_READ, Permission.CONFIG_WRITE, Permission.CONFIG_RATELIMIT_WRITE,
                Permission.ANALYTICS_DASHBOARD_READ, Permission.ANALYTICS_METRIC_READ_AGGREGATE,
                Permission.ANALYTICS_COHORT_READ_AGGREGATE,
                Permission.SECURITY_ALERT_READ, Permission.SECURITY_ALERT_TRIAGE,
                Permission.SECURITY_BLOCKLIST_WRITE, Permission.SECURITY_TRUST_LEVEL_OVERRIDE,
                Permission.SECURITY_INCIDENT_DECLARE, Permission.AUDIT_INTEGRITY_VERIFY,
                // The dead-letter queue is transport health, which is what this role is on call for. It
                // discloses event types, handler names and opaque aggregate ids — and this role holds no
                // admin:user:read, so it cannot turn one into a person. See Permission.ADMIN_DEAD_LETTER_READ.
                Permission.ADMIN_DEAD_LETTER_READ, Permission.ADMIN_DEAD_LETTER_RESOLVE,
                // The system incident log: this role runs the platform during one.
                Permission.ADMIN_INCIDENT_READ, Permission.ADMIN_INCIDENT_WRITE
        ));

        // ------------------------------------------------------------------ ADMIN
        // Staff and role management. Deliberately holds NO moderation:decision:* -
        // separation of duties (RBAC_MATRIX.md section 5.4), asserted by
        // AdminHasNoEnforcementPowerTest.
        table.put(Role.ADMIN, Set.of(
                Permission.AUTH_SESSION_CREATE, Permission.AUTH_SESSION_REFRESH,
                Permission.AUTH_SESSION_LIST_OWN, Permission.AUTH_SESSION_REVOKE_OWN,
                Permission.AUTH_PASSWORD_CHANGE_OWN, Permission.AUTH_MFA_ENROLL_OWN,
                Permission.AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN, Permission.AUTH_STEPUP_PERFORM,
                Permission.USERS_ACCOUNT_READ_OWN, Permission.USERS_NOTIFICATION_PREFS_WRITE_OWN,
                Permission.AUDIT_LOG_READ_OWN_ACTIONS,
                Permission.ADMIN_USER_SEARCH, Permission.ADMIN_USER_READ,
                Permission.ADMIN_USER_CONTACT_READ_CASE, Permission.ADMIN_USER_STATE_WRITE,
                Permission.ADMIN_STAFF_READ, Permission.ADMIN_STAFF_CREATE,
                Permission.ADMIN_STAFF_DISABLE,
                Permission.ADMIN_ROLE_GRANT, Permission.ADMIN_ROLE_REVOKE,
                Permission.ADMIN_PERMISSION_READ, Permission.ADMIN_ANNOUNCEMENT_WRITE,
                Permission.ADMIN_APPROVAL_GRANT, Permission.ADMIN_DATA_REQUEST_EXECUTE,
                Permission.ADMIN_DEAD_LETTER_READ, Permission.ADMIN_DEAD_LETTER_RESOLVE,
                Permission.ADMIN_INCIDENT_READ, Permission.ADMIN_INCIDENT_WRITE,
                Permission.FLAGS_READ, Permission.FLAGS_WRITE,
                Permission.FLAGS_TARGETING_WRITE, Permission.FLAGS_KILLSWITCH_WRITE,
                Permission.CONFIG_READ, Permission.CONFIG_WRITE, Permission.CONFIG_RATELIMIT_WRITE,
                Permission.ANALYTICS_DASHBOARD_READ, Permission.ANALYTICS_METRIC_READ_AGGREGATE,
                Permission.ANALYTICS_COHORT_READ_AGGREGATE,
                Permission.AUDIT_LOG_READ, Permission.AUDIT_LOG_SEARCH,
                Permission.AUDIT_INTEGRITY_VERIFY,
                Permission.SECURITY_SESSION_READ_ANY, Permission.SECURITY_SESSION_REVOKE_ANY,
                Permission.SECURITY_ALERT_READ, Permission.SECURITY_ALERT_TRIAGE,
                Permission.SECURITY_BLOCKLIST_WRITE, Permission.SECURITY_INCIDENT_DECLARE,
                Permission.COMMUNITIES_COMMUNITY_READ, Permission.PAGES_PAGE_READ,
                Permission.EVENTS_EVENT_READ, Permission.PAGES_VERIFICATION_DECIDE_ANY,
                // Aggregate and suppressed, so it confers no enforcement power and no individual read — which is
                // why it lives in admin: rather than moderation: (adminCanGrantRolesAndCannotModerate).
                Permission.ADMIN_TRANSPARENCY_REPORT_WRITE
        ));

        // ------------------------------------------------------------------ SUPER_ADMIN
        // Break-glass. Everything ADMIN and OPERATIONS_ADMIN hold, and NOTHING more -
        // in particular NOT moderation:message:read:case. Break-glass restores platform
        // function; it is not an investigation tool (SuperAdminCannotReadMessagesTest).
        // Every action additionally requires an activated session, a second approver and
        // a justification, which the interceptor and guards enforce.
        Set<String> superAdmin = new HashSet<>(table.get(Role.ADMIN));
        superAdmin.addAll(table.get(Role.OPERATIONS_ADMIN));
        table.put(Role.SUPER_ADMIN, Set.copyOf(superAdmin));

        // ------------------------------------------------------------------ SERVICE_ACCOUNT
        // Starts EMPTY. Each service account is granted an explicit allowlist entry, so a
        // new integration cannot inherit a capability by being a service account.
        table.put(Role.SERVICE_ACCOUNT, Set.of());

        return Map.copyOf(table);
    }
}
