package com.nexora.messaging.api;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The reported message and a small window around it, for the moderation case-content read.
 *
 * <p>The most sensitive read in the platform, so the contract is narrow: one conversation (the case's reported
 * conversation), one anchor message in it, at most {@link #MAX_WINDOW} messages either side, and moderation calls it
 * only for a caller holding {@code moderation:message:read:case} with a justification, auditing every call. Messages
 * the sender unsent are returned without a body.
 */
public interface MessageCaseContext {

    int MAX_WINDOW = 5;

    /**
     * @return empty when the anchor is not a message in that conversation
     */
    List<CaseMessage> around(UUID conversationId, UUID anchorMessageId, int before, int after);

    /**
     * @param anchor whether this is the reported message
     * @param body   null when the message was unsent or carries none
     */
    record CaseMessage(UUID messageId, UUID senderId, String kind, String body, boolean anchor, boolean unsent,
                       Instant sentAt, Instant editedAt) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CaseMessage[%s, anchor=%s]".formatted(messageId, anchor);
        }
    }
}
