package com.nexora.messaging.domain;

import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.ParticipantRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Resolves conversation membership, and refuses in one voice.
 *
 * <p>Extracted into its own collaborator rather than left as a private method, because five classes need it —
 * messages, receipts, reactions, presence, reports — and a membership check that exists in five copies is a
 * membership check that will eventually differ in five ways. There is one gate for conversations and this is it.
 *
 * <h2>Everything is {@code CONVERSATION_NOT_FOUND}, never {@code FORBIDDEN}</h2>
 * A non-member asking about a conversation gets exactly what somebody asking about a random UUID gets. Returning
 * {@code 403} would confirm the conversation exists, which turns any conversation endpoint into an oracle for "do
 * these two people talk" — a disclosure that matters enormously in the cases where messaging privacy matters at
 * all. The same reasoning governs a member who has left: their membership row still exists, and they still get a
 * {@code 404}, because for them the conversation is over.
 *
 * <p>Note there is deliberately no staff override anywhere in this class. No role reads a conversation by virtue
 * of holding a role; the one path to message content for staff is a report's fixed evidence window
 * ({@code MODERATION_SYSTEM.md} §11.2), which does not come through here.
 */
@Component
public class ConversationMembership {

    private final ConversationRepository conversations;
    private final ParticipantRepository participants;

    public ConversationMembership(ConversationRepository conversations,
                                  ParticipantRepository participants) {
        this.conversations = conversations;
        this.participants = participants;
    }

    /**
     * The caller's active membership, or {@code 404}.
     *
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND} when the conversation does not exist, or the caller
     *         is not a participant, or the caller has left
     */
    @Transactional(readOnly = true)
    public ParticipantEntity require(NexoraPrincipal actor, UUID conversationId) {
        if (actor == null || actor.isAnonymous() || conversationId == null) {
            throw NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND);
        }
        return participants.findActive(conversationId, actor.userId())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND));
    }

    /**
     * The caller's membership together with the conversation.
     *
     * <p>Two reads rather than a join, because the membership check must happen even when the conversation row is
     * missing — a dangling participant row is a bug, and resolving it as "no conversation" rather than throwing a
     * null pointer keeps it a {@code 404} for the user while the log records the inconsistency.
     */
    @Transactional(readOnly = true)
    public Resolved requireWithConversation(NexoraPrincipal actor, UUID conversationId) {
        ParticipantEntity participant = require(actor, conversationId);
        ConversationEntity conversation = conversations.findById(conversationId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND));
        return new Resolved(conversation, participant);
    }

    /** Non-throwing form, for callers that legitimately treat absence as a value. */
    @Transactional(readOnly = true)
    public Optional<ParticipantEntity> find(NexoraPrincipal actor, UUID conversationId) {
        if (actor == null || actor.isAnonymous() || conversationId == null) {
            return Optional.empty();
        }
        return participants.findActive(conversationId, actor.userId());
    }

    /**
     * Requires the caller to be a group admin.
     *
     * <p>{@code 404} rather than {@code 403} for a non-member, and {@code FORBIDDEN} for a member who is merely not
     * an admin. The distinction is deliberate: a member already knows the group exists, so hiding it from them
     * would be incoherent, while a non-member must learn nothing.
     *
     * @throws NexoraException {@code CONVERSATION_NOT_FOUND}, or {@code FORBIDDEN} for a non-admin member, or
     *         {@code UNPROCESSABLE} for a direct conversation, which has no administration
     */
    @Transactional(readOnly = true)
    public Resolved requireGroupAdmin(NexoraPrincipal actor, UUID conversationId) {
        Resolved resolved = requireWithConversation(actor, conversationId);
        if (!resolved.conversation().isGroup()) {
            // A direct conversation deliberately has no admin: one participant being able to remove the other
            // would be a harassment vector rather than a feature.
            throw new NexoraException(ErrorCode.UNPROCESSABLE);
        }
        if (!resolved.participant().isAdmin()) {
            throw new NexoraException(ErrorCode.FORBIDDEN);
        }
        return resolved;
    }

    /** Roster/lifecycle writers lock first, then recheck active membership in the same transaction. */
    @Transactional
    public Resolved requireWithConversationForUpdate(NexoraPrincipal actor, UUID conversationId) {
        if (actor == null || actor.isAnonymous() || conversationId == null
                || conversations.lockMemberConversation(conversationId, actor.userId()).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.CONVERSATION_NOT_FOUND);
        }
        return requireWithConversation(actor, conversationId);
    }

    @Transactional
    public Resolved requireGroupAdminForUpdate(NexoraPrincipal actor, UUID conversationId) {
        Resolved resolved = requireWithConversationForUpdate(actor, conversationId);
        if (!resolved.conversation().isGroup()) throw new NexoraException(ErrorCode.UNPROCESSABLE);
        if (!resolved.participant().isAdmin()) throw new NexoraException(ErrorCode.FORBIDDEN);
        return resolved;
    }

    public record Resolved(ConversationEntity conversation, ParticipantEntity participant) {
    }
}
