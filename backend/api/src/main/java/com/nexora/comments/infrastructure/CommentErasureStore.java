package com.nexora.comments.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/**
 * Account erasure's own comment rows and exact aggregate effect, without loading any bodies or foreign identity.
 * Returning only rows actually deleted is important: a retry, a concurrent erasure, or an ordinary transition
 * that committed first must not decrement a post for a row this transaction did not remove as live PUBLISHED.
 */
@Repository
public class CommentErasureStore {
    private final JdbcTemplate jdbc;

    public CommentErasureStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Deletes the author's comments and returns their aggregate effects in deterministic post lock order.
     * Other authors' orphan replies remain physical rows under V1093. The aggregate is the preexisting count
     * of live published comments; it is not a viewer-visible count or a historical recount.
     */
    public List<PostDelta> eraseOwn(UUID owner) {
        List<UUID> discovered = jdbc.queryForList("""
                SELECT DISTINCT post_id FROM comments_comment WHERE author_id = ? ORDER BY post_id
                """, UUID.class, owner);
        Set<UUID> locked = new HashSet<>(discovered);
        for (UUID postId : discovered) {
            jdbc.queryForObject(CommentRepository.POST_WRITE_LOCK_SQL.replace(":postId", "?"),
                    Integer.class, postId);
        }
        List<PostDelta> removed = jdbc.query("""
                WITH removed AS (
                    DELETE FROM comments_comment WHERE author_id = ?
                    RETURNING post_id, state, deleted_at
                )
                SELECT post_id, COUNT(*) AS removed,
                       COUNT(*) FILTER (WHERE state = 'PUBLISHED' AND deleted_at IS NULL) AS published
                  FROM removed
                 GROUP BY post_id
                 ORDER BY post_id
                """, (rs, row) -> new PostDelta(rs.getObject("post_id", UUID.class),
                Math.toIntExact(rs.getLong("removed")), Math.toIntExact(rs.getLong("published"))), owner);
        // A concurrent/old-replica insertion on a different post cannot be processed in a different lock order.
        // Roll back the whole participant before any deltas; the deletion saga already resumes failed participants.
        if (removed.stream().anyMatch(delta -> !locked.contains(delta.postId()))) {
            throw new IllegalStateException("Comment erasure discovered an unlocked post; retry the participant");
        }
        return removed;
    }

    public record PostDelta(UUID postId, int removed, int published) { }
}
