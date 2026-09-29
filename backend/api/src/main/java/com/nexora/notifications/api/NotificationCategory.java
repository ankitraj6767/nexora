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
 * ({@code TAG}, {@code REPOST}, {@code QUOTE}, {@code APPEAL_DECIDED}, {@code STRIKE_EXPIRED},
 * {@code MEDIA_FAILED} and {@code SYSTEM}) because the schema was written ahead of the
 * modules; adding one here before something raises it would create an enum a client could switch on for
 * notifications that can never arrive.
 *
 * <p>{@code EVENT_INVITE}, {@code EVENT_REMINDER}, {@code PAGE_ACTIVITY} and {@code CREATOR_UPDATE} are present
 * because {@code events} and {@code pages} now publish the events behind them. {@code EVENT_DISCUSSION} was added
 * by V1075, which widened the constraint, because the constraint did not permit it; {@code COMMUNITY_POST_REMOVED}
 * likewise by V1078.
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
     * A community's moderators removed one of the recipient's published posts from the community.
     *
     * <p>Raised from {@code posts.api.PostEvents.PostRemovedByCommunity}, with <b>no actor</b> ({@code Notify.system}):
     * the author is told the community's moderators removed it, never which one — naming the individual invites the
     * retaliation a moderation team exists to absorb. The target is the post, which the author can still open (it
     * reads "Removed by community moderators" with the reason). Discretionary, not critical: it is a community's
     * decision about one post, not a platform enforcement against the account, which is {@link #ENFORCEMENT_NOTICE}.
     * In-app and push on by default, email off. Permitted by V1078.
     */
    COMMUNITY_POST_REMOVED,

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
     * Somebody invited the recipient to an event.
     *
     * <p>Not groupable, and for the same reason {@link #COMMUNITY_INVITE} is not: an invitation is a decision the
     * recipient has to make, and collapsing several behind a count would hide the individual events they are being
     * asked to attend. The anti-nag protection is structural rather than a budget — {@code events_invite} is unique
     * on (event, invitee), so one event can produce at most one invitation per person.
     */
    EVENT_INVITE,

    /**
     * An event the recipient is attending is starting soon, has moved, or was called off.
     *
     * <p>One category for all three rather than three, because they share the one property that matters: the
     * recipient said they were going, so this is the product keeping a commitment it helped them make. Splitting
     * them would let somebody mute "it was cancelled" while keeping "it starts in an hour", which is the wrong way
     * round.
     *
     * <p>Groupable on the event, so a reschedule followed by a reminder is one row rather than two.
     */
    EVENT_REMINDER,

    /**
     * Somebody wrote in the discussion thread of an event the recipient hosts or co-hosts.
     *
     * <p>Raised from {@code posts.api.PostEvents.EventDiscussionPosted}; the audience is the host and co-hosts,
     * resolved by {@code posts} through {@code events.api.EventHosts} at write time, author excluded. The target is
     * the <b>event</b>, not the entry, so a busy thread is one row — "Priya and 4 others posted in Board game
     * night" — the same shape {@code MESSAGE} has for a conversation. Discretionary: in-app and push on by default,
     * email off. Permitted by V1075.
     */
    EVENT_DISCUSSION,

    /**
     * Something happened on a page the recipient administers.
     *
     * <p>Goes to the page's role holders, so the actor is somebody outside and the audience is a small set of other
     * people — the same inversion {@code COMMUNITY_JOIN_REQUEST} has. The audience is resolved by {@code pages} at
     * publish time, because a role revoked before the drain should not produce a notification to somebody who no
     * longer administers the page.
     *
     * <p>Groupable on the page: a hundred new followers in a day is one fact about one page, and a notification per
     * follower is how a page admin comes to turn page notifications off entirely.
     */
    PAGE_ACTIVITY,

    /**
     * A creator the recipient follows published something they asked to be told about.
     *
     * <p>Distinct from a feed entry: this is an explicit opt-in per creator, not a consequence of following. The
     * distinction matters because the whole value is that it is rare — a category that fired for every post from
     * every followed creator would be the feed, delivered as notifications.
     *
     * <p>Groupable on the creator.
     */
    CREATOR_UPDATE,

    /**
     * Security-relevant, and never suppressed.
     *
     * <p>Exempt from the per-pair budget and from preference filtering. A user who has muted every
     * notification still needs to be told their password changed, because the case where that matters is the
     * case where they did not do it.
     */
    SECURITY_ALERT,

    /** A moderation outcome affecting the recipient. Also never suppressed. */
    ENFORCEMENT_NOTICE,

    /**
     * A data export the recipient asked for is ready to download.
     *
     * <p>Raised from {@code users.api.DataExportEvents.ExportReady}. Already permitted by
     * {@code notifications_notification_category_valid} and given defaults in {@code V1011}; listed here now that
     * something produces it. The target is the data request, and the notification opens the account settings page
     * — never the archive, whose download link is minted per request after a password check.
     *
     * <p>Not critical (the person can turn the in-app row off like any discretionary category) and not groupable
     * (each export is its own request). It carries its own transactional email — see {@link #hasOwnEmail()}.
     */
    DATA_REQUEST_READY,

    /**
     * Somebody joined through the recipient's invite link.
     *
     * <p>Raised from {@code socialgraph.api.InviteEvents.InviteAccepted}, at email verification rather than at
     * registration, so it names an account that exists. The actor is the new account and the target is that account,
     * so the duplicate guard keeps a redelivery to one row. Separate from the {@code FOLLOW} / {@code FOLLOW_REQUEST}
     * the redemption also produces: that one says what the edge is, this one says where the person came from.
     *
     * <p>Not critical, not groupable (each person is their own fact), no email by default. Permitted by V1042.
     */
    INVITE_ACCEPTED;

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
        return this == REACTION || this == MESSAGE || this == EVENT_REMINDER || this == EVENT_DISCUSSION
                || this == PAGE_ACTIVITY || this == CREATOR_UPDATE;
    }

    /**
     * Whether email is on for this category before the person has chosen.
     *
     * <p>Only the things somebody would be sorry to miss while away from the app: an invitation or a request
     * waiting on them, a reminder, and the critical categories. A reaction by email would be the fastest way to
     * teach people to filter every mail we send, including the security alert that matters.
     */
    public boolean isEmailByDefault() {
        return isCritical() || this == FRIEND_REQUEST || this == COMMUNITY_INVITE
                || this == EVENT_INVITE || this == EVENT_REMINDER;
    }

    /**
     * Whether the producing module sends its own transactional email for this category.
     *
     * <p>When true, the notification delivery path queues no {@code EMAIL} row, so the person receives one mail
     * rather than a dedicated one plus the generic activity mail. {@code DATA_REQUEST_READY} only: the export-ready
     * mail is the answer to a data-rights request and is sent by {@code users} ({@code DataExportReadyMailer}).
     */
    public boolean hasOwnEmail() {
        return this == DATA_REQUEST_READY;
    }
}
