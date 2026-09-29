package com.nexora.messaging.domain;

import com.nexora.messaging.api.MessageCaseContext;
import com.nexora.messaging.infrastructure.ConversationRepository;
import com.nexora.messaging.infrastructure.MessageCaseContextStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** {@link MessageCaseContext} over {@code messaging_message}. */
@Service
public class MessageCaseContextService implements MessageCaseContext {

    private final MessageCaseContextStore store;
    private final ConversationRepository conversations;

    public MessageCaseContextService(MessageCaseContextStore store, ConversationRepository conversations) {
        this.store = store;
        this.conversations = conversations;
    }

    @Override
    @Transactional(readOnly = true)
    public List<CaseMessage> around(UUID conversationId, UUID anchorMessageId, int before, int after) {
        if (conversationId == null || anchorMessageId == null) {
            return List.of();
        }
        var anchor = store.anchor(conversationId, anchorMessageId);
        if (anchor.isEmpty()) {
            return List.of();
        }
        int b = Math.clamp(before, 0, MAX_WINDOW);
        int a = Math.clamp(after, 0, MAX_WINDOW);
        List<CaseMessage> out = new ArrayList<>();
        List<MessageCaseContextStore.Row> earlier = new ArrayList<>(
                b == 0 ? List.of() : store.before(conversationId, anchor.get().createdAt(), anchorMessageId, b));
        java.util.Collections.reverse(earlier);
        earlier.forEach(row -> out.add(toMessage(row, false)));
        out.add(toMessage(anchor.get(), true));
        if (a > 0) {
            store.after(conversationId, anchor.get().createdAt(), anchorMessageId, a)
                    .forEach(row -> out.add(toMessage(row, false)));
        }
        return List.copyOf(out);
    }

    /**
     * {@inheritDoc}
     *
     * <p>The time bounds are the evidence window's ({@link ConversationReportEntity#LOOKBACK},
     * {@link ConversationReportEntity#LOOKAHEAD}, capped at {@code notAfter}) and are applied in the queries, so a
     * message outside them is never read, not read and dropped.
     */
    @Override
    @Transactional(readOnly = true)
    public Optional<ReportedWindow> aroundReported(UUID anchorMessageId, int before, int after, Instant notAfter) {
        if (anchorMessageId == null || notAfter == null) {
            return Optional.empty();
        }
        Optional<UUID> conversationId = store.conversationOf(anchorMessageId);
        if (conversationId.isEmpty()) {
            return Optional.empty();
        }
        UUID conversation = conversationId.get();
        Optional<MessageCaseContextStore.Row> anchor = store.anchor(conversation, anchorMessageId);
        if (anchor.isEmpty()) {
            return Optional.empty();
        }
        Instant anchorAt = anchor.get().createdAt();
        Instant from = anchorAt.minus(ConversationReportEntity.LOOKBACK);
        Instant lookahead = anchorAt.plus(ConversationReportEntity.LOOKAHEAD);
        Instant to = lookahead.isBefore(notAfter) ? lookahead : notAfter;

        int b = Math.clamp(before, 0, MAX_WINDOW);
        int a = Math.clamp(after, 0, MAX_WINDOW);
        List<CaseMessage> out = new ArrayList<>();
        if (b > 0) {
            List<MessageCaseContextStore.Row> earlier = new ArrayList<>(
                    store.before(conversation, anchorAt, anchorMessageId, from, b));
            java.util.Collections.reverse(earlier);
            earlier.forEach(row -> out.add(toMessage(row, false)));
        }
        out.add(toMessage(anchor.get(), true));
        if (a > 0 && anchorAt.isBefore(to)) {
            store.after(conversation, anchorAt, anchorMessageId, to, a)
                    .forEach(row -> out.add(toMessage(row, false)));
        }
        boolean group = conversations.findById(conversation).map(ConversationEntity::isGroup).orElse(false);
        return Optional.of(new ReportedWindow(conversation, group, from, to, out));
    }

    private static CaseMessage toMessage(MessageCaseContextStore.Row row, boolean anchor) {
        return new CaseMessage(row.id(), row.senderId(), row.kind(), row.unsent() ? null : row.body(), anchor,
                row.unsent(), row.createdAt(), row.editedAt());
    }
}
