package com.nexora.comments.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases comments the account wrote, and its comment controls.
 *
 * <h2>Replies to an erased comment are orphaned, not deleted</h2>
 * A thread is a tree, and {@code comments_comment.parent_id} has no cascade for a deliberate reason that predates
 * this participant: deleting a comment must not delete the replies to it, or one person could remove other
 * people's writing by removing their own. That reasoning does not change because the deletion is an erasure
 * rather than a moderation action — the replies belong to the people who wrote them.
 *
 * <p>So a reply whose parent is gone stays, and the read path renders the missing parent as removed. That is the
 * same state a thread reaches when a single comment is deleted, so no new rendering case is introduced.
 *
 * <h2>Mentions are unlinked, not deleted</h2>
 * Same reasoning as {@code posts}: {@code comments_entity} marks a span inside somebody else's text, so the
 * pointer to the erased account is cleared and their words are left alone.
 */
@Component
public class CommentAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public CommentAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "comments";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        // comments_entity cascades from comments_comment; declared so the coverage audit does not report it.
        return Set.of("comments_comment", "comments_entity", "comments_control");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("comments_comment", "author_id", userId);
        removed += eraser.eraseBy("comments_control", "user_id", userId);
        removed += eraser.nullifyBy("comments_entity", "target_user_id", userId);
        return Result.of(removed);
    }
}
