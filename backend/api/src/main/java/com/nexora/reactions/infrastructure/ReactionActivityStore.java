package com.nexora.reactions.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** The per-day reaction count behind {@code reactions.api.ReactionActivity}. JDBC for the {@code GROUP BY day}. */
@Repository
public class ReactionActivityStore {

    private final NamedParameterJdbcTemplate named;

    public ReactionActivityStore(JdbcTemplate jdbc) {
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Served by {@code reactions_reaction_target_recent_idx (target_type, target_id, created_at DESC, …)}. */
    public Map<LocalDate, Long> dailyOnPosts(Collection<UUID> postIds, LocalDate from, LocalDate to) {
        Map<LocalDate, Long> byDay = new HashMap<>();
        if (postIds.isEmpty()) {
            return byDay;
        }
        named.query("""
                SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*) AS reactions
                  FROM reactions_reaction
                 WHERE target_type = 'POST' AND target_id IN (:ids)
                   AND created_at >= :from AND created_at < :to
                 GROUP BY 1
                """, new MapSqlParameterSource()
                        .addValue("ids", postIds)
                        .addValue("from", startOf(from))
                        .addValue("to", startOf(to.plusDays(1))),
                rs -> {
                    byDay.put(rs.getDate("day").toLocalDate(), rs.getLong("reactions"));
                });
        return byDay;
    }

    private static Timestamp startOf(LocalDate day) {
        return Timestamp.from(day.atStartOfDay(ZoneOffset.UTC).toInstant());
    }
}
