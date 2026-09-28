package com.nexora.comments.domain;

import com.nexora.comments.infrastructure.CommentRepository;
import com.nexora.notifications.api.NotificationTextSource;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * A comment's body, lent to {@code notifications} so a COMMENT, REPLY or MENTION notification whose comment matches
 * the recipient's muted keywords is not raised. See {@link NotificationTextSource} for why the port points this way
 * and why the text goes no further than the match.
 */
@Component
public class CommentNotificationText implements NotificationTextSource {

    private final CommentRepository comments;

    public CommentNotificationText(CommentRepository comments) {
        this.comments = comments;
    }

    @Override
    public String targetType() {
        return "COMMENT";
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<String> textOf(UUID targetId) {
        return targetId == null ? Optional.empty() : comments.findLive(targetId).map(CommentEntity::getBody);
    }
}
