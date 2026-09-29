package com.nexora.messaging.infrastructure;

import com.nexora.platform.metrics.DailyVolumeSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;

/**
 * Messages sent per window, for the platform volume rollup.
 *
 * <p>A {@code count(*)} and nothing else: no conversation, no sender, no body, no attachment is read or returned.
 * That is the whole of what leaves {@code messaging} — the rollup learns how many messages were sent on a day and
 * nothing about any of them ({@link DailyVolumeSource}). {@code SYSTEM} rows ("X joined the conversation") are not
 * something a person sent and are excluded; a message later deleted still counts, because it was sent. Served by
 * {@code messaging_message_created_idx} (V1069), which exists on every hash partition.
 */
@Component
public class MessageDailyVolume implements DailyVolumeSource {

    private final JdbcTemplate jdbc;

    public MessageDailyVolume(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<Measure> measures() {
        return Set.of(Measure.MESSAGES);
    }

    @Override
    @Transactional(readOnly = true)
    public long count(Measure measure, Instant from, Instant to) {
        if (measure != Measure.MESSAGES) {
            throw new IllegalArgumentException("messaging does not count " + measure);
        }
        Long n = jdbc.queryForObject("""
                SELECT count(*) FROM messaging_message
                 WHERE created_at >= ? AND created_at < ? AND kind <> 'SYSTEM'
                """, Long.class, Timestamp.from(from), Timestamp.from(to));
        return n == null ? 0 : n;
    }
}
