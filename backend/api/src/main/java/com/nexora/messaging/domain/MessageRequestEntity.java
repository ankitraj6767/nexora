package com.nexora.messaging.domain;

import com.nexora.messaging.api.MessageRequestState;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A first-contact message request.
 *
 * <p>The single most effective control against DM spam and unsolicited contact available without a classifier.
 * A message from somebody outside the recipient's {@code WHO_CAN_MESSAGE} circle does not fail — it lands here.
 * No notification, no push, no inbox badge, and the body is not previewed until the recipient accepts.
 *
 * <h2>Refusing is silent, and that is the design</h2>
 * A decline does not notify the requester and is indistinguishable, from their side, from a message that was
 * delivered and ignored. Telling them turns a decline into a signal to try again from a new account, which is
 * exactly what the queue exists to stop. It also means {@code DECLINED} has to <em>block</em> rather than merely
 * record: the table is {@code UNIQUE (conversation_id, recipient_id)}, so a second attempt collides with the
 * declined row instead of opening a fresh pending one.
 *
 * <h2>Why this is not just a boolean on the conversation</h2>
 * Because it is directional. In a conversation A→B, B may have a pending request from A while A has no request
 * at all; and the row records <em>who</em> asked, which the conversation cannot, since a conversation has no
 * initiator once both sides have spoken.
 */
@Entity
@Table(name = "messaging_request")
public class MessageRequestEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "conversation_id", nullable = false, updatable = false)
    private UUID conversationId;

    @Column(name = "requester_id", nullable = false, updatable = false)
    private UUID requesterId;

    @Column(name = "recipient_id", nullable = false, updatable = false)
    private UUID recipientId;

    @Column(name = "state", nullable = false, length = 16)
    private String state = MessageRequestState.PENDING.name();

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "decided_at")
    private Instant decidedAt;

    protected MessageRequestEntity() {
        // JPA
    }

    private MessageRequestEntity(UUID id, UUID conversationId, UUID requesterId, UUID recipientId,
                                 Instant createdAt) {
        this.id = id;
        this.conversationId = conversationId;
        this.requesterId = requesterId;
        this.recipientId = recipientId;
        this.state = MessageRequestState.PENDING.name();
        this.createdAt = createdAt;
    }

    public static MessageRequestEntity pending(UUID id, UUID conversationId, UUID requesterId,
                                               UUID recipientId, Instant now) {
        if (requesterId.equals(recipientId)) {
            // Also a database CHECK. Caught here so the failure names the cause rather than surfacing as a
            // constraint violation.
            throw new IllegalArgumentException("a message request cannot be to oneself");
        }
        return new MessageRequestEntity(id, conversationId, requesterId, recipientId, now);
    }

    // ------------------------------------------------------------------ transitions

    /** Accepting releases the backlog. Idempotent, so a double tap does not re-raise the event. */
    public boolean accept(Instant now) {
        if (!MessageRequestState.PENDING.name().equals(state)) {
            return false;
        }
        this.state = MessageRequestState.ACCEPTED.name();
        this.decidedAt = now;
        return true;
    }

    /**
     * Declines, permanently and silently.
     *
     * <p>Terminal on purpose: there is no transition back to {@code PENDING}. A requester who could reopen a
     * declined request by sending again would make the decline decorative, and the recipient would be back to
     * receiving what they refused.
     */
    /**
     * Puts an accepted request back in the recipient's requests.
     *
     * <p>Only for a restriction: the recipient restricted the requester after accepting, and a restricted account's
     * messages go to requests. The requester is not told — nothing they can observe changes except that their
     * messages stop producing notifications, which is also what an unread conversation looks like.
     *
     * @return whether the state changed
     */
    public boolean reopen() {
        if (!MessageRequestState.ACCEPTED.name().equals(state)) {
            return false;
        }
        this.state = MessageRequestState.PENDING.name();
        this.decidedAt = null;
        return true;
    }

    public boolean decline(Instant now) {
        if (!MessageRequestState.PENDING.name().equals(state)) {
            return false;
        }
        this.state = MessageRequestState.DECLINED.name();
        this.decidedAt = now;
        return true;
    }

    // ------------------------------------------------------------------ accessors

    public UUID getId() {
        return id;
    }

    public UUID getConversationId() {
        return conversationId;
    }

    public UUID getRequesterId() {
        return requesterId;
    }

    public UUID getRecipientId() {
        return recipientId;
    }

    public MessageRequestState getState() {
        return MessageRequestState.valueOf(state);
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getDecidedAt() {
        return decidedAt;
    }

    @Override
    public String toString() {
        return "MessageRequestEntity[id=%s, conversationId=%s, state=%s]"
                .formatted(id, conversationId, state);
    }
}
