package com.nexora.comments.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import com.nexora.posts.api.PostAccess;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases comments the account wrote, and its comment controls.
 *
 * <h2>Replies to an erased comment are retained, not promoted or deleted</h2>
 * V1093 makes the direct-parent FK SET NULL instead of cascading into another author's writing.
 * An orphan retains its original depth and opaque root reference; the ordinary reader's ancestry
 * gate refuses missing parents and roots. It is not promoted into public visibility. The surviving
 * author's own archive still includes their comment, with absent ancestry references omitted.
 * This does not reconstruct replies lost to historical erasures. The exact live published rows this
 * transaction deletes decrement the existing post aggregate through the posts port; held, hidden and
 * previously soft-deleted rows do not decrement it again. This is not a viewer-visible count or a recount
 * of historical counter drift. The same deleted live published direct children decrement their surviving
 * live parents in the erasure store under the same post write lock.
 *
 * <h2>Mentions are unlinked, not deleted</h2>
 * Same reasoning as {@code posts}: {@code comments_entity} marks a span inside somebody else's text, so the
 * pointer to the erased account is cleared and their words are left alone.
 */
@Component
public class CommentAccountErasure implements AccountErasure {

    private final TableEraser eraser;
    private final CommentErasureStore ownComments;
    private final PostAccess posts;

    public CommentAccountErasure(TableEraser eraser, CommentErasureStore ownComments, PostAccess posts) {
        this.eraser = eraser;
        this.ownComments = ownComments;
        this.posts = posts;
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
        for (CommentErasureStore.PostDelta delta : ownComments.eraseOwn(userId)) {
            removed = Math.addExact(removed, delta.removed());
            if (delta.published() > 0) {
                posts.adjustCommentCount(delta.postId(), -delta.published());
            }
        }
        removed = Math.addExact(removed, eraser.eraseBy("comments_control", "user_id", userId));
        removed = Math.addExact(removed, eraser.nullifyBy("comments_entity", "target_user_id", userId));
        return Result.of(removed);
    }
}
