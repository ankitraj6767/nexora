package com.nexora.posts.infrastructure;

import com.nexora.posts.api.PostStaffListing;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * {@link PostStaffListing} over {@code posts_post}. The body column is not selected.
 *
 * <p>Unfiltered and date-bounded pages walk {@code posts_post_created_idx} (V1069) backwards; an author filter uses
 * {@code (author_id, created_at DESC, id DESC)}. The state filter is a residual predicate on either.
 */
@Repository
public class PostStaffListingStore implements PostStaffListing {

    private final JdbcTemplate jdbc;

    public PostStaffListingStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Row> staffPage(Query q) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, author_id, author_page_id, community_id, kind, audience,
                       CASE WHEN deleted_at IS NOT NULL THEN 'DELETED' ELSE state END AS shown_state, created_at
                  FROM posts_post WHERE TRUE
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
                rs.getObject("author_id", UUID.class),
                rs.getObject("author_page_id", UUID.class),
                rs.getObject("community_id", UUID.class),
                rs.getString("kind"),
                rs.getString("audience"),
                rs.getString("shown_state"),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
    }
}
