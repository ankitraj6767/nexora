package com.nexora.messaging.api;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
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
     * The reported message and its neighbours, located from the message id alone, inside the evidence-window
     * bounds a participant's report fixes ({@code ConversationReportEntity}): nothing earlier than 24 hours before
     * the anchor, nothing later than an hour after it, and nothing sent after {@code notAfter} — the report time,
     * because a conversation report is not a wiretap.
     *
     * <p>For {@code GET /api/v1/moderation/cases/{caseId}/messages}, whose case carries the message id but not the
     * conversation. Locating the conversation from the id probes every partition's primary key (see
     * {@code MessageAccess.resolveForReader}); acceptable for a human-initiated, audited read of one case.
     *
     * @param before   messages before the anchor, clamped to {@code 0..}{@link #MAX_WINDOW}
     * @param after    messages after the anchor, clamped likewise
     * @param notAfter the latest report time on the case; later messages are never returned
     * @return empty when no message has that id
     */
    Optional<ReportedWindow> aroundReported(UUID anchorMessageId, int before, int after, Instant notAfter);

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

    /**
     * What {@link #aroundReported} returns: the messages oldest first, and the bounds that were applied, for the
     * caller's audit row.
     *
     * @param windowFrom the earliest time a returned message could have been sent
     * @param windowTo   the latest
     * @param group      the conversation has more than two participants, so some senders may be bystanders who
     *                   reported nothing
     */
    record ReportedWindow(UUID conversationId, boolean group, Instant windowFrom, Instant windowTo,
                          List<CaseMessage> messages) {
        public ReportedWindow {
            messages = messages == null ? List.of() : List.copyOf(messages);
        }

        @Override
        public String toString() {
            return "ReportedWindow[%s, %d message(s)]".formatted(conversationId, messages.size());
        }
    }
}
