package com.nexora.stories.domain;

import com.nexora.messaging.api.StoryReplyDelivery;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.stories.api.StoryReplyView;
import com.nexora.stories.infrastructure.StoryRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/**
 * Replying to a story, which is a direct message to its author.
 *
 * <h2>Two gates, owned by two modules, in this order</h2>
 * <ol>
 *   <li><b>The story</b>, here: the sender must be able to see it right now, through {@link StoryVisibility} —
 *       so a story from somebody who blocked them, outside their audience, labelled, deleted or expired refuses
 *       exactly as watching it would. Messaging never reads stories, so this check cannot live there.</li>
 *   <li><b>The conversation</b>, in messaging, through {@link StoryReplyDelivery}: blocks, a declined request,
 *       {@code WHO_CAN_MESSAGE} (which turns first contact into a message request rather than refusing it),
 *       restrict and interaction limits, and the send rate limit. None of that is re-implemented here, so a
 *       story reply can never reach somebody an ordinary message could not.</li>
 * </ol>
 *
 * <p>No row is written in {@code stories}: the reply is a message, it lives in messaging, and it is erased and
 * exported with the sender's messages.
 */
@Service
public class StoryReplyService {

    private static final Logger log = LoggerFactory.getLogger(StoryReplyService.class);

    /** Longest story reply, in code points. A line under a frame, well inside the message ceiling. */
    public static final int REPLY_MAX = 1000;

    private final StoryRepository stories;
    private final StoryVisibility visibility;
    private final StoryReplyDelivery delivery;

    public StoryReplyService(StoryRepository stories, StoryVisibility visibility, StoryReplyDelivery delivery) {
        this.stories = stories;
        this.visibility = visibility;
        this.delivery = delivery;
    }

    /**
     * Sends a reply.
     *
     * @throws NexoraException {@code STORY_NOT_FOUND} / {@code STORY_EXPIRED} from the story gate,
     *         {@code VALIDATION_FAILED} for an empty or over-long body or a reply to one's own story, and any
     *         messaging refusal ({@code USER_NOT_FOUND}, {@code MESSAGE_NOT_PERMITTED}, {@code RATE_LIMITED})
     */
    @Transactional
    public StoryReplyView reply(NexoraPrincipal sender, UUID storyId, String body, String clientId) {
        String text = checkBody(body);
        StoryEntity story = stories.findAnyById(storyId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        visibility.enforce(sender, story);
        if (story.getAuthorId().equals(sender.userId())) {
            throw NexoraException.validation("storyId", "OWN_STORY", "You can't reply to your own story.");
        }
        StoryReplyDelivery.Delivered delivered =
                delivery.reply(sender, story.getAuthorId(), storyId, text, clientId);
        log.debug("Story {} replied to by {} in conversation {}", storyId, sender.userId(),
                delivered.conversationId());
        return new StoryReplyView(delivered.conversationId(), delivered.message());
    }

    /**
     * A reply body, trimmed and checked.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code body}: {@code REQUIRED}, {@code TOO_LONG})
     */
    static String checkBody(String body) {
        String text = body == null ? "" : body.strip();
        if (text.isEmpty()) {
            throw NexoraException.validation("body", "REQUIRED", "Write something first.");
        }
        if (text.codePointCount(0, text.length()) > REPLY_MAX) {
            throw NexoraException.validation("body", "TOO_LONG",
                    "A story reply is at most %d characters.".formatted(REPLY_MAX));
        }
        return text;
    }
}
