package com.nexora.moderation.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Moderation's own facts about a page of content, for the staff content browser: live report counts and the newest
 * open case per target, each in one query over the page's ids.
 *
 * <h2>The reviewer's exclusions are in the predicate here too</h2>
 * Exactly as in {@link ModerationQueryStore}: a report or case in a specialist queue the reviewer's roles do not
 * admit, or in a category they opted out of, is excluded in SQL. A browser row reading "3 reports" to an opted-out
 * reviewer would be the opt-out defeated with a count. Both collections always carry a sentinel.
 *
 * <p>Served by {@code moderation_report_target_idx} and {@code moderation_case_target_idx}, both
 * {@code (target_type, target_id)}.
 */
@Component
public class ContentBrowseStore {

    private final JdbcTemplate jdbc;

    public ContentBrowseStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Live (not withdrawn) reports per target, counting only reports whose case — and whose own reason — the
     * reviewer's exclusions admit. The whole attached case must be visible even when an opted-out
     * reason belongs to a withdrawn secondary report. Targets with none are absent.
     */
    public Map<UUID, Integer> liveReportCounts(Collection<String> deniedQueues, Collection<String> excludedReasons,
                                               String targetType, Collection<UUID> targetIds) {
        Map<UUID, Integer> out = new HashMap<>();
        if (targetIds.isEmpty()) {
            return out;
        }
        String[] excluded = excludedReasons.toArray(String[]::new);
        jdbc.query("""
                        SELECT r.target_id, count(*) AS n
                          FROM moderation_report r
                          JOIN moderation_case c ON c.id = r.case_id
                         WHERE r.target_type = ? AND r.target_id = ANY (?) AND r.withdrawn_at IS NULL
                           AND NOT (c.queue_name = ANY (?)) AND NOT (c.reason = ANY (?)) AND NOT (r.reason = ANY (?))
                           AND NOT EXISTS (SELECT 1 FROM moderation_report attached
                                            WHERE attached.case_id = c.id AND attached.reason = ANY (?))
                         GROUP BY r.target_id
                        """,
                rs -> {
                    out.put(rs.getObject("target_id", UUID.class), rs.getInt("n"));
                },
                targetType, targetIds.toArray(UUID[]::new), deniedQueues.toArray(String[]::new), excluded, excluded, excluded);
        return out;
    }

    /**
     * The newest open case per target ({@link ModerationQueryStore#OPEN_STATUSES}) that the reviewer's exclusions
     * admit, including every attached report's reason. Targets with none are absent.
     */
    public Map<UUID, OpenCase> newestOpenCases(Collection<String> deniedQueues, Collection<String> excludedReasons,
                                               String targetType, Collection<UUID> targetIds) {
        Map<UUID, OpenCase> out = new HashMap<>();
        if (targetIds.isEmpty()) {
            return out;
        }
        jdbc.query("""
                        SELECT DISTINCT ON (c.target_id) c.target_id, c.id, c.status, c.severity
                          FROM moderation_case c
                         WHERE c.target_type = ? AND c.target_id = ANY (?) AND c.status = ANY (?)
                           AND NOT (c.queue_name = ANY (?)) AND NOT (c.reason = ANY (?))
                           AND NOT EXISTS (SELECT 1 FROM moderation_report attached
                                            WHERE attached.case_id = c.id AND attached.reason = ANY (?))
                         ORDER BY c.target_id, c.created_at DESC, c.id DESC
                        """,
                rs -> {
                    out.put(rs.getObject("target_id", UUID.class), new OpenCase(rs.getObject("id", UUID.class),
                            rs.getString("status"), rs.getInt("severity")));
                },
                targetType, targetIds.toArray(UUID[]::new),
                ModerationQueryStore.OPEN_STATUSES.toArray(String[]::new),
                deniedQueues.toArray(String[]::new), excludedReasons.toArray(String[]::new),
                excludedReasons.toArray(String[]::new));
        return out;
    }

    /** The newest open case on a target: enough to link to it and to rank the row, nothing about the reporter. */
    public record OpenCase(UUID caseId, String status, int severity) {
    }
}
