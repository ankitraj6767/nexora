package com.nexora.posts.domain;

import com.nexora.notifications.api.NotificationTextSource;
import com.nexora.posts.infrastructure.PostRepository;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * A post's body, lent to {@code notifications} so a MENTION notification for a post that matches the recipient's
 * muted keywords is not raised. See {@link NotificationTextSource}.
 */
@Component
public class PostNotificationText implements NotificationTextSource {

    private final PostRepository posts;

    public PostNotificationText(PostRepository posts) {
        this.posts = posts;
    }

    @Override
    public String targetType() {
        return "POST";
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<String> textOf(UUID targetId) {
        return targetId == null ? Optional.empty() : posts.findLive(targetId).map(PostEntity::getBody);
    }
}
