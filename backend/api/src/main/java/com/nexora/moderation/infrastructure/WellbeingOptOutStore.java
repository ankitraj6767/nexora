package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.CaseService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Set;
import java.util.List;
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

    /** Same narrow reviewer lock for preference mutations and claim selection. */
    @Override
    public void lockReviewer(UUID reviewerId) {
        jdbc.queryForObject("""
                SELECT 1 FROM pg_advisory_xact_lock(
                    hashtextextended(concat('nexora:moderation-wellbeing:v1:', CAST(? AS text)), 0))
                """, Integer.class, reviewerId);
    }

    /** The current reviewer's own active preferences only. No cross-reviewer inventory. */
    public List<Preference> ownActive(UUID reviewerId, Instant now) {
        return jdbc.query("""
                SELECT preference_id, category, expires_at
                FROM moderation_wellbeing_optout
                WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
                ORDER BY category
                """, (rs, row) -> new Preference(rs.getObject("preference_id", UUID.class),
                        rs.getString("category"),
                        rs.getTimestamp("expires_at") == null ? null : rs.getTimestamp("expires_at").toInstant()),
                reviewerId, Timestamp.from(now));
    }

    /**
     * Records a new opt-out without altering an active preference, including an existing temporary expiry.
     * A repeat request must not shorten or extend protection. A previously expired preference gets a new
     * immutable generation. Caller holds the same reviewer transaction lock as case claims.
     */
    public Preference optOut(UUID reviewerId, String category, Instant expiresAt, Instant now) {
        jdbc.update("""
                        INSERT INTO moderation_wellbeing_optout
                            (user_id, category, expires_at, created_at, preference_id)
                        VALUES (?, ?, ?, ?, gen_random_uuid())
                        ON CONFLICT (user_id, category)
                        DO UPDATE SET expires_at = EXCLUDED.expires_at,
                                      created_at = EXCLUDED.created_at,
                                      preference_id = EXCLUDED.preference_id
                        WHERE moderation_wellbeing_optout.expires_at IS NOT NULL
                          AND moderation_wellbeing_optout.expires_at <= ?
                        """, reviewerId, category,
                expiresAt == null ? null : Timestamp.from(expiresAt), Timestamp.from(now), Timestamp.from(now));
        return ownActive(reviewerId, now).stream().filter(p -> p.category().equals(category)).findFirst()
                .orElseThrow(() -> new IllegalStateException("Opt-out receipt missing"));
    }

    /** Explicit removal cannot remove a newer preference of the same category. */
    public boolean optIn(UUID reviewerId, String category, UUID preferenceId, Instant now) {
        return jdbc.update("""
                DELETE FROM moderation_wellbeing_optout
                WHERE user_id = ? AND category = ? AND preference_id = ?
                  AND (expires_at IS NULL OR expires_at > ?)
                """, reviewerId, category, preferenceId, Timestamp.from(now)) == 1;
    }

    /** No reviewer identity or internal note is carried to the client. */
    public record Preference(UUID preferenceId, String category, Instant expiresAt) {}
}
