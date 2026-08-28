package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.CaseService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/**
 * Reads reviewer wellbeing opt-outs.
 *
 * <h2>JDBC rather than an entity</h2>
 * The only thing anybody needs from this table is a set of category strings for one reviewer. An entity plus a
 * repository would be forty lines to express a one-column projection, and it would tempt somebody to load the
 * rows and filter in Java — which would defeat the point, because the opt-out has to be applied inside the
 * claim query's predicate.
 *
 * <h2>What this data must never be used for</h2>
 * Opt-outs are honoured and otherwise invisible. They require no justification, no manager approval, and they
 * are explicitly not a performance signal ({@code MODERATION_SYSTEM.md} §6.5) — a reviewer who opts out of
 * child-safety content has made a decision about their own health, and a system that let a manager see it
 * would make that decision costly and therefore not free.
 *
 * <p>There is deliberately no method here that lists opt-outs by category, or counts them per reviewer, or
 * returns anything keyed by anything other than the reviewer asking about themselves. Aggregate staffing input
 * needs a count across all reviewers, which is a different query nobody has needed yet.
 */
@Repository
public class WellbeingOptOutStore implements CaseService.WellbeingOptOutRepositoryPort {

    private final JdbcTemplate jdbc;

    public WellbeingOptOutStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<String> activeCategoriesFor(UUID reviewerId, Instant now) {
        return Set.copyOf(jdbc.queryForList("""
                        SELECT category FROM moderation_wellbeing_optout
                         WHERE user_id = ?
                           AND (expires_at IS NULL OR expires_at > ?)
                        """,
                String.class,
                reviewerId,
                Timestamp.from(now)));
    }

    /**
     * Records an opt-out.
     *
     * <p>Idempotent: opting out of something already opted out of extends nothing and fails nothing. A reviewer
     * clicking twice must not see an error, because the action is a request for relief and an error in response
     * to it is the wrong experience entirely.
     *
     * @param expiresAt null for indefinite. Indefinite is the default a UI should offer — a time-boxed opt-out
     *                  that silently lapses puts somebody back in front of content they asked not to see
     */
    public void optOut(UUID reviewerId, String category, Instant expiresAt, Instant now) {
        jdbc.update("""
                        INSERT INTO moderation_wellbeing_optout (user_id, category, expires_at, created_at)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT (user_id, category)
                        DO UPDATE SET expires_at = EXCLUDED.expires_at
                        """,
                reviewerId,
                category,
                expiresAt == null ? null : Timestamp.from(expiresAt),
                Timestamp.from(now));
    }

    /** Removes an opt-out, at the reviewer's own request. */
    public void optIn(UUID reviewerId, String category) {
        jdbc.update("DELETE FROM moderation_wellbeing_optout WHERE user_id = ? AND category = ?",
                reviewerId, category);
    }
}
