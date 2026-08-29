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
 * ({@code EVENT_REMINDER}, {@code PAGE_ACTIVITY}, {@code REPOST} and others) because the schema was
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
     * Somebody invited the recipient to a community.
     *
     * <p>Not groupable, and that is deliberate rather than an oversight: an invitation is a decision the recipient
     * has to make, and collapsing several behind a count would hide the individual communities they are being asked
     * to join. The anti-nag protection is elsewhere and is structural — {@code communities_invite} is unique on
     * (community, invitee), so a community can only ever produce one invitation per person.
     */
    COMMUNITY_INVITE,

    /**
     * Somebody asked to join a community the recipient moderates.
     *
     * <p>Goes to the moderators, not to the applicant, so the actor is the applicant and the audience is a small
     * set of other people. The audience is resolved by {@code communities} at publish time, because a moderator
     * demoted before the drain should not be asked to decide it.
     */
    COMMUNITY_JOIN_REQUEST,

    /**
     * A message in a conversation the recipient is part of.
     *
     * <p>Produced only for <b>deliverable</b> messages. A message sitting in a pending message request raises no
     * event at all, so this category cannot be produced for one — which is what makes the request queue silent. If
     * that ever changes, the filtering must stay in {@code messaging} rather than move here.
     *
     * <p>Groupable: twenty messages in one group chat are one fact about one conversation, and a notification per
     * message is how people come to turn messaging notifications off entirely.
     */
    MESSAGE,

    /**
     * A first-contact message request the recipient accepted was released.
     *
     * <p>Goes to the <b>requester</b>, telling them their messages went through — one notification for the whole
     * backlog, not one per message. Deliberately has no counterpart for a decline: declining is silent, and a
     * "declined" notification would turn it into a signal to retry from a new account.
     */
    MESSAGE_REQUEST_ACCEPTED,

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
     *
     * <p>{@code MESSAGE} groups on the conversation, so an active group chat is one row rather than one per message.
     * Note this makes the grouping key the conversation and not the message — which is correct, and is why
     * {@code messaging} passes the conversation id as the notification's target rather than the message id.
     */
    public boolean isGroupable() {
        return this == REACTION || this == MESSAGE;
    }
}
