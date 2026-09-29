package com.nexora.reactions.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** The read behind {@code reactions.api.ReactedPosts}. JDBC for the {@code GROUP BY}. */
@Repository
public class ReactedPostsStore {

    private final NamedParameterJdbcTemplate named;

    public ReactedPostsStore(JdbcTemplate jdbc) {
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Served by {@code reactions_reaction_actor_idx (actor_id, created_at DESC)}. */
    public List<UUID> recentPostIds(UUID actorId, Instant since, int limit) {
        return named.queryForList("""
                SELECT target_id
                  FROM reactions_reaction
                 WHERE actor_id = :actor AND target_type = 'POST' AND created_at >= :since
                 GROUP BY target_id
                 ORDER BY MAX(created_at) DESC, target_id DESC
                 LIMIT :max
                """, new MapSqlParameterSource()
                        .addValue("actor", actorId)
                        .addValue("since", Timestamp.from(since))
                        .addValue("max", limit),
                UUID.class);
    }
}
