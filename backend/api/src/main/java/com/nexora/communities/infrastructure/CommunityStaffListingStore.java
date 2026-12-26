package com.nexora.communities.infrastructure;

import com.nexora.communities.api.CommunityStaffListing;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * {@link CommunityStaffListing} over {@code communities_community}. Name and description are not selected.
 *
 * <p>Unfiltered pages walk {@code communities_community_staff_list_idx} (V1081).
 */
@Repository
public class CommunityStaffListingStore implements CommunityStaffListing {

    private final JdbcTemplate jdbc;
    private final Clock clock;

    public CommunityStaffListingStore(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Row> staffPage(Query q) {
        StringBuilder sql = new StringBuilder("""
                SELECT id, slug, owner_id, visibility, member_count,
                       CASE WHEN deleted_at IS NOT NULL THEN 'DELETED'
                            WHEN quarantined_at IS NOT NULL AND (quarantine_expires_at IS NULL OR quarantine_expires_at > ?) THEN 'QUARANTINED'
                            ELSE 'ACTIVE' END AS shown_state, created_at
                  FROM communities_community WHERE TRUE
                """);
        List<Object> args = new ArrayList<>();
        Timestamp now = Timestamp.from(clock.instant());
        args.add(now);
        if (q.state() != null) {
            sql.append(switch (q.state()) {
                case "DELETED" -> " AND deleted_at IS NOT NULL";
                case "QUARANTINED" -> " AND deleted_at IS NULL AND quarantined_at IS NOT NULL"
                        + " AND (quarantine_expires_at IS NULL OR quarantine_expires_at > ?)";
                case "ACTIVE" -> " AND deleted_at IS NULL AND (quarantined_at IS NULL OR quarantine_expires_at <= ?)";
                default -> throw new IllegalArgumentException("Unknown community state " + q.state());
            });
            if (!"DELETED".equals(q.state())) {
                args.add(now);
            }
        }
        if (q.authorId() != null) {
            sql.append(" AND owner_id = ?");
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
                rs.getObject("owner_id", UUID.class),
                rs.getString("visibility"),
                rs.getString("shown_state"),
                rs.getLong("member_count"),
                rs.getTimestamp("created_at").toInstant()), args.toArray());
    }
}
