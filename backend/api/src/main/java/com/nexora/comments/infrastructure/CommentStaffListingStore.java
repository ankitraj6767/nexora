package com.nexora.comments.infrastructure;

import com.nexora.comments.api.CommentStaffListing;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * {@link CommentStaffListing} over {@code comments_comment}. The body column is not selected.
 *
 * <p>Unfiltered pages walk {@code comments_comment_created_idx} (V1069) backwards.
 */
@Repository
public class CommentStaffListingStore implements CommentStaffListing {

    private final JdbcTemplate jdbc;

    public CommentStaffListingStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Row> staffPage(Query q) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, post_id, author_id, parent_comment_id,
                       CASE WHEN deleted_at IS NOT NULL THEN 'DELETED' ELSE state END AS shown_state, created_at
                  FROM comments_comment WHERE TRUE
                """);
        List<Object> args = new ArrayList<>();
        if (q.state() != null) {
            if ("DELETED".equals(q.state())) {
                sql.append(" AND deleted_at IS NOT NULL");
            } else {
                sql.append(" AND deleted_at IS NULL AND state = ?");
                args.add(q.state());
            }
        }
        if (q.authorId() != null) {
            sql.append(" AND author_id = ?");
            args.add(q.authorId());
        }
        if (q.since() != null) {
            sql.append(" AND created_at >= ?");
            args.add(Timestamp.from(q.since()));
        }
        if (q.until() != null) {
            sql.append(" AND created_at < ?");
            args.add(Timestamp.from(q.until()));
        }
        if (q.beforeAt() != null && q.beforeId() != null) {
            sql.append(" AND (created_at, id) < (?, ?)");
            args.add(Timestamp.from(q.beforeAt()));
            args.add(q.beforeId());
        }
        sql.append(" ORDER BY created_at DESC, id DESC LIMIT ?");
        args.add(q.fetch());
        return jdbc.query(sql.toString(), (rs, i) -> new Row(
                rs.getObject("id", UUID.class),
                rs.getObject("post_id", UUID.class),
                rs.getObject("author_id", UUID.class),
                rs.getObject("parent_comment_id", UUID.class),
                rs.getString("shown_state"),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
    }
}
