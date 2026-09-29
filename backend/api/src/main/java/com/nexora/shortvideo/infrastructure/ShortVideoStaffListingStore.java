package com.nexora.shortvideo.infrastructure;

import com.nexora.shortvideo.api.ShortVideoStaffListing;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * {@link ShortVideoStaffListing} over {@code shortvideo_item}. The caption is not selected.
 *
 * <p>Unfiltered pages walk {@code shortvideo_item_created_idx} (V1069) backwards; an author filter uses
 * {@code shortvideo_item_author_idx}.
 */
@Repository
public class ShortVideoStaffListingStore implements ShortVideoStaffListing {

    private final JdbcTemplate jdbc;

    public ShortVideoStaffListingStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Row> staffPage(Query q) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, post_id, author_id, audience, duration_ms,
                       CASE WHEN deleted_at IS NOT NULL THEN 'DELETED' ELSE 'ACTIVE' END AS shown_state, created_at
                  FROM shortvideo_item WHERE TRUE
                """);
        List<Object> args = new ArrayList<>();
        if (q.state() != null) {
            sql.append("DELETED".equals(q.state()) ? " AND deleted_at IS NOT NULL" : " AND deleted_at IS NULL");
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
                rs.getString("audience"),
                rs.getInt("duration_ms"),
                rs.getString("shown_state"),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
    }
}
