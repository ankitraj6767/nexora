package com.nexora.messaging.api;

import com.nexora.media.api.MediaView;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * One message, as a client renders it.
 *
 * <h2>A deleted message is returned, not omitted</h2>
 * {@code deletedForEveryone} messages come back with {@code body == null} and the flag set, rather than being
 * filtered out of the page. Two reasons. A thread with a silent hole in it reads as a bug — everyone has seen
 * "this message was deleted" and understands it, and nobody understands a reply that answers nothing. And
 * cursor pagination counts rows: dropping them server-side makes a requested page of 50 return 47, which the
 * client cannot distinguish from reaching the end.
 *
 * <p>Messages deleted only for the caller ({@code SELF} scope) <b>are</b> omitted, because for that caller
 * they are meant to be gone.
 *
 * @param clientId      echoed back from the send request so an optimistic bubble reconciles with the
 *                      server-assigned id instead of rendering twice. Null for messages the caller did not
 *                      send
 * @param readBy        participants who have read it, already filtered by the reciprocal read-receipt rule —
 *                      empty when the caller has their own receipts off, because the setting is reciprocal
 * @param pendingReview reserved for a future classifier; always false today. Present so adding one does not
 *                      change the response shape
 */
public record MessageView(
        UUID id,
        UUID conversationId,
        UUID senderId,
        String senderHandle,
        String senderDisplayName,
        String kind,
        String body,
        UUID replyToMessageId,
        MessageView replyPreview,
        List<MediaView> media,
        int reactionCount,
        String ownReaction,
        List<UUID> readBy,
        String clientId,
        boolean editedFlag,
        boolean deletedForEveryone,
        boolean pendingReview,
        Instant sentAt,
        /*
         * Every attachment, in the order the sender arranged them: up to ten photos, videos or GIFs, or one voice
         * note, or one document. What new clients render.
         *
         * `media` above is the pre-multi-attachment field and keeps its old meaning exactly — the message's first
         * attachment, or empty — so a client that has not upgraded still shows one image rather than none. For a
         * message with one attachment the two carry the same element.
         */
        List<MediaView> attachments,
        /*
         * True when this message was forwarded from another message. Only the flag: the source message's id,
         * conversation and sender are deliberately not exposed, because they belong to a conversation this
         * reader may not be in.
         */
        boolean forwarded,
        /*
         * For a STORY_REPLY, the story it answers; null otherwise. Only the id: messaging never reads the story,
         * so whether it is still watchable is decided by the stories gate when a client opens it (it is always
         * readable by its author, who is the other person in this conversation).
         */
        UUID storyId,
        /*
         * True when, in a GROUP conversation, the caller has blocked this message's sender (PRIVACY_MODEL.md §4.1:
         * "Message from a blocked account — tap to view"). The client renders the bubble collapsed and reveals it on
         * a tap; the body is still delivered, because the doc makes it viewable on request and both parties stay in the
         * group with their history intact. One direction only — the blocked account sees the
         * blocker's messages normally, and this is never true for them, so it cannot reveal who blocked whom. Always
         * false in a direct conversation, which is read-only instead.
         */
        boolean fromBlockedAccount
) {

    public MessageView {
        media = media == null ? List.of() : List.copyOf(media);
        readBy = readBy == null ? List.of() : List.copyOf(readBy);
        attachments = attachments == null ? List.of() : List.copyOf(attachments);
    }

    /**
     * The tombstone form of a message deleted for everyone.
     *
     * <p>Keeps the id, the sender and the timestamp so ordering and "who deleted something" remain honest,
     * and drops everything else. Note that reply previews pointing at it also render through this, so an
     * unsend cannot be read back out of the quote of it.
     */
    public static MessageView tombstone(UUID id, UUID conversationId, UUID senderId, Instant sentAt) {
        return new MessageView(id, conversationId, senderId, null, null,
                "TEXT", null, null, null, List.of(), 0, null, List.of(), null,
                false, true, false, sentAt, List.of(), false, null, false);
    }

    /** Never prints the body. */
    @Override
    public String toString() {
        return "MessageView[id=%s, conversationId=%s, kind=%s, bodyLength=%d, deleted=%s]"
                .formatted(id, conversationId, kind, body == null ? 0 : body.length(),
                        deletedForEveryone);
    }
}
