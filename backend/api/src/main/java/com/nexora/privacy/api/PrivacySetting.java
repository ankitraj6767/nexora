package com.nexora.privacy.api;

import java.util.Arrays;
import java.util.Map;
import java.util.Optional;

/**
 * The privacy setting catalogue: key, type, and default.
 *
 * <p>An enum rather than free-form strings so that a typo in a setting key is a compile error instead of
 * a silent fall-through to a default — which would be a privacy failure that no test would notice,
 * because reading a missing key returns "the default" and the default is usually permissive enough to
 * look like it worked.
 *
 * <h2>Defaults are protective, and that is a product decision</h2>
 * A new account's posts default to {@code FOLLOWERS}, its friend list to {@code FRIENDS}, and search-engine
 * indexing to off. Minors get tighter defaults still, applied in {@link #defaultFor}. The reasoning: a
 * user who wants more reach will go looking for the setting, whereas a user who is exposed by a default
 * they never saw has already been harmed by the time they find it. Defaulting open optimises for
 * engagement metrics at the expense of the people least able to notice.
 *
 * <h2>Explicit versus defaulted</h2>
 * {@code privacy_settings.explicit_keys} records which keys the user actually chose. A key that is absent
 * follows the live default and moves if we change it; a key that is present keeps the user's value
 * forever, even if the default later widens ({@code PRIVACY_MODEL.md} §2.4). Without that distinction,
 * shipping a more permissive default would silently overwrite deliberate choices.
 */
public enum PrivacySetting {

    // ---------------------------------------------------------------- profile
    PROFILE_VISIBILITY("privacy.profile.visibility", Kind.LEVEL, PrivacyLevel.EVERYONE),
    PROFILE_SEARCHABILITY("privacy.profile.searchability", Kind.LEVEL, PrivacyLevel.EVERYONE),
    PROFILE_SUGGEST_TO_OTHERS("privacy.profile.suggest_to_others", Kind.BOOLEAN, Boolean.TRUE),
    PROFILE_BIO_VISIBILITY("privacy.profile.bio_visibility", Kind.LEVEL, PrivacyLevel.EVERYONE),
    PROFILE_LOCATION_VISIBILITY("privacy.profile.location_visibility", Kind.LEVEL, PrivacyLevel.FOLLOWERS),
    PROFILE_WORK_EDUCATION_VISIBILITY("privacy.profile.work_education_visibility",
            Kind.LEVEL, PrivacyLevel.FOLLOWERS),
    /**
     * Who may see the Communities tab on this profile: the communities this account belongs to.
     *
     * <p>Separate from {@link #PROFILE_VISIBILITY} because membership is an affiliation, and an affiliation can
     * say more than a profile does — a support group, a faith, a union. Even when allowed, a non-owner only ever
     * sees {@code PUBLIC} communities, plus {@code RESTRICTED} ones they are also in; {@code PRIVATE} ones never.
     */
    PROFILE_COMMUNITIES_VISIBILITY("privacy.profile.communities_visibility", Kind.LEVEL, PrivacyLevel.EVERYONE),
    /**
     * Who may see this account's birthday — month and day, plus the year only when the owner also turned on
     * {@code showBirthYear} on the profile (V1074).
     *
     * <p>{@code NO_ONE} by default for everybody: a date of birth is an identity-verification answer at banks and
     * phone companies, so showing it is always an opt-in. For a minor it is not merely the default but the only value
     * ({@link #minorForcedValue()}): the write is refused and the profile read withholds it regardless of the stored
     * value, because a child's birthday on a public profile is a grooming opener.
     */
    PROFILE_BIRTHDAY_VISIBILITY("privacy.profile.birthday_visibility", Kind.LEVEL, PrivacyLevel.NO_ONE),

    // ---------------------------------------------------------------- graph lists
    FRIENDS_LIST_VISIBILITY("privacy.graph.friends_list_visibility", Kind.LEVEL, PrivacyLevel.FRIENDS),
    FOLLOWING_LIST_VISIBILITY("privacy.graph.following_list_visibility", Kind.LEVEL, PrivacyLevel.EVERYONE),
    FOLLOWERS_LIST_VISIBILITY("privacy.graph.followers_list_visibility", Kind.LEVEL, PrivacyLevel.EVERYONE),
    FOLLOW_APPROVAL_REQUIRED("privacy.graph.follow_approval_required", Kind.BOOLEAN, Boolean.FALSE),
    WHO_CAN_SEND_FRIEND_REQUEST("privacy.graph.who_can_send_friend_request",
            Kind.LEVEL, PrivacyLevel.EVERYONE),

    // ---------------------------------------------------------------- content
    /**
     * The <em>default</em> audience for a new post, not a cap on existing ones.
     *
     * <p>{@code FOLLOWERS} rather than {@code PUBLIC}: the first post a new user writes should not reach
     * strangers before they have understood what the audience selector does.
     */
    DEFAULT_POST_AUDIENCE("privacy.content.default_post_audience", Kind.AUDIENCE, Audience.FOLLOWERS),
    /** A standing cap. Narrower than a post's own audience always wins. */
    POST_VISIBILITY_CEILING("privacy.content.post_visibility_ceiling", Kind.LEVEL, PrivacyLevel.EVERYONE),
    WHO_CAN_COMMENT("privacy.content.who_can_comment", Kind.LEVEL, PrivacyLevel.EVERYONE),
    WHO_CAN_SHARE("privacy.content.who_can_share", Kind.LEVEL, PrivacyLevel.EVERYONE),
    WHO_CAN_TAG("privacy.content.who_can_tag", Kind.LEVEL, PrivacyLevel.FRIENDS),
    TAG_REVIEW_REQUIRED("privacy.content.tag_review_required", Kind.BOOLEAN, Boolean.FALSE),
    WHO_CAN_MENTION("privacy.content.who_can_mention", Kind.LEVEL, PrivacyLevel.EVERYONE),

    // ---------------------------------------------------------------- messaging
    WHO_CAN_MESSAGE("privacy.messaging.who_can_message", Kind.LEVEL, PrivacyLevel.FRIENDS_OF_FRIENDS),
    WHO_CAN_ADD_TO_GROUP("privacy.messaging.who_can_add_to_group", Kind.LEVEL, PrivacyLevel.FRIENDS),
    READ_RECEIPTS("privacy.messaging.read_receipts", Kind.BOOLEAN, Boolean.TRUE),
    TYPING_INDICATORS("privacy.messaging.typing_indicators", Kind.BOOLEAN, Boolean.TRUE),

    // ---------------------------------------------------------------- events
    /**
     * Who may invite this account to an event.
     *
     * <p>Its own setting rather than a reuse of a messaging one, and both alternatives were tried.
     * {@code WHO_CAN_ADD_TO_GROUP} defaults to {@code FRIENDS}, which makes the invite feature unusable for the
     * case it exists for — a host cannot invite a colleague they follow but have not friended. {@code
     * WHO_CAN_MESSAGE} is reachable enough, but it means somebody who narrows their DMs silently stops receiving
     * event invitations and has no way to say "invite me to things, just don't message me". Two different
     * impositions need two controls.
     *
     * <p>{@code FRIENDS_OF_FRIENDS} rather than {@code EVERYONE}: an invitation is an unsolicited notification
     * that also grants read access to a {@code PRIVATE} event, so it is not a stranger's to send.
     */
    WHO_CAN_INVITE_TO_EVENT("privacy.events.who_can_invite", Kind.LEVEL, PrivacyLevel.FRIENDS_OF_FRIENDS),

    // ---------------------------------------------------------------- presence
    SHOW_ONLINE_STATUS("privacy.presence.show_online_status", Kind.LEVEL, PrivacyLevel.FRIENDS),
    SHOW_LAST_ACTIVE("privacy.presence.show_last_active", Kind.LEVEL, PrivacyLevel.NO_ONE),

    // ---------------------------------------------------------------- discovery
    SEARCH_ENGINE_INDEXING("privacy.search_engine_indexing", Kind.BOOLEAN, Boolean.FALSE),
    DISCOVERABLE_BY_EMAIL("privacy.discovery.by_email", Kind.BOOLEAN, Boolean.FALSE),
    DISCOVERABLE_BY_PHONE("privacy.discovery.by_phone", Kind.BOOLEAN, Boolean.FALSE),
    CONTACT_SYNC_ENABLED("privacy.discovery.contact_sync", Kind.BOOLEAN, Boolean.FALSE),

    // ---------------------------------------------------------------- data
    PERSONALISED_RECOMMENDATIONS("privacy.data.personalised_recommendations", Kind.BOOLEAN, Boolean.TRUE),
    ANALYTICS_TELEMETRY("privacy.data.analytics_telemetry", Kind.BOOLEAN, Boolean.TRUE),
    SENSITIVE_CONTENT_FILTER("privacy.data.sensitive_content_filter", Kind.BOOLEAN, Boolean.TRUE);

    /** What kind of value a setting holds. Drives parsing and validation. */
    public enum Kind {
        LEVEL, AUDIENCE, BOOLEAN
    }

    private final String key;
    private final Kind kind;
    private final Object defaultValue;

    PrivacySetting(String key, Kind kind, Object defaultValue) {
        this.key = key;
        this.kind = kind;
        this.defaultValue = defaultValue;
    }

    public String key() {
        return key;
    }

    public Kind kind() {
        return kind;
    }

    /** The default for an adult account. */
    public Object defaultValue() {
        return defaultValue;
    }

    public PrivacyLevel defaultLevel() {
        if (kind != Kind.LEVEL) {
            throw new IllegalStateException(key + " is not a level setting");
        }
        return (PrivacyLevel) defaultValue;
    }

    public Audience defaultAudience() {
        if (kind != Kind.AUDIENCE) {
            throw new IllegalStateException(key + " is not an audience setting");
        }
        return (Audience) defaultValue;
    }

    public boolean defaultBoolean() {
        if (kind != Kind.BOOLEAN) {
            throw new IllegalStateException(key + " is not a boolean setting");
        }
        return (Boolean) defaultValue;
    }

    /**
     * The default for an account, tightened for minors.
     *
     * <p>A 13–17 account starts closed: posts to friends, no discovery by contact details, no
     * suggestion to strangers, presence hidden, no search-engine indexing. These are not merely
     * narrower — several are the difference between a teenager being findable by an adult stranger and
     * not.
     *
     * <p>A minor can loosen most of these individually. What they cannot do is have them start loose,
     * which is the only version of this that protects the users who never open the settings screen.
     */
    public Object defaultFor(boolean minor) {
        if (!minor) {
            return defaultValue;
        }
        return switch (this) {
            case PROFILE_VISIBILITY, PROFILE_SEARCHABILITY -> PrivacyLevel.FRIENDS;
            case PROFILE_BIO_VISIBILITY, PROFILE_LOCATION_VISIBILITY,
                 PROFILE_WORK_EDUCATION_VISIBILITY, PROFILE_COMMUNITIES_VISIBILITY -> PrivacyLevel.FRIENDS;
            case DEFAULT_POST_AUDIENCE -> Audience.FRIENDS;
            case POST_VISIBILITY_CEILING -> PrivacyLevel.FRIENDS;
            case WHO_CAN_COMMENT, WHO_CAN_SHARE, WHO_CAN_MENTION -> PrivacyLevel.FRIENDS;
            case WHO_CAN_MESSAGE, WHO_CAN_ADD_TO_GROUP -> PrivacyLevel.FRIENDS;
            // A minor is invited by friends only. An event invitation is a notification from a named adult
            // stranger plus, for a PRIVATE event, a reason to be somewhere — friends-of-friends is too wide a
            // door for that when the account is 13.
            case WHO_CAN_INVITE_TO_EVENT -> PrivacyLevel.FRIENDS;
            case WHO_CAN_SEND_FRIEND_REQUEST -> PrivacyLevel.FRIENDS_OF_FRIENDS;
            case WHO_CAN_TAG -> PrivacyLevel.FRIENDS;
            case FOLLOWING_LIST_VISIBILITY, FOLLOWERS_LIST_VISIBILITY -> PrivacyLevel.FRIENDS;
            case SHOW_ONLINE_STATUS -> PrivacyLevel.NO_ONE;
            case PROFILE_BIRTHDAY_VISIBILITY -> PrivacyLevel.NO_ONE;
            case PROFILE_SUGGEST_TO_OTHERS -> Boolean.FALSE;
            case FOLLOW_APPROVAL_REQUIRED, TAG_REVIEW_REQUIRED -> Boolean.TRUE;
            // Personalisation off by default for minors: profiling a teenager to increase time spent
            // is the thing to avoid, not a feature to opt them into.
            case PERSONALISED_RECOMMENDATIONS -> Boolean.FALSE;
            // Telemetry off by default for minors, for the same reason and one more: this method was
            // the permissive half of a two-source disagreement. `nexora_default_privacy_settings` in
            // V1011 seeds "analytics_telemetry": false on its minor branch, so an account whose row
            // the database created was opted out while an account resolved through here — which is
            // every account with no row yet, i.e. every account between signup and its first settings
            // change — was opted in. Two defaults for one setting, and Java held the wrong one.
            //
            // PRIVACY_MODEL.md §8.1 is unambiguous that no telemetry beyond strictly-necessary is
            // collected from a MINOR_UNDER_13 account, and com.nexora.analytics.domain.ConsentGate
            // enforces that independently of this default. But a gate that is the only thing standing
            // between a teenager and product analytics is one refactor away from not being there.
            case ANALYTICS_TELEMETRY -> Boolean.FALSE;
            default -> defaultValue;
        };
    }

    /**
     * The only value a 13–17 account may hold for this setting, or null when a minor may choose like anybody else.
     *
     * <p>Distinct from {@link #defaultFor}: a default is a starting point a minor can loosen, and these are rules.
     * {@code PrivacySettingsService.update} refuses any other value for a minor ({@code MINOR_LOCKED}), and the read
     * that the setting gates enforces it again, so a value written before a rule existed still cannot leak.
     */
    public Object minorForcedValue() {
        return this == PROFILE_BIRTHDAY_VISIBILITY ? PrivacyLevel.NO_ONE : null;
    }

    private static final Map<String, PrivacySetting> BY_KEY = Arrays.stream(values())
            .collect(java.util.stream.Collectors.toUnmodifiableMap(PrivacySetting::key, s -> s));

    public static Optional<PrivacySetting> byKey(String key) {
        return Optional.ofNullable(BY_KEY.get(key));
    }

    /** The catalogue size, asserted against {@code PRIVACY_MODEL.md} by a test. */
    public static int catalogueSize() {
        return values().length;
    }
}
