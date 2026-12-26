package com.nexora.platform.security;

/**
 * Permission string constants.
 *
 * <p>Format {@code <domain>:<action>[:<scope>]} ({@code CANONICAL_DECISIONS.md} §5). Constants rather
 * than an enum because the catalogue is large, is grouped by domain, and is compared against
 * {@code docs/security/RBAC_MATRIX.md} §3 by a test — a plain string is the easiest thing to diff
 * against a document, and a typo in an annotation is caught by
 * {@code PermissionCatalogueTest} rather than by a runtime 403.
 *
 * <p>Only the permissions actually reachable in the current phase are listed. Adding one requires
 * updating {@code RBAC_MATRIX.md} §3 and §4 in the same pull request.
 */
public final class Permission {

    private Permission() {
    }

    // ------------------------------------------------------------------ auth
    public static final String AUTH_SESSION_CREATE = "auth:session:create";
    public static final String AUTH_SESSION_REFRESH = "auth:session:refresh";
    public static final String AUTH_SESSION_LIST_OWN = "auth:session:list:own";
    public static final String AUTH_SESSION_REVOKE_OWN = "auth:session:revoke:own";
    public static final String AUTH_PASSWORD_CHANGE_OWN = "auth:password:change:own";
    public static final String AUTH_MFA_ENROLL_OWN = "auth:mfa:enroll:own";
    public static final String AUTH_MFA_REMOVE_OWN = "auth:mfa:remove:own";
    public static final String AUTH_MFA_RECOVERY_CODES_REGENERATE_OWN =
            "auth:mfa:recovery-codes:regenerate:own";
    public static final String AUTH_STEPUP_PERFORM = "auth:stepup:perform";

    // ------------------------------------------------------------------ users / identity / graph
    public static final String USERS_PROFILE_READ_PUBLIC = "users:profile:read:public";
    public static final String USERS_PROFILE_READ_ANY = "users:profile:read:any";
    public static final String USERS_PROFILE_WRITE_OWN = "users:profile:write:own";
    public static final String USERS_ACCOUNT_READ_OWN = "users:account:read:own";
    public static final String USERS_ACCOUNT_DEACTIVATE_OWN = "users:account:deactivate:own";
    public static final String USERS_ACCOUNT_DELETE_OWN = "users:account:delete:own";
    public static final String USERS_ACCOUNT_EXPORT_OWN = "users:account:export:own";
    public static final String USERS_CONTACT_CHANGE_OWN = "users:contact:change:own";
    /**
     * Change one's own handle (username), and check a candidate's availability for that purpose.
     *
     * <p>Its own permission rather than {@link #USERS_PROFILE_WRITE_OWN}: a handle is an identity other people link
     * to, find and trust, not a profile field, and a future "handle changes need a verified contact" rule — or a
     * restriction that freezes the handle of an account under investigation — needs to be expressible as a grant
     * change. Audited on every change, with a security alert to the account.
     */
    public static final String USERS_HANDLE_CHANGE_OWN = "users:handle:change:own";
    public static final String USERS_CONTACT_VERIFY_OWN = "users:contact:verify:own";
    public static final String USERS_PRIVACY_READ_OWN = "users:privacy:read:own";
    public static final String USERS_PRIVACY_WRITE_OWN = "users:privacy:write:own";
    public static final String USERS_BLOCK_READ_OWN = "users:block:read:own";
    public static final String USERS_BLOCK_WRITE_OWN = "users:block:write:own";
    public static final String USERS_MUTE_WRITE_OWN = "users:mute:write:own";
    public static final String USERS_RESTRICT_WRITE_OWN = "users:restrict:write:own";
    public static final String USERS_FOLLOW_WRITE_OWN = "users:follow:write:own";
    public static final String USERS_FRIEND_REQUEST_WRITE_OWN = "users:friend:request:write:own";
    public static final String USERS_CLOSEFRIENDS_WRITE_OWN = "users:closefriends:write:own";
    public static final String USERS_FRIENDLIST_READ = "users:friendlist:read";
    public static final String USERS_FOLLOWINGLIST_READ = "users:followinglist:read";
    public static final String USERS_FOLLOWERSLIST_READ = "users:followerslist:read";
    public static final String USERS_DISCOVERY_CONTACTS = "users:discovery:contacts";
    /**
     * Create, list and revoke one's own invite links. Own-scoped with no {@code :any} counterpart: staff have no
     * reason to mint or read somebody else's links, and a link's token is shown to its creator exactly once.
     */
    public static final String USERS_INVITE_WRITE_OWN = "users:invite:write:own";
    /**
     * Read one's own search history.
     *
     * <p>Own-scoped with no {@code :any} counterpart, and there will not be one. A search history is
     * frequently the most sensitive thing the platform holds about somebody — people search for illnesses,
     * for lawyers, for their exes — and no staff role has a reason to read one. A support agent investigating
     * "search doesn't find my friend" needs the query that failed, which the person can supply themselves.
     */
    public static final String USERS_SEARCH_HISTORY_READ_OWN = "users:search-history:read:own";
    /** Clear one's own search history. Separate from reading, because erasing is the more important half. */
    public static final String USERS_SEARCH_HISTORY_CLEAR_OWN = "users:search-history:clear:own";
    public static final String USERS_NOTIFICATION_PREFS_WRITE_OWN = "users:notification-prefs:write:own";
    public static final String USERS_PII_READ_CASE = "users:pii:read:case";

    // ------------------------------------------------------------------ posts / stories / video
    public static final String POSTS_POST_CREATE = "posts:post:create";
    public static final String POSTS_POST_READ = "posts:post:read";
    public static final String POSTS_POST_UPDATE_OWN = "posts:post:update:own";
    public static final String POSTS_POST_AUDIENCE_WRITE_OWN = "posts:post:audience:write:own";
    public static final String POSTS_POST_DELETE_OWN = "posts:post:delete:own";
    public static final String POSTS_POST_PIN_OWN = "posts:post:pin:own";
    public static final String POSTS_DRAFT_WRITE_OWN = "posts:draft:write:own";
    public static final String POSTS_REACTION_WRITE = "posts:reaction:write";
    public static final String POSTS_SHARE_WRITE = "posts:share:write";
    public static final String POSTS_BOOKMARK_WRITE_OWN = "posts:bookmark:write:own";
    public static final String POSTS_INSIGHTS_READ_OWN = "posts:insights:read:own";
    public static final String POSTS_POST_READ_CASE = "posts:post:read:case";
    /**
     * Schedule a post for later. {@code CREATOR}/{@code BUSINESS} only, per {@code RBAC_MATRIX.md} §4.3.
     *
     * <p>Gated by role rather than open to everyone because a scheduler is the single most useful tool for
     * coordinated inauthentic posting: it turns "be online at 6pm in four timezones" into a form. Creators have
     * a legible reason to want it and an account with a name attached to lose.
     */
    public static final String POSTS_SCHEDULE_WRITE_OWN = "posts:schedule:write:own";
    /** Follow a hashtag, so its posts reach the follower's discover surface. */
    public static final String POSTS_HASHTAG_FOLLOW_OWN = "posts:hashtag:follow:own";

    // ------------------------------------------------------------------ stories
    // Under the `posts` domain rather than a `stories` one, matching RBAC_MATRIX.md §3.3 — "includes posts,
    // stories, and short video". The domain is the product area a user recognises, not the Java package.
    public static final String POSTS_STORY_CREATE = "posts:story:create";
    public static final String POSTS_STORY_READ = "posts:story:read";
    /**
     * See who watched one's own story.
     *
     * <p>Own-scoped with no {@code :any} counterpart, and there will not be one. A viewer list is a record of
     * other people's attention, and no staff role has a reason to read one — a moderator investigating a
     * reported story needs the story, not the list of who saw it.
     */
    public static final String POSTS_STORY_VIEWERS_READ_OWN = "posts:story:viewers:read:own";
    public static final String POSTS_STORY_DELETE_OWN = "posts:story:delete:own";

    // ------------------------------------------------------------------ short video
    public static final String POSTS_SHORTVIDEO_CREATE = "posts:shortvideo:create";
    public static final String POSTS_SHORTVIDEO_READ = "posts:shortvideo:read";

    // ---------------------------------------------------------------- feed
    /** Read one's own feeds. Own-account only; there is no permission to read somebody else's feed. */
    public static final String FEED_READ_OWN = "feed:read:own";
    /** Record "not interested" / "hide" against one's own feed. */
    public static final String FEED_SIGNAL_WRITE_OWN = "feed:signal:write:own";
    /**
     * Report which posts were actually shown, for one's own feed.
     *
     * <p>Separate from {@link #FEED_SIGNAL_WRITE_OWN} because the two say opposite things about consent. A
     * negative signal is something a person deliberately told the product; an impression is something the
     * product observed about them. They should be revocable independently — a future "stop personalising from
     * what I look at" setting takes this one away and leaves the other — and folding them into one permission
     * would make that a schema change rather than a grant change.
     */
    public static final String FEED_IMPRESSION_WRITE_OWN = "feed:impression:write:own";

    // ---------------------------------------------------------------- notifications
    /**
     * Read one's own notification tray.
     *
     * <p>There is deliberately no {@code :any} counterpart. A tray lists who interacted with a person and
     * when, and no staff role has a reason to read one — a support agent investigating "I got no notification"
     * does not need its contents to do that.
     */
    public static final String NOTIFICATIONS_READ_OWN = "notifications:read:own";
    /** Mark one's own notifications read. */
    public static final String NOTIFICATIONS_WRITE_OWN = "notifications:write:own";

    // ------------------------------------------------------------------ comments
    public static final String COMMENTS_COMMENT_CREATE = "comments:comment:create";
    public static final String COMMENTS_COMMENT_READ = "comments:comment:read";
    public static final String COMMENTS_COMMENT_UPDATE_OWN = "comments:comment:update:own";
    public static final String COMMENTS_COMMENT_DELETE_OWN = "comments:comment:delete:own";
    public static final String COMMENTS_COMMENT_DELETE_ON_OWN_CONTENT =
            "comments:comment:delete:on-own-content";
    public static final String COMMENTS_COMMENT_HIDE_ON_OWN_CONTENT =
            "comments:comment:hide:on-own-content";
    public static final String COMMENTS_COMMENT_PIN_ON_OWN_CONTENT =
            "comments:comment:pin:on-own-content";
    public static final String COMMENTS_CONTROLS_WRITE_OWN = "comments:controls:write:own";
    public static final String COMMENTS_APPROVAL_MANAGE_OWN = "comments:approval:manage:own";
    public static final String COMMENTS_REACTION_WRITE = "comments:reaction:write";

    // ------------------------------------------------------------------ media
    public static final String MEDIA_UPLOAD_TICKET_CREATE = "media:upload:ticket:create";
    public static final String MEDIA_ASSET_READ = "media:asset:read";
    public static final String MEDIA_ALT_TEXT_WRITE_OWN = "media:alt-text:write:own";
    public static final String MEDIA_ASSET_DELETE_OWN = "media:asset:delete:own";
    public static final String MEDIA_LIMITS_ELEVATED = "media:limits:elevated";
    public static final String MEDIA_ASSET_READ_CASE = "media:asset:read:case";

    // ------------------------------------------------------------------ messaging
    public static final String MESSAGING_CONVERSATION_CREATE = "messaging:conversation:create";
    public static final String MESSAGING_CONVERSATION_READ_MEMBER = "messaging:conversation:read:member";
    public static final String MESSAGING_CONVERSATION_LIST_OWN = "messaging:conversation:list:own";
    public static final String MESSAGING_CONVERSATION_LEAVE_MEMBER = "messaging:conversation:leave:member";
    public static final String MESSAGING_CONVERSATION_MUTE_MEMBER = "messaging:conversation:mute:member";
    public static final String MESSAGING_MESSAGE_SEND_MEMBER = "messaging:message:send:member";
    public static final String MESSAGING_MESSAGE_READ_MEMBER = "messaging:message:read:member";
    public static final String MESSAGING_MESSAGE_DELETE_OWN = "messaging:message:delete:own";
    public static final String MESSAGING_MESSAGE_DELETE_FOR_SELF = "messaging:message:delete:for-self";
    public static final String MESSAGING_RECEIPT_WRITE_OWN = "messaging:receipt:write:own";
    public static final String MESSAGING_TYPING_WRITE_OWN = "messaging:typing:write:own";
    public static final String MESSAGING_REQUEST_MANAGE_OWN = "messaging:request:manage:own";
    public static final String MESSAGING_GROUP_MANAGE_ADMIN = "messaging:group:manage:admin";
    public static final String MESSAGING_CONVERSATION_REPORT_MEMBER = "messaging:conversation:report:member";

    // ------------------------------------------------------------------ communities
    public static final String COMMUNITIES_COMMUNITY_CREATE = "communities:community:create";
    public static final String COMMUNITIES_COMMUNITY_READ = "communities:community:read";
    public static final String COMMUNITIES_COMMUNITY_UPDATE_OWNER = "communities:community:update:owner";
    public static final String COMMUNITIES_COMMUNITY_DELETE_OWNER = "communities:community:delete:owner";
    public static final String COMMUNITIES_COMMUNITY_QUARANTINE_ANY = "communities:community:quarantine:any";
    public static final String COMMUNITIES_MEMBERSHIP_JOIN = "communities:membership:join";
    public static final String COMMUNITIES_MEMBERSHIP_LEAVE = "communities:membership:leave";
    public static final String COMMUNITIES_MEMBERSHIP_APPROVE_MODERATOR =
            "communities:membership:approve:moderator";
    public static final String COMMUNITIES_MEMBERSHIP_REMOVE_MODERATOR =
            "communities:membership:remove:moderator";
    public static final String COMMUNITIES_BAN_WRITE_MODERATOR = "communities:ban:write:moderator";
    public static final String COMMUNITIES_ROLE_ASSIGN_OWNER = "communities:role:assign:owner";
    public static final String COMMUNITIES_POST_MODERATE_MODERATOR = "communities:post:moderate:moderator";
    public static final String COMMUNITIES_RULE_WRITE_MODERATOR = "communities:rule:write:moderator";
    public static final String COMMUNITIES_INVITE_WRITE_MEMBER = "communities:invite:write:member";
    public static final String COMMUNITIES_REPORT_READ_MODERATOR = "communities:report:read:moderator";

    // ------------------------------------------------------------------ pages
    // Every `:admin` permission is granted to the CREATOR/BUSINESS roles and decided per page by
    // PageAuthority — the same container-scoped ABAC shape the community `:owner` permissions use. Holding
    // `pages:page:update:admin` does not identify which page.
    public static final String PAGES_PAGE_CREATE = "pages:page:create";
    public static final String PAGES_PAGE_READ = "pages:page:read";
    public static final String PAGES_PAGE_UPDATE_ADMIN = "pages:page:update:admin";
    public static final String PAGES_PAGE_DELETE_ADMIN = "pages:page:delete:admin";
    public static final String PAGES_ROLE_ASSIGN_ADMIN = "pages:role:assign:admin";
    public static final String PAGES_POST_PUBLISH_ADMIN = "pages:post:publish:admin";
    public static final String PAGES_INSIGHTS_READ_ADMIN = "pages:insights:read:admin";
    public static final String PAGES_VERIFICATION_REQUEST_ADMIN = "pages:verification:request:admin";
    /** Grant or revoke a verification badge. Staff only, audited, and never self-serve. */
    public static final String PAGES_VERIFICATION_DECIDE_ANY = "pages:verification:decide:any";

    // ------------------------------------------------------------------ events
    public static final String EVENTS_EVENT_CREATE = "events:event:create";
    public static final String EVENTS_EVENT_READ = "events:event:read";
    public static final String EVENTS_EVENT_UPDATE_HOST = "events:event:update:host";
    public static final String EVENTS_EVENT_CANCEL_HOST = "events:event:cancel:host";
    public static final String EVENTS_COHOST_ASSIGN_HOST = "events:cohost:assign:host";
    public static final String EVENTS_RSVP_WRITE = "events:rsvp:write";
    public static final String EVENTS_INVITE_WRITE_HOST = "events:invite:write:host";
    /**
     * See the attendee list.
     *
     * <p>Host-scoped. Attendance at an event is a statement about somebody's whereabouts at a particular time,
     * so the list is not a public property of the event even when the event is public — a non-host sees counts
     * and the people they already know are going, never the roster.
     */
    public static final String EVENTS_ATTENDEE_READ_HOST = "events:attendee:read:host";

    // ------------------------------------------------------------------ recommendations
    /**
     * Read one's own suggestions.
     *
     * <p>Own-scoped with no {@code :any} counterpart, and there will not be one. A suggestion set is derived from
     * somebody's entire social graph — who they know, who follows them, what they are in — so it is one of the most
     * revealing objects the product can produce about a person. No staff role has a reason to read one.
     */
    public static final String RECOMMENDATIONS_READ_OWN = "recommendations:read:own";
    /**
     * Record accept/dismiss feedback on one's own suggestions.
     *
     * <p>Separate from reading for the same reason {@code feed:signal:write:own} is separate from
     * {@code feed:read:own}: a dismissal is something the person deliberately told the product, and it should be
     * revocable independently of their ability to see suggestions at all.
     */
    public static final String RECOMMENDATIONS_FEEDBACK_WRITE_OWN = "recommendations:feedback:write:own";

    // ------------------------------------------------------------------ reports / appeals
    public static final String REPORTS_REPORT_CREATE = "reports:report:create";
    public static final String REPORTS_REPORT_READ_OWN = "reports:report:read:own";
    public static final String REPORTS_REPORT_WITHDRAW_OWN = "reports:report:withdraw:own";
    public static final String REPORTS_REPORT_READ_ANY = "reports:report:read:any";
    public static final String REPORTS_REPORT_TRIAGE = "reports:report:triage";
    public static final String APPEALS_APPEAL_CREATE_OWN = "appeals:appeal:create:own";
    public static final String APPEALS_APPEAL_READ_OWN = "appeals:appeal:read:own";
    public static final String APPEALS_APPEAL_READ_ANY = "appeals:appeal:read:any";
    public static final String APPEALS_APPEAL_ASSIGN = "appeals:appeal:assign";
    public static final String APPEALS_APPEAL_DECIDE = "appeals:appeal:decide";
    public static final String APPEALS_APPEAL_DECIDE_SEVERE = "appeals:appeal:decide:severe";

    // ------------------------------------------------------------------ moderation
    public static final String MODERATION_QUEUE_READ = "moderation:queue:read";
    public static final String MODERATION_CASE_READ = "moderation:case:read";
    public static final String MODERATION_CASE_ASSIGN_SELF = "moderation:case:assign:self";
    public static final String MODERATION_CASE_ASSIGN_ANY = "moderation:case:assign:any";
    public static final String MODERATION_CASE_REASSIGN = "moderation:case:reassign";
    public static final String MODERATION_CASE_RELEASE = "moderation:case:release";
    public static final String MODERATION_CASE_ESCALATE = "moderation:case:escalate";
    public static final String MODERATION_CASE_COMMENT = "moderation:case:comment";
    /**
     * Open a case on a piece of content or an account without a user report ({@code source_type = STAFF_RAISED}).
     *
     * <p>Held by the reviewer roles only. Opening a case is not a decision — the case enters the ordinary queue and
     * is decided through the claim/decide path like any other — but it does put content in front of reviewers and,
     * for an immediate-escalation reason, contain it pending review. {@code SUPPORT} escalates an existing case; it
     * does not open one.
     */
    public static final String MODERATION_CASE_CREATE = "moderation:case:create";
    public static final String MODERATION_DECISION_CREATE = "moderation:decision:create";
    public static final String MODERATION_DECISION_CREATE_SEVERE = "moderation:decision:create:severe";
    public static final String MODERATION_CONTENT_REMOVE = "moderation:content:remove";
    public static final String MODERATION_CONTENT_LABEL = "moderation:content:label";
    public static final String MODERATION_CONTENT_RESTRICT_REACH = "moderation:content:restrict-reach";
    public static final String MODERATION_USER_WARN = "moderation:user:warn";
    public static final String MODERATION_USER_RESTRICT_FEATURE = "moderation:user:restrict-feature";
    public static final String MODERATION_USER_SUSPEND = "moderation:user:suspend";
    public static final String MODERATION_USER_BAN = "moderation:user:ban";
    public static final String MODERATION_USER_UNBAN = "moderation:user:unban";
    public static final String MODERATION_STRIKE_ADJUST = "moderation:strike:adjust";
    public static final String MODERATION_MESSAGE_READ_CASE = "moderation:message:read:case";
    public static final String MODERATION_POLICY_WRITE = "moderation:policy:write";
    public static final String MODERATION_WELLBEING_OPTOUT_OWN = "moderation:wellbeing:optout:own";

    // ------------------------------------------------------------------ admin
    public static final String ADMIN_USER_SEARCH = "admin:user:search";
    public static final String ADMIN_USER_READ = "admin:user:read";
    public static final String ADMIN_USER_CONTACT_READ_CASE = "admin:user:contact:read:case";
    public static final String ADMIN_USER_STATE_WRITE = "admin:user:state:write";
    public static final String ADMIN_STAFF_READ = "admin:staff:read";
    public static final String ADMIN_STAFF_CREATE = "admin:staff:create";
    public static final String ADMIN_STAFF_DISABLE = "admin:staff:disable";
    public static final String ADMIN_ROLE_GRANT = "admin:role:grant";
    public static final String ADMIN_ROLE_REVOKE = "admin:role:revoke";
    public static final String ADMIN_PERMISSION_READ = "admin:permission:read";
    public static final String ADMIN_ANNOUNCEMENT_WRITE = "admin:announcement:write";
    public static final String ADMIN_APPROVAL_GRANT = "admin:approval:grant";
    public static final String ADMIN_DATA_REQUEST_EXECUTE = "admin:data-request:execute";

    /**
     * Reading and resolving the dead-letter work queue.
     *
     * <p>Held by {@code OPERATIONS_ADMIN} despite that role being documented as having "no access to an
     * individual's data", and the distinction is worth stating because it looks like an exception. A
     * dead-letter entry carries an event type, a handler name, an error string and an opaque
     * {@code aggregate_id}. It contains no profile, no content and no contact detail — event payloads are
     * held to identifiers and immutable facts by {@code EventPayloadPiiTest} — and an operations admin holds
     * no {@code admin:user:read}, so a UUID in this queue cannot be turned into a person by the role that can
     * see it. What they are being shown is the transport, which is the thing they are on call for.
     */
    public static final String ADMIN_DEAD_LETTER_READ = "admin:dead-letter:read";
    public static final String ADMIN_DEAD_LETTER_RESOLVE = "admin:dead-letter:resolve";

    /**
     * Generate, read and publish moderation transparency reports.
     *
     * <p>In {@code admin:} rather than {@code moderation:} on purpose. A report is suppressed aggregate counts — no
     * case, no person, no content — and {@code ADMIN} must be able to publish one while holding no enforcement power
     * ({@code RolePermissionsTest.adminCanGrantRolesAndCannotModerate} sweeps the {@code moderation:} namespace).
     */
    public static final String ADMIN_TRANSPARENCY_REPORT_WRITE = "admin:transparency-report:write";

    /**
     * Read the system incident log ({@code admin_incident}, V1070): title, severity, status, times, staff summary.
     *
     * <p>Every staff role holds it. An incident record is about the platform, not a person — whoever is on call, in
     * whichever function, needs to know "is something already declared" before starting to diagnose it.
     */
    public static final String ADMIN_INCIDENT_READ = "admin:incident:read";

    /**
     * Open, update and resolve incidents. {@code OPERATIONS_ADMIN}, {@code ADMIN} and {@code SUPER_ADMIN}: the roles
     * that run the platform during one. Distinct from {@code security:incident:declare}, which raises a
     * <em>security</em> incident to the security team and is held far more widely.
     */
    public static final String ADMIN_INCIDENT_WRITE = "admin:incident:write";

    // ------------------------------------------------------------------ flags / config
    public static final String FLAGS_READ = "flags:read";
    public static final String FLAGS_WRITE = "flags:write";
    public static final String FLAGS_TARGETING_WRITE = "flags:targeting:write";
    public static final String FLAGS_KILLSWITCH_WRITE = "flags:killswitch:write";
    public static final String CONFIG_READ = "config:read";
    public static final String CONFIG_WRITE = "config:write";
    public static final String CONFIG_RATELIMIT_WRITE = "config:ratelimit:write";

    // ------------------------------------------------------------------ analytics / audit / security
    public static final String ANALYTICS_DASHBOARD_READ = "analytics:dashboard:read";
    public static final String ANALYTICS_METRIC_READ_AGGREGATE = "analytics:metric:read:aggregate";
    public static final String ANALYTICS_COHORT_READ_AGGREGATE = "analytics:cohort:read:aggregate";
    public static final String ANALYTICS_CREATOR_INSIGHTS_READ_OWN = "analytics:creator-insights:read:own";
    public static final String AUDIT_LOG_READ_OWN_ACTIONS = "audit:log:read:own-actions";
    public static final String AUDIT_LOG_READ = "audit:log:read";
    public static final String AUDIT_LOG_SEARCH = "audit:log:search";
    public static final String AUDIT_INTEGRITY_VERIFY = "audit:integrity:verify";
    public static final String SECURITY_SESSION_READ_ANY = "security:session:read:any";
    public static final String SECURITY_SESSION_REVOKE_ANY = "security:session:revoke:any";
    public static final String SECURITY_ALERT_READ = "security:alert:read";
    public static final String SECURITY_ALERT_TRIAGE = "security:alert:triage";
    public static final String SECURITY_INCIDENT_DECLARE = "security:incident:declare";
    public static final String SECURITY_BLOCKLIST_WRITE = "security:blocklist:write";
    public static final String SECURITY_TRUST_LEVEL_OVERRIDE = "security:trust-level:override";

    /**
     * The reserved, unimplemented namespace.
     *
     * <p>Catalogued now purely so that no T&S role can accidentally inherit billing power when
     * billing eventually ships ({@code RBAC_MATRIX.md} §4.15). Every route under it returns
     * {@code 501 NOT_IMPLEMENTED} today.
     */
    public static final String BILLING_NAMESPACE = "billing:";

    /** Domains are a closed set. A permission outside them fails {@code PermissionCatalogueTest}. */
    public static final java.util.Set<String> DOMAINS = java.util.Set.of(
            "auth", "users", "posts", "comments", "media", "messaging", "communities", "pages",
            "events", "feed", "notifications", "recommendations", "moderation", "reports",
            "appeals", "admin", "flags", "config", "analytics", "audit", "security", "billing");

    /** Validates the {@code <domain>:<action>[:<scope>]} grammar. */
    public static boolean isWellFormed(String permission) {
        if (permission == null || permission.isBlank()) {
            return false;
        }
        String[] parts = permission.split(":");
        if (parts.length < 2 || parts.length > 4) {
            return false;
        }
        if (!DOMAINS.contains(parts[0])) {
            return false;
        }
        for (String part : parts) {
            if (part.isBlank() || !part.matches("[a-z0-9-]+")) {
                return false;
            }
        }
        return true;
    }
}
