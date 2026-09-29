package com.nexora.moderation.infrastructure;

import com.nexora.platform.metrics.DailyVolumeSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;

/**
 * Reports filed and moderation decisions taken per window, for the platform volume rollup.
 *
 * <p>Counts only ({@link DailyVolumeSource}): no reporter, subject, target or reason leaves the module. Decisions
 * include ones later reversed — a reversal is a second fact about a decision that was taken, and the volume is of
 * work done. Served by {@code moderation_report_created_idx} (V1040) and {@code moderation_decision_created_idx}
 * (V1036).
 */
@Component
public class ModerationDailyVolume implements DailyVolumeSource {

    private final JdbcTemplate jdbc;

    public ModerationDailyVolume(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<Measure> measures() {
        return Set.of(Measure.REPORTS, Measure.MODERATION_DECISIONS);
    }

    @Override
    @Transactional(readOnly = true)
    public long count(Measure measure, Instant from, Instant to) {
        String table = switch (measure) {
            case REPORTS -> "moderation_report";
            case MODERATION_DECISIONS -> "moderation_decision";
            default -> throw new IllegalArgumentException("moderation does not count " + measure);
        };
        // The table name is one of two constants above, never input.
        Long n = jdbc.queryForObject(
                "SELECT count(*) FROM " + table + " WHERE created_at >= ? AND created_at < ?",
                Long.class, Timestamp.from(from), Timestamp.from(to));
        return n == null ? 0 : n;
    }
}
