package com.nexora.shortvideo.infrastructure;

import com.nexora.platform.metrics.DailyVolumeSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;

/**
 * Short videos created per window, for the platform volume rollup. Every audience, deleted or not — a
 * {@code count(*)} only, see {@link DailyVolumeSource}. {@code posts} leaves the companion posts out of
 * {@code POSTS} so a clip is counted once. Served by {@code shortvideo_item_created_idx} (V1069).
 */
@Component
public class ShortVideoDailyVolume implements DailyVolumeSource {

    private final JdbcTemplate jdbc;

    public ShortVideoDailyVolume(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<Measure> measures() {
        return Set.of(Measure.SHORT_VIDEOS);
    }

    @Override
    @Transactional(readOnly = true)
    public long count(Measure measure, Instant from, Instant to) {
        if (measure != Measure.SHORT_VIDEOS) {
            throw new IllegalArgumentException("shortvideo does not count " + measure);
        }
        Long n = jdbc.queryForObject(
                "SELECT count(*) FROM shortvideo_item WHERE created_at >= ? AND created_at < ?",
                Long.class, Timestamp.from(from), Timestamp.from(to));
        return n == null ? 0 : n;
    }
}
