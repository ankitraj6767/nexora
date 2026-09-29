package com.nexora.messaging.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.UUID;

/**
 * Sends a reply to a story as a direct message to its author.
 *
 * <p>The port {@code stories} uses for {@code POST /stories/{id}/replies}. It exists so that module never touches
 * messaging's domain: the direct conversation is opened (or found) and the message is sent through exactly the
 * paths {@code POST /conversations/direct} and {@code POST /conversations/{id}/messages} use, so every messaging
 * rule applies unchanged — blocks in either direction, a prior declined request, {@code WHO_CAN_MESSAGE} turning
 * first contact into a message request rather than a refusal, restrict and interaction limits, the send rate
 * limit and the per-conversation brake.
 *
 * <p>What it does not do is decide whether the sender may see the story. That is the caller's job, before
 * calling, through its own visibility gate — messaging stores only the story's id and never reads it.
 */
public interface StoryReplyDelivery {

    /**
     * Opens the direct conversation with {@code authorId} if needed and sends {@code body} as a
     * {@code STORY_REPLY} carrying {@code storyId}.
     *
     * @throws com.nexora.platform.error.NexoraException the same codes the two messaging routes raise:
     *         {@code USER_NOT_FOUND} for a blocked or invisible author, {@code MESSAGE_NOT_PERMITTED} for a block
     *         or a declined request, {@code VALIDATION_FAILED} for the body, {@code RATE_LIMITED}
     */
    Delivered reply(NexoraPrincipal sender, UUID authorId, UUID storyId, String body, String clientId);

    /**
     * @param conversationId the direct conversation the reply went into
     * @param message        the reply as its sender sees it
     */
    record Delivered(UUID conversationId, MessageView message) {
    }
}
