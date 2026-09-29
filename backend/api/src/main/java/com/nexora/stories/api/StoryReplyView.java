package com.nexora.stories.api;

import com.nexora.messaging.api.MessageView;

import java.util.UUID;

/**
 * A story reply, as sent.
 *
 * <p>Carries the conversation it went into so a client can offer "view in chat". Deliberately says nothing
 * about whether it was delivered or held as a message request: the sender is never told they were filtered.
 *
 * @param message the reply as its sender sees it, kind {@code STORY_REPLY}, carrying {@code storyId}
 */
public record StoryReplyView(UUID conversationId, MessageView message) {
}
