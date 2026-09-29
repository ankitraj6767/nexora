package com.nexora.posts.infrastructure;

import com.nexora.platform.metrics.DailyVolumeSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;

/**
 * Posts created per window, for the platform volume rollup. A {@code count(*)} over {@code posts_post} and nothing
 * else — see {@link DailyVolumeSource}.
 *
 * <p>{@code SHORT_VIDEO} posts are excluded: every short video has a companion post, and counting both would put
 * each clip on the chart twice. They are {@code shortvideo}'s {@link Measure#SHORT_VIDEOS}. Every other kind counts,
 * whatever its state — a draft or a scheduled post was still composed that day. Served by
 * {@code posts_post_created_idx} (V1069).
 */
@Component
public class PostDailyVolume implements DailyVolumeSource {

    private final JdbcTemplate jdbc;

    public PostDailyVolume(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<Measure> measures() {
        return Set.of(Measure.POSTS);
    }

    @Override
    @Transactional(readOnly = true)
    public long count(Measure measure, Instant from, Instant to) {
        if (measure != Measure.POSTS) {
            throw new IllegalArgumentException("posts does not count " + measure);
        }
        Long n = jdbc.queryForObject("""
                SELECT count(*) FROM posts_post
                 WHERE created_at >= ? AND created_at < ? AND kind <> 'SHORT_VIDEO'
                """, Long.class, Timestamp.from(from), Timestamp.from(to));
        return n == null ? 0 : n;
    }
}
