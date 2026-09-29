package com.nexora.messaging.domain;

import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.api.StoryReplyDelivery;
import com.nexora.platform.security.NexoraPrincipal;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/**
 * {@link StoryReplyDelivery} over the two ordinary messaging operations, in one transaction.
 *
 * <p>Deliberately no logic of its own: {@link ConversationService#openDirect} applies the profile gate (which is
 * the block check) and the declined-request check, and {@link MessageService#sendStoryReply} goes through the one
 * write path every message takes. A story reply that could reach somebody an ordinary message could not would be
 * a way around their settings.
 *
 * <p>Whether the message was delivered or held as a request is not returned. The sender's client is never told
 * "you were filtered" — the same rule {@code POST /conversations/{id}/messages} keeps.
 */
@Component
public class StoryReplyDeliveryImpl implements StoryReplyDelivery {

    private final ConversationService conversations;
    private final MessageService messages;

    public StoryReplyDeliveryImpl(ConversationService conversations, MessageService messages) {
        this.conversations = conversations;
        this.messages = messages;
    }

    @Override
    @Transactional
    public Delivered reply(NexoraPrincipal sender, UUID authorId, UUID storyId, String body, String clientId) {
        ConversationView conversation = conversations.openDirect(sender, authorId);
        MessageService.Sent sent = messages.sendStoryReply(sender, conversation.id(), body, storyId, clientId);
        return new Delivered(conversation.id(), sent.message());
    }
}
