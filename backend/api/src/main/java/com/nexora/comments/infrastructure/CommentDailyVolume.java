package com.nexora.comments.infrastructure;

import com.nexora.platform.metrics.DailyVolumeSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;

/**
 * Comments created per window, for the platform volume rollup. Replies included; held and hidden comments included
 * (they were written that day). A {@code count(*)} only — see {@link DailyVolumeSource}. Served by
 * {@code comments_comment_created_idx} (V1069).
 */
@Component
public class CommentDailyVolume implements DailyVolumeSource {

    private final JdbcTemplate jdbc;

    public CommentDailyVolume(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<Measure> measures() {
        return Set.of(Measure.COMMENTS);
    }

    @Override
    @Transactional(readOnly = true)
    public long count(Measure measure, Instant from, Instant to) {
        if (measure != Measure.COMMENTS) {
            throw new IllegalArgumentException("comments does not count " + measure);
        }
        Long n = jdbc.queryForObject(
                "SELECT count(*) FROM comments_comment WHERE created_at >= ? AND created_at < ?",
                Long.class, Timestamp.from(from), Timestamp.from(to));
        return n == null ? 0 : n;
    }
}
