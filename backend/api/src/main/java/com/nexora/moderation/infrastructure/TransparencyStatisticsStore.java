package com.nexora.moderation.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The raw GROUP BY counts behind a transparency report, over a half-open {@code [from, until)} window.
 *
 * <p>Unsuppressed, and therefore never returned past {@code moderation.domain}: the compiler applies the threshold
 * before anything leaves the module. Each query is a range over an existing {@code created_at} / {@code decided_at}
 * column; this runs a handful of times a quarter, not per request.
 */
@Component
public class TransparencyStatisticsStore {

    private final JdbcTemplate jdbc;

    public TransparencyStatisticsStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Raw count(Instant from, Instant until) {
        Timestamp start = Timestamp.from(from);
        Timestamp end = Timestamp.from(until);

        Map<String, Long> reportsByReason = grouped("""
                SELECT reason, count(*) FROM moderation_report
                 WHERE created_at >= ? AND created_at < ? GROUP BY reason
                """, start, end);
        Map<String, Long> casesBySource = grouped("""
                SELECT source_type, count(*) FROM moderation_case
                 WHERE created_at >= ? AND created_at < ? GROUP BY source_type
                """, start, end);

        List<DecisionCount> decisions = jdbc.query("""
                SELECT d.action, c.reason, count(*) AS n, count(*) FILTER (WHERE d.reversed_at IS NOT NULL) AS reversed
                  FROM moderation_decision d
                  JOIN moderation_case c ON c.id = d.case_id
                 WHERE d.created_at >= ? AND d.created_at < ?
                 GROUP BY d.action, c.reason
                """, (rs, i) -> new DecisionCount(rs.getString(1), rs.getString(2), rs.getLong(3), rs.getLong(4)),
                start, end);

        long appealsFiled = scalar("SELECT count(*) FROM moderation_appeal WHERE created_at >= ? AND created_at < ?",
                start, end);
        Map<String, Long> appealOutcomes = grouped("""
                SELECT outcome, count(*) FROM moderation_appeal
                 WHERE decided_at >= ? AND decided_at < ? AND outcome IS NOT NULL GROUP BY outcome
                """, start, end);

        Timing timing = jdbc.queryForObject("""
                SELECT count(*),
                       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (decided_at - created_at)))
                  FROM moderation_case
                 WHERE decided_at >= ? AND decided_at < ?
                """, (rs, i) -> {
            double median = rs.getDouble(2);
            return new Timing(rs.getLong(1), rs.wasNull() ? null : Math.round(median));
        }, start, end);

        long[] geo = jdbc.queryForObject("""
                SELECT count(*),
                       count(*) FILTER (WHERE c.source_type = 'LEGAL_NOTICE' OR c.reason = 'LEGAL_REMOVAL_REQUEST')
                  FROM moderation_decision d
                  JOIN moderation_case c ON c.id = d.case_id
                 WHERE d.action = 'GEO_RESTRICTION' AND d.created_at >= ? AND d.created_at < ?
                """, (rs, i) -> new long[]{rs.getLong(1), rs.getLong(2)}, start, end);

        return new Raw(reportsByReason, casesBySource, decisions, appealsFiled, appealOutcomes,
                timing == null ? new Timing(0, null) : timing, geo == null ? 0 : geo[0], geo == null ? 0 : geo[1]);
    }

    private Map<String, Long> grouped(String sql, Object... args) {
        Map<String, Long> out = new LinkedHashMap<>();
        jdbc.query(sql, rs -> {
            out.put(rs.getString(1), rs.getLong(2));
        }, args);
        return out;
    }

    private long scalar(String sql, Object... args) {
        Long value = jdbc.queryForObject(sql, Long.class, args);
        return value == null ? 0 : value;
    }

    /** One (action, case reason) cell of the decision table. */
    public record DecisionCount(String action, String reason, long count, long reversed) {
    }

    /**
     * @param medianSeconds null when no case was decided in the window
     */
    public record Timing(long decidedCases, Long medianSeconds) {
    }

    public record Raw(Map<String, Long> reportsByReason, Map<String, Long> casesBySource,
                      List<DecisionCount> decisions, long appealsFiled, Map<String, Long> appealOutcomes,
                      Timing timing, long geoRestrictions, long geoRestrictionsFromLegalNotices) {
    }
}
