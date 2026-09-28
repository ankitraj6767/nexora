package com.nexora.analytics.api;

import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

import static com.nexora.analytics.api.ConsentBucket.CONSENT_GATED;
import static com.nexora.analytics.api.ConsentBucket.NECESSARY;
import static com.nexora.analytics.api.MinorEligibility.MINOR_13_17_ELIGIBLE;

/**
 * The event registry. An unregistered name is rejected, never stored.
 *
 * <h2>Why the registry is an enum and not a configuration table</h2>
 * Because "the registry is the schema" ({@code EVENT_SCHEMA.md} §7) only means something if adding an
 * event is a code change that a person reviews. A database table of permitted names would let a name
 * appear in production without anybody reading its properties against the privacy deny-list, and the
 * whole point of rejecting unknown names is to make schema drift impossible rather than merely
 * discouraged.
 *
 * <p>The cost is real and worth stating: shipping a new event needs a deploy. That is the correct trade
 * for a system whose failure mode is collecting something we did not intend to collect.
 *
 * <h2>The wire name is {@code snake_case} and the constant is not</h2>
 * Java constants are {@code SCREAMING_SNAKE_CASE} and the wire format is {@code snake_case}, so the
 * mapping is a mechanical lowercase. {@link #wireName()} does it once; nothing else in the system
 * should be lowercasing an enum name and hoping.
 *
 * <h2>Two overlapping ways to record a hide, deliberately kept</h2>
 * {@link #POST_HIDDEN} exists both as its own name and, in {@code packages/analytics-events}, as a name
 * carrying a {@code reason} of {@code not_interested}/{@code mute_author}/{@code unfollow_author} — which
 * covers the same ground as {@link #POST_NOT_INTERESTED} and {@link #AUTHOR_MUTED}. The property form is
 * the better design and follows this document's own naming rule ("one event with a property, not 120
 * event names"). The separate names are kept because {@code EVENT_SCHEMA.md} §6 derives the hide rate
 * from {@code post_hidden + post_not_interested}, so removing them would silently change a
 * counter-metric. New clients should prefer {@code post_hidden} with a reason.
 *
 * <h2>Buckets are not editorial</h2>
 * Every {@link ConsentBucket#NECESSARY} entry below corresponds to a row in the strictly-necessary
 * column of {@code PRIVACY_MODEL.md} §8.1. The pattern is worth noticing: authentication, errors,
 * offline transitions, safety actions, and privacy-settings interactions are necessary; everything
 * about what somebody looked at, for how long, and what they engaged with is gated. A blocked user is a
 * safety signal and is necessary; a muted user is a preference and is gated. That is a fine line and it
 * is the line the document draws.
 *
 * <h2>Minor eligibility is declared per event, and the default is no</h2>
 * A consenting {@code MINOR_13_17} account contributes {@code N} plus only the consent-gated events marked
 * {@link MinorEligibility#MINOR_13_17_ELIGIBLE} ({@code EVENT_SCHEMA.md} §4, {@code PRIVACY_MODEL.md} §10.1). The marked
 * set is deliberately small and has one rule: it describes whether the product worked for the account — its sessions,
 * its own uploads, its own setup and settings — and never what it looked at, engaged with, searched for or watched,
 * because those are the personalisation inputs a minor account must not feed. Anything unmarked is refused for a
 * minor even with consent; {@code EventIngestService} enforces it and {@code AnalyticsEventRegistryTest} keeps §4's
 * list and this enum in step.
 */
public enum AnalyticsEventName {

    // ------------------------------------------------------------------ §3.1 lifecycle and session
    APP_OPENED(NECESSARY),
    APP_BACKGROUNDED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    SESSION_STARTED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    SESSION_ENDED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    SCREEN_VIEWED(CONSENT_GATED),
    ERROR_SHOWN(NECESSARY),
    OFFLINE_DETECTED(NECESSARY),
    OFFLINE_RECOVERED(NECESSARY),
    FORCED_UPDATE_SHOWN(NECESSARY),
    DEGRADATION_BANNER_SHOWN(NECESSARY),

    // ------------------------------------------------------------------ §3.2 registration, onboarding
    REGISTRATION_STARTED(NECESSARY),
    REGISTRATION_COMPLETED(NECESSARY),
    VERIFICATION_SENT(NECESSARY),
    VERIFICATION_COMPLETED(NECESSARY),
    VERIFICATION_FAILED(NECESSARY),
    LOGIN_STARTED(NECESSARY),
    LOGIN_COMPLETED(NECESSARY),
    LOGIN_FAILED(NECESSARY),
    MFA_ENROLLED(NECESSARY),
    MFA_CHALLENGE_COMPLETED(NECESSARY),
    ONBOARDING_STEP_VIEWED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    ONBOARDING_STEP_COMPLETED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    ONBOARDING_STEP_SKIPPED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    ONBOARDING_COMPLETED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    HANDLE_SUGGESTION_ACCEPTED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    CONTACT_DISCOVERY_CONSENTED(NECESSARY),
    CONTACT_DISCOVERY_DECLINED(NECESSARY),

    // ------------------------------------------------------------------ §3.3 feed and content
    FEED_VIEWED(CONSENT_GATED),
    FEED_REFRESHED(CONSENT_GATED),
    FEED_IMPRESSION(CONSENT_GATED),
    FEED_PAGINATED(CONSENT_GATED),
    POST_IMPRESSION(CONSENT_GATED),
    POST_OPENED(CONSENT_GATED),
    POST_CREATED(CONSENT_GATED),
    COMPOSER_OPENED(CONSENT_GATED),
    COMPOSER_ABANDONED(CONSENT_GATED),
    POST_EDITED(CONSENT_GATED),
    POST_DELETED(CONSENT_GATED),
    POST_AUDIENCE_CHANGED(CONSENT_GATED),
    REACTION_ADDED(CONSENT_GATED),
    REACTION_REMOVED(CONSENT_GATED),
    COMMENT_CREATED(CONSENT_GATED),
    SHARE_CREATED(CONSENT_GATED),
    BOOKMARK_ADDED(CONSENT_GATED),
    BOOKMARK_REMOVED(CONSENT_GATED),
    POST_HIDDEN(CONSENT_GATED),
    POST_NOT_INTERESTED(CONSENT_GATED),
    AUTHOR_MUTED(CONSENT_GATED),
    /**
     * A negative signal against any target type.
     *
     * <p>Not in {@code EVENT_SCHEMA.md} §3.3 originally; {@code packages/analytics-events} already
     * types and can emit it, so the server has to accept it or the client's own catalogue would produce
     * rejected events. Added to the document in the same change rather than dropped from the client,
     * because a negative signal against a comment or a profile has no other name in the registry.
     */
    NEGATIVE_FEEDBACK(CONSENT_GATED),

    // ------------------------------------------------------------------ §3.4 media
    MEDIA_UPLOAD_STARTED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_UPLOAD_PROGRESS(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_UPLOAD_COMPLETED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_UPLOAD_FAILED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_UPLOAD_CANCELLED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_UPLOAD_RETRIED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_PROCESSING_WAIT(CONSENT_GATED, MINOR_13_17_ELIGIBLE),
    MEDIA_VIEWED(CONSENT_GATED),

    // ------------------------------------------------------------------ §3.5 social graph
    PROFILE_VIEWED(CONSENT_GATED),
    FOLLOW_CREATED(CONSENT_GATED),
    FOLLOW_REMOVED(CONSENT_GATED),
    FRIEND_REQUEST_SENT(CONSENT_GATED),
    FRIEND_REQUEST_ACCEPTED(CONSENT_GATED),
    FRIEND_REQUEST_DECLINED(CONSENT_GATED),
    FRIEND_REQUEST_CANCELLED(CONSENT_GATED),
    CLOSE_FRIEND_ADDED(CONSENT_GATED),
    CLOSE_FRIEND_REMOVED(CONSENT_GATED),
    /** Necessary: a block is a safety action, and the block rate is a counter-metric we must always have. */
    USER_BLOCKED(NECESSARY),
    USER_UNBLOCKED(NECESSARY),
    /** Gated: a mute is a preference, not a safety report. The line between this and a block is the point. */
    USER_MUTED(CONSENT_GATED),
    USER_RESTRICTED(CONSENT_GATED),
    SUGGESTION_SHOWN(CONSENT_GATED),
    SUGGESTION_ACCEPTED(CONSENT_GATED),
    SUGGESTION_DISMISSED(CONSENT_GATED),

    // ------------------------------------------------------------------ §3.6 stories and short video
    STORY_TRAY_VIEWED(CONSENT_GATED),
    STORY_VIEWED(CONSENT_GATED),
    STORY_COMPLETED(CONSENT_GATED),
    STORY_SKIPPED(CONSENT_GATED),
    STORY_EXITED(CONSENT_GATED),
    STORY_REPLIED(CONSENT_GATED),
    STORY_REACTED(CONSENT_GATED),
    STORY_CREATED(CONSENT_GATED),
    VIDEO_STARTED(CONSENT_GATED),
    VIDEO_25_PERCENT(CONSENT_GATED),
    VIDEO_50_PERCENT(CONSENT_GATED),
    VIDEO_75_PERCENT(CONSENT_GATED),
    VIDEO_COMPLETED(CONSENT_GATED),
    VIDEO_REPLAYED(CONSENT_GATED),
    VIDEO_SKIPPED(CONSENT_GATED),
    VIDEO_REBUFFERED(CONSENT_GATED),
    FOLLOW_AFTER_VIEW(CONSENT_GATED),

    // ------------------------------------------------------------------ §3.7 messaging, notifications
    CONVERSATION_OPENED(CONSENT_GATED),
    MESSAGE_SENT(CONSENT_GATED),
    MESSAGE_SEND_FAILED(NECESSARY),
    MESSAGE_REQUEST_RECEIVED(CONSENT_GATED),
    MESSAGE_REQUEST_ACCEPTED(CONSENT_GATED),
    MESSAGE_REQUEST_DECLINED(CONSENT_GATED),
    TYPING_INDICATOR_SHOWN(CONSENT_GATED),
    NOTIFICATION_RECEIVED(CONSENT_GATED),
    NOTIFICATION_OPENED(CONSENT_GATED),
    NOTIFICATION_PERMISSION_REQUESTED(NECESSARY),
    NOTIFICATION_PERMISSION_GRANTED(NECESSARY),
    NOTIFICATION_PERMISSION_DENIED(NECESSARY),
    NOTIFICATION_CATEGORY_DISABLED(CONSENT_GATED, MINOR_13_17_ELIGIBLE),

    // ------------------------------------------------------------------ §3.8 search, communities, safety
    SEARCH_PERFORMED(CONSENT_GATED),
    SEARCH_RESULT_OPENED(CONSENT_GATED),
    SEARCH_ABANDONED(CONSENT_GATED),
    COMMUNITY_VIEWED(CONSENT_GATED),
    COMMUNITY_JOINED(CONSENT_GATED),
    COMMUNITY_LEFT(CONSENT_GATED),
    COMMUNITY_CREATED(CONSENT_GATED),
    COMMUNITY_POST_CREATED(CONSENT_GATED),
    COMMUNITY_MODERATION_ACTION(CONSENT_GATED),
    PRIVACY_SETTINGS_VIEWED(NECESSARY),
    PRIVACY_SETTING_CHANGED(NECESSARY),
    DATA_EXPORT_REQUESTED(NECESSARY),
    DATA_EXPORT_DOWNLOADED(NECESSARY),
    ACCOUNT_DELETION_STARTED(NECESSARY),
    ACCOUNT_DELETION_CONFIRMED(NECESSARY),
    ACCOUNT_DELETION_CANCELLED(NECESSARY),
    REPORT_SUBMITTED(NECESSARY),
    APPEAL_SUBMITTED(NECESSARY),
    ACCOUNT_STATUS_VIEWED(NECESSARY),

    // ------------------------------------------------------------------ §3.9 performance
    PERF_APP_START(NECESSARY),
    PERF_FEED_PAINT(NECESSARY),
    PERF_FRAME_DROP(NECESSARY),
    PERF_API_LATENCY(NECESSARY),
    PERF_IMAGE_DECODE(NECESSARY);

    /**
     * The longest wire name the column can hold.
     *
     * <p>{@code analytics_event.name} is {@code varchar(64)}. Asserted by a test rather than trusted,
     * because the failure would be a runtime insert error on one specific event name — the kind of thing
     * that ships fine and then breaks the day somebody adds a long name.
     */
    public static final int MAX_WIRE_LENGTH = 64;

    private final ConsentBucket bucket;
    private final MinorEligibility minorEligibility;
    private final String wireName;

    AnalyticsEventName(ConsentBucket bucket) {
        this(bucket, MinorEligibility.ADULTS_ONLY);
    }

    AnalyticsEventName(ConsentBucket bucket, MinorEligibility minorEligibility) {
        if (bucket == NECESSARY && minorEligibility == MINOR_13_17_ELIGIBLE) {
            // Meaningless on a necessary event, and marking one would suggest the flag gates it.
            throw new IllegalArgumentException("Minor eligibility applies to consent-gated events only");
        }
        this.bucket = bucket;
        this.minorEligibility = minorEligibility;
        this.wireName = name().toLowerCase(Locale.ROOT);
    }

    public ConsentBucket bucket() {
        return bucket;
    }

    /** The {@code snake_case} name as it appears on the wire and in {@code analytics_event.name}. */
    public String wireName() {
        return wireName;
    }

    public boolean requiresConsent() {
        return bucket.requiresConsent();
    }

    /** The declared flag. {@link MinorEligibility#ADULTS_ONLY} unless the constant says otherwise. */
    public MinorEligibility minorEligibility() {
        return minorEligibility;
    }

    /**
     * Whether a {@code MINOR_13_17} account may contribute this event (given consent, where it needs consent): every
     * strictly-necessary event, and the consent-gated events marked {@link MinorEligibility#MINOR_13_17_ELIGIBLE}.
     */
    public boolean collectableFromMinor13To17() {
        return !requiresConsent() || minorEligibility == MinorEligibility.MINOR_13_17_ELIGIBLE;
    }

    private static final Map<String, AnalyticsEventName> BY_WIRE_NAME = Arrays.stream(values())
            .collect(Collectors.toUnmodifiableMap(AnalyticsEventName::wireName, name -> name));

    /**
     * Looks up a name from the wire.
     *
     * <p>Case-sensitive on purpose. Accepting {@code Post_Created} would mean the registry has more than
     * one spelling of an event, and the first time somebody groups by {@code name} in SQL they would get
     * two rows for one thing.
     */
    public static Optional<AnalyticsEventName> fromWireName(String wireName) {
        if (wireName == null || wireName.isBlank()) {
            return Optional.empty();
        }
        return Optional.ofNullable(BY_WIRE_NAME.get(wireName));
    }

    /** Every wire name. Used by tests and by the parity check against the TypeScript catalogue. */
    public static java.util.Set<String> allWireNames() {
        return BY_WIRE_NAME.keySet();
    }
}
