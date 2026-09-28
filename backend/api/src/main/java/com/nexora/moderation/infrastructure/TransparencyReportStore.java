package com.nexora.moderation.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * JDBC access to {@code moderation_transparency_report}.
 *
 * <p>Timestamps are written at millisecond precision by the service, so the keyset cursors compare exactly and the
 * {@code (created_at DESC, id DESC)} / {@code (published_at DESC, id DESC)} indexes serve the lists.
 */
@Component
public class TransparencyReportStore {

    private static final String COLUMNS = "id, period_start, period_end, status, suppression_threshold, body::text AS body,"
            + " generated_by, created_at, published_by, published_at";

    private final JdbcTemplate jdbc;

    public TransparencyReportStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID id, LocalDate periodStart, LocalDate periodEnd, int threshold, String bodyJson,
                       UUID generatedBy, Instant now) {
        jdbc.update("""
                INSERT INTO moderation_transparency_report
                    (id, period_start, period_end, status, suppression_threshold, body, generated_by, created_at)
                VALUES (?, ?, ?, 'DRAFT', ?, ?::jsonb, ?, ?)
                """, id, Date.valueOf(periodStart), Date.valueOf(periodEnd), threshold, bodyJson, generatedBy,
                Timestamp.from(now));
    }

    public Optional<Row> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM moderation_transparency_report WHERE id = ?",
                TransparencyReportStore::row, id).stream().findFirst();
    }

    /** Every report, newest first. */
    public List<Row> list(Instant cursorAt, UUID cursorId, int fetch) {
        if (cursorAt == null || cursorId == null) {
            return jdbc.query("SELECT " + COLUMNS + " FROM moderation_transparency_report"
                    + " ORDER BY created_at DESC, id DESC LIMIT ?", TransparencyReportStore::row, fetch);
        }
        return jdbc.query("SELECT " + COLUMNS + " FROM moderation_transparency_report"
                        + " WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?",
                TransparencyReportStore::row, Timestamp.from(cursorAt), cursorId, fetch);
    }

    /** Published reports only, most recently published first. */
    public List<Row> listPublished(Instant cursorAt, UUID cursorId, int fetch) {
        if (cursorAt == null || cursorId == null) {
            return jdbc.query("SELECT " + COLUMNS + " FROM moderation_transparency_report WHERE status = 'PUBLISHED'"
                    + " ORDER BY published_at DESC, id DESC LIMIT ?", TransparencyReportStore::row, fetch);
        }
        return jdbc.query("SELECT " + COLUMNS + " FROM moderation_transparency_report WHERE status = 'PUBLISHED'"
                        + " AND (published_at, id) < (?, ?) ORDER BY published_at DESC, id DESC LIMIT ?",
                TransparencyReportStore::row, Timestamp.from(cursorAt), cursorId, fetch);
    }

    /** @return false when it was already published */
    public boolean publish(UUID id, UUID publishedBy, Instant now) {
        return jdbc.update("""
                UPDATE moderation_transparency_report
                   SET status = 'PUBLISHED', published_by = ?, published_at = ?
                 WHERE id = ? AND status = 'DRAFT'
                """, publishedBy, Timestamp.from(now), id) == 1;
    }

    private static Row row(ResultSet rs, int i) throws SQLException {
        Timestamp publishedAt = rs.getTimestamp("published_at");
        return new Row(rs.getObject("id", UUID.class), rs.getDate("period_start").toLocalDate(),
                rs.getDate("period_end").toLocalDate(), rs.getString("status"), rs.getInt("suppression_threshold"),
                rs.getString("body"), rs.getObject("generated_by", UUID.class),
                rs.getTimestamp("created_at").toInstant(), rs.getObject("published_by", UUID.class),
                publishedAt == null ? null : publishedAt.toInstant());
    }

    public record Row(UUID id, LocalDate periodStart, LocalDate periodEnd, String status, int suppressionThreshold,
                      String bodyJson, UUID generatedBy, Instant createdAt, UUID publishedBy, Instant publishedAt) {

        public boolean isPublished() {
            return "PUBLISHED".equals(status);
        }
    }
}
