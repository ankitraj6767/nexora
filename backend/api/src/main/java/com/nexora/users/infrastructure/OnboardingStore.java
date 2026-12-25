package com.nexora.users.infrastructure;

import com.nexora.users.domain.OnboardingState;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;
import java.sql.Array;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public class OnboardingStore {
    private static final String SELECT = """
            SELECT current_step, completed_steps, skipped_steps, started_at, completed_at
              FROM users_onboarding_state WHERE user_id = ?
            """;

    private static final RowMapper<OnboardingState> MAPPER = (rs, rowNum) -> {
        var completedAt = rs.getTimestamp("completed_at");
        return new OnboardingState(rs.getInt("current_step"), steps(rs.getArray("completed_steps")),
                steps(rs.getArray("skipped_steps")), rs.getTimestamp("started_at").toInstant(),
                completedAt == null ? null : completedAt.toInstant());
    };

    private final JdbcTemplate jdbc;

    public OnboardingStore(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    public Optional<OnboardingState> find(UUID owner) {
        return jdbc.query(SELECT, MAPPER, owner).stream().findFirst();
    }

    /** Called in the owning transaction; concurrent first writers contend on the unique owner row. */
    public OnboardingState lockOrStart(UUID owner) {
        jdbc.update("INSERT INTO users_onboarding_state (user_id) VALUES (?) ON CONFLICT (user_id) DO NOTHING", owner);
        return jdbc.query(SELECT + " FOR UPDATE", MAPPER, owner).stream().findFirst().orElseThrow();
    }

    /** The service holds the owner row lock, and has already rejected terminal/repeated transitions. */
    public OnboardingState record(UUID owner, int step, boolean skipped, int nextStep) {
        if (skipped) {
            jdbc.update("""
                    UPDATE users_onboarding_state SET skipped_steps = array_append(skipped_steps, ?::smallint),
                           current_step = ? WHERE user_id = ?
                    """, step, nextStep, owner);
        } else {
            jdbc.update("""
                    UPDATE users_onboarding_state SET completed_steps = array_append(completed_steps, ?::smallint),
                           skipped_steps = array_remove(skipped_steps, ?::smallint),
                           current_step = ? WHERE user_id = ?
                    """, step, step, nextStep, owner);
        }
        return find(owner).orElseThrow();
    }

    public OnboardingState complete(UUID owner) {
        jdbc.update("""
                UPDATE users_onboarding_state SET completed_at = GREATEST(clock_timestamp(), started_at), current_step = 15
                 WHERE user_id = ? AND completed_at IS NULL
                """, owner);
        return find(owner).orElseThrow();
    }

    private static List<Integer> steps(Array sql) throws SQLException {
        if (sql == null) return List.of();
        try {
            return Arrays.stream((Object[]) sql.getArray()).map(value -> ((Number) value).intValue())
                    .distinct().sorted().toList();
        } finally {
            sql.free();
        }
    }
}
