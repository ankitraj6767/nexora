-- ============================================================================
-- V1011 - Reference data, runtime configuration defaults, and audit-log grants
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Moderation policy version 1
--
-- The full 32-reason taxonomy from docs/moderation/MODERATION_SYSTEM.md section 2,
-- as data. Severity drives queue, SLA, reviewer floor and enforcement ceiling.
--
-- auto_action is deliberately restrictive: where it is present it acts on CONTENT
-- only, and never on an account. No automated path warns, restricts, suspends or
-- bans anyone - a human decides every account-level action (section 1.2 principle 1).
-- ---------------------------------------------------------------------------

INSERT INTO moderation_policy (version, taxonomy, triage_weights, change_note) VALUES (
    1,
    '{
      "CHILD_SAFETY":                     {"severity":5,"slaMinutes":15,"autoAction":"HASH_MATCH_REMOVE_PENDING_CONFIRMATION","escalation":"IMMEDIATE"},
      "TERRORISM_OR_VIOLENT_EXTREMISM":   {"severity":5,"slaMinutes":15,"autoAction":"HASH_MATCH_REMOVE_PENDING_CONFIRMATION","escalation":"IMMEDIATE"},
      "NON_CONSENSUAL_INTIMATE_IMAGERY":  {"severity":5,"slaMinutes":30,"autoAction":"HASH_MATCH_REMOVE_PENDING_CONFIRMATION","escalation":"CRITICAL_QUEUE"},
      "VIOLENT_THREAT":                   {"severity":5,"slaMinutes":30,"autoAction":null,"escalation":"CRITICAL_QUEUE"},
      "HUMAN_EXPLOITATION":               {"severity":5,"slaMinutes":30,"autoAction":null,"escalation":"CRITICAL_QUEUE"},
      "SELF_HARM_OR_SUICIDE":             {"severity":5,"slaMinutes":30,"autoAction":"SUPPORTIVE_INTERSTITIAL","escalation":"CRITICAL_QUEUE"},
      "UNDERAGE_USER":                    {"severity":5,"slaMinutes":120,"autoAction":null,"escalation":"MINOR_SAFETY"},
      "HATE_SPEECH":                      {"severity":4,"slaMinutes":120,"autoAction":null,"escalation":null},
      "HARASSMENT_OR_BULLYING":           {"severity":4,"slaMinutes":120,"autoAction":null,"escalation":null},
      "GRAPHIC_VIOLENCE":                 {"severity":4,"slaMinutes":120,"autoAction":"HASH_MATCH_LABEL_SENSITIVE","escalation":null},
      "SEXUAL_SOLICITATION":              {"severity":4,"slaMinutes":240,"autoAction":null,"escalation":null},
      "ADULT_SEXUAL_CONTENT":             {"severity":3,"slaMinutes":720,"autoAction":"HASH_MATCH_LABEL_AGE_RESTRICTED","escalation":null},
      "REGULATED_GOODS":                  {"severity":3,"slaMinutes":720,"autoAction":null,"escalation":null},
      "MALWARE_OR_PHISHING_LINK":         {"severity":4,"slaMinutes":120,"autoAction":"BLOCKLIST_DOMAIN_STRIP","escalation":null},
      "SCAM_OR_FRAUD":                    {"severity":4,"slaMinutes":240,"autoAction":"BLOCKLIST_DOMAIN_STRIP","escalation":null},
      "PRIVACY_VIOLATION":                {"severity":4,"slaMinutes":240,"autoAction":null,"escalation":null},
      "IMPERSONATION":                    {"severity":3,"slaMinutes":720,"autoAction":null,"escalation":null},
      "ANIMAL_ABUSE":                     {"severity":3,"slaMinutes":720,"autoAction":null,"escalation":null},
      "EATING_DISORDER_PROMOTION":        {"severity":3,"slaMinutes":720,"autoAction":"SUPPORTIVE_INTERSTITIAL","escalation":null},
      "MISINFORMATION_HARMFUL":           {"severity":3,"slaMinutes":720,"autoAction":null,"escalation":null},
      "CIVIC_INTEGRITY":                  {"severity":3,"slaMinutes":720,"autoAction":null,"escalation":null},
      "INTELLECTUAL_PROPERTY":            {"severity":2,"slaMinutes":2880,"autoAction":null,"escalation":"IP_LEGAL"},
      "SPAM":                             {"severity":2,"slaMinutes":2880,"autoAction":"RATE_THROTTLE_AND_HIDE_DUPLICATES","escalation":null},
      "FAKE_ENGAGEMENT":                  {"severity":2,"slaMinutes":2880,"autoAction":"RATE_THROTTLE","escalation":null},
      "OFF_TOPIC_OR_COMMUNITY_RULE":      {"severity":1,"slaMinutes":10080,"autoAction":null,"escalation":"COMMUNITY_FIRST"},
      "SOMETHING_ELSE":                   {"severity":2,"slaMinutes":2880,"autoAction":null,"escalation":null},
      "ACCOUNT_COMPROMISED":              {"severity":4,"slaMinutes":120,"autoAction":null,"escalation":"ACCOUNT_SECURITY"},
      "COORDINATED_INAUTHENTIC_BEHAVIOUR":{"severity":4,"slaMinutes":240,"autoAction":null,"escalation":null},
      "PLATFORM_MANIPULATION":            {"severity":3,"slaMinutes":720,"autoAction":"READ_BUDGET_REDUCTION","escalation":null},
      "HARASSMENT_BRIGADING":             {"severity":4,"slaMinutes":60,"autoAction":"VICTIM_PROTECTIVE_TOGGLE_OFFER","escalation":null},
      "HARASSMENT_BLOCK_EVASION":         {"severity":4,"slaMinutes":120,"autoAction":"PREEMPTIVE_BLOCK","escalation":null},
      "LEGAL_REMOVAL_REQUEST":            {"severity":4,"slaMinutes":2880,"autoAction":null,"escalation":"LEGAL_ORDERS"}
    }'::jsonb,
    -- Weights sum to 100 on the positive terms. reporterAbuse is subtractive: mass
    -- false reporting must not become a weapon for moving a target up the queue.
    '{
      "severityNorm":            30,
      "velocityNorm":            15,
      "victimVulnerability":     15,
      "subjectHistory":          12,
      "reporterCredibility":      8,
      "contentReach":             8,
      "relationshipSignal":       5,
      "accountRiskSignal":        4,
      "duplicateContentSignal":   3,
      "reporterAbuseSignal":    -10
    }'::jsonb,
    'Initial taxonomy and triage weights. See docs/moderation/MODERATION_SYSTEM.md sections 2 and 4.'
);

-- ---------------------------------------------------------------------------
-- Interest topics
--
-- Keys only. Display names resolve from message bundles, so adding Hindi (or any
-- other language) is a resource file rather than a data migration.
-- ---------------------------------------------------------------------------

INSERT INTO profiles_interest_topic (id, key, category, sort_order) VALUES
    (gen_random_uuid(), 'music',           'arts',      10),
    (gen_random_uuid(), 'film-tv',         'arts',      20),
    (gen_random_uuid(), 'photography',     'arts',      30),
    (gen_random_uuid(), 'art-design',      'arts',      40),
    (gen_random_uuid(), 'writing',         'arts',      50),
    (gen_random_uuid(), 'cricket',         'sport',     60),
    (gen_random_uuid(), 'football',        'sport',     70),
    (gen_random_uuid(), 'fitness',         'sport',     80),
    (gen_random_uuid(), 'esports',         'sport',     90),
    (gen_random_uuid(), 'technology',      'tech',     100),
    (gen_random_uuid(), 'programming',     'tech',     110),
    (gen_random_uuid(), 'ai-ml',           'tech',     120),
    (gen_random_uuid(), 'startups',        'business', 130),
    (gen_random_uuid(), 'finance',         'business', 140),
    (gen_random_uuid(), 'careers',         'business', 150),
    (gen_random_uuid(), 'food-cooking',    'lifestyle',160),
    (gen_random_uuid(), 'travel',          'lifestyle',170),
    (gen_random_uuid(), 'fashion',         'lifestyle',180),
    (gen_random_uuid(), 'home-garden',     'lifestyle',190),
    (gen_random_uuid(), 'parenting',       'lifestyle',200),
    (gen_random_uuid(), 'pets',            'lifestyle',210),
    (gen_random_uuid(), 'health-wellbeing','lifestyle',220),
    (gen_random_uuid(), 'science',         'knowledge',230),
    (gen_random_uuid(), 'history',         'knowledge',240),
    (gen_random_uuid(), 'books',           'knowledge',250),
    (gen_random_uuid(), 'education',       'knowledge',260),
    (gen_random_uuid(), 'environment',     'knowledge',270),
    (gen_random_uuid(), 'gaming',          'hobbies',  280),
    (gen_random_uuid(), 'diy-crafts',      'hobbies',  290),
    (gen_random_uuid(), 'automotive',      'hobbies',  300),
    (gen_random_uuid(), 'comedy',          'culture',  310),
    (gen_random_uuid(), 'news-current',    'culture',  320),
    (gen_random_uuid(), 'local-community', 'culture',  330),
    (gen_random_uuid(), 'spirituality',    'culture',  340);

-- ---------------------------------------------------------------------------
-- Runtime configuration defaults
--
-- min_value / max_value bound what a runtime change may do. A rate limiter cannot
-- be raised beyond 10x its baseline or set to zero through configuration -
-- disabling one requires a kill switch and an incident reference, because "raise
-- the limit" is the first instinct during an incident and an unbounded raise is
-- indistinguishable from turning the control off.
-- ---------------------------------------------------------------------------

INSERT INTO featureflags_config (key, value, value_type, description, min_value, max_value) VALUES
    ('feed.fanout-threshold', '10000', 'INTEGER',
     'Follower count above which an author is served by pull rather than write fan-out.', 100, 10000000),
    ('feed.timeline-max-entries', '800', 'INTEGER',
     'Timeline rows retained per user. Nobody scrolls past this and unbounded growth is an outage.', 50, 5000),
    ('feed.min-followed-share-percent', '70', 'INTEGER',
     'Floor on the share of home-feed impressions from followed or friend accounts (PRD.md P1).', 0, 100),
    ('media.max-image-bytes', '26214400', 'INTEGER', 'Maximum image upload size.', 1048576, 104857600),
    ('media.max-video-bytes', '536870912', 'INTEGER', 'Maximum video upload size.', 1048576, 2147483648),
    ('media.max-video-seconds', '600', 'INTEGER', 'Maximum video duration.', 5, 3600),
    ('media.max-image-megapixels', '50', 'INTEGER',
     'Pre-decode pixel ceiling. A 64000x64000 PNG decodes to about 12 GiB (THREAT_MODEL.md T-21).', 1, 200),
    ('limits.post-body-max-chars', '5000', 'INTEGER', 'Post body limit, in code points.', 100, 20000),
    ('limits.comment-body-max-chars', '2000', 'INTEGER', 'Comment body limit.', 50, 10000),
    ('limits.message-body-max-chars', '4000', 'INTEGER', 'Message body limit.', 50, 20000),
    ('limits.media-per-post', '10', 'INTEGER', 'Media items per post.', 1, 30),
    ('limits.comment-max-depth', '3', 'INTEGER',
     'Reply depth. Bounded so a thread loads in two queries, not a recursive CTE.', 1, 5),
    ('limits.page-size-max', '50', 'INTEGER', 'Maximum page size on any list endpoint.', 1, 100),
    ('stories.duration-hours', '24', 'INTEGER', 'Story lifetime.', 1, 168),
    ('stories.archive-days', '7', 'INTEGER', 'Author-only archive window after expiry.', 0, 90),
    ('moderation.case-lock-minutes', '20', 'INTEGER',
     'Exclusive case lock. Extendable to 60 while a reviewer is actively working.', 5, 120),
    ('moderation.appeal-window-days', '30', 'INTEGER',
     'Appeal window. An active penalty is always appealable regardless of this.', 7, 365),
    ('moderation.bulk-max-targets', '50', 'INTEGER', 'Targets per bulk enforcement request.', 1, 200),
    ('notifications.pair-hourly-cap', '5', 'INTEGER',
     'Notifications per (actor -> target) per hour. Anti-harassment (T-19).', 1, 50),
    ('notifications.pair-daily-cap', '15', 'INTEGER',
     'Notifications per (actor -> target) per day.', 1, 200),
    ('privacy.deletion-grace-days', '30', 'INTEGER',
     'Cancellation window before a deletion becomes irreversible.', 0, 90),
    ('privacy.export-cooldown-days', '30', 'INTEGER', 'Minimum interval between data exports.', 1, 365),
    ('privacy.backup-horizon-days', '35', 'INTEGER',
     'Days until the last backup containing deleted data expires. Stated to the user.', 7, 400),
    ('search.result-limit', '50', 'INTEGER', 'Maximum search results per page.', 1, 100),
    ('trust.reach-gate-enabled', 'true', 'BOOLEAN',
     'Require a verified contact before reach-granting actions.', NULL, NULL),
    ('ranker.default', 'HEURISTIC', 'STRING',
     'HEURISTIC or CHRONOLOGICAL. The fallback when the ranker throws is always CHRONOLOGICAL.', NULL, NULL);

-- ---------------------------------------------------------------------------
-- Kill switches
--
-- Permanent by design and tested quarterly. Each one turns off a subsystem while
-- leaving the rest of the product working, which is what makes a dependency failure
-- a degradation rather than an outage.
-- ---------------------------------------------------------------------------

INSERT INTO featureflags_flag (key, description, flag_type, enabled, rollout_percent, is_kill_switch)
VALUES
    ('writes.enabled', 'Master write switch. Off puts the platform in honest read-only mode.',
     'KILL_SWITCH', true, 100, true),
    ('media.uploads.enabled', 'Off keeps text posting working while the media pipeline recovers.',
     'KILL_SWITCH', true, 100, true),
    ('search.enabled', 'Off returns a friendly empty state; feed and messaging unaffected.',
     'KILL_SWITCH', true, 100, true),
    ('recommendations.enabled', 'Off falls back to non-personalised ranking.',
     'KILL_SWITCH', true, 100, true),
    ('messaging.enabled', 'Off disables sending; existing conversations stay readable.',
     'KILL_SWITCH', true, 100, true),
    ('push.enabled', 'Off leaves in-app notifications and badges correct.',
     'KILL_SWITCH', true, 100, true),
    ('signup.enabled', 'Off during an active mass-registration attack.',
     'KILL_SWITCH', true, 100, true),
    ('link-unfurl.enabled', 'Off if the unfurl worker is implicated in an SSRF finding.',
     'KILL_SWITCH', true, 100, true);

-- Phase-gated features. Off because they are not built, not because they are hidden -
-- the clients render nothing at all for an absent capability rather than a greyed-out
-- control (PRD.md P7).
INSERT INTO featureflags_flag (key, description, flag_type, enabled, rollout_percent) VALUES
    ('stories.enabled',      'Stories surface (Phase 4).',            'RELEASE', false, 0),
    ('shortvideo.enabled',   'Short-video surface (Phase 4).',        'RELEASE', false, 0),
    ('communities.enabled',  'Communities surface (Phase 5).',        'RELEASE', false, 0),
    ('pages.enabled',        'Pages surface (Phase 5).',              'RELEASE', false, 0),
    ('events.enabled',       'Events surface (Phase 5).',             'RELEASE', false, 0),
    ('creator-studio.enabled','Creator Studio surface (Phase 5).',    'RELEASE', false, 0),
    ('oauth.google.enabled', 'Google sign-in. Requires credentials.', 'RELEASE', false, 0),
    ('oauth.apple.enabled',  'Apple sign-in. Requires credentials.',  'RELEASE', false, 0),
    ('passkeys.enabled',     'WebAuthn passkeys (Phase 3).',          'RELEASE', false, 0);

-- ---------------------------------------------------------------------------
-- Audit log: protection layer 1 (grants)
--
-- Layers 2-4 are the trigger (V1008), the hash chain (application-side), and the
-- off-account S3 Object Lock archive. This is the grant layer.
--
-- The role name is created if absent so the migration is self-contained in local and
-- CI environments, where the application connects as the owner. In staging and
-- production the role already exists with narrower rights and this is a no-op
-- re-assertion.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') THEN
        CREATE ROLE nexora_app NOLOGIN;
    END IF;
END;
$$;

-- INSERT and SELECT only. No UPDATE, no DELETE, no TRUNCATE - not for the app role,
-- not for a staff role, not for SUPER_ADMIN. There is deliberately no permission in
-- the catalogue that could grant it either.
REVOKE ALL ON security_audit_event FROM PUBLIC;
GRANT INSERT, SELECT ON security_audit_event TO nexora_app;

COMMENT ON TABLE security_audit_event IS
    'Append-only. Four independent protections: (1) grants - INSERT/SELECT only; (2) a BEFORE UPDATE '
    'OR DELETE trigger that always raises; (3) a per-shard SHA-256 hash chain; (4) hourly sealed '
    'batches to S3 Object Lock in a separate AWS account. Reads of this table are themselves audited.';

-- ---------------------------------------------------------------------------
-- Default privacy settings document
--
-- Applied to every new account. Defaults are PROTECTIVE, not maximal-reach
-- (PRD.md P2): posts go to followers rather than the public web, friend requests and
-- DMs are limited to friends-of-friends, contact discovery is limited, and
-- search-engine indexing is OFF.
--
-- This is a function rather than a constant so that the identity module and the
-- seed script cannot drift apart on what "default" means.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION nexora_default_privacy_settings(age_band_in text DEFAULT 'ADULT_18_PLUS')
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE WHEN age_band_in = 'MINOR_13_17' THEN
        -- Minor accounts get materially tighter defaults, and several are not
        -- user-changeable (PRIVACY_MODEL.md section 10.1).
        '{
          "privacy": {
            "profile": {"visibility":"FRIENDS","searchability":"FRIENDS","suggest_to_others":false},
            "posts":   {"default_audience":"FRIENDS"},
            "stories": {"default_audience":"FRIENDS"},
            "friends_list":   {"visibility":"FRIENDS","count_visible":true},
            "following_list": {"visibility":"FRIENDS","count_visible":true},
            "followers_list": {"visibility":"FRIENDS"},
            "follow":   {"who_can_follow":"FRIENDS_OF_FRIENDS","approval_required":true},
            "friend":   {"who_can_send_request":"FRIENDS_OF_FRIENDS"},
            "messages": {"who_can_message":"FRIENDS","request_folder_enabled":true,
                         "who_can_add_to_group":"FRIENDS"},
            "tags":     {"who_can_tag":"FRIENDS","review_required":true},
            "mentions": {"who_can_mention":"FRIENDS"},
            "comments": {"who_can_comment":"FRIENDS","hold_for_review_from":"NO_ONE"},
            "email_discoverability":"NO_ONE",
            "phone_discoverability":"NO_ONE",
            "search_engine_indexing":false,
            "activity": {"online_status":{"visibility":"FRIENDS"},"read_receipts":{"enabled":true}},
            "notification_preview":"SENDER_ONLY",
            "data": {"personalised_recommendations":false,"analytics_telemetry":false,
                     "ad_personalisation":false}
          }
        }'::jsonb
    ELSE
        '{
          "privacy": {
            "profile": {"visibility":"EVERYONE","searchability":"EVERYONE","suggest_to_others":true},
            "posts":   {"default_audience":"FOLLOWERS"},
            "stories": {"default_audience":"FRIENDS"},
            "friends_list":   {"visibility":"FRIENDS","count_visible":true},
            "following_list": {"visibility":"EVERYONE","count_visible":true},
            "followers_list": {"visibility":"EVERYONE"},
            "follow":   {"who_can_follow":"EVERYONE","approval_required":false},
            "friend":   {"who_can_send_request":"FRIENDS_OF_FRIENDS"},
            "messages": {"who_can_message":"FRIENDS_OF_FRIENDS","request_folder_enabled":true,
                         "who_can_add_to_group":"FRIENDS"},
            "tags":     {"who_can_tag":"FRIENDS_OF_FRIENDS","review_required":true},
            "mentions": {"who_can_mention":"EVERYONE"},
            "comments": {"who_can_comment":"EVERYONE","hold_for_review_from":"NO_ONE"},
            "email_discoverability":"FRIENDS_OF_FRIENDS",
            "phone_discoverability":"FRIENDS_OF_FRIENDS",
            "search_engine_indexing":false,
            "activity": {"online_status":{"visibility":"FRIENDS"},"read_receipts":{"enabled":true}},
            "notification_preview":"SENDER_ONLY",
            "data": {"personalised_recommendations":true,"analytics_telemetry":true,
                     "ad_personalisation":false}
          }
        }'::jsonb
    END;
$$;

COMMENT ON FUNCTION nexora_default_privacy_settings(text) IS
    'Protective defaults for a new account. The single source of truth shared by the identity module '
    'and the seed scripts, so they cannot disagree about what "default" means.';

-- ---------------------------------------------------------------------------
-- Default notification preferences
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION nexora_default_notification_preferences()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT '{
      "FOLLOW":                 {"in_app":true,"push":true, "email":false},
      "FOLLOW_REQUEST":         {"in_app":true,"push":true, "email":false},
      "FRIEND_REQUEST":         {"in_app":true,"push":true, "email":true},
      "FRIEND_ACCEPTED":        {"in_app":true,"push":true, "email":false},
      "REACTION":               {"in_app":true,"push":true, "email":false},
      "COMMENT":                {"in_app":true,"push":true, "email":false},
      "REPLY":                  {"in_app":true,"push":true, "email":false},
      "MENTION":                {"in_app":true,"push":true, "email":false},
      "TAG":                    {"in_app":true,"push":true, "email":false},
      "TAG_REQUEST":            {"in_app":true,"push":true, "email":false},
      "REPOST":                 {"in_app":true,"push":false,"email":false},
      "QUOTE":                  {"in_app":true,"push":true, "email":false},
      "MESSAGE":                {"in_app":true,"push":true, "email":false},
      "MESSAGE_REQUEST":        {"in_app":true,"push":false,"email":false},
      "COMMUNITY_INVITE":       {"in_app":true,"push":true, "email":false},
      "COMMUNITY_JOIN_REQUEST": {"in_app":true,"push":true, "email":false},
      "COMMUNITY_POST_APPROVED":{"in_app":true,"push":false,"email":false},
      "EVENT_INVITE":           {"in_app":true,"push":true, "email":true},
      "EVENT_REMINDER":         {"in_app":true,"push":true, "email":false},
      "PAGE_ACTIVITY":          {"in_app":true,"push":false,"email":false},
      "CREATOR_UPDATE":         {"in_app":true,"push":false,"email":false},
      "SECURITY_ALERT":         {"in_app":true,"push":true, "email":true},
      "ENFORCEMENT_NOTICE":     {"in_app":true,"push":true, "email":true},
      "APPEAL_DECIDED":         {"in_app":true,"push":true, "email":true},
      "STRIKE_EXPIRED":         {"in_app":true,"push":false,"email":false},
      "MEDIA_FAILED":           {"in_app":true,"push":true, "email":false},
      "DATA_REQUEST_READY":     {"in_app":true,"push":true, "email":true},
      "SYSTEM":                 {"in_app":true,"push":false,"email":false}
    }'::jsonb;
$$;

COMMENT ON FUNCTION nexora_default_notification_preferences() IS
    'Security, enforcement, appeal and data-request notifications default to email as well as push: '
    'they are the ones a user must not miss, and they are not marketing.';

-- MESSAGE_REQUEST defaults to push=false deliberately. A request folder that pings
-- you defeats its own purpose (THREAT_MODEL.md section 7.4).
