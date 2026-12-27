package com.nexora.notifications.infrastructure;

import com.nexora.platform.id.Uuid7;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The block leftover that {@code UserUnblocked} (and now the block purge itself) clears: an open group whose fronting
 * notification row was deleted. Real SQL, because the whole point is the NOT EXISTS against the partitioned table.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("notifications: orphaned open groups are closed (PostgreSQL)")
class NotificationGroupOrphanDbTest {

    private JdbcTemplate jdbc;
    private NotificationGroupStore groups;

    @BeforeEach
    void clean() {
        jdbc = ThrowawayPostgres.jdbc();
        jdbc.execute("TRUNCATE notifications_group_actor, notifications_group, notifications_notification");
        LocalDate month = LocalDate.now(ZoneOffset.UTC).withDayOfMonth(1);
        jdbc.queryForObject("SELECT nexora_ensure_month_partition('notifications_notification', ?::date)",
                String.class, month);
        groups = new NotificationGroupStore(jdbc);
    }

    @Test
    @DisplayName("closes a group with no row, keeps one with a row, and leaves other recipients alone")
    void closesOnlyOrphans() {
        UUID recipient = Uuid7.generate();
        UUID other = Uuid7.generate();
        UUID target = Uuid7.generate();
        Instant now = Instant.now();

        UUID orphan = groups.record(recipient, com.nexora.notifications.api.NotificationCategory.REACTION, "POST",
                target, Uuid7.generate(), now).groupId();
        UUID fronted = groups.record(recipient, com.nexora.notifications.api.NotificationCategory.COMMENT, "POST",
                target, Uuid7.generate(), now).groupId();
        jdbc.update("""
                INSERT INTO notifications_notification (id, recipient_id, category, actor_id, group_id, target_type,
                                                        target_id, created_at)
                VALUES (?, ?, 'COMMENT', ?, ?, 'POST', ?, now())
                """, Uuid7.generate(), recipient, Uuid7.generate(), fronted, target);
        UUID elsewhere = groups.record(other, com.nexora.notifications.api.NotificationCategory.REACTION, "POST",
                target, Uuid7.generate(), now).groupId();

        assertThat(groups.closeOrphanedOpen(List.of(recipient), now)).isEqualTo(1);
        assertThat(closed(orphan)).isTrue();
        assertThat(closed(fronted)).isFalse();
        assertThat(closed(elsewhere)).isFalse();

        // The next actor on that target now opens a fresh group, which is what lets a row be written again.
        assertThat(groups.record(recipient, com.nexora.notifications.api.NotificationCategory.REACTION, "POST",
                target, Uuid7.generate(), now).created()).isTrue();
        assertThat(groups.closeOrphanedOpen(List.of(recipient), now)).as("idempotent apart from new orphans")
                .isEqualTo(1);
    }

    private boolean closed(UUID groupId) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT read_at IS NOT NULL FROM notifications_group WHERE id = ?", Boolean.class, groupId));
    }
}
