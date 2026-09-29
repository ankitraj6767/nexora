package com.nexora.moderation.domain;

import com.nexora.messaging.api.MessageCaseContext;

/**
 * How many messages around a reported message a reviewer is shown, from configuration only.
 *
 * <p>{@code nexora.moderation.message-context-window} is the <em>total</em> number of surrounding messages (default
 * 5), split before-heavy because the lead-up to a message is what explains it: 5 is three before and two after. Each
 * side is capped at {@link MessageCaseContext#MAX_WINDOW}, so the total can never exceed ten however it is
 * configured, and a negative value means none. There is no request parameter: a reviewer cannot widen the window,
 * because nothing they send reaches this.
 *
 * @param total  surrounding messages, after clamping
 * @param before messages before the reported one
 * @param after  messages after it (and still never after the report time; see
 *               {@link MessageCaseContext#aroundReported})
 */
public record MessageContextWindow(int total, int before, int after) {

    public static final int DEFAULT = 5;

    /** The largest total the port can serve: {@link MessageCaseContext#MAX_WINDOW} each side. */
    public static final int MAX_TOTAL = 2 * MessageCaseContext.MAX_WINDOW;

    public static MessageContextWindow of(int configured) {
        int total = Math.clamp(configured, 0, MAX_TOTAL);
        int before = Math.min(MessageCaseContext.MAX_WINDOW, (total + 1) / 2);
        int after = Math.min(MessageCaseContext.MAX_WINDOW, total - before);
        return new MessageContextWindow(before + after, before, after);
    }
}
