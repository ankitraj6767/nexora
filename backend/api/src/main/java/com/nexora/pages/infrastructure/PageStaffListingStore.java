package com.nexora.pages.infrastructure;

import com.nexora.pages.api.PageStaffListing;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * {@link PageStaffListing} over {@code pages_page}. Name, description and contact columns are not selected.
 *
 * <p>Unfiltered pages walk {@code pages_page_staff_list_idx} (V1081).
 */
@Repository
public class PageStaffListingStore implements PageStaffListing {

    private final JdbcTemplate jdbc;

    public PageStaffListingStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Row> staffPage(Query q) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, slug, owner_user_id, is_verified,
                       CASE WHEN deleted_at IS NOT NULL THEN 'DELETED' ELSE state END AS shown_state, created_at
                  FROM pages_page WHERE TRUE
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
            sql.append(" AND owner_user_id = ?");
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
                rs.getString("slug"),
                rs.getObject("owner_user_id", UUID.class),
                rs.getString("shown_state"),
                rs.getBoolean("is_verified"),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
    }
}
