package com.nexora.messaging.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * One conversation, as the inbox renders it.
 *
 * <h2>{@code unreadCount} is capped, and the cap is deliberate</h2>
 * Counting exactly how many messages a user has not read in a conversation they have ignored for a year is a
 * range scan whose cost grows with how far behind they are — the worst possible shape, because the people with
 * the most unread messages are the ones for whom the inbox is slowest. The count is capped at
 * {@link #UNREAD_CAP} and {@code unreadCapped} says so, which lets a client render "99+" honestly rather than
 * showing a wrong number.
 *
 * @param title        group title, or null for a direct conversation. A direct conversation is titled from the
 *                     other participant by the client, not here, because the same row is "Ankit" to one side
 *                     and "Priya" to the other
 * @param participants active participants, capped for a large group. The caller is always included, so a
 *                     client does not need a separate call to work out which side it is on
 * @param lastMessage  the most recent message the caller may see, or null for a conversation with none. Goes
 *                     through the same projection as the history page, so an unsent last message renders as a
 *                     tombstone in the inbox rather than leaking its text into a preview
 * @param request      set when this conversation is a pending or declined first contact. Null for an ordinary
 *                     conversation. A client uses it to route the row to the requests surface instead of the
 *                     inbox
 * @param readOnly     a direct conversation whose two participants have a block between them, in either
 *                     direction. History stays readable to each side (it is their own record) and nothing can be
 *                     sent — {@code MessageService.send} refuses with {@code MESSAGE_NOT_PERMITTED} regardless of
 *                     this flag, which only lets a client replace the composer with a notice instead of offering an
 *                     input that always fails. Deliberately not "blocked": the same value is shown to the blocked
 *                     side, and telling them who blocked whom is not this field's job. Computed at read time in one
 *                     batched query per page; always false for a group, where a block hides the other member's
 *                     messages rather than closing the conversation. Additive (false for old clients)
 */
public record ConversationView(
        UUID id,
        String type,
        String title,
        List<Participant> participants,
        MessageView lastMessage,
        long unreadCount,
        boolean unreadCapped,
        boolean muted,
        Instant mutedUntil,
        String notificationLevel,
        String ownRole,
        RequestState request,
        Instant lastMessageAt,
        Instant createdAt,
        boolean readOnly
) {

    /** Above this the count stops being exact. See the class comment. */
    public static final long UNREAD_CAP = 99;

    public ConversationView {
        participants = participants == null ? List.of() : List.copyOf(participants);
    }

    /**
     * A participant, with only what a conversation list needs to render an avatar row.
     *
     * @param admin whether they can manage the group. Meaningless for a direct conversation, where both sides
     *              are always {@code MEMBER} — a direct conversation has no admin because there is nothing to
     *              administer and one participant being able to remove the other would be a harassment vector
     */
        public record Participant(
            UUID userId,
            String handle,
            String displayName,
            boolean admin,
            boolean left,
            Instant joinedAt
    ) {
    }

    /**
     * The first-contact state, when there is one.
     *
     * @param incoming true when the caller is the one being asked, false when they are the one asking. The
     *                 same conversation is a decision to one side and a sent message to the other
     */
    public record RequestState(UUID requestId, String state, boolean incoming) {
    }

    /** Never prints the last message's body — {@link MessageView} handles that, but be explicit. */
    @Override
    public String toString() {
        return "ConversationView[id=%s, type=%s, participants=%d, unread=%d]"
                .formatted(id, type, participants.size(), unreadCount);
    }
}
