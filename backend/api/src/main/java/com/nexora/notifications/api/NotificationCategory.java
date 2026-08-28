package com.nexora.notifications.api;

/**
 * What a notification is about.
 *
 * <p>Mirrors the {@code notifications_notification_category_valid} check constraint exactly. The database is
 * the authority: adding a value here without the migration produces a constraint violation at insert, which
 * is the correct direction for that mistake to fail — loudly, at the write, rather than as a category no
 * client knows how to render.
 *
 * <p>Only the values the platform can actually produce today are listed. The constraint permits more
 * ({@code MESSAGE}, {@code COMMUNITY_INVITE}, {@code EVENT_REMINDER} and others) because the schema was
 * written ahead of the modules; adding them here before those modules exist would create an enum a client
 * could switch on for notifications that can never arrive.
 */
public enum NotificationCategory {

    /** Someone followed the recipient, and the edge is active. */
    FOLLOW,

    /** Someone asked to follow an account that requires approval. */
    FOLLOW_REQUEST,

    FRIEND_REQUEST,

    /** A friend request the recipient sent was accepted. */
    FRIEND_ACCEPTED,

    /** Someone reacted to the recipient's post or comment. Grouped. */
    REACTION,

    /** A top-level comment on the recipient's post. */
    COMMENT,

    /** A reply to the recipient's comment. */
    REPLY,

    /** The recipient was mentioned in a post or comment. */
    MENTION,

    /**
     * Security-relevant, and never suppressed.
     *
     * <p>Exempt from the per-pair budget and from preference filtering. A user who has muted every
     * notification still needs to be told their password changed, because the case where that matters is the
     * case where they did not do it.
     */
    SECURITY_ALERT,

    /** A moderation outcome affecting the recipient. Also never suppressed. */
    ENFORCEMENT_NOTICE;

    /**
     * Whether this category ignores budgets, preferences and grouping.
     *
     * <p>True only for the two the user cannot afford to miss. Everything else is discretionary and can be
     * dropped or collapsed without harm.
     */
    public boolean isCritical() {
        return this == SECURITY_ALERT || this == ENFORCEMENT_NOTICE;
    }

    /**
     * Whether several actors collapse into one row.
     *
     * <p>Reactions group because fifty of them are one fact about one post. A friend request does not, because
     * each is a separate decision the recipient has to make and collapsing them would hide requests behind a
     * count.
     */
    public boolean isGroupable() {
        return this == REACTION;
    }
}
