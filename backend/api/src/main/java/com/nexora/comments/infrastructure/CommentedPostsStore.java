package com.nexora.comments.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** The read behind {@code comments.api.CommentedPosts}. JDBC for the {@code GROUP BY}. */
@Repository
public class CommentedPostsStore {

    private final NamedParameterJdbcTemplate named;

    public CommentedPostsStore(JdbcTemplate jdbc) {
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Served by {@code comments_comment_author_idx (author_id, created_at DESC) WHERE deleted_at IS NULL}. */
    public List<UUID> recentPostIds(UUID authorId, Instant since, int limit) {
        return named.queryForList("""
                SELECT post_id
                  FROM comments_comment
                 WHERE author_id = :author AND deleted_at IS NULL AND created_at >= :since
                 GROUP BY post_id
                 ORDER BY MAX(created_at) DESC, post_id DESC
                 LIMIT :max
                """, new MapSqlParameterSource()
                        .addValue("author", authorId)
                        .addValue("since", Timestamp.from(since))
                        .addValue("max", limit),
                UUID.class);
    }
}
