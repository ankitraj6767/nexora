package com.nexora.messaging.domain;

import com.nexora.messaging.api.MessageCaseContext;
import com.nexora.messaging.infrastructure.MessageCaseContextStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** {@link MessageCaseContext} over {@code messaging_message}. */
@Service
public class MessageCaseContextService implements MessageCaseContext {

    private final MessageCaseContextStore store;

    public MessageCaseContextService(MessageCaseContextStore store) {
        this.store = store;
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

    private static CaseMessage toMessage(MessageCaseContextStore.Row row, boolean anchor) {
        return new CaseMessage(row.id(), row.senderId(), row.kind(), row.unsent() ? null : row.body(), anchor,
                row.unsent(), row.createdAt(), row.editedAt());
    }
}
