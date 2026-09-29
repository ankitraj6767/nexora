package com.nexora.stories.infrastructure;

import com.nexora.stories.api.StoryStaffListing;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * {@link StoryStaffListing} over {@code stories_story}. Neither {@code text_body} nor {@code media_asset_id} is
 * selected.
 *
 * <p>The state is derived in one {@code CASE} so the row and the filter cannot disagree about precedence. Unfiltered
 * pages walk {@code stories_story_staff_list_idx} (V1081).
 */
@Repository
public class StoryStaffListingStore implements StoryStaffListing {

    private static final String SHOWN_STATE = """
            CASE WHEN deleted_at IS NOT NULL THEN 'DELETED'
                 WHEN archived_at IS NOT NULL THEN 'ARCHIVED'
                 WHEN expires_at <= now() THEN 'EXPIRED'
                 ELSE 'ACTIVE' END""";

    private final JdbcTemplate jdbc;

    public StoryStaffListingStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Row> staffPage(Query q) {
        StringBuilder sql = new StringBuilder("SELECT id, author_id, kind, audience, " + SHOWN_STATE
                + " AS shown_state, created_at, expires_at FROM stories_story WHERE TRUE");
        List<Object> args = new ArrayList<>();
        if (q.state() != null) {
            sql.append(switch (q.state()) {
                case "DELETED" -> " AND deleted_at IS NOT NULL";
                case "ARCHIVED" -> " AND deleted_at IS NULL AND archived_at IS NOT NULL";
                case "EXPIRED" -> " AND deleted_at IS NULL AND archived_at IS NULL AND expires_at <= now()";
                case "ACTIVE" -> " AND deleted_at IS NULL AND archived_at IS NULL AND expires_at > now()";
                default -> throw new IllegalArgumentException("Unknown story state " + q.state());
            });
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
                rs.getString("kind"),
                rs.getString("audience"),
                rs.getString("shown_state"),
                rs.getTimestamp("created_at").toInstant(),
                rs.getTimestamp("expires_at").toInstant()), args.toArray());
    }
}
